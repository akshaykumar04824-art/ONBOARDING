import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import { db } from './src/db/index.ts';
import {
  activityLogs,
  attendanceRecords,
  clients,
  dutySessions,
  managers,
  riderDocuments,
  riderLocationHistory,
  riderOtpSessions,
  riders,
  standaloneFiles,
  trackingAlerts,
  type DocType,
} from './src/db/schema.ts';
import {
  logActivity,
  requireAuth,
  requireManager,
  requireRole,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  decryptStoredFile,
  deleteStoredFile,
  encryptAndStoreFile,
  EncryptionKeyUnavailableError,
  encryptShortText,
  localEncryptedFileExists,
  maskDocNumber,
  StoredFileDecryptError,
  StoredFileMissingError,
} from './src/lib/crypto.ts';
import {
  calculateDistanceKm,
  generateNumericOtp,
  hashOtp,
  normalizePhoneDigits,
  requireRiderAuth,
  signRiderToken,
  verifyOtpHash,
  type RiderAuthRequest,
} from './src/lib/riderAuth.ts';
import {
  addTrackingSseClient,
  broadcastTrackingEvent,
  createTrackingAlert,
  getLocationRetentionDays,
  purgeExpiredLocationHistory,
  setLocationRetentionDays,
  startTrackingStalenessMonitor,
} from './src/lib/trackingHub.ts';
import {
  analyzeDocumentStructured,
  askQuestionAboutDocument,
  queryMapsGrounding,
  SUPPORTED_DOC_MIME_TYPES,
} from './src/lib/gemini.ts';
import { ensureDefaultClients } from './src/lib/seed-clients.ts';
import {
  attendanceBulkSchema,
  attendanceUpsertSchema,
  bulkDeleteRidersSchema,
  bulkUpdateRidersSchema,
  clientCreateSchema,
  clientUpdateSchema,
  consentUpdateSchema,
  docVerifySchema,
  escapeCsvCell,
  kycUpdateSchema,
  locationUpdateSchema,
  managerInviteSchema,
  managerUpdateSchema,
  mapsGroundingSchema,
  riderCreateSchema,
  riderDutyEndSchema,
  riderDutyStartSchema,
  riderGpsPingSchema,
  riderGpsStatusSchema,
  riderOtpRequestSchema,
  riderOtpVerifySchema,
  riderUpdateSchema,
  trackingRetentionSchema,
} from './src/lib/validation.ts';

const PORT = Number(process.env['PORT'] || 3000);
const isProduction = process.env['NODE_ENV'] === 'production';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB per file
  },
});

const DOC_TYPES = new Set<DocType>([
  'photo',
  'aadhaar',
  'pan',
  'driving_licence',
  'bike_rc',
  'electricity_bill',
  'other',
]);

function inferMimeType(file: Express.Multer.File): string {
  const mime = (file.mimetype || '').toLowerCase();
  if (SUPPORTED_DOC_MIME_TYPES.has(mime)) return mime;
  const ext = path.extname(file.originalname || '').toLowerCase();
  const map: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.csv': 'text/csv',
    '.txt': 'text/plain',
  };
  return map[ext] || mime;
}

function parseIntId(raw: string | string[] | undefined): number | null {
  const str = Array.isArray(raw) ? raw[0] : raw;
  if (!str) return null;
  const num = Number(str);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function generateClientCode(name: string): string {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20) || 'CLIENT';
}

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

