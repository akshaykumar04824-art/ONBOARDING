import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { appConfig } from '../db/schema.ts';

const KEY_FILE = path.resolve(process.cwd(), '.encryption.key');
const KEY_CONFIG_NAME = 'document_encryption_key';
export const UPLOAD_DIR = path.resolve(process.cwd(), 'data', 'uploads');

export class StoredFileMissingError extends Error {
  constructor(message = 'Stored encrypted file not found on server. Please re-upload this document.') {
    super(message);
    this.name = 'StoredFileMissingError';
  }
}

export class StoredFileDecryptError extends Error {
  constructor(message = 'Stored encrypted file could not be decrypted with the current vault key. Please re-upload this document.') {
    super(message);
    this.name = 'StoredFileDecryptError';
  }
}

export class EncryptionKeyUnavailableError extends Error {
  constructor(message = 'Encryption key store is temporarily unavailable. Please retry in a moment.') {
    super(message);
    this.name = 'EncryptionKeyUnavailableError';
  }
}

let cachedKey: Buffer | null = null;
let keyInitPromise: Promise<Buffer> | null = null;

function readEnvKey(): Buffer | null {
  const envKey = process.env['DOCUMENT_ENCRYPTION_KEY'];
  if (!envKey) return null;
  if (/^[a-fA-F0-9]{64}$/.test(envKey.trim())) {
    return Buffer.from(envKey.trim(), 'hex');
  }
  if (envKey.trim().length > 0) {
    return crypto.createHash('sha256').update(envKey.trim()).digest();
  }
  return null;
}

function readLocalKeyHex(): string | null {
  try {
    if (fs.existsSync(KEY_FILE)) {
      const raw = fs.readFileSync(KEY_FILE, 'utf8').trim();
      if (/^[a-fA-F0-9]{64}$/.test(raw)) return raw;
    }
  } catch {
    // Ignore local key read error
  }
  return null;
}

function isGcmAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('Unsupported state') || msg.includes('unable to authenticate data');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readDbKeyWithRetry(): Promise<{ keyHex: string | null; readSucceeded: boolean }> {
  const delays = [0, 250, 600];
  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) await sleep(delays[i]);
    try {
      const [row] = await db
        .select({ value: appConfig.value })
        .from(appConfig)
        .where(eq(appConfig.key, KEY_CONFIG_NAME))
        .limit(1);
      if (row && /^[a-fA-F0-9]{64}$/.test(row.value.trim())) {
        return { keyHex: row.value.trim(), readSucceeded: true };
      }
      return { keyHex: null, readSucceeded: true };
    } catch (err) {
      if (i === delays.length - 1) {
        console.warn('Unable to read encryption key from DB config:', err instanceof Error ? err.message : err);
      }
    }
  }
  return { keyHex: null, readSucceeded: false };
}

export async function getEncryptionKey(forceRefresh = false): Promise<Buffer> {
  if (forceRefresh) {
    cachedKey = null;
  }
  if (cachedKey) return cachedKey;

  const envKey = readEnvKey();
  if (envKey) {
    cachedKey = envKey;
    return cachedKey;
  }

  if (keyInitPromise) return keyInitPromise;

  keyInitPromise = (async () => {
    // 1) Prefer durable key persisted in PostgreSQL app_config so restarts never lose decryptability
    const { keyHex: dbKeyHex, readSucceeded } = await readDbKeyWithRetry();
    if (dbKeyHex) {
      cachedKey = Buffer.from(dbKeyHex, 'hex');
      return cachedKey;
    }

    // 2) If DB read FAILED due to transient Cloud SQL outage, NEVER generate & cache a random key!
    if (!readSucceeded) {
      const localHex = readLocalKeyHex();
      if (localHex) {
        // Return uncached fallback so subsequent calls re-verify against DB once it reconnects
        return Buffer.from(localHex, 'hex');
      }
      throw new EncryptionKeyUnavailableError();
    }

    // 3) DB read succeeded and no key exists yet — adopt local .encryption.key or initialize a new one
    const newKeyHex = readLocalKeyHex() || crypto.randomBytes(32).toString('hex');

    await db
      .insert(appConfig)
      .values({ key: KEY_CONFIG_NAME, value: newKeyHex })
      .onConflictDoNothing({ target: appConfig.key });

    const [stored] = await db
      .select({ value: appConfig.value })
      .from(appConfig)
      .where(eq(appConfig.key, KEY_CONFIG_NAME))
      .limit(1);

    const authoritativeHex =
      stored && /^[a-fA-F0-9]{64}$/.test(stored.value.trim()) ? stored.value.trim() : newKeyHex;

    try {
      if (!fs.existsSync(KEY_FILE)) {
        fs.writeFileSync(KEY_FILE, authoritativeHex, { mode: 0o600 });
      }
    } catch {
      // Ignore write error in read-only filesystem
    }

    cachedKey = Buffer.from(authoritativeHex, 'hex');
    return cachedKey;
  })().finally(() => {
    keyInitPromise = null;
  });

  return keyInitPromise;
}

