import type { Response } from 'express';
import { and, desc, eq, gte, lt } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  appConfig,
  dutySessions,
  riderLocationHistory,
  riders,
  trackingAlerts,
  type TrackingAlertSeverity,
  type TrackingAlertType,
} from '../db/schema.ts';

export type TrackingEventType =
  | 'ping'
  | 'duty_started'
  | 'duty_ended'
  | 'gps_status'
  | 'alert'
  | 'consent';

export interface TrackingBroadcastEvent {
  type: TrackingEventType;
  riderId: number;
  payload: Record<string, unknown>;
  ts: string;
}

const sseClients = new Set<Response>();

export function addTrackingSseClient(res: Response): () => void {
  sseClients.add(res);
  return () => {
    sseClients.delete(res);
  };
}

export function getTrackingClientCount(): number {
  return sseClients.size;
}

export function broadcastTrackingEvent(event: TrackingBroadcastEvent): void {
  if (sseClients.size === 0) return;
  const serialized = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  for (const res of Array.from(sseClients)) {
    try {
      res.write(serialized);
    } catch {
      sseClients.delete(res);
    }
  }
}

export async function createTrackingAlert(params: {
  riderId: number;
  clientId?: number | null;
  alertType: TrackingAlertType;
  severity: TrackingAlertSeverity;
  message: string;
  dedupeMinutes?: number;
}): Promise<typeof trackingAlerts.$inferSelect | null> {
  const dedupeWindow = params.dedupeMinutes ?? 0;
  if (dedupeWindow > 0) {
    const cutoff = new Date(Date.now() - dedupeWindow * 60 * 1000);
    const existing = await db
      .select({ id: trackingAlerts.id })
      .from(trackingAlerts)
      .where(
        and(
          eq(trackingAlerts.riderId, params.riderId),
          eq(trackingAlerts.alertType, params.alertType),
          eq(trackingAlerts.isAcknowledged, false),
          gte(trackingAlerts.createdAt, cutoff),
        ),
      )
      .orderBy(desc(trackingAlerts.createdAt))
      .limit(1);
    if (existing.length > 0) return null;
  }

  const [created] = await db
    .insert(trackingAlerts)
    .values({
      riderId: params.riderId,
      clientId: params.clientId ?? null,
      alertType: params.alertType,
      severity: params.severity,
      message: params.message,
    })
    .returning();

  broadcastTrackingEvent({
    type: 'alert',
    riderId: params.riderId,
    payload: created,
    ts: new Date().toISOString(),
  });

  return created;
}

const RETENTION_KEY = 'location_retention_days';
const DEFAULT_RETENTION_DAYS = 30;

export async function getLocationRetentionDays(): Promise<number> {
  try {
    const [row] = await db
      .select({ value: appConfig.value })
      .from(appConfig)
      .where(eq(appConfig.key, RETENTION_KEY))
      .limit(1);
    const parsed = Number(row?.value);
    if (Number.isInteger(parsed) && parsed >= 7 && parsed <= 365) {
      return parsed;
    }
  } catch {
    // Fall back to default
  }
  return DEFAULT_RETENTION_DAYS;
}

export async function setLocationRetentionDays(days: number): Promise<number> {
  const clamped = Math.min(365, Math.max(7, Math.round(days)));
  await db
    .insert(appConfig)
    .values({ key: RETENTION_KEY, value: String(clamped), updatedAt: new Date() })
    .onConflictDoUpdate({
      target: appConfig.key,
      set: { value: String(clamped), updatedAt: new Date() },
    });
  return clamped;
}

export async function purgeExpiredLocationHistory(days?: number): Promise<number> {
  const retention = days ?? (await getLocationRetentionDays());
  const cutoff = new Date(Date.now() - retention * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(riderLocationHistory)
    .where(lt(riderLocationHistory.recordedAt, cutoff))
    .returning({ id: riderLocationHistory.id });
  return deleted.length;
}

let stalenessInterval: ReturnType<typeof setInterval> | null = null;

export function startTrackingStalenessMonitor(): void {
  if (stalenessInterval) return;

  stalenessInterval = setInterval(async () => {
    try {
      // Only check when riders are actively on duty
      const activeRiders = await db
        .select({
          id: riders.id,
          fullName: riders.fullName,
          riderCode: riders.riderCode,
          clientId: riders.clientId,
          gpsStatus: riders.gpsStatus,
          locationUpdatedAt: riders.locationUpdatedAt,
        })
        .from(riders)
        .where(eq(riders.dutyStatus, 'on_duty'));

      if (activeRiders.length === 0) return;

      const staleCutoffMs = Date.now() - 2 * 60 * 1000; // 2 minutes without ping
      for (const r of activeRiders) {
        const lastMs = r.locationUpdatedAt ? new Date(r.locationUpdatedAt).getTime() : 0;
        if (lastMs > 0 && lastMs < staleCutoffMs && r.gpsStatus === 'online') {
          await db
            .update(riders)
            .set({ gpsStatus: 'offline', updatedAt: new Date() })
            .where(eq(riders.id, r.id));

          await createTrackingAlert({
            riderId: r.id,
            clientId: r.clientId,
            alertType: 'no_update',
            severity: 'warning',
            message: `${r.fullName} (${r.riderCode}) has sent no GPS update for over 2 minutes while on duty.`,
            dedupeMinutes: 10,
          });

          broadcastTrackingEvent({
            type: 'gps_status',
            riderId: r.id,
            payload: { gpsStatus: 'offline', dutyStatus: 'on_duty' },
            ts: new Date().toISOString(),
          });
        }
      }

      // Close orphaned active sessions whose rider is no longer on_duty
      await db
        .update(dutySessions)
        .set({ status: 'completed', endedAt: new Date() })
        .where(and(eq(dutySessions.status, 'active'), lt(dutySessions.startedAt, new Date(Date.now() - 24 * 60 * 60 * 1000))));
    } catch {
      // Quietly tolerate transient DB sleep during background checks
    }
  }, 30_000);
}