async function startServer() {
  const app = express();

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '4mb' }));

  // Public liveness check (no DB probe on startup)
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'data-rider-ops' });
  });

  // Auth profile & multi-manager bootstrap
  app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const manager = req.manager!;
      if (manager.status === 'active') {
        await ensureDefaultClients();
      }
      res.json({ manager });
    } catch (error) {
      console.error('Auth /me error:', error);
      res.status(500).json({ error: 'Unable to load manager profile.' });
    }
  });

  // All operational APIs require an active verified manager
  const api = express.Router();
  api.use(requireAuth, requireManager);

  // ==================== DASHBOARD ====================
  api.get('/dashboard', async (req: AuthRequest, res) => {
    try {
      await ensureDefaultClients();
      const today = getTodayIso();

      const [
        riderTotals,
        clientBreakdown,
        docTotals,
        todayAttendance,
        managerTotals,
        recentActivity,
      ] = await Promise.all([
        db
          .select({
            total: sql<number>`count(*)::int`,
            active: sql<number>`count(*) filter (where ${riders.riderStatus} = 'active')::int`,
            inactive: sql<number>`count(*) filter (where ${riders.riderStatus} = 'inactive')::int`,
            verified: sql<number>`count(*) filter (where ${riders.kycStatus} = 'verified')::int`,
            inReview: sql<number>`count(*) filter (where ${riders.kycStatus} = 'in_review')::int`,
            pending: sql<number>`count(*) filter (where ${riders.kycStatus} = 'pending')::int`,
            rejected: sql<number>`count(*) filter (where ${riders.kycStatus} = 'rejected')::int`,
            consented: sql<number>`count(*) filter (where ${riders.trackingConsent} = true)::int`,
            located: sql<number>`count(*) filter (where ${riders.trackingConsent} = true and ${riders.lastLat} is not null and ${riders.lastLng} is not null)::int`,
          })
          .from(riders),
        db
          .select({
            id: clients.id,
            name: clients.name,
            code: clients.code,
            category: clients.category,
            isActive: clients.isActive,
            riderCount: sql<number>`count(${riders.id})::int`,
            verifiedCount: sql<number>`count(${riders.id}) filter (where ${riders.kycStatus} = 'verified')::int`,
          })
          .from(clients)
          .leftJoin(riders, eq(riders.clientId, clients.id))
          .groupBy(clients.id)
          .orderBy(clients.name),
        db
          .select({
            total: sql<number>`count(*)::int`,
            verified: sql<number>`count(*) filter (where ${riderDocuments.verificationStatus} = 'verified')::int`,
            pending: sql<number>`count(*) filter (where ${riderDocuments.verificationStatus} in ('pending', 'in_review'))::int`,
            rejected: sql<number>`count(*) filter (where ${riderDocuments.verificationStatus} = 'rejected')::int`,
          })
          .from(riderDocuments),
        db
          .select({
            present: sql<number>`count(*) filter (where ${attendanceRecords.status} = 'present')::int`,
            halfDay: sql<number>`count(*) filter (where ${attendanceRecords.status} = 'half_day')::int`,
            absent: sql<number>`count(*) filter (where ${attendanceRecords.status} = 'absent')::int`,
            leave: sql<number>`count(*) filter (where ${attendanceRecords.status} = 'leave')::int`,
          })
          .from(attendanceRecords)
          .where(eq(attendanceRecords.attendanceDate, today)),
        db
          .select({
            active: sql<number>`count(*) filter (where ${managers.status} = 'active')::int`,
            pending: sql<number>`count(*) filter (where ${managers.status} = 'pending')::int`,
          })
          .from(managers),
        db
          .select({
            id: activityLogs.id,
            managerEmail: activityLogs.managerEmail,
            action: activityLogs.action,
            entityType: activityLogs.entityType,
            summary: activityLogs.summary,
            createdAt: activityLogs.createdAt,
          })
          .from(activityLogs)
          .orderBy(desc(activityLogs.createdAt))
          .limit(10),
      ]);

      res.json({
        date: today,
        riders: riderTotals[0],
        documents: docTotals[0],
        attendanceToday: todayAttendance[0],
        managers: managerTotals[0],
        clients: clientBreakdown,
        recentActivity,
      });
    } catch (error) {
      console.error('Dashboard fetch error:', error);
      res.status(500).json({ error: 'Unable to load dashboard summary.' });
    }
  });

  // ==================== MANAGERS (RBAC) ====================
  api.get('/managers', async (_req: AuthRequest, res) => {
    try {
      const list = await db
        .select({
          id: managers.id,
          email: managers.email,
          displayName: managers.displayName,
          photoUrl: managers.photoUrl,
          role: managers.role,
          status: managers.status,
          region: managers.region,
          lastLoginAt: managers.lastLoginAt,
          createdAt: managers.createdAt,
        })
        .from(managers)
        .orderBy(managers.createdAt);
      res.json({ managers: list });
    } catch (error) {
      console.error('List managers error:', error);
      res.status(500).json({ error: 'Unable to load managers.' });
    }
  });

  api.post('/managers/invite', requireRole('owner_admin'), async (req: AuthRequest, res) => {
    try {
      const parsed = managerInviteSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid manager details.' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const [created] = await db
        .insert(managers)
        .values({
          email,
          displayName: parsed.data.displayName,
          role: parsed.data.role,
          region: parsed.data.region,
          status: 'active',
          invitedById: req.manager!.id,
        })
        .returning({
          id: managers.id,
          email: managers.email,
          displayName: managers.displayName,
          role: managers.role,
          status: managers.status,
          region: managers.region,
          createdAt: managers.createdAt,
        });

      await logActivity({
        manager: req.manager!,
        action: 'manager.invite',
        entityType: 'manager',
        entityId: created.id,
        summary: `Added operations manager ${created.displayName} (${created.email}) as ${created.role}.`,
      });

      res.status(201).json({ manager: created });
    } catch (error: unknown) {
      const pgCode = (error as { cause?: { code?: string }; code?: string })?.cause?.code
        || (error as { code?: string })?.code;
      if (pgCode === '23505') {
        res.status(409).json({ error: 'A manager with that email already exists.' });
        return;
      }
      console.error('Invite manager error:', error);
      res.status(500).json({ error: 'Unable to add manager.' });
    }
  });

  api.patch('/managers/:id', requireRole('owner_admin'), async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid manager ID.' });
        return;
      }
      const parsed = managerUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update fields.' });
        return;
      }

      const [existing] = await db.select().from(managers).where(eq(managers.id, id)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Manager not found.' });
        return;
      }

      const nextRole = parsed.data.role ?? existing.role;
      const nextStatus = parsed.data.status ?? existing.status;

      // Prevent locking out the last active owner_admin
      if (
        existing.role === 'owner_admin' &&
        existing.status === 'active' &&
        (nextRole !== 'owner_admin' || nextStatus !== 'active')
      ) {
        const [{ adminCount }] = await db
          .select({ adminCount: sql<number>`count(*)::int` })
          .from(managers)
          .where(and(eq(managers.role, 'owner_admin'), eq(managers.status, 'active')));
        if (Number(adminCount) <= 1) {
          res.status(400).json({ error: 'Cannot demote or suspend the last active Owner Admin.' });
          return;
        }
      }

      const [updated] = await db
        .update(managers)
        .set({
          displayName: parsed.data.displayName ?? existing.displayName,
          role: nextRole,
          status: nextStatus,
          region: parsed.data.region ?? existing.region,
          updatedAt: new Date(),
        })
        .where(eq(managers.id, id))
        .returning({
          id: managers.id,
          email: managers.email,
          displayName: managers.displayName,
          role: managers.role,
          status: managers.status,
          region: managers.region,
          lastLoginAt: managers.lastLoginAt,
          createdAt: managers.createdAt,
        });

      await logActivity({
        manager: req.manager!,
        action: 'manager.update',
        entityType: 'manager',
        entityId: id,
        summary: `Updated manager ${updated.email} (${updated.role}, ${updated.status}).`,
      });

      res.json({ manager: updated });
    } catch (error) {
      console.error('Update manager error:', error);
      res.status(500).json({ error: 'Unable to update manager.' });
    }
  });

  // ==================== CLIENTS ====================
  api.get('/clients', async (_req: AuthRequest, res) => {
    try {
      await ensureDefaultClients();
      const rows = await db
        .select({
          id: clients.id,
          name: clients.name,
          code: clients.code,
          category: clients.category,
          headquarters: clients.headquarters,
          contactPerson: clients.contactPerson,
          contactPhone: clients.contactPhone,
          isActive: clients.isActive,
          createdAt: clients.createdAt,
          riderCount: sql<number>`count(${riders.id})::int`,
          verifiedCount: sql<number>`count(${riders.id}) filter (where ${riders.kycStatus} = 'verified')::int`,
          consentedCount: sql<number>`count(${riders.id}) filter (where ${riders.trackingConsent} = true)::int`,
        })
        .from(clients)
        .leftJoin(riders, eq(riders.clientId, clients.id))
        .groupBy(clients.id)
        .orderBy(clients.name);

      res.json({ clients: rows });
    } catch (error) {
      console.error('List clients error:', error);
      res.status(500).json({ error: 'Unable to load clients.' });
    }
  });

  api.post('/clients', requireRole('owner_admin', 'ops_manager'), async (req: AuthRequest, res) => {
    try {
      const parsed = clientCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid client data.' });
        return;
      }
      const name = parsed.data.name;
      const code = (parsed.data.code || generateClientCode(name)).toUpperCase();
      const [created] = await db
        .insert(clients)
        .values({
          name,
          code,
          category: parsed.data.category,
          headquarters: parsed.data.headquarters,
          contactPerson: parsed.data.contactPerson,
          contactPhone: parsed.data.contactPhone,
          isActive: parsed.data.isActive,
          createdById: req.manager!.id,
        })
        .returning();

      await logActivity({
        manager: req.manager!,
        action: 'client.create',
        entityType: 'client',
        entityId: created.id,
        summary: `Added client ${created.name} (${created.code}).`,
      });

      res.status(201).json({ client: created });
    } catch (error: unknown) {
      const pgCode = (error as { cause?: { code?: string }; code?: string })?.cause?.code
        || (error as { code?: string })?.code;
      if (pgCode === '23505') {
        res.status(409).json({ error: 'A client with that name or code already exists.' });
        return;
      }
      console.error('Create client error:', error);
      res.status(500).json({ error: 'Unable to create client.' });
    }
  });

  api.patch('/clients/:id', requireRole('owner_admin', 'ops_manager'), async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid client ID.' });
        return;
      }
      const parsed = clientUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid client fields.' });
        return;
      }
      const [existing] = await db.select().from(clients).where(eq(clients.id, id)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Client not found.' });
        return;
      }

      const [updated] = await db
        .update(clients)
        .set({
          name: parsed.data.name ?? existing.name,
          code: parsed.data.code ? parsed.data.code.toUpperCase() : existing.code,
          category: parsed.data.category ?? existing.category,
          headquarters: parsed.data.headquarters ?? existing.headquarters,
          contactPerson: parsed.data.contactPerson ?? existing.contactPerson,
          contactPhone: parsed.data.contactPhone ?? existing.contactPhone,
          isActive: parsed.data.isActive ?? existing.isActive,
          updatedAt: new Date(),
        })
        .where(eq(clients.id, id))
        .returning();

      await logActivity({
        manager: req.manager!,
        action: 'client.update',
        entityType: 'client',
        entityId: id,
        summary: `Updated client ${updated.name}.`,
      });

      res.json({ client: updated });
    } catch (error) {
      console.error('Update client error:', error);
      res.status(500).json({ error: 'Unable to update client.' });
    }
  });

  api.delete('/clients/:id', requireRole('owner_admin'), async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid client ID.' });
        return;
      }
      const [{ linked }] = await db
        .select({ linked: sql<number>`count(*)::int` })
        .from(riders)
        .where(eq(riders.clientId, id));

      if (Number(linked) > 0) {
        res.status(409).json({
          error: `Cannot delete client while ${linked} rider(s) are assigned. Reassign them first or deactivate the client.`,
        });
        return;
      }

      const [deleted] = await db.delete(clients).where(eq(clients.id, id)).returning();
      if (!deleted) {
        res.status(404).json({ error: 'Client not found.' });
        return;
      }

      await logActivity({
        manager: req.manager!,
        action: 'client.delete',
        entityType: 'client',
        entityId: id,
        summary: `Deleted client ${deleted.name}.`,
      });

      res.json({ deleted: true });
    } catch (error) {
      console.error('Delete client error:', error);
      res.status(500).json({ error: 'Unable to delete client.' });
    }
  });

  // ==================== RIDERS ====================
  api.get('/riders', async (req: AuthRequest, res) => {
    try {
      await ensureDefaultClients();
      const search = String(req.query['search'] || '').trim();
      const clientId = req.query['clientId'] ? parseIntId(String(req.query['clientId'])) : null;
      const riderStatus = String(req.query['riderStatus'] || '').trim();
      const kycStatus = String(req.query['kycStatus'] || '').trim();
      const consent = String(req.query['consent'] || '').trim();
      const city = String(req.query['city'] || '').trim();
      const limit = Math.min(200, Math.max(1, Number(req.query['limit'] || 100)));

      const conditions = [];
      if (search) {
        const pattern = `%${search}%`;
        conditions.push(
          or(
            ilike(riders.fullName, pattern),
            ilike(riders.mobile, pattern),
            ilike(riders.riderCode, pattern),
            ilike(riders.city, pattern),
            ilike(riders.motherName, pattern),
            ilike(riders.vehicleNumber, pattern),
          ),
        );
      }
      if (clientId) conditions.push(eq(riders.clientId, clientId));
      if (riderStatus === 'active' || riderStatus === 'inactive') {
        conditions.push(eq(riders.riderStatus, riderStatus));
      }
      if (['pending', 'in_review', 'verified', 'rejected', 'suspended'].includes(kycStatus)) {
        conditions.push(eq(riders.kycStatus, kycStatus as typeof riders.kycStatus._.data));
      }
      if (consent === 'true') conditions.push(eq(riders.trackingConsent, true));
      if (consent === 'false') conditions.push(eq(riders.trackingConsent, false));
      if (city) conditions.push(ilike(riders.city, `%${city}%`));

      const rows = await db
        .select({
          id: riders.id,
          riderCode: riders.riderCode,
          fullName: riders.fullName,
          mobile: riders.mobile,
          alternateMobile: riders.alternateMobile,
          clientId: riders.clientId,
          clientName: clients.name,
          motherName: riders.motherName,
          motherContact: riders.motherContact,
          presentAddress: riders.presentAddress,
          permanentAddress: riders.permanentAddress,
          sameAddress: riders.sameAddress,
          city: riders.city,
          state: riders.state,
          pincode: riders.pincode,
          vehicleNumber: riders.vehicleNumber,
          joiningDate: riders.joiningDate,
          riderStatus: riders.riderStatus,
          kycStatus: riders.kycStatus,
          kycNotes: riders.kycNotes,
          trackingConsent: riders.trackingConsent,
          trackingConsentAt: riders.trackingConsentAt,
          trackingConsentNote: riders.trackingConsentNote,
          lastLat: riders.lastLat,
          lastLng: riders.lastLng,
          locationLabel: riders.locationLabel,
          locationSource: riders.locationSource,
          locationUpdatedAt: riders.locationUpdatedAt,
          createdAt: riders.createdAt,
          updatedAt: riders.updatedAt,
          docCount: sql<number>`(select count(*)::int from rider_documents d where d.rider_id = ${riders.id})`,
          verifiedDocCount: sql<number>`(select count(*)::int from rider_documents d where d.rider_id = ${riders.id} and d.verification_status = 'verified')`,
        })
        .from(riders)
        .innerJoin(clients, eq(riders.clientId, clients.id))
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(riders.createdAt))
        .limit(limit);

      res.json({ riders: rows });
    } catch (error) {
      console.error('List riders error:', error);
      res.status(500).json({ error: 'Unable to load riders.' });
    }
  });

  api.post('/riders/bulk-update', requireRole('owner_admin', 'ops_manager'), async (req: AuthRequest, res) => {
    try {
      const parsed = bulkUpdateRidersSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bulk update payload.' });
        return;
      }
      const { ids, clientId, riderStatus, kycStatus, trackingConsent } = parsed.data;
      if (
        clientId === undefined &&
        riderStatus === undefined &&
        kycStatus === undefined &&
        trackingConsent === undefined
      ) {
        res.status(400).json({ error: 'Select at least one field to update.' });
        return;
      }

      const patch: Partial<typeof riders.$inferInsert> = {
        updatedById: req.manager!.id,
        updatedAt: new Date(),
      };
      if (clientId !== undefined) patch.clientId = clientId;
      if (riderStatus !== undefined) patch.riderStatus = riderStatus;
      if (kycStatus !== undefined) patch.kycStatus = kycStatus;
      if (trackingConsent !== undefined) {
        patch.trackingConsent = trackingConsent;
        patch.trackingConsentAt = trackingConsent ? new Date() : null;
      }

      const updated = await db
        .update(riders)
        .set(patch)
        .where(inArray(riders.id, ids))
        .returning({ id: riders.id });

      await logActivity({
        manager: req.manager!,
        action: 'rider.bulk_update',
        entityType: 'rider',
        entityId: `${updated.length} riders`,
        summary: `Bulk updated ${updated.length} rider(s).`,
        metadata: { count: updated.length, clientId, riderStatus, kycStatus, trackingConsent },
      });

      res.json({ updatedCount: updated.length });
    } catch (error) {
      console.error('Bulk update riders error:', error);
      res.status(500).json({ error: 'Unable to bulk update riders.' });
    }
  });

  api.post('/riders/bulk-delete', requireRole('owner_admin', 'ops_manager'), async (req: AuthRequest, res) => {
    try {
      const parsed = bulkDeleteRidersSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bulk delete request.' });
        return;
      }
      const { ids } = parsed.data;

      // Collect encrypted file paths before cascade delete
      const docs = await db
        .select({ storagePath: riderDocuments.storagePath })
        .from(riderDocuments)
        .where(inArray(riderDocuments.riderId, ids));

      const deleted = await db
        .delete(riders)
        .where(inArray(riders.id, ids))
        .returning({ id: riders.id });

      for (const doc of docs) {
        try {
          deleteStoredFile(doc.storagePath);
        } catch (err) {
          console.error('Failed to remove encrypted file:', err);
        }
      }

      await logActivity({
        manager: req.manager!,
        action: 'rider.bulk_delete',
        entityType: 'rider',
        entityId: `${deleted.length} riders`,
        summary: `Bulk deleted ${deleted.length} rider(s) and ${docs.length} encrypted document(s).`,
        metadata: { count: deleted.length, documentsRemoved: docs.length },
      });

      res.json({ deletedCount: deleted.length });
    } catch (error) {
      console.error('Bulk delete riders error:', error);
      res.status(500).json({ error: 'Unable to bulk delete riders.' });
    }
  });

  api.get('/riders/:id', async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid rider ID.' });
        return;
      }

      const [rider] = await db
        .select({
          id: riders.id,
          riderCode: riders.riderCode,
          fullName: riders.fullName,
          mobile: riders.mobile,
          alternateMobile: riders.alternateMobile,
          clientId: riders.clientId,
          clientName: clients.name,
          motherName: riders.motherName,
          motherContact: riders.motherContact,
          presentAddress: riders.presentAddress,
          permanentAddress: riders.permanentAddress,
          sameAddress: riders.sameAddress,
          city: riders.city,
          state: riders.state,
          pincode: riders.pincode,
          vehicleNumber: riders.vehicleNumber,
          joiningDate: riders.joiningDate,
          riderStatus: riders.riderStatus,
          kycStatus: riders.kycStatus,
          kycNotes: riders.kycNotes,
          trackingConsent: riders.trackingConsent,
          trackingConsentAt: riders.trackingConsentAt,
          trackingConsentNote: riders.trackingConsentNote,
          lastLat: riders.lastLat,
          lastLng: riders.lastLng,
          locationLabel: riders.locationLabel,
          locationSource: riders.locationSource,
          locationUpdatedAt: riders.locationUpdatedAt,
          createdAt: riders.createdAt,
          updatedAt: riders.updatedAt,
        })
        .from(riders)
        .innerJoin(clients, eq(riders.clientId, clients.id))
        .where(eq(riders.id, id))
        .limit(1);

      if (!rider) {
        res.status(404).json({ error: 'Rider not found.' });
        return;
      }

      const [docs, attendance] = await Promise.all([
        db
          .select({
            id: riderDocuments.id,
            riderId: riderDocuments.riderId,
            docType: riderDocuments.docType,
            docNumberMasked: riderDocuments.docNumberMasked,
            originalFilename: riderDocuments.originalFilename,
            mimeType: riderDocuments.mimeType,
            sizeBytes: riderDocuments.sizeBytes,
            sha256Hash: riderDocuments.sha256Hash,
            verificationStatus: riderDocuments.verificationStatus,
            verifiedAt: riderDocuments.verifiedAt,
            rejectionReason: riderDocuments.rejectionReason,
            aiSummary: riderDocuments.aiSummary,
            aiExtractedJson: riderDocuments.aiExtractedJson,
            storagePath: riderDocuments.storagePath,
            hasDbData: sql<boolean>`(${riderDocuments.encryptedData} is not null and ${riderDocuments.encryptedData} <> '')`,
            createdAt: riderDocuments.createdAt,
          })
          .from(riderDocuments)
          .where(eq(riderDocuments.riderId, id))
          .orderBy(desc(riderDocuments.createdAt)),
        db
          .select()
          .from(attendanceRecords)
          .where(eq(attendanceRecords.riderId, id))
          .orderBy(desc(attendanceRecords.attendanceDate))
          .limit(30),
      ]);

      const docsWithAvailability = docs.map(({ storagePath, hasDbData, ...rest }) => ({
        ...rest,
        fileAvailable: Boolean(hasDbData) || localEncryptedFileExists(storagePath),
      }));

      res.json({ rider, documents: docsWithAvailability, attendance });
    } catch (error) {
      console.error('Get rider error:', error);
      res.status(500).json({ error: 'Unable to load rider details.' });
    }
  });

  api.post('/riders', requireRole('owner_admin', 'ops_manager'), async (req: AuthRequest, res) => {
    try {
      const parsed = riderCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid rider fields.' });
        return;
      }
      const d = parsed.data;
      const permanentAddress = d.sameAddress ? d.presentAddress : (d.permanentAddress || '').trim();
      if (permanentAddress.length < 5) {
        res.status(400).json({
          error: 'Enter hometown / permanent address or check "Same as present address".',
        });
        return;
      }

      const [client] = await db.select().from(clients).where(eq(clients.id, d.clientId)).limit(1);
      if (!client) {
        res.status(400).json({ error: 'Selected client does not exist.' });
        return;
      }

      const suffix = Math.floor(1000 + Math.random() * 9000);
      const stamp = Date.now().toString(36).slice(-4).toUpperCase();
      const riderCode = `RDR-${stamp}${suffix}`;

      const [created] = await db
        .insert(riders)
        .values({
          riderCode,
          fullName: d.fullName,
          mobile: d.mobile,
          alternateMobile: d.alternateMobile,
          clientId: d.clientId,
          motherName: d.motherName,
          motherContact: d.motherContact,
          presentAddress: d.presentAddress,
          permanentAddress,
          sameAddress: d.sameAddress,
          city: d.city,
          state: d.state,
          pincode: d.pincode,
          vehicleNumber: d.vehicleNumber.toUpperCase(),
          joiningDate: d.joiningDate || getTodayIso(),
          riderStatus: d.riderStatus ?? 'active',
          kycStatus: d.kycStatus,
          kycNotes: d.kycNotes,
          trackingConsent: d.trackingConsent,
          trackingConsentAt: d.trackingConsent ? new Date() : null,
          trackingConsentNote: d.trackingConsentNote,
          lastLat: d.trackingConsent ? (d.lastLat ?? null) : null,
          lastLng: d.trackingConsent ? (d.lastLng ?? null) : null,
          locationLabel: d.trackingConsent ? d.locationLabel : '',
          locationSource: d.trackingConsent && d.lastLat != null ? (d.locationSource || 'manual') : '',
          locationUpdatedAt: d.trackingConsent && d.lastLat != null ? new Date() : null,
          createdById: req.manager!.id,
          updatedById: req.manager!.id,
        })
        .returning();

      await logActivity({
        manager: req.manager!,
        action: 'rider.create',
        entityType: 'rider',
        entityId: created.id,
        summary: `Registered rider ${created.fullName} (${created.riderCode}) for ${client.name}.`,
      });

      res.status(201).json({ rider: { ...created, clientName: client.name } });
    } catch (error) {
      console.error('Create rider error:', error);
      res.status(500).json({ error: 'Unable to register rider.' });
    }
  });

  api.patch('/riders/:id', requireRole('owner_admin', 'ops_manager'), async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid rider ID.' });
        return;
      }
      const parsed = riderUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid rider update.' });
        return;
      }
      const [existing] = await db.select().from(riders).where(eq(riders.id, id)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Rider not found.' });
        return;
      }
      const d = parsed.data;
      const presentAddress = d.presentAddress ?? existing.presentAddress;
      const sameAddress = d.sameAddress ?? existing.sameAddress;
      const permanentAddress = sameAddress
        ? presentAddress
        : (d.permanentAddress ?? existing.permanentAddress);
      const trackingConsent = d.trackingConsent ?? existing.trackingConsent;

      const [updated] = await db
        .update(riders)
        .set({
          fullName: d.fullName ?? existing.fullName,
          mobile: d.mobile ?? existing.mobile,
          alternateMobile: d.alternateMobile ?? existing.alternateMobile,
          clientId: d.clientId ?? existing.clientId,
          motherName: d.motherName ?? existing.motherName,
          motherContact: d.motherContact ?? existing.motherContact,
          presentAddress,
          permanentAddress,
          sameAddress,
          city: d.city ?? existing.city,
          state: d.state ?? existing.state,
          pincode: d.pincode ?? existing.pincode,
          vehicleNumber: d.vehicleNumber !== undefined ? d.vehicleNumber.toUpperCase() : existing.vehicleNumber,
          joiningDate: d.joiningDate !== undefined ? d.joiningDate : existing.joiningDate,
          riderStatus: d.riderStatus ?? existing.riderStatus,
          kycStatus: d.kycStatus ?? existing.kycStatus,
          kycNotes: d.kycNotes ?? existing.kycNotes,
          trackingConsent,
          trackingConsentAt:
            trackingConsent !== existing.trackingConsent
              ? trackingConsent
                ? new Date()
                : null
              : existing.trackingConsentAt,
          trackingConsentNote: d.trackingConsentNote ?? existing.trackingConsentNote,
          updatedById: req.manager!.id,
          updatedAt: new Date(),
        })
        .where(eq(riders.id, id))
        .returning();

      await logActivity({
        manager: req.manager!,
        action: 'rider.update',
        entityType: 'rider',
        entityId: id,
        summary: `Updated rider ${updated.fullName} (${updated.riderCode}).`,
      });

      res.json({ rider: updated });
    } catch (error) {
      console.error('Update rider error:', error);
      res.status(500).json({ error: 'Unable to update rider.' });
    }
  });

  api.patch(
    '/riders/:id/kyc',
    requireRole('owner_admin', 'ops_manager', 'kyc_reviewer'),
    async (req: AuthRequest, res) => {
      try {
        const id = parseIntId(req.params.id);
        if (!id) {
          res.status(400).json({ error: 'Invalid rider ID.' });
          return;
        }
        const parsed = kycUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid KYC status.' });
          return;
        }
        const [updated] = await db
          .update(riders)
          .set({
            kycStatus: parsed.data.kycStatus,
            kycNotes: parsed.data.kycNotes,
            updatedById: req.manager!.id,
            updatedAt: new Date(),
          })
          .where(eq(riders.id, id))
          .returning();

        if (!updated) {
          res.status(404).json({ error: 'Rider not found.' });
          return;
        }

        await logActivity({
          manager: req.manager!,
          action: 'rider.kyc_update',
          entityType: 'rider',
          entityId: id,
          summary: `Set KYC status for ${updated.fullName} to ${updated.kycStatus}.`,
        });

        res.json({ rider: updated });
      } catch (error) {
        console.error('Update KYC error:', error);
        res.status(500).json({ error: 'Unable to update KYC status.' });
      }
    },
  );

  api.patch(
    '/riders/:id/consent',
    requireRole('owner_admin', 'ops_manager'),
    async (req: AuthRequest, res) => {
      try {
        const id = parseIntId(req.params.id);
        if (!id) {
          res.status(400).json({ error: 'Invalid rider ID.' });
          return;
        }
        const parsed = consentUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid consent value.' });
          return;
        }
        const granted = parsed.data.trackingConsent;
        const [updated] = await db
          .update(riders)
          .set({
            trackingConsent: granted,
            trackingConsentAt: granted ? new Date() : null,
            trackingConsentNote: parsed.data.trackingConsentNote,
            updatedById: req.manager!.id,
            updatedAt: new Date(),
          })
          .where(eq(riders.id, id))
          .returning();

        if (!updated) {
          res.status(404).json({ error: 'Rider not found.' });
          return;
        }

        await logActivity({
          manager: req.manager!,
          action: granted ? 'consent.grant' : 'consent.revoke',
          entityType: 'rider',
          entityId: id,
          summary: `${granted ? 'Recorded' : 'Revoked'} live tracking consent for ${updated.fullName}.`,
        });

        res.json({ rider: updated });
      } catch (error) {
        console.error('Consent update error:', error);
        res.status(500).json({ error: 'Unable to update tracking consent.' });
      }
    },
  );

  api.patch(
    '/riders/:id/location',
    requireRole('owner_admin', 'ops_manager'),
    async (req: AuthRequest, res) => {
      try {
        const id = parseIntId(req.params.id);
        if (!id) {
          res.status(400).json({ error: 'Invalid rider ID.' });
          return;
        }
        const parsed = locationUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: 'Coordinates must be within India bounds (lat 6–38, lng 68–98).',
          });
          return;
        }

        const [existing] = await db.select().from(riders).where(eq(riders.id, id)).limit(1);
        if (!existing) {
          res.status(404).json({ error: 'Rider not found.' });
          return;
        }
        if (!existing.trackingConsent) {
          res.status(403).json({
            error: 'Cannot record live location without active rider tracking consent.',
          });
          return;
        }

        const now = new Date();
        const [updated] = await db
          .update(riders)
          .set({
            lastLat: parsed.data.lat,
            lastLng: parsed.data.lng,
            locationLabel: parsed.data.locationLabel,
            locationSource: parsed.data.locationSource,
            locationUpdatedAt: now,
            updatedById: req.manager!.id,
            updatedAt: now,
          })
          .where(eq(riders.id, id))
          .returning();

        await db.insert(riderLocationHistory).values({
          riderId: id,
          sessionId: existing.activeSessionId ?? null,
          lat: parsed.data.lat,
          lng: parsed.data.lng,
          source: parsed.data.locationSource,
          label: parsed.data.locationLabel || '',
          recordedAt: now,
        });

        broadcastTrackingEvent({
          type: 'ping',
          riderId: id,
          payload: {
            lat: parsed.data.lat,
            lng: parsed.data.lng,
            locationLabel: parsed.data.locationLabel,
            locationSource: parsed.data.locationSource,
            locationUpdatedAt: now.toISOString(),
            gpsStatus: existing.gpsStatus,
            dutyStatus: existing.dutyStatus,
          },
          ts: now.toISOString(),
        });

        await logActivity({
          manager: req.manager!,
          action: 'location.update',
          entityType: 'rider',
          entityId: id,
          summary: `Updated live location for ${updated.fullName} (${parsed.data.locationSource}).`,
          metadata: {
            lat: Number(parsed.data.lat.toFixed(5)),
            lng: Number(parsed.data.lng.toFixed(5)),
            source: parsed.data.locationSource,
          },
        });

        res.json({ rider: updated });
      } catch (error) {
        console.error('Update location error:', error);
        res.status(500).json({ error: 'Unable to update rider location.' });
      }
    },
  );

  api.delete('/riders/:id', requireRole('owner_admin', 'ops_manager'), async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid rider ID.' });
        return;
      }

      const docs = await db
        .select({ storagePath: riderDocuments.storagePath })
        .from(riderDocuments)
        .where(eq(riderDocuments.riderId, id));

      const [deleted] = await db.delete(riders).where(eq(riders.id, id)).returning();
      if (!deleted) {
        res.status(404).json({ error: 'Rider not found.' });
        return;
      }

      for (const doc of docs) {
        try {
          deleteStoredFile(doc.storagePath);
        } catch (err) {
          console.error('Failed to remove encrypted file:', err);
        }
      }

      await logActivity({
        manager: req.manager!,
        action: 'rider.delete',
        entityType: 'rider',
        entityId: id,
        summary: `Deleted rider ${deleted.fullName} (${deleted.riderCode}) and ${docs.length} document(s).`,
      });

      res.json({ deleted: true });
    } catch (error) {
      console.error('Delete rider error:', error);
      res.status(500).json({ error: 'Unable to delete rider.' });
    }
  });

  // ==================== KYC DOCUMENTS ====================
  api.get('/documents', async (req: AuthRequest, res) => {
    try {
      const docType = String(req.query['docType'] || '').trim();
      const status = String(req.query['status'] || '').trim();
      const riderId = req.query['riderId'] ? parseIntId(String(req.query['riderId'])) : null;

      const conditions = [];
      if (DOC_TYPES.has(docType as DocType)) {
        conditions.push(eq(riderDocuments.docType, docType as DocType));
      }
      if (['pending', 'in_review', 'verified', 'rejected'].includes(status)) {
        conditions.push(
          eq(riderDocuments.verificationStatus, status as typeof riderDocuments.verificationStatus._.data),
        );
      }
      if (riderId) conditions.push(eq(riderDocuments.riderId, riderId));

      const rows = await db
        .select({
          id: riderDocuments.id,
          riderId: riderDocuments.riderId,
          riderName: riders.fullName,
          riderCode: riders.riderCode,
          clientName: clients.name,
          docType: riderDocuments.docType,
          docNumberMasked: riderDocuments.docNumberMasked,
          originalFilename: riderDocuments.originalFilename,
          mimeType: riderDocuments.mimeType,
          sizeBytes: riderDocuments.sizeBytes,
          sha256Hash: riderDocuments.sha256Hash,
          verificationStatus: riderDocuments.verificationStatus,
          verifiedAt: riderDocuments.verifiedAt,
          rejectionReason: riderDocuments.rejectionReason,
          aiSummary: riderDocuments.aiSummary,
          aiExtractedJson: riderDocuments.aiExtractedJson,
          storagePath: riderDocuments.storagePath,
          hasDbData: sql<boolean>`(${riderDocuments.encryptedData} is not null and ${riderDocuments.encryptedData} <> '')`,
          createdAt: riderDocuments.createdAt,
        })
        .from(riderDocuments)
        .innerJoin(riders, eq(riderDocuments.riderId, riders.id))
        .innerJoin(clients, eq(riders.clientId, clients.id))
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(riderDocuments.createdAt))
        .limit(200);

      const docsWithAvailability = rows.map(({ storagePath, hasDbData, ...rest }) => ({
        ...rest,
        fileAvailable: Boolean(hasDbData) || localEncryptedFileExists(storagePath),
      }));

      res.json({ documents: docsWithAvailability });
    } catch (error) {
      console.error('List documents error:', error);
      res.status(500).json({ error: 'Unable to load KYC documents.' });
    }
  });

  api.post(
    '/riders/:id/documents',
    requireRole('owner_admin', 'ops_manager', 'kyc_reviewer'),
    upload.single('file'),
    async (req: AuthRequest, res) => {
      try {
        const riderId = parseIntId(req.params.id);
        if (!riderId) {
          res.status(400).json({ error: 'Invalid rider ID.' });
          return;
        }
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: 'Please select a file to upload.' });
          return;
        }
        const mimeType = inferMimeType(file);
        if (!SUPPORTED_DOC_MIME_TYPES.has(mimeType)) {
          res.status(400).json({
            error: 'Unsupported file type. Upload PDF, DOCX, XLSX, PPTX, JPG, PNG, WEBP, CSV, or TXT.',
          });
          return;
        }
        const rawDocType = String(req.body?.docType || 'other').trim() as DocType;
        if (!DOC_TYPES.has(rawDocType)) {
          res.status(400).json({ error: 'Invalid document type.' });
          return;
        }
        if (rawDocType === 'photo' && !['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
          res.status(400).json({ error: 'Rider photo must be a JPG, PNG, or WEBP image.' });
          return;
        }
        const [rider] = await db.select().from(riders).where(eq(riders.id, riderId)).limit(1);
        if (!rider) {
          res.status(404).json({ error: 'Rider not found.' });
          return;
        }

        const rawDocNumber = String(req.body?.docNumber || '').trim();
        const stored = await encryptAndStoreFile(file.buffer);
        const docNumberEnc = await encryptShortText(rawDocNumber);
        const autoAnalyze = String(req.body?.analyze || 'false') === 'true';

        let aiSummary = '';
        let aiExtractedJson: unknown = null;
        if (autoAnalyze) {
          try {
            const analysis = await analyzeDocumentStructured({
              buffer: file.buffer,
              mimeType,
              filename: file.originalname,
              docTypeHint: rawDocType,
            });
            aiSummary = analysis.summary;
            aiExtractedJson = analysis;
          } catch (aiErr) {
            console.error('Auto document analysis failed:', aiErr);
          }
        }

        const [doc] = await db
          .insert(riderDocuments)
          .values({
            riderId,
            docType: rawDocType,
            docNumberMasked: maskDocNumber(rawDocNumber),
            docNumberEnc,
            originalFilename: path.basename(file.originalname),
            mimeType,
            sizeBytes: file.size,
            storagePath: stored.storagePath,
            encryptedData: stored.encryptedData,
            encryptionIv: stored.ivHex,
            encryptionTag: stored.tagHex,
            sha256Hash: stored.sha256Hex,
            verificationStatus: 'pending',
            aiSummary,
            aiExtractedJson,
            uploadedById: req.manager!.id,
          })
          .returning({
            id: riderDocuments.id,
            riderId: riderDocuments.riderId,
            docType: riderDocuments.docType,
            docNumberMasked: riderDocuments.docNumberMasked,
            originalFilename: riderDocuments.originalFilename,
            mimeType: riderDocuments.mimeType,
            sizeBytes: riderDocuments.sizeBytes,
            sha256Hash: riderDocuments.sha256Hash,
            verificationStatus: riderDocuments.verificationStatus,
            aiSummary: riderDocuments.aiSummary,
            aiExtractedJson: riderDocuments.aiExtractedJson,
            createdAt: riderDocuments.createdAt,
          });

        await logActivity({
          manager: req.manager!,
          action: 'document.upload',
          entityType: 'document',
          entityId: doc.id,
          summary: `Uploaded encrypted ${rawDocType.replace('_', ' ')} for ${rider.fullName}.`,
        });

        res.status(201).json({ document: doc });
      } catch (error) {
        console.error('Upload document error:', error);
        res.status(500).json({ error: 'Unable to upload and encrypt document.' });
      }
    },
  );

  api.get('/documents/:id/download', async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid document ID.' });
        return;
      }
      const [doc] = await db
        .select()
        .from(riderDocuments)
        .where(eq(riderDocuments.id, id))
        .limit(1);
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const decrypted = await decryptStoredFile(
        doc.storagePath,
        doc.encryptionIv,
        doc.encryptionTag,
        doc.encryptedData,
      );
      await logActivity({
        manager: req.manager!,
        action: 'document.download',
        entityType: 'document',
        entityId: id,
        summary: `Decrypted & accessed ${doc.docType} file (${doc.originalFilename}).`,
      });

      const safeFilename = doc.originalFilename.replace(/["\r\n]/g, '_');
      res.setHeader('Content-Type', doc.mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(decrypted);
    } catch (error) {
      if (error instanceof StoredFileMissingError) {
        console.warn(`Document file missing for id=${req.params.id}`);
        res.status(404).json({ error: error.message, code: 'FILE_MISSING' });
        return;
      }
      if (error instanceof EncryptionKeyUnavailableError) {
        console.warn(`Encryption key temporarily unavailable for id=${req.params.id}`);
        res.status(503).json({ error: error.message, code: 'KEY_UNAVAILABLE' });
        return;
      }
      if (error instanceof StoredFileDecryptError) {
        console.warn(`Document decrypt mismatch for id=${req.params.id}`);
        res.status(422).json({ error: error.message, code: 'FILE_DECRYPT_FAILED' });
        return;
      }
      console.error('Download document error:', error);
      res.status(500).json({ error: 'Unable to decrypt and retrieve document.' });
    }
  });

  api.patch(
    '/documents/:id/verify',
    requireRole('owner_admin', 'ops_manager', 'kyc_reviewer'),
    async (req: AuthRequest, res) => {
      try {
        const id = parseIntId(req.params.id);
        if (!id) {
          res.status(400).json({ error: 'Invalid document ID.' });
          return;
        }
        const parsed = docVerifySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid verification status.' });
          return;
        }

        const [updated] = await db
          .update(riderDocuments)
          .set({
            verificationStatus: parsed.data.verificationStatus,
            rejectionReason: parsed.data.rejectionReason,
            verifiedById: req.manager!.id,
            verifiedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(riderDocuments.id, id))
          .returning({
            id: riderDocuments.id,
            riderId: riderDocuments.riderId,
            docType: riderDocuments.docType,
            verificationStatus: riderDocuments.verificationStatus,
            rejectionReason: riderDocuments.rejectionReason,
            verifiedAt: riderDocuments.verifiedAt,
          });

        if (!updated) {
          res.status(404).json({ error: 'Document not found.' });
          return;
        }

        await logActivity({
          manager: req.manager!,
          action: `document.${updated.verificationStatus}`,
          entityType: 'document',
          entityId: id,
          summary: `Marked ${updated.docType.replace('_', ' ')} #${id} as ${updated.verificationStatus}.`,
        });

        res.json({ document: updated });
      } catch (error) {
        console.error('Verify document error:', error);
        res.status(500).json({ error: 'Unable to update document verification status.' });
      }
    },
  );

  api.post('/documents/:id/analyze', async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid document ID.' });
        return;
      }
      const [doc] = await db
        .select()
        .from(riderDocuments)
        .where(eq(riderDocuments.id, id))
        .limit(1);
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const decrypted = await decryptStoredFile(
        doc.storagePath,
        doc.encryptionIv,
        doc.encryptionTag,
        doc.encryptedData,
      );
      const question = String(req.body?.question || '').trim();

      if (question) {
        const answer = await askQuestionAboutDocument({
          buffer: decrypted,
          mimeType: doc.mimeType,
          filename: doc.originalFilename,
          question,
        });
        await logActivity({
          manager: req.manager!,
          action: 'document.qa',
          entityType: 'document',
          entityId: id,
          summary: `Asked document question on ${doc.originalFilename}.`,
        });
        res.json({ answer });
        return;
      }

      const analysis = await analyzeDocumentStructured({
        buffer: decrypted,
        mimeType: doc.mimeType,
        filename: doc.originalFilename,
        docTypeHint: doc.docType,
      });

      await db
        .update(riderDocuments)
        .set({
          aiSummary: analysis.summary,
          aiExtractedJson: analysis,
          updatedAt: new Date(),
        })
        .where(eq(riderDocuments.id, id));

      await logActivity({
        manager: req.manager!,
        action: 'document.analyze',
        entityType: 'document',
        entityId: id,
        summary: `Analyzed ${doc.originalFilename} and extracted structured KYC data.`,
      });

      res.json({ analysis });
    } catch (error) {
      if (error instanceof StoredFileMissingError) {
        console.warn(`Document file missing for analyze id=${req.params.id}`);
        res.status(404).json({ error: error.message, code: 'FILE_MISSING' });
        return;
      }
      console.error('Analyze document error:', error);
      const message = error instanceof Error ? error.message : 'Unable to analyze document.';
      res.status(500).json({ error: message });
    }
  });

  api.delete(
    '/documents/:id',
    requireRole('owner_admin', 'ops_manager'),
    async (req: AuthRequest, res) => {
      try {
        const id = parseIntId(req.params.id);
        if (!id) {
          res.status(400).json({ error: 'Invalid document ID.' });
          return;
        }
        const [deleted] = await db
          .delete(riderDocuments)
          .where(eq(riderDocuments.id, id))
          .returning();
        if (!deleted) {
          res.status(404).json({ error: 'Document not found.' });
          return;
        }
        try {
          deleteStoredFile(deleted.storagePath);
        } catch (err) {
          console.error('Failed to remove encrypted document file:', err);
        }

        await logActivity({
          manager: req.manager!,
          action: 'document.delete',
          entityType: 'document',
          entityId: id,
          summary: `Deleted ${deleted.docType} document (${deleted.originalFilename}).`,
        });

        res.json({ deleted: true });
      } catch (error) {
        console.error('Delete document error:', error);
        res.status(500).json({ error: 'Unable to delete document.' });
      }
    },
  );

  // ==================== STANDALONE FILE ANALYZER (PDF, DOCX, XLSX, PPTX) ====================
  api.get('/files', async (_req: AuthRequest, res) => {
    try {
      const list = await db
        .select({
          id: standaloneFiles.id,
          title: standaloneFiles.title,
          originalFilename: standaloneFiles.originalFilename,
          mimeType: standaloneFiles.mimeType,
          sizeBytes: standaloneFiles.sizeBytes,
          sha256Hash: standaloneFiles.sha256Hash,
          aiSummary: standaloneFiles.aiSummary,
          aiExtractedJson: standaloneFiles.aiExtractedJson,
          createdAt: standaloneFiles.createdAt,
        })
        .from(standaloneFiles)
        .orderBy(desc(standaloneFiles.createdAt))
        .limit(100);

      res.json({ files: list });
    } catch (error) {
      console.error('List files error:', error);
      res.status(500).json({ error: 'Unable to load analyzed files.' });
    }
  });

  api.post('/files', upload.single('file'), async (req: AuthRequest, res) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Please choose a PDF, DOCX, XLSX, PPTX, or image file.' });
        return;
      }
      const mimeType = inferMimeType(file);
      if (!SUPPORTED_DOC_MIME_TYPES.has(mimeType)) {
        res.status(400).json({
          error: 'Unsupported format. Allowed: PDF (.pdf), Word (.docx), Excel (.xlsx), PowerPoint (.pptx), JPG, PNG, WEBP, CSV, TXT.',
        });
        return;
      }
      const title = String(req.body?.title || file.originalname).trim().slice(0, 140);
      const stored = await encryptAndStoreFile(file.buffer);

      let aiSummary = '';
      let aiExtractedJson: unknown = null;
      let analysisError = '';
      try {
        const analysis = await analyzeDocumentStructured({
          buffer: file.buffer,
          mimeType,
          filename: file.originalname,
        });
        aiSummary = analysis.summary;
        aiExtractedJson = analysis;
      } catch (err) {
        console.error('File analysis error on upload:', err);
        analysisError = err instanceof Error ? err.message : 'Initial analysis failed.';
      }

      const [created] = await db
        .insert(standaloneFiles)
        .values({
          title,
          originalFilename: path.basename(file.originalname),
          mimeType,
          sizeBytes: file.size,
          storagePath: stored.storagePath,
          encryptedData: stored.encryptedData,
          encryptionIv: stored.ivHex,
          encryptionTag: stored.tagHex,
          sha256Hash: stored.sha256Hex,
          aiSummary,
          aiExtractedJson,
          uploadedById: req.manager!.id,
        })
        .returning({
          id: standaloneFiles.id,
          title: standaloneFiles.title,
          originalFilename: standaloneFiles.originalFilename,
          mimeType: standaloneFiles.mimeType,
          sizeBytes: standaloneFiles.sizeBytes,
          sha256Hash: standaloneFiles.sha256Hash,
          aiSummary: standaloneFiles.aiSummary,
          aiExtractedJson: standaloneFiles.aiExtractedJson,
          createdAt: standaloneFiles.createdAt,
        });

      await logActivity({
        manager: req.manager!,
        action: 'file.upload',
        entityType: 'file',
        entityId: created.id,
        summary: `Uploaded & encrypted file "${created.originalFilename}" for analysis.`,
      });

      res.status(201).json({ file: created, analysisError });
    } catch (error) {
      console.error('Upload standalone file error:', error);
      res.status(500).json({ error: 'Unable to upload file.' });
    }
  });

  api.post('/files/:id/analyze', async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid file ID.' });
        return;
      }
      const [fileRow] = await db
        .select()
        .from(standaloneFiles)
        .where(eq(standaloneFiles.id, id))
        .limit(1);
      if (!fileRow) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }

      const buffer = await decryptStoredFile(
        fileRow.storagePath,
        fileRow.encryptionIv,
        fileRow.encryptionTag,
        fileRow.encryptedData,
      );
      const question = String(req.body?.question || '').trim();

      if (question) {
        const answer = await askQuestionAboutDocument({
          buffer,
          mimeType: fileRow.mimeType,
          filename: fileRow.originalFilename,
          question,
        });
        res.json({ answer });
        return;
      }

      const analysis = await analyzeDocumentStructured({
        buffer,
        mimeType: fileRow.mimeType,
        filename: fileRow.originalFilename,
      });

      await db
        .update(standaloneFiles)
        .set({ aiSummary: analysis.summary, aiExtractedJson: analysis })
        .where(eq(standaloneFiles.id, id));

      res.json({ analysis });
    } catch (error) {
      if (error instanceof StoredFileMissingError) {
        res.status(404).json({ error: error.message, code: 'FILE_MISSING' });
        return;
      }
      console.error('Analyze standalone file error:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Unable to analyze file.',
      });
    }
  });

  api.get('/files/:id/download', async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid file ID.' });
        return;
      }
      const [fileRow] = await db
        .select()
        .from(standaloneFiles)
        .where(eq(standaloneFiles.id, id))
        .limit(1);
      if (!fileRow) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }
      const buffer = await decryptStoredFile(
        fileRow.storagePath,
        fileRow.encryptionIv,
        fileRow.encryptionTag,
        fileRow.encryptedData,
      );
      const safeName = fileRow.originalFilename.replace(/["\r\n]/g, '_');
      res.setHeader('Content-Type', fileRow.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (error) {
      if (error instanceof StoredFileMissingError) {
        res.status(404).json({ error: error.message, code: 'FILE_MISSING' });
        return;
      }
      console.error('Download standalone file error:', error);
      res.status(500).json({ error: 'Unable to download file.' });
    }
  });

  api.delete('/files/:id', async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid file ID.' });
        return;
      }
      const [deleted] = await db
        .delete(standaloneFiles)
        .where(eq(standaloneFiles.id, id))
        .returning();
      if (!deleted) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }
      try {
        deleteStoredFile(deleted.storagePath);
      } catch (err) {
        console.error('Failed to remove encrypted standalone file:', err);
      }
      await logActivity({
        manager: req.manager!,
        action: 'file.delete',
        entityType: 'file',
        entityId: id,
        summary: `Deleted analyzed file "${deleted.originalFilename}".`,
      });
      res.json({ deleted: true });
    } catch (error) {
      console.error('Delete standalone file error:', error);
      res.status(500).json({ error: 'Unable to delete file.' });
    }
  });

  // ==================== ATTENDANCE ====================
  api.get('/attendance', async (req: AuthRequest, res) => {
    try {
      const dateStr = String(req.query['date'] || getTodayIso());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        res.status(400).json({ error: 'Date must be YYYY-MM-DD.' });
        return;
      }
      const clientId = req.query['clientId'] ? parseIntId(String(req.query['clientId'])) : null;

      const riderRows = await db
        .select({
          id: riders.id,
          riderCode: riders.riderCode,
          fullName: riders.fullName,
          mobile: riders.mobile,
          city: riders.city,
          clientId: riders.clientId,
          clientName: clients.name,
          kycStatus: riders.kycStatus,
          attendanceId: attendanceRecords.id,
          status: attendanceRecords.status,
          checkInTime: attendanceRecords.checkInTime,
          checkOutTime: attendanceRecords.checkOutTime,
          hubName: attendanceRecords.hubName,
          notes: attendanceRecords.notes,
        })
        .from(riders)
        .innerJoin(clients, eq(riders.clientId, clients.id))
        .leftJoin(
          attendanceRecords,
          and(
            eq(attendanceRecords.riderId, riders.id),
            eq(attendanceRecords.attendanceDate, dateStr),
          ),
        )
        .where(clientId ? eq(riders.clientId, clientId) : undefined)
        .orderBy(riders.fullName)
        .limit(200);

      res.json({ date: dateStr, records: riderRows });
    } catch (error) {
      console.error('Fetch attendance error:', error);
      res.status(500).json({ error: 'Unable to load attendance records.' });
    }
  });

  api.post(
    '/attendance',
    requireRole('owner_admin', 'ops_manager'),
    async (req: AuthRequest, res) => {
      try {
        const parsed = attendanceUpsertSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid attendance entry.' });
          return;
        }
        const d = parsed.data;
        const [rider] = await db.select().from(riders).where(eq(riders.id, d.riderId)).limit(1);
        if (!rider) {
          res.status(404).json({ error: 'Rider not found.' });
          return;
        }

        const [record] = await db
          .insert(attendanceRecords)
          .values({
            riderId: d.riderId,
            clientId: rider.clientId,
            attendanceDate: d.attendanceDate,
            status: d.status,
            checkInTime: d.checkInTime,
            checkOutTime: d.checkOutTime,
            hubName: d.hubName,
            notes: d.notes,
            markedById: req.manager!.id,
          })
          .onConflictDoUpdate({
            target: [attendanceRecords.riderId, attendanceRecords.attendanceDate],
            set: {
              status: d.status,
              checkInTime: d.checkInTime,
              checkOutTime: d.checkOutTime,
              hubName: d.hubName,
              notes: d.notes,
              markedById: req.manager!.id,
              updatedAt: new Date(),
            },
          })
          .returning();

        await logActivity({
          manager: req.manager!,
          action: 'attendance.mark',
          entityType: 'attendance',
          entityId: record.id,
          summary: `Marked ${rider.fullName} as ${d.status} for ${d.attendanceDate}.`,
        });

        res.json({ record });
      } catch (error) {
        console.error('Upsert attendance error:', error);
        res.status(500).json({ error: 'Unable to save attendance.' });
      }
    },
  );

  api.post(
    '/attendance/bulk',
    requireRole('owner_admin', 'ops_manager'),
    async (req: AuthRequest, res) => {
      try {
        const parsed = attendanceBulkSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bulk attendance payload.' });
          return;
        }
        const d = parsed.data;
        const targetRiders = await db
          .select({ id: riders.id, clientId: riders.clientId })
          .from(riders)
          .where(inArray(riders.id, d.riderIds));

        for (const r of targetRiders) {
          await db
            .insert(attendanceRecords)
            .values({
              riderId: r.id,
              clientId: r.clientId,
              attendanceDate: d.attendanceDate,
              status: d.status,
              checkInTime: d.checkInTime,
              hubName: d.hubName,
              markedById: req.manager!.id,
            })
            .onConflictDoUpdate({
              target: [attendanceRecords.riderId, attendanceRecords.attendanceDate],
              set: {
                status: d.status,
                checkInTime: d.checkInTime,
                hubName: d.hubName,
                markedById: req.manager!.id,
                updatedAt: new Date(),
              },
            });
        }

        await logActivity({
          manager: req.manager!,
          action: 'attendance.bulk_mark',
          entityType: 'attendance',
          entityId: d.attendanceDate,
          summary: `Bulk marked ${targetRiders.length} rider(s) as ${d.status} on ${d.attendanceDate}.`,
        });

        res.json({ updatedCount: targetRiders.length });
      } catch (error) {
        console.error('Bulk attendance error:', error);
        res.status(500).json({ error: 'Unable to save bulk attendance.' });
      }
    },
  );

  // ==================== LIVE TRACKING & MAPS GROUNDING ====================
  api.get('/tracking/riders', async (_req: AuthRequest, res) => {
    try {
      const today = getTodayIso();
      const [consentedRows, todaySessions, summaryRows, unreadRows] = await Promise.all([
        db
          .select({
            id: riders.id,
            riderCode: riders.riderCode,
            fullName: riders.fullName,
            mobile: riders.mobile,
            clientId: riders.clientId,
            clientName: clients.name,
            city: riders.city,
            state: riders.state,
            kycStatus: riders.kycStatus,
            riderStatus: riders.riderStatus,
            dutyStatus: riders.dutyStatus,
            gpsStatus: riders.gpsStatus,
            trackingConsent: riders.trackingConsent,
            trackingConsentAt: riders.trackingConsentAt,
            lastLat: riders.lastLat,
            lastLng: riders.lastLng,
            lastAccuracyM: riders.lastAccuracyM,
            lastSpeedMps: riders.lastSpeedMps,
            lastHeading: riders.lastHeading,
            locationLabel: riders.locationLabel,
            locationSource: riders.locationSource,
            locationUpdatedAt: riders.locationUpdatedAt,
          })
          .from(riders)
          .innerJoin(clients, eq(riders.clientId, clients.id))
          .where(eq(riders.trackingConsent, true))
          .orderBy(desc(riders.dutyStatus), desc(riders.locationUpdatedAt)),
        db
          .select({
            riderId: dutySessions.riderId,
            distanceKm: sql<number>`coalesce(sum(${dutySessions.distanceKm}), 0)::float`,
          })
          .from(dutySessions)
          .where(eq(dutySessions.dutyDate, today))
          .groupBy(dutySessions.riderId),
        db
          .select({
            totalRiders: sql<number>`count(*)::int`,
            consented: sql<number>`count(*) filter (where ${riders.trackingConsent} = true)::int`,
            withoutConsent: sql<number>`count(*) filter (where ${riders.trackingConsent} = false)::int`,
            consentedNoPin: sql<number>`count(*) filter (where ${riders.trackingConsent} = true and (${riders.lastLat} is null or ${riders.lastLng} is null))::int`,
            onDuty: sql<number>`count(*) filter (where ${riders.trackingConsent} = true and ${riders.dutyStatus} = 'on_duty')::int`,
            online: sql<number>`count(*) filter (where ${riders.trackingConsent} = true and ${riders.gpsStatus} = 'online')::int`,
            offline: sql<number>`count(*) filter (where ${riders.trackingConsent} = true and ${riders.gpsStatus} != 'online')::int`,
          })
          .from(riders),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(trackingAlerts)
          .where(eq(trackingAlerts.isAcknowledged, false)),
      ]);

      const distanceMap = new Map<number, number>();
      for (const s of todaySessions) {
        distanceMap.set(s.riderId, Number(s.distanceKm || 0));
      }

      const trackedRiders = consentedRows.map((r) => ({
        ...r,
        todayDistanceKm: Number((distanceMap.get(r.id) ?? 0).toFixed(2)),
      }));

      res.json({
        trackedRiders,
        summary: {
          ...summaryRows[0],
          unreadAlerts: unreadRows[0]?.count ?? 0,
        },
      });
    } catch (error) {
      console.error('Tracking riders error:', error);
      res.status(500).json({ error: 'Unable to load tracking coordinates.' });
    }
  });

  api.get('/tracking/stream', (req: AuthRequest, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ type: 'connected', ts: new Date().toISOString() })}\n\n`);

    const removeClient = addTrackingSseClient(res);
    const keepalive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepalive);
        removeClient();
      }
    }, 20_000);

    req.on('close', () => {
      clearInterval(keepalive);
      removeClient();
    });
  });

  api.get('/tracking/riders/:id/history', async (req: AuthRequest, res) => {
    try {
      const id = parseIntId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid rider ID.' });
        return;
      }
      const rawDate = String(req.query['date'] || getTodayIso()).trim();
      const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : getTodayIso();

      const [riderRow] = await db
        .select({
          id: riders.id,
          riderCode: riders.riderCode,
          fullName: riders.fullName,
          mobile: riders.mobile,
          clientName: clients.name,
        })
        .from(riders)
        .innerJoin(clients, eq(riders.clientId, clients.id))
        .where(eq(riders.id, id))
        .limit(1);

      if (!riderRow) {
        res.status(404).json({ error: 'Rider not found.' });
        return;
      }

      const dayStart = new Date(`${dateStr}T00:00:00.000Z`);
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

      const [sessions, points] = await Promise.all([
        db
          .select()
          .from(dutySessions)
          .where(and(eq(dutySessions.riderId, id), eq(dutySessions.dutyDate, dateStr)))
          .orderBy(asc(dutySessions.startedAt)),
        db
          .select({
            id: riderLocationHistory.id,
            sessionId: riderLocationHistory.sessionId,
            lat: riderLocationHistory.lat,
            lng: riderLocationHistory.lng,
            accuracyM: riderLocationHistory.accuracyM,
            speedMps: riderLocationHistory.speedMps,
            heading: riderLocationHistory.heading,
            source: riderLocationHistory.source,
            label: riderLocationHistory.label,
            recordedAt: riderLocationHistory.recordedAt,
          })
          .from(riderLocationHistory)
          .where(
            and(
              eq(riderLocationHistory.riderId, id),
              gte(riderLocationHistory.recordedAt, dayStart),
              lt(riderLocationHistory.recordedAt, dayEnd),
            ),
          )
          .orderBy(asc(riderLocationHistory.recordedAt))
          .limit(2000),
      ]);

      const totalDistanceKm = Number(
        sessions.reduce((acc, s) => acc + Number(s.distanceKm || 0), 0).toFixed(2),
      );

      res.json({
        date: dateStr,
        rider: riderRow,
        sessions,
        points,
        totalDistanceKm,
      });
    } catch (error) {
      console.error('Tracking history error:', error);
      res.status(500).json({ error: 'Unable to load rider location history.' });
    }
  });

  api.get('/tracking/alerts', async (req: AuthRequest, res) => {
    try {
      const unreadOnly = String(req.query['unreadOnly'] || 'false') === 'true';
      const rows = await db
        .select({
          id: trackingAlerts.id,
          riderId: trackingAlerts.riderId,
          riderName: riders.fullName,
          riderCode: riders.riderCode,
          clientName: clients.name,
          alertType: trackingAlerts.alertType,
          severity: trackingAlerts.severity,
          message: trackingAlerts.message,
          isAcknowledged: trackingAlerts.isAcknowledged,
          createdAt: trackingAlerts.createdAt,
        })
        .from(trackingAlerts)
        .innerJoin(riders, eq(trackingAlerts.riderId, riders.id))
        .leftJoin(clients, eq(trackingAlerts.clientId, clients.id))
        .where(unreadOnly ? eq(trackingAlerts.isAcknowledged, false) : undefined)
        .orderBy(desc(trackingAlerts.createdAt))
        .limit(100);

      res.json({ alerts: rows });
    } catch (error) {
      console.error('Tracking alerts error:', error);
      res.status(500).json({ error: 'Unable to load tracking alerts.' });
    }
  });

  api.patch(
    '/tracking/alerts/:id/ack',
    requireRole('owner_admin', 'ops_manager'),
    async (req: AuthRequest, res) => {
      try {
        const id = parseIntId(req.params.id);
        if (!id) {
          res.status(400).json({ error: 'Invalid alert ID.' });
          return;
        }
        const [updated] = await db
          .update(trackingAlerts)
          .set({
            isAcknowledged: true,
            acknowledgedById: req.manager!.id,
            acknowledgedAt: new Date(),
          })
          .where(eq(trackingAlerts.id, id))
          .returning();

        if (!updated) {
          res.status(404).json({ error: 'Alert not found.' });
          return;
        }

        await logActivity({
          manager: req.manager!,
          action: 'tracking.alert_ack',
          entityType: 'tracking',
          entityId: id,
          summary: `Acknowledged tracking alert (${updated.alertType}).`,
        });

        res.json({ alert: updated });
      } catch (error) {
        console.error('Ack alert error:', error);
        res.status(500).json({ error: 'Unable to acknowledge alert.' });
      }
    },
  );

  api.post(
    '/tracking/alerts/ack-all',
    requireRole('owner_admin', 'ops_manager'),
    async (req: AuthRequest, res) => {
      try {
        const updated = await db
          .update(trackingAlerts)
          .set({
            isAcknowledged: true,
            acknowledgedById: req.manager!.id,
            acknowledgedAt: new Date(),
          })
          .where(eq(trackingAlerts.isAcknowledged, false))
          .returning({ id: trackingAlerts.id });

        await logActivity({
          manager: req.manager!,
          action: 'tracking.alerts_ack_all',
          entityType: 'tracking',
          summary: `Acknowledged ${updated.length} unread tracking alerts.`,
        });

        res.json({ acknowledgedCount: updated.length });
      } catch (error) {
        console.error('Ack all alerts error:', error);
        res.status(500).json({ error: 'Unable to acknowledge alerts.' });
      }
    },
  );

  api.get('/tracking/settings', async (_req: AuthRequest, res) => {
    try {
      const retentionDays = await getLocationRetentionDays();
      res.json({ retentionDays });
    } catch (error) {
      console.error('Get tracking settings error:', error);
      res.status(500).json({ error: 'Unable to load tracking settings.' });
    }
  });

  api.patch(
    '/tracking/settings',
    requireRole('owner_admin', 'ops_manager'),
    async (req: AuthRequest, res) => {
      try {
        const parsed = trackingRetentionSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Retention period must be between 7 and 365 days.' });
          return;
        }
        const retentionDays = await setLocationRetentionDays(parsed.data.retentionDays);
        await logActivity({
          manager: req.manager!,
          action: 'tracking.settings_update',
          entityType: 'tracking',
          summary: `Set GPS location history retention to ${retentionDays} days.`,
        });
        res.json({ retentionDays });
      } catch (error) {
        console.error('Update tracking settings error:', error);
        res.status(500).json({ error: 'Unable to save retention settings.' });
      }
    },
  );

  api.post(
    '/tracking/settings/purge',
    requireRole('owner_admin', 'ops_manager'),
    async (req: AuthRequest, res) => {
      try {
        const retentionDays = await getLocationRetentionDays();
        const deletedCount = await purgeExpiredLocationHistory(retentionDays);
        await logActivity({
          manager: req.manager!,
          action: 'tracking.history_purge',
          entityType: 'tracking',
          summary: `Purged ${deletedCount} GPS pings older than ${retentionDays} days.`,
        });
        res.json({ deletedCount, retentionDays });
      } catch (error) {
        console.error('Purge tracking history error:', error);
        res.status(500).json({ error: 'Unable to purge expired location history.' });
      }
    },
  );

  api.post('/maps/grounding', async (req: AuthRequest, res) => {
    try {
      const parsed = mapsGroundingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please enter a valid logistics or location question.' });
        return;
      }

      const result = await queryMapsGrounding({
        query: parsed.data.query,
        latitude: parsed.data.latitude,
        longitude: parsed.data.longitude,
      });

      await logActivity({
        manager: req.manager!,
        action: 'maps.grounding',
        entityType: 'maps',
        summary: `Ran Google Maps query: "${parsed.data.query.slice(0, 80)}".`,
      });

      res.json(result);
    } catch (error) {
      console.error('Maps grounding error:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Unable to query Google Maps data.',
      });
    }
  });

  // ==================== ACTIVITY LOGS & BACKUP ====================
  api.get('/activity-logs', async (req: AuthRequest, res) => {
    try {
      const entityType = String(req.query['entityType'] || '').trim();
      const limit = Math.min(200, Math.max(10, Number(req.query['limit'] || 100)));

      const logs = await db
        .select()
        .from(activityLogs)
        .where(entityType ? eq(activityLogs.entityType, entityType) : undefined)
        .orderBy(desc(activityLogs.createdAt))
        .limit(limit);

      res.json({ logs });
    } catch (error) {
      console.error('Activity logs error:', error);
      res.status(500).json({ error: 'Unable to load activity logs.' });
    }
  });

  api.get(
    '/backup/export',
    requireRole('owner_admin', 'ops_manager'),
    async (req: AuthRequest, res) => {
      try {
        const format = String(req.query['format'] || 'json').toLowerCase();
        const [allClients, allRiders, allDocs, allAttendance] = await Promise.all([
          db.select().from(clients).orderBy(clients.name),
          db
            .select({
              id: riders.id,
              riderCode: riders.riderCode,
              fullName: riders.fullName,
              mobile: riders.mobile,
              alternateMobile: riders.alternateMobile,
              clientId: riders.clientId,
              clientName: clients.name,
              motherName: riders.motherName,
              motherContact: riders.motherContact,
              presentAddress: riders.presentAddress,
              permanentAddress: riders.permanentAddress,
              sameAddress: riders.sameAddress,
              city: riders.city,
              state: riders.state,
              pincode: riders.pincode,
              vehicleNumber: riders.vehicleNumber,
              joiningDate: riders.joiningDate,
              riderStatus: riders.riderStatus,
              kycStatus: riders.kycStatus,
              trackingConsent: riders.trackingConsent,
              lastLat: riders.lastLat,
              lastLng: riders.lastLng,
              locationLabel: riders.locationLabel,
              createdAt: riders.createdAt,
            })
            .from(riders)
            .innerJoin(clients, eq(riders.clientId, clients.id))
            .orderBy(desc(riders.createdAt)),
          db
            .select({
              id: riderDocuments.id,
              riderId: riderDocuments.riderId,
              docType: riderDocuments.docType,
              docNumberMasked: riderDocuments.docNumberMasked,
              originalFilename: riderDocuments.originalFilename,
              verificationStatus: riderDocuments.verificationStatus,
              sha256Hash: riderDocuments.sha256Hash,
              createdAt: riderDocuments.createdAt,
            })
            .from(riderDocuments),
          db.select().from(attendanceRecords).orderBy(desc(attendanceRecords.attendanceDate)).limit(2000),
        ]);

        await logActivity({
          manager: req.manager!,
          action: 'backup.export',
          entityType: 'backup',
          summary: `Exported database backup (${format.toUpperCase()}) with ${allRiders.length} riders.`,
        });

        const dateTag = getTodayIso();
        if (format === 'csv') {
          const headers = [
            'Rider Code',
            'Full Name',
            'Mobile',
            'Alternate Mobile',
            'Client',
            'Mother Name',
            'Mother Contact',
            'Present Address',
            'Permanent Address',
            'City',
            'State',
            'Pincode',
            'Vehicle Number',
            'Joining Date',
            'Status',
            'KYC Status',
            'Tracking Consent',
            'Latitude',
            'Longitude',
            'Created At',
          ];
          const lines = [headers.map(escapeCsvCell).join(',')];
          for (const r of allRiders) {
            lines.push(
              [
                r.riderCode,
                r.fullName,
                r.mobile,
                r.alternateMobile,
                r.clientName,
                r.motherName,
                r.motherContact,
                r.presentAddress,
                r.permanentAddress,
                r.city,
                r.state,
                r.pincode,
                r.vehicleNumber,
                r.joiningDate,
                r.riderStatus === 'inactive' ? 'Inactive' : 'Active',
                r.kycStatus,
                r.trackingConsent ? 'Yes' : 'No',
                r.lastLat ?? '',
                r.lastLng ?? '',
                r.createdAt?.toISOString() ?? '',
              ]
                .map(escapeCsvCell)
                .join(','),
            );
          }
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="data-riders-backup-${dateTag}.csv"`,
          );
          res.send(lines.join('\n'));
          return;
        }

        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="data-ops-backup-${dateTag}.json"`,
        );
        res.send(
          JSON.stringify(
            {
              exportedAt: new Date().toISOString(),
              exportedBy: req.manager!.email,
              note: 'Sensitive document numbers are masked and encrypted file blobs remain encrypted at rest.',
              clients: allClients,
              riders: allRiders,
              documentsMetadata: allDocs,
              attendance: allAttendance,
            },
            null,
            2,
          ),
        );
      } catch (error) {
        console.error('Backup export error:', error);
        res.status(500).json({ error: 'Unable to export backup.' });
      }
    },
  );

  // ==================== RIDER MOBILE GPS TRACKING APP ====================
  const riderApi = express.Router();

  async function findActiveRiderByIdentifier(identifierRaw: string) {
    const trimmed = identifierRaw.trim();
    const upperCode = trimmed.toUpperCase();
    const digits = normalizePhoneDigits(trimmed);

    const [byCode] = await db
      .select({
        id: riders.id,
        riderCode: riders.riderCode,
        fullName: riders.fullName,
        mobile: riders.mobile,
        riderStatus: riders.riderStatus,
      })
      .from(riders)
      .where(eq(riders.riderCode, upperCode))
      .limit(1);

    if (byCode) return byCode;

    if (digits.length === 10) {
      const candidates = await db
        .select({
          id: riders.id,
          riderCode: riders.riderCode,
          fullName: riders.fullName,
          mobile: riders.mobile,
          riderStatus: riders.riderStatus,
        })
        .from(riders)
        .limit(500);

      return candidates.find((c) => normalizePhoneDigits(c.mobile) === digits) ?? null;
    }

    return null;
  }

  async function buildRiderProfile(riderId: number) {
    const today = getTodayIso();
    const [row] = await db
      .select({
        id: riders.id,
        riderCode: riders.riderCode,
        fullName: riders.fullName,
        mobile: riders.mobile,
        clientName: clients.name,
        city: riders.city,
        trackingConsent: riders.trackingConsent,
        trackingConsentAt: riders.trackingConsentAt,
        dutyStatus: riders.dutyStatus,
        gpsStatus: riders.gpsStatus,
        lastLat: riders.lastLat,
        lastLng: riders.lastLng,
        lastAccuracyM: riders.lastAccuracyM,
        lastSpeedMps: riders.lastSpeedMps,
        locationLabel: riders.locationLabel,
        locationUpdatedAt: riders.locationUpdatedAt,
        activeSessionId: riders.activeSessionId,
      })
      .from(riders)
      .innerJoin(clients, eq(riders.clientId, clients.id))
      .where(eq(riders.id, riderId))
      .limit(1);

    if (!row) return null;

    const [todaySessions, activeSessionRow] = await Promise.all([
      db
        .select({ distanceKm: sql<number>`coalesce(sum(${dutySessions.distanceKm}), 0)::float` })
        .from(dutySessions)
        .where(and(eq(dutySessions.riderId, riderId), eq(dutySessions.dutyDate, today))),
      row.activeSessionId
        ? db
            .select()
            .from(dutySessions)
            .where(and(eq(dutySessions.id, row.activeSessionId), eq(dutySessions.status, 'active')))
            .limit(1)
        : Promise.resolve([]),
    ]);

    return {
      rider: {
        id: row.id,
        riderCode: row.riderCode,
        fullName: row.fullName,
        mobile: row.mobile,
        clientName: row.clientName,
        city: row.city,
        trackingConsent: row.trackingConsent,
        trackingConsentAt: row.trackingConsentAt,
        dutyStatus: row.dutyStatus,
        gpsStatus: row.gpsStatus,
        lastLat: row.lastLat,
        lastLng: row.lastLng,
        lastAccuracyM: row.lastAccuracyM,
        lastSpeedMps: row.lastSpeedMps,
        locationLabel: row.locationLabel,
        locationUpdatedAt: row.locationUpdatedAt,
      },
      activeSession: activeSessionRow[0] ?? null,
      todayDistanceKm: Number((todaySessions[0]?.distanceKm ?? 0).toFixed(2)),
    };
  }

  riderApi.post('/otp/request', async (req, res) => {
    try {
      const parsed = riderOtpRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter your mobile number or Rider ID.' });
        return;
      }

      const rider = await findActiveRiderByIdentifier(parsed.data.identifier);
      if (!rider) {
        res.status(404).json({ error: 'No registered rider found with that Mobile Number or Rider ID.' });
        return;
      }
      if (rider.riderStatus !== 'active') {
        res.status(403).json({ error: 'Your rider account is marked Inactive. Contact your Operations Manager.' });
        return;
      }

      // Invalidate any prior unused OTPs for this rider
      await db
        .update(riderOtpSessions)
        .set({ used: true })
        .where(and(eq(riderOtpSessions.riderId, rider.id), eq(riderOtpSessions.used, false)));

      const otp = generateNumericOtp();
      const otpHash = await hashOtp(otp, rider.id);
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

      await db.insert(riderOtpSessions).values({
        riderId: rider.id,
        mobile: rider.mobile,
        otpHash,
        expiresAt,
      });

      const digits = normalizePhoneDigits(rider.mobile);
      const mobileMasked = digits.length >= 4 ? `••••••${digits.slice(-4)}` : 'registered number';

      res.json({
        ok: true,
        riderCode: rider.riderCode,
        fullName: rider.fullName,
        mobileMasked,
        expiresInSeconds: 300,
        previewOtp: otp,
        smsConfigured: false,
      });
    } catch (error) {
      console.error('Rider OTP request error:', error);
      res.status(500).json({ error: 'Unable to generate verification OTP.' });
    }
  });

  riderApi.post('/otp/verify', async (req, res) => {
    try {
      const parsed = riderOtpVerifySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid verification input.' });
        return;
      }

      const rider = await findActiveRiderByIdentifier(parsed.data.identifier);
      if (!rider || rider.riderStatus !== 'active') {
        res.status(404).json({ error: 'Active rider not found.' });
        return;
      }

      const [session] = await db
        .select()
        .from(riderOtpSessions)
        .where(and(eq(riderOtpSessions.riderId, rider.id), eq(riderOtpSessions.used, false)))
        .orderBy(desc(riderOtpSessions.createdAt))
        .limit(1);

      if (!session) {
        res.status(401).json({ error: 'No active OTP found. Please request a new code.' });
        return;
      }
      if (new Date(session.expiresAt).getTime() < Date.now()) {
        await db.update(riderOtpSessions).set({ used: true }).where(eq(riderOtpSessions.id, session.id));
        res.status(401).json({ error: 'OTP has expired. Please request a new code.' });
        return;
      }
      if (session.attempts >= 5) {
        await db.update(riderOtpSessions).set({ used: true }).where(eq(riderOtpSessions.id, session.id));
        res.status(429).json({ error: 'Too many invalid attempts. Please request a new OTP.' });
        return;
      }

      const ok = await verifyOtpHash(parsed.data.otp, rider.id, session.otpHash);
      if (!ok) {
        await db
          .update(riderOtpSessions)
          .set({ attempts: session.attempts + 1 })
          .where(eq(riderOtpSessions.id, session.id));
        res.status(401).json({ error: 'Incorrect OTP code. Please try again.' });
        return;
      }

      await db.update(riderOtpSessions).set({ used: true }).where(eq(riderOtpSessions.id, session.id));

      const token = await signRiderToken({
        riderId: rider.id,
        riderCode: rider.riderCode,
        mobile: rider.mobile,
      });

      const profile = await buildRiderProfile(rider.id);
      res.json({ token, profile });
    } catch (error) {
      console.error('Rider OTP verify error:', error);
      res.status(500).json({ error: 'Unable to verify OTP.' });
    }
  });

  riderApi.get('/me', requireRiderAuth, async (req: RiderAuthRequest, res) => {
    try {
      const profile = await buildRiderProfile(req.riderAuth!.riderId);
      if (!profile) {
        res.status(404).json({ error: 'Rider profile not found.' });
        return;
      }
      res.json(profile);
    } catch (error) {
      console.error('Rider me error:', error);
      res.status(500).json({ error: 'Unable to load rider profile.' });
    }
  });

  riderApi.post('/consent', requireRiderAuth, async (req: RiderAuthRequest, res) => {
    try {
      const parsed = consentUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid consent payload.' });
        return;
      }
      const riderId = req.riderAuth!.riderId;
      const now = new Date();
      const [existing] = await db.select().from(riders).where(eq(riders.id, riderId)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Rider not found.' });
        return;
      }

      const grant = parsed.data.trackingConsent;
      await db
        .update(riders)
        .set({
          trackingConsent: grant,
          trackingConsentAt: grant ? now : null,
          trackingConsentNote:
            parsed.data.trackingConsentNote ||
            (grant ? 'Consented via Rider Mobile App' : 'Revoked via Rider Mobile App'),
          ...(grant ? {} : { dutyStatus: 'off_duty' as const, gpsStatus: 'offline' as const, activeSessionId: null }),
          updatedAt: now,
        })
        .where(eq(riders.id, riderId));

      if (!grant && existing.activeSessionId) {
        await db
          .update(dutySessions)
          .set({ status: 'completed', endedAt: now })
          .where(eq(dutySessions.id, existing.activeSessionId));
      }

      broadcastTrackingEvent({
        type: 'consent',
        riderId,
        payload: { trackingConsent: grant },
        ts: now.toISOString(),
      });

      const profile = await buildRiderProfile(riderId);
      res.json(profile);
    } catch (error) {
      console.error('Rider consent error:', error);
      res.status(500).json({ error: 'Unable to update consent.' });
    }
  });

  riderApi.post('/duty/start', requireRiderAuth, async (req: RiderAuthRequest, res) => {
    try {
      const parsed = riderDutyStartSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid coordinates. Must be inside India bounds.' });
        return;
      }
      const riderId = req.riderAuth!.riderId;
      const [existing] = await db.select().from(riders).where(eq(riders.id, riderId)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Rider not found.' });
        return;
      }
      if (!existing.trackingConsent) {
        res.status(403).json({ error: 'Please grant GPS location consent before starting duty.' });
        return;
      }

      const now = new Date();
      // Close any leftover active session for this rider
      await db
        .update(dutySessions)
        .set({ status: 'completed', endedAt: now })
        .where(and(eq(dutySessions.riderId, riderId), eq(dutySessions.status, 'active')));

      const hasCoords = parsed.data.lat != null && parsed.data.lng != null;
      const [session] = await db
        .insert(dutySessions)
        .values({
          riderId,
          clientId: existing.clientId,
          dutyDate: getTodayIso(),
          status: 'active',
          startedAt: now,
          startLat: hasCoords ? parsed.data.lat! : null,
          startLng: hasCoords ? parsed.data.lng! : null,
          startLabel: parsed.data.label || (hasCoords ? 'Duty start GPS' : ''),
          pingCount: hasCoords ? 1 : 0,
          consentSnapshot: true,
        })
        .returning();

      await db
        .update(riders)
        .set({
          dutyStatus: 'on_duty',
          gpsStatus: 'online',
          activeSessionId: session.id,
          ...(hasCoords
            ? {
                lastLat: parsed.data.lat!,
                lastLng: parsed.data.lng!,
                lastAccuracyM: parsed.data.accuracyM ?? null,
                locationLabel: parsed.data.label || 'Duty started',
                locationSource: 'mobile_gps',
                locationUpdatedAt: now,
              }
            : {}),
          updatedAt: now,
        })
        .where(eq(riders.id, riderId));

      if (hasCoords) {
        await db.insert(riderLocationHistory).values({
          riderId,
          sessionId: session.id,
          lat: parsed.data.lat!,
          lng: parsed.data.lng!,
          accuracyM: parsed.data.accuracyM ?? null,
          source: 'duty_start',
          label: parsed.data.label || 'Duty Started',
          recordedAt: now,
        });
      }

      await createTrackingAlert({
        riderId,
        clientId: existing.clientId,
        alertType: 'duty_started',
        severity: 'info',
        message: `${existing.fullName} (${existing.riderCode}) started duty.`,
      });

      broadcastTrackingEvent({
        type: 'duty_started',
        riderId,
        payload: {
          sessionId: session.id,
          dutyStatus: 'on_duty',
          gpsStatus: 'online',
          lat: hasCoords ? parsed.data.lat : existing.lastLat,
          lng: hasCoords ? parsed.data.lng : existing.lastLng,
          locationUpdatedAt: now.toISOString(),
        },
        ts: now.toISOString(),
      });

      const profile = await buildRiderProfile(riderId);
      res.json({ session, profile });
    } catch (error) {
      console.error('Duty start error:', error);
      res.status(500).json({ error: 'Unable to start duty session.' });
    }
  });

  riderApi.post('/location', requireRiderAuth, async (req: RiderAuthRequest, res) => {
    try {
      const parsed = riderGpsPingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid GPS coordinates inside India bounds are required.' });
        return;
      }

      const riderId = req.riderAuth!.riderId;
      const [existing] = await db.select().from(riders).where(eq(riders.id, riderId)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Rider not found.' });
        return;
      }
      if (!existing.trackingConsent) {
        res.status(403).json({ error: 'Tracking consent is required.' });
        return;
      }
      if (existing.dutyStatus !== 'on_duty' || !existing.activeSessionId) {
        res.status(409).json({ error: 'Start duty first to send live location pings.' });
        return;
      }

      const now = new Date();
      let distanceDeltaKm = 0;
      if (existing.lastLat != null && existing.lastLng != null) {
        const dKm = calculateDistanceKm(existing.lastLat, existing.lastLng, parsed.data.lat, parsed.data.lng);
        const dtHours = existing.locationUpdatedAt
          ? Math.max(0.001, (now.getTime() - new Date(existing.locationUpdatedAt).getTime()) / 3_600_000)
          : 1;
        const impliedKmh = dKm / dtHours;
        // Ignore sub-8m jitter and implausible GPS teleports (> 150 km/h)
        if (dKm >= 0.008 && impliedKmh <= 150) {
          distanceDeltaKm = dKm;
        }
      }

      await db.insert(riderLocationHistory).values({
        riderId,
        sessionId: existing.activeSessionId,
        lat: parsed.data.lat,
        lng: parsed.data.lng,
        accuracyM: parsed.data.accuracyM ?? null,
        speedMps: parsed.data.speedMps ?? null,
        heading: parsed.data.heading ?? null,
        source: 'mobile_gps',
        label: parsed.data.label || '',
        recordedAt: now,
      });

      const [updatedSession] = await db
        .update(dutySessions)
        .set({
          distanceKm: sql`${dutySessions.distanceKm} + ${distanceDeltaKm}`,
          pingCount: sql`${dutySessions.pingCount} + 1`,
        })
        .where(eq(dutySessions.id, existing.activeSessionId))
        .returning();

      await db
        .update(riders)
        .set({
          lastLat: parsed.data.lat,
          lastLng: parsed.data.lng,
          lastAccuracyM: parsed.data.accuracyM ?? null,
          lastSpeedMps: parsed.data.speedMps ?? null,
          lastHeading: parsed.data.heading ?? null,
          locationLabel: parsed.data.label || existing.locationLabel || 'Live mobile GPS',
          locationSource: 'mobile_gps',
          gpsStatus: 'online',
          locationUpdatedAt: now,
          updatedAt: now,
        })
        .where(eq(riders.id, riderId));

      broadcastTrackingEvent({
        type: 'ping',
        riderId,
        payload: {
          lat: parsed.data.lat,
          lng: parsed.data.lng,
          accuracyM: parsed.data.accuracyM ?? null,
          speedMps: parsed.data.speedMps ?? null,
          heading: parsed.data.heading ?? null,
          gpsStatus: 'online',
          dutyStatus: 'on_duty',
          locationUpdatedAt: now.toISOString(),
          sessionDistanceKm: Number((updatedSession?.distanceKm ?? 0).toFixed(2)),
        },
        ts: now.toISOString(),
      });

      res.json({
        ok: true,
        recordedAt: now.toISOString(),
        distanceKm: Number((updatedSession?.distanceKm ?? 0).toFixed(2)),
        pingCount: updatedSession?.pingCount ?? 0,
      });
    } catch (error) {
      console.error('Rider GPS ping error:', error);
      res.status(500).json({ error: 'Unable to record GPS location.' });
    }
  });

  riderApi.post('/gps-status', requireRiderAuth, async (req: RiderAuthRequest, res) => {
    try {
      const parsed = riderGpsStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid GPS status payload.' });
        return;
      }

      const riderId = req.riderAuth!.riderId;
      const [existing] = await db.select().from(riders).where(eq(riders.id, riderId)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Rider not found.' });
        return;
      }

      const now = new Date();
      await db
        .update(riders)
        .set({ gpsStatus: parsed.data.status, updatedAt: now })
        .where(eq(riders.id, riderId));

      if (parsed.data.status === 'gps_disabled' || parsed.data.status === 'permission_denied' || parsed.data.status === 'offline') {
        const alertType = parsed.data.status === 'offline' ? 'rider_offline' : parsed.data.status;
        const severity = parsed.data.status === 'gps_disabled' ? 'critical' : 'warning';
        const defaultMsg =
          parsed.data.status === 'gps_disabled'
            ? `${existing.fullName} (${existing.riderCode}) GPS appears disabled.`
            : parsed.data.status === 'permission_denied'
              ? `${existing.fullName} (${existing.riderCode}) denied location permission.`
              : `${existing.fullName} (${existing.riderCode}) went offline.`;

        await createTrackingAlert({
          riderId,
          clientId: existing.clientId,
          alertType,
          severity,
          message: parsed.data.message || defaultMsg,
          dedupeMinutes: 5,
        });
      }

      broadcastTrackingEvent({
        type: 'gps_status',
        riderId,
        payload: { gpsStatus: parsed.data.status, dutyStatus: existing.dutyStatus },
        ts: now.toISOString(),
      });

      res.json({ ok: true, gpsStatus: parsed.data.status });
    } catch (error) {
      console.error('Rider GPS status error:', error);
      res.status(500).json({ error: 'Unable to update GPS status.' });
    }
  });

  riderApi.post('/duty/end', requireRiderAuth, async (req: RiderAuthRequest, res) => {
    try {
      const parsed = riderDutyEndSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid duty end payload.' });
        return;
      }

      const riderId = req.riderAuth!.riderId;
      const [existing] = await db.select().from(riders).where(eq(riders.id, riderId)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Rider not found.' });
        return;
      }

      const now = new Date();
      const hasCoords = parsed.data.lat != null && parsed.data.lng != null;
      let endedSession = null;

      if (existing.activeSessionId) {
        const [updated] = await db
          .update(dutySessions)
          .set({
            status: 'completed',
            endedAt: now,
            endLat: hasCoords ? parsed.data.lat! : existing.lastLat,
            endLng: hasCoords ? parsed.data.lng! : existing.lastLng,
            endLabel: parsed.data.label || 'Duty ended',
          })
          .where(eq(dutySessions.id, existing.activeSessionId))
          .returning();
        endedSession = updated ?? null;

        if (hasCoords) {
          await db.insert(riderLocationHistory).values({
            riderId,
            sessionId: existing.activeSessionId,
            lat: parsed.data.lat!,
            lng: parsed.data.lng!,
            source: 'duty_end',
            label: parsed.data.label || 'Duty Ended',
            recordedAt: now,
          });
        }
      }

      await db
        .update(riders)
        .set({
          dutyStatus: 'off_duty',
          gpsStatus: 'offline',
          activeSessionId: null,
          ...(hasCoords
            ? { lastLat: parsed.data.lat!, lastLng: parsed.data.lng!, locationUpdatedAt: now }
            : {}),
          updatedAt: now,
        })
        .where(eq(riders.id, riderId));

      await createTrackingAlert({
        riderId,
        clientId: existing.clientId,
        alertType: 'duty_ended',
        severity: 'info',
        message: `${existing.fullName} (${existing.riderCode}) ended duty${endedSession ? ` (${Number(endedSession.distanceKm || 0).toFixed(2)} km)` : ''}.`,
      });

      broadcastTrackingEvent({
        type: 'duty_ended',
        riderId,
        payload: { dutyStatus: 'off_duty', gpsStatus: 'offline' },
        ts: now.toISOString(),
      });

      const profile = await buildRiderProfile(riderId);
      res.json({ session: endedSession, profile });
    } catch (error) {
      console.error('Duty end error:', error);
      res.status(500).json({ error: 'Unable to end duty session.' });
    }
  });

  app.use('/api/rider-app', riderApi);
  app.use('/api', api);

  // Express error handler (handles multer size limits cleanly)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      if (err instanceof multer.MulterError) {
        res.status(400).json({
          error:
            err.code === 'LIMIT_FILE_SIZE'
              ? 'File exceeds the 15 MB upload limit.'
              : err.message,
        });
        return;
      }
      console.error('API error:', err);
      res.status(500).json({ error: 'Internal server error.' });
      return;
    }
    next(err);
  });

  // Frontend Vite middleware (dev) or static dist/ (prod)
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get(/.*/, (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    startTrackingStalenessMonitor();
    console.log(`DATA Rider Operations server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
