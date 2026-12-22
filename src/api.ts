import { authFetch } from './lib/firebase.ts';
import type {
  ActivityLog,
  AttendanceRow,
  AttendanceStatus,
  ClientItem,
  DashboardData,
  DocType,
  DocVerificationStatus,
  DocumentAnalysisResult,
  GroundedPlace,
  KycStatus,
  Manager,
  ManagerRole,
  ManagerStatus,
  RiderDocument,
  RiderHistoryResponse,
  RiderItem,
  RiderStatus,
  StandaloneFile,
  TrackingAlertItem,
  TrackingResponse,
} from './types.ts';

async function parseJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((data as { error?: string }).error || `Request failed (${res.status})`) as Error & {
      code?: string;
      status?: number;
    };
    err.code = (data as { code?: string }).code;
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const api = {
  async getMe(): Promise<{ manager: Manager }> {
    return parseJson(await authFetch('/api/auth/me'));
  },

  async getDashboard(): Promise<DashboardData> {
    return parseJson(await authFetch('/api/dashboard'));
  },

  async listManagers(): Promise<{ managers: Manager[] }> {
    return parseJson(await authFetch('/api/managers'));
  },

  async inviteManager(payload: {
    email: string;
    displayName: string;
    role: ManagerRole;
    region: string;
  }): Promise<{ manager: Manager }> {
    return parseJson(
      await authFetch('/api/managers/invite', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    );
  },

  async updateManager(
    id: number,
    payload: Partial<{ displayName: string; role: ManagerRole; status: ManagerStatus; region: string }>,
  ): Promise<{ manager: Manager }> {
    return parseJson(
      await authFetch(`/api/managers/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    );
  },

  async listClients(): Promise<{ clients: ClientItem[] }> {
    return parseJson(await authFetch('/api/clients'));
  },

  async createClient(payload: Partial<ClientItem> & { name: string }): Promise<{ client: ClientItem }> {
    return parseJson(
      await authFetch('/api/clients', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    );
  },

  async updateClient(id: number, payload: Partial<ClientItem>): Promise<{ client: ClientItem }> {
    return parseJson(
      await authFetch(`/api/clients/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    );
  },

  async deleteClient(id: number): Promise<{ deleted: boolean }> {
    return parseJson(await authFetch(`/api/clients/${id}`, { method: 'DELETE' }));
  },

  async listRiders(params: {
    search?: string;
    clientId?: string;
    riderStatus?: string;
    kycStatus?: string;
    consent?: string;
    city?: string;
  } = {}): Promise<{ riders: RiderItem[] }> {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.clientId) qs.set('clientId', params.clientId);
    if (params.riderStatus) qs.set('riderStatus', params.riderStatus);
    if (params.kycStatus) qs.set('kycStatus', params.kycStatus);
    if (params.consent) qs.set('consent', params.consent);
    if (params.city) qs.set('city', params.city);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return parseJson(await authFetch(`/api/riders${suffix}`));
  },

  async getRider(id: number): Promise<{
    rider: RiderItem;
    documents: RiderDocument[];
    attendance: Array<{ attendanceDate: string; status: AttendanceStatus; checkInTime: string | null; hubName: string | null }>;
  }> {
    return parseJson(await authFetch(`/api/riders/${id}`));
  },

  async createRider(payload: Record<string, unknown>): Promise<{ rider: RiderItem }> {
    return parseJson(
      await authFetch('/api/riders', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    );
  },

  async updateRider(id: number, payload: Record<string, unknown>): Promise<{ rider: RiderItem }> {
    return parseJson(
      await authFetch(`/api/riders/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    );
  },

  async updateRiderKyc(id: number, kycStatus: KycStatus, kycNotes = ''): Promise<{ rider: RiderItem }> {
    return parseJson(
      await authFetch(`/api/riders/${id}/kyc`, {
        method: 'PATCH',
        body: JSON.stringify({ kycStatus, kycNotes }),
      }),
    );
  },

  async updateRiderConsent(
    id: number,
    trackingConsent: boolean,
    trackingConsentNote = '',
  ): Promise<{ rider: RiderItem }> {
    return parseJson(
      await authFetch(`/api/riders/${id}/consent`, {
        method: 'PATCH',
        body: JSON.stringify({ trackingConsent, trackingConsentNote }),
      }),
    );
  },

  async updateRiderLocation(
    id: number,
    payload: { lat: number; lng: number; locationLabel: string; locationSource: 'gps' | 'map_pin' | 'geocoded' | 'manual' },
  ): Promise<{ rider: RiderItem }> {
    return parseJson(
      await authFetch(`/api/riders/${id}/location`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    );
  },

  async deleteRider(id: number): Promise<{ deleted: boolean }> {
    return parseJson(await authFetch(`/api/riders/${id}`, { method: 'DELETE' }));
  },

  async bulkUpdateRiders(payload: {
    ids: number[];
    clientId?: number;
    riderStatus?: RiderStatus;
    kycStatus?: KycStatus;
    trackingConsent?: boolean;
  }): Promise<{ updatedCount: number }> {
    return parseJson(
      await authFetch('/api/riders/bulk-update', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    );
  },

  async bulkDeleteRiders(ids: number[]): Promise<{ deletedCount: number }> {
    return parseJson(
      await authFetch('/api/riders/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      }),
    );
  },

  async listDocuments(params: { docType?: string; status?: string; riderId?: number } = {}): Promise<{
    documents: RiderDocument[];
  }> {
    const qs = new URLSearchParams();
    if (params.docType) qs.set('docType', params.docType);
    if (params.status) qs.set('status', params.status);
    if (params.riderId) qs.set('riderId', String(params.riderId));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return parseJson(await authFetch(`/api/documents${suffix}`));
  },

  async uploadRiderDocument(
    riderId: number,
    form: { file: File; docType: DocType; docNumber?: string; analyze?: boolean },
  ): Promise<{ document: RiderDocument }> {
    const fd = new FormData();
    fd.append('file', form.file);
    fd.append('docType', form.docType);
    if (form.docNumber) fd.append('docNumber', form.docNumber);
    if (form.analyze) fd.append('analyze', 'true');
    return parseJson(await authFetch(`/api/riders/${riderId}/documents`, { method: 'POST', body: fd }));
  },

  async verifyDocument(
    docId: number,
    verificationStatus: DocVerificationStatus,
    rejectionReason = '',
  ): Promise<{ document: RiderDocument }> {
    return parseJson(
      await authFetch(`/api/documents/${docId}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({ verificationStatus, rejectionReason }),
      }),
    );
  },

  async analyzeDocument(docId: number, question?: string): Promise<{
    analysis?: DocumentAnalysisResult;
    answer?: string;
  }> {
    return parseJson(
      await authFetch(`/api/documents/${docId}/analyze`, {
        method: 'POST',
        body: JSON.stringify(question ? { question } : {}),
      }),
    );
  },

  async deleteDocument(docId: number): Promise<{ deleted: boolean }> {
    return parseJson(await authFetch(`/api/documents/${docId}`, { method: 'DELETE' }));
  },

  async downloadAuthenticatedFile(url: string, fallbackName: string): Promise<void> {
    const res = await authFetch(url);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Download failed' }));
      throw new Error((err as { error?: string }).error || 'Download failed');
    }
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
  },

  async fetchAuthenticatedBlobUrl(url: string): Promise<string> {
    const res = await authFetch(url);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Unable to load file' }));
      throw new Error((err as { error?: string }).error || 'Unable to load file');
    }
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },

  async listFiles(): Promise<{ files: StandaloneFile[] }> {
    return parseJson(await authFetch('/api/files'));
  },

  async uploadStandaloneFile(file: File, title?: string): Promise<{
    file: StandaloneFile;
    analysisError?: string;
  }> {
    const fd = new FormData();
    fd.append('file', file);
    if (title) fd.append('title', title);
    return parseJson(await authFetch('/api/files', { method: 'POST', body: fd }));
  },

  async analyzeStandaloneFile(id: number, question?: string): Promise<{
    analysis?: DocumentAnalysisResult;
    answer?: string;
  }> {
    return parseJson(
      await authFetch(`/api/files/${id}/analyze`, {
        method: 'POST',
        body: JSON.stringify(question ? { question } : {}),
      }),
    );
  },

  async deleteStandaloneFile(id: number): Promise<{ deleted: boolean }> {
    return parseJson(await authFetch(`/api/files/${id}`, { method: 'DELETE' }));
  },

  async getAttendance(date: string, clientId?: string): Promise<{ date: string; records: AttendanceRow[] }> {
    const qs = new URLSearchParams({ date });
    if (clientId) qs.set('clientId', clientId);
    return parseJson(await authFetch(`/api/attendance?${qs.toString()}`));
  },

  async markAttendance(payload: {
    riderId: number;
    attendanceDate: string;
    status: AttendanceStatus;
    checkInTime?: string;
    checkOutTime?: string;
    hubName?: string;
    notes?: string;
  }): Promise<{ record: unknown }> {
    return parseJson(
      await authFetch('/api/attendance', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    );
  },

  async bulkMarkAttendance(payload: {
    riderIds: number[];
    attendanceDate: string;
    status: AttendanceStatus;
    checkInTime?: string;
    hubName?: string;
  }): Promise<{ updatedCount: number }> {
    return parseJson(
      await authFetch('/api/attendance/bulk', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    );
  },

  async getTrackingRiders(): Promise<TrackingResponse> {
    return parseJson(await authFetch('/api/tracking/riders'));
  },

  async getRiderHistory(riderId: number, date?: string): Promise<RiderHistoryResponse> {
    const qs = date ? `?date=${encodeURIComponent(date)}` : '';
    return parseJson(await authFetch(`/api/tracking/riders/${riderId}/history${qs}`));
  },

  async listTrackingAlerts(unreadOnly = false): Promise<{ alerts: TrackingAlertItem[] }> {
    const qs = unreadOnly ? '?unreadOnly=true' : '';
    return parseJson(await authFetch(`/api/tracking/alerts${qs}`));
  },

  async ackTrackingAlert(id: number): Promise<{ alert: TrackingAlertItem }> {
    return parseJson(
      await authFetch(`/api/tracking/alerts/${id}/ack`, { method: 'PATCH' }),
    );
  },

  async ackAllTrackingAlerts(): Promise<{ acknowledgedCount: number }> {
    return parseJson(
      await authFetch('/api/tracking/alerts/ack-all', { method: 'POST' }),
    );
  },

  async getTrackingSettings(): Promise<{ retentionDays: number }> {
    return parseJson(await authFetch('/api/tracking/settings'));
  },

  async updateTrackingSettings(retentionDays: number): Promise<{ retentionDays: number }> {
    return parseJson(
      await authFetch('/api/tracking/settings', {
        method: 'PATCH',
        body: JSON.stringify({ retentionDays }),
      }),
    );
  },

  async purgeTrackingHistory(): Promise<{ deletedCount: number; retentionDays: number }> {
    return parseJson(
      await authFetch('/api/tracking/settings/purge', { method: 'POST' }),
    );
  },

  async queryMapsGrounding(payload: {
    query: string;
    latitude?: number;
    longitude?: number;
  }): Promise<{ answer: string; places: GroundedPlace[] }> {
    return parseJson(
      await authFetch('/api/maps/grounding', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    );
  },

  async listActivityLogs(entityType = ''): Promise<{ logs: ActivityLog[] }> {
    const qs = entityType ? `?entityType=${encodeURIComponent(entityType)}` : '';
    return parseJson(await authFetch(`/api/activity-logs${qs}`));
  },
};

export interface TrackingStreamEvent {
  type: 'connected' | 'ping' | 'duty_started' | 'duty_ended' | 'gps_status' | 'alert' | 'consent';
  riderId?: number;
  payload?: Record<string, unknown>;
  ts?: string;
}

export function subscribeTrackingStream(
  onEvent: (event: TrackingStreamEvent) => void,
  onStatus?: (connected: boolean) => void,
  signal?: AbortSignal,
): void {
  let retryDelay = 1500;

  const connect = async () => {
    while (!signal?.aborted) {
      try {
        const res = await authFetch('/api/tracking/stream', {
          signal,
          headers: { Accept: 'text/event-stream' },
        });
        if (!res.ok || !res.body) {
          onStatus?.(false);
          throw new Error(`SSE status ${res.status}`);
        }
        onStatus?.(true);
        retryDelay = 1500;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = 'message';
        let dataLines: string[] = [];

        while (!signal?.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            if (line.startsWith(':')) continue;
            if (line === '') {
              if (dataLines.length > 0) {
                const raw = dataLines.join('\n');
                try {
                  const parsed = JSON.parse(raw) as TrackingStreamEvent;
                  onEvent({ ...parsed, type: parsed.type || (currentEvent as TrackingStreamEvent['type']) });
                } catch {
                  // Ignore malformed event chunks
                }
              }
              currentEvent = 'message';
              dataLines = [];
            } else if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }
        }
      } catch {
        if (signal?.aborted) return;
        onStatus?.(false);
      }

      if (signal?.aborted) return;
      await new Promise((resolve) => setTimeout(resolve, retryDelay));
      retryDelay = Math.min(12000, Math.round(retryDelay * 1.5));
    }
  };

  void connect();
}
