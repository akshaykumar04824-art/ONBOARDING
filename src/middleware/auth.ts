import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { count, eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { activityLogs, managers, type ManagerRole, type ManagerStatus } from '../db/schema.ts';

export interface ManagerRecord {
  id: number;
  uid: string | null;
  email: string;
  displayName: string;
  photoUrl: string | null;
  role: ManagerRole;
  status: ManagerStatus;
  region: string;
  lastLoginAt: Date | null;
  createdAt: Date;
}

export interface AuthRequest extends Request {
  firebaseUser?: DecodedIdToken;
  manager?: ManagerRecord;
}

export async function logActivity(params: {
  manager: { id?: number | null; email: string };
  action: string;
  entityType: string;
  entityId?: string | number;
  summary: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(activityLogs).values({
      managerId: params.manager.id ?? null,
      managerEmail: params.manager.email,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId !== undefined ? String(params.entityId) : '',
      summary: params.summary,
      metadata: params.metadata ?? null,
    });
  } catch (err) {
    console.error('Failed to write activity log:', err);
  }
}

export async function resolveOrBootstrapManager(
  decoded: DecodedIdToken,
): Promise<ManagerRecord> {
  const email = (decoded.email ?? '').trim().toLowerCase();
  if (!email) {
    throw new Error('Verified account does not include an email address.');
  }
  const displayName = (decoded.name ?? email.split('@')[0] ?? 'Operations Manager').trim();
  const photoUrl = decoded.picture ?? null;

  return await db.transaction(async (tx) => {
    // 1. Existing manager by UID
    const byUid = await tx
      .select()
      .from(managers)
      .where(eq(managers.uid, decoded.uid))
      .limit(1);

    if (byUid.length > 0) {
      const updated = await tx
        .update(managers)
        .set({
          email,
          displayName: byUid[0].displayName || displayName,
          photoUrl: photoUrl ?? byUid[0].photoUrl,
          lastLoginAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(managers.id, byUid[0].id))
        .returning();
      return updated[0];
    }

    // 2. Pre-invited or matching manager by email
    const byEmail = await tx
      .select()
      .from(managers)
      .where(eq(managers.email, email))
      .limit(1);

    if (byEmail.length > 0) {
      const updated = await tx
        .update(managers)
        .set({
          uid: decoded.uid,
          displayName: byEmail[0].displayName || displayName,
          photoUrl: photoUrl ?? byEmail[0].photoUrl,
          lastLoginAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(managers.id, byEmail[0].id))
        .returning();
      return updated[0];
    }

    // 3. Atomic first-user bootstrap: if managers table is empty, first verified user becomes owner_admin
    const [{ total }] = await tx.select({ total: count() }).from(managers);
    const isFirstManager = Number(total) === 0;

    const inserted = await tx
      .insert(managers)
      .values({
        uid: decoded.uid,
        email,
        displayName,
        photoUrl,
        role: isFirstManager ? 'owner_admin' : 'ops_manager',
        status: isFirstManager ? 'active' : 'pending',
        region: 'Pan-India',
        lastLoginAt: new Date(),
      })
      .returning();

    return inserted[0];
  });
}

const TRANSIENT_DB_CODES = new Set(['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', '57P01', '57P03']);

function isTransientDbError(error: unknown): boolean {
  const err = error as { code?: string; cause?: { code?: string }; message?: string };
  const code = err?.code || err?.cause?.code || '';
  const msg = err?.message || '';
  return (
    TRANSIENT_DB_CODES.has(code) ||
    msg.includes('Connection terminated unexpectedly') ||
    msg.includes('.s.PGSQL.')
  );
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Missing authentication token.' });
    return;
  }

  let decoded: DecodedIdToken;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch (error) {
    console.error('Auth verification error:', error);
    res.status(401).json({ error: 'Invalid or expired session. Please sign in again.' });
    return;
  }

  req.firebaseUser = decoded;
  try {
    req.manager = await resolveOrBootstrapManager(decoded);
    next();
  } catch (error) {
    if (isTransientDbError(error)) {
      console.warn('Transient DB connection error during auth; retrying once...');
      await new Promise((r) => setTimeout(r, 600));
      try {
        req.manager = await resolveOrBootstrapManager(decoded);
        next();
        return;
      } catch (retryError) {
        console.warn('DB still unavailable during auth:', retryError instanceof Error ? retryError.message : retryError);
        res.status(503).json({
          code: 'DB_UNAVAILABLE',
          error: 'Database is reconnecting. Please retry in a moment.',
        });
        return;
      }
    }
    console.error('Manager lookup error:', error);
    res.status(500).json({ error: 'Unable to load manager profile.' });
  }
};

export const requireManager = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void => {
  if (!req.manager) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.manager.status === 'pending') {
    res.status(403).json({
      code: 'ACCESS_PENDING',
      error: 'Your manager account is pending approval by an Operations Admin.',
      email: req.manager.email,
    });
    return;
  }
  if (req.manager.status === 'suspended') {
    res.status(403).json({
      code: 'ACCOUNT_SUSPENDED',
      error: 'Your manager account has been suspended. Contact your Operations Admin.',
      email: req.manager.email,
    });
    return;
  }
  next();
};

export const requireRole = (...allowed: ManagerRole[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.manager || req.manager.status !== 'active') {
      res.status(403).json({ error: 'Active manager access is required.' });
      return;
    }
    if (!allowed.includes(req.manager.role)) {
      res.status(403).json({
        error: `This action requires one of the following roles: ${allowed.join(', ')}.`,
      });
      return;
    }
    next();
  };
};
