import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { riders } from '../db/schema.ts';
import { getEncryptionKey } from './crypto.ts';

export interface RiderTokenPayload {
  riderId: number;
  riderCode: string;
  mobile: string;
  exp: number;
}

export interface RiderAuthRequest extends Request {
  riderAuth?: RiderTokenPayload;
}

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export async function signRiderToken(payload: Omit<RiderTokenPayload, 'exp'>): Promise<string> {
  const key = await getEncryptionKey();
  const full: RiderTokenPayload = {
    riderId: payload.riderId,
    riderCode: payload.riderCode,
    mobile: payload.mobile,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const body = base64UrlEncode(JSON.stringify(full));
  const sig = crypto.createHmac('sha256', key).update(`rider:${body}`).digest('base64url');
  return `${body}.${sig}`;
}

export async function verifyRiderToken(token: string): Promise<RiderTokenPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const key = await getEncryptionKey();
  const expected = crypto.createHmac('sha256', key).update(`rider:${body}`).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(base64UrlDecode(body)) as RiderTokenPayload;
    if (!parsed.riderId || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function hashOtp(otp: string, riderId: number): Promise<string> {
  const key = await getEncryptionKey();
  return crypto.createHmac('sha256', key).update(`otp:${riderId}:${otp}`).digest('hex');
}

export async function verifyOtpHash(otp: string, riderId: number, expectedHash: string): Promise<boolean> {
  const actual = await hashOtp(otp, riderId);
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function generateNumericOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function normalizePhoneDigits(raw: string): string {
  const digits = (raw || '').replace(/\D+/g, '');
  // Match last 10 digits for Indian mobile numbers (+91 / 0 prefix tolerance)
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function calculateDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371; // Earth radius in km
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function isWithinIndia(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= 6.0 &&
    lat <= 38.0 &&
    lng >= 68.0 &&
    lng <= 98.0
  );
}

export const requireRiderAuth = async (
  req: RiderAuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Rider sign-in required.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = await verifyRiderToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Session expired. Please sign in again with OTP.' });
    return;
  }
  try {
    const [exists] = await db
      .select({ id: riders.id, riderStatus: riders.riderStatus })
      .from(riders)
      .where(eq(riders.id, payload.riderId))
      .limit(1);
    if (!exists) {
      res.status(401).json({ error: 'Rider record no longer exists.' });
      return;
    }
    if (exists.riderStatus !== 'active') {
      res.status(403).json({ error: 'Your rider account is marked Inactive. Contact your Operations Manager.' });
      return;
    }
    req.riderAuth = payload;
    next();
  } catch (error) {
    console.error('Rider auth check error:', error);
    res.status(503).json({ error: 'Database temporarily unavailable. Please retry.' });
  }
};