export interface EncryptedFileResult {
  storagePath: string;
  encryptedData: string;
  ivHex: string;
  tagHex: string;
  sha256Hex: string;
}

export async function encryptAndStoreFile(buffer: Buffer): Promise<EncryptedFileResult> {
  const key = await getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  const sha256Hex = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    storagePath: `db:${crypto.randomUUID()}.enc`,
    encryptedData: encrypted.toString('base64'),
    ivHex: iv.toString('hex'),
    tagHex: tag.toString('hex'),
    sha256Hex,
  };
}

export function localEncryptedFileExists(storagePath: string): boolean {
  if (!storagePath || storagePath.startsWith('db:')) return false;
  const safeName = path.basename(storagePath);
  const fullPath = path.join(UPLOAD_DIR, safeName);
  return fs.existsSync(fullPath);
}

function tryDecryptWithKey(encrypted: Buffer, key: Buffer, iv: Buffer, tag: Buffer): Buffer {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

export async function decryptStoredFile(
  storagePath: string,
  ivHex: string,
  tagHex: string,
  encryptedData?: string | null,
): Promise<Buffer> {
  let encrypted: Buffer;
  if (encryptedData && encryptedData.length > 0) {
    encrypted = Buffer.from(encryptedData, 'base64');
  } else {
    const safeName = path.basename(storagePath);
    const fullPath = path.join(UPLOAD_DIR, safeName);
    if (storagePath.startsWith('db:') || !fs.existsSync(fullPath)) {
      throw new StoredFileMissingError();
    }
    encrypted = fs.readFileSync(fullPath);
  }

  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const primaryKey = await getEncryptionKey();

  try {
    return tryDecryptWithKey(encrypted, primaryKey, iv, tag);
  } catch (err) {
    if (!isGcmAuthError(err)) throw err;

    // Self-heal: force-refresh authoritative key from DB in case cachedKey was stale
    const refreshedKey = await getEncryptionKey(true);
    if (!refreshedKey.equals(primaryKey)) {
      try {
        return tryDecryptWithKey(encrypted, refreshedKey, iv, tag);
      } catch (retryErr) {
        if (!isGcmAuthError(retryErr)) throw retryErr;
      }
    }

    // Legacy local key fallback check (read-only) if distinct from DB key
    const localHex = readLocalKeyHex();
    if (localHex) {
      const localBuf = Buffer.from(localHex, 'hex');
      if (!localBuf.equals(refreshedKey)) {
        try {
          return tryDecryptWithKey(encrypted, localBuf, iv, tag);
        } catch {
          // Fall through to typed decrypt error
        }
      }
    }

    throw new StoredFileDecryptError();
  }
}

export function deleteStoredFile(storagePath: string): void {
  if (!storagePath || storagePath.startsWith('db:')) return;
  const safeName = path.basename(storagePath);
  const fullPath = path.join(UPLOAD_DIR, safeName);
  if (fs.existsSync(fullPath)) {
    fs.unlinkSync(fullPath);
  }
}

export async function encryptShortText(plain: string): Promise<string> {
  if (!plain) return '';
  const key = await getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function maskDocNumber(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (!cleaned) return '';
  if (cleaned.length <= 4) return cleaned;
  return `${'X'.repeat(Math.max(4, cleaned.length - 4))}${cleaned.slice(-4)}`;
}
