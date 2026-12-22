import { api, subscribeTrackingStream, type TrackingStreamEvent } from '../api.ts';
import { GMP_ATTRIBUTION_ID, INDIA_CENTER, loadGoogleMapsLibraries } from '../maps.ts';
import type {
  ClientItem,
  Manager,
  RiderHistoryResponse,
  TrackingAlertItem,
  TrackingResponse,
  TrackingRiderItem,
} from '../types.ts';
import {
  alertTypeLabel,
  escapeHtml,
  formatDateTime,
  formatRelativeTime,
  gpsStatusLabel,
  ICONS,
  kycStatusLabel,
  renderSafeMarkdown,
  sanitizeHref,
} from '../utils.ts';
import { openModal, showToast } from '../ui/feedback.ts';

type RightTab = 'fleet' | 'history' | 'alerts' | 'pin';

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function renderTrackingView(
  root: HTMLElement,
  deps: { manager: Manager },
): () => void {
  const canEdit = deps.manager.role === 'owner_admin' || deps.manager.role === 'ops_manager';

  let activeTab: RightTab = 'fleet';
  let trackingData: TrackingResponse | null = null;
  let allClients: ClientItem[] = [];
  let alertsList: TrackingAlertItem[] = [];
  let searchQuery = '';
  let clientFilter = '';
  let statusFilter: 'all' | 'on_duty' | 'online' | 'offline' | 'issue' = 'all';
  let pinMode = false;
  let sseConnected = false;

  let historyRiderId = 0;
  let historyDate = getTodayIso();
  let currentHistory: RiderHistoryResponse | null = null;

  let mapInstance: google.maps.Map | null = null;
  let infoWindow: google.maps.InfoWindow | null = null;
  let liveMarkers: google.maps.marker.AdvancedMarkerElement[] = [];
  let historyMarkers: google.maps.marker.AdvancedMarkerElement[] = [];
  let historyPolyline: google.maps.Polyline | null = null;
  let mapsLib: Awaited<ReturnType<typeof loadGoogleMapsLibraries>> | null = null;
  let sessionToken: google.maps.places.AutocompleteSessionToken | null = null;

  const streamAbort = new AbortController();
  let relTimer: number | undefined;
  let isDisposed = false;

  root.innerHTML = `
    <div class="space-y-5">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div class="flex items-center gap-3">
            <h1 class="text-2xl font-semibold text-slate-900 font-display tracking-tight">Live Tracking · India</h1>
            <span id="trk-stream-status" class="text-xs font-medium text-slate-500">Connecting...</span>
          </div>
          <p class="text-sm text-slate-500 mt-0.5">Real-time consented GPS fleet monitoring, route history replay, and duty alerts.</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <a href="/?mode=rider" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0 flex items-center gap-1.5">
            ${ICONS.locate}
            <span>Open Rider App</span>
          </a>
          ${
            canEdit
              ? `<button type="button" id="trk-retention-btn" class="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0">Retention</button>`
              : ''
          }
          <button type="button" id="trk-refresh" class="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0">Refresh</button>
        </div>
      </div>

      <div id="trk-summary-bar" class="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div class="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div class="text-xs text-slate-500">On Duty</div>
          <div id="trk-kpi-duty" class="text-xl font-semibold text-slate-900 font-mono tabular-nums mt-0.5">—</div>
        </div>
        <div class="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div class="text-xs text-slate-500">GPS Online</div>
          <div id="trk-kpi-online" class="text-xl font-semibold text-emerald-700 font-mono tabular-nums mt-0.5">—</div>
        </div>
        <div class="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div class="text-xs text-slate-500">GPS Offline</div>
          <div id="trk-kpi-offline" class="text-xl font-semibold text-slate-600 font-mono tabular-nums mt-0.5">—</div>
        </div>
        <div class="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div class="text-xs text-slate-500">Unread Alerts</div>
          <div id="trk-kpi-alerts" class="text-xl font-semibold text-amber-700 font-mono tabular-nums mt-0.5">—</div>
        </div>
      </div>

      <div class="bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center gap-2.5">
        <div class="relative flex-1 min-w-[200px]">
          <input id="trk-search" type="text" placeholder="Search rider name, mobile, Rider ID, client, or location..." class="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:border-blue-600 focus:outline-none" />
        </div>
        <select id="trk-client-filter" class="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-700">
          <option value="">All Clients</option>
        </select>
        <select id="trk-status-filter" class="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-700">
          <option value="all">All Statuses</option>
          <option value="on_duty">On Duty</option>
          <option value="online">Online</option>
          <option value="offline">Offline</option>
          <option value="issue">GPS Issues</option>
        </select>
      </div>

      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div class="xl:col-span-8 space-y-4">
          <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div class="p-3 border-b border-slate-200 flex flex-wrap items-center gap-2.5">
              <div class="relative flex-1 min-w-[200px]">
                <input id="trk-place-search" type="text" placeholder="Search Indian city, hub, or landmark (Places API)..." class="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:border-blue-600 focus:outline-none" />
                <div id="trk-place-results" class="hidden absolute left-0 right-0 top-full mt-1 z-30 bg-white border border-slate-200 rounded-lg shadow-lg max-h-60 overflow-y-auto"></div>
              </div>
              <button type="button" id="trk-clear-route" class="hidden px-3 py-1.5 text-xs font-medium text-blue-700 border border-blue-200 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap">Exit Route View</button>
              <button type="button" id="trk-fit-india" class="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 bg-white hover:bg-slate-50 rounded-lg whitespace-nowrap">Center India</button>
            </div>
            <div id="trk-map" class="w-full h-[520px] bg-slate-100 flex items-center justify-center text-sm text-slate-500">
              Loading Google Maps...
            </div>
            <div class="px-4 py-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <div class="flex flex-wrap items-center gap-4">
                <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm bg-emerald-700 inline-block"></span>Online</span>
                <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm bg-amber-700 inline-block"></span>Permission Denied</span>
                <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm bg-red-700 inline-block"></span>GPS Disabled</span>
                <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm bg-slate-500 inline-block"></span>Offline</span>
              </div>
              <span id="trk-consented-summary" class="tabular-nums"></span>
            </div>
          </div>

          <div class="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="text-sm font-semibold text-slate-900 font-display">Google Maps Logistics Lookup</h2>
              <span class="text-xs text-slate-500">Grounded with live Google Maps data</span>
            </div>
            <form id="trk-grounding-form" class="flex flex-wrap sm:flex-nowrap gap-2">
              <input id="trk-grounding-input" type="text" required placeholder="e.g., Find two-wheeler service centers or fuel stations near Koramangala, Bengaluru" class="flex-1 min-w-[200px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:border-blue-600 focus:outline-none" />
              <button type="submit" id="trk-grounding-btn" class="px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0">Search Maps Data</button>
            </form>
            <div id="trk-grounding-output" class="hidden space-y-3 pt-2 border-t border-slate-100"></div>
          </div>
        </div>

        <div class="xl:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div class="flex border-b border-slate-200 text-xs font-medium bg-slate-50">
            <button type="button" data-trk-tab="fleet" class="flex-1 py-2.5 px-2 text-center border-b-2 transition-colors whitespace-nowrap">Live Fleet</button>
            <button type="button" data-trk-tab="history" class="flex-1 py-2.5 px-2 text-center border-b-2 transition-colors whitespace-nowrap">History</button>
            <button type="button" data-trk-tab="alerts" class="flex-1 py-2.5 px-2 text-center border-b-2 transition-colors whitespace-nowrap">Alerts <span id="trk-alerts-tab-count" class="font-mono"></span></button>
            ${
              canEdit
                ? `<button type="button" data-trk-tab="pin" class="flex-1 py-2.5 px-2 text-center border-b-2 transition-colors whitespace-nowrap">Pin</button>`
                : ''
            }
          </div>

          <div id="trk-panel-fleet" class="divide-y divide-slate-100 max-h-[540px] overflow-y-auto"></div>

          <div id="trk-panel-history" class="hidden p-4 space-y-3 max-h-[540px] overflow-y-auto">
            <div class="space-y-2.5">
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Rider</label>
                <select id="trk-hist-rider" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                  <option value="">Select rider...</option>
                </select>
              </div>
              <div class="flex gap-2">
                <input id="trk-hist-date" type="date" value="${historyDate}" class="flex-1 px-3 py-1.5 text-sm border border-slate-300 rounded-lg" />
                <button type="button" id="trk-hist-load" class="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap shrink-0">Load Route</button>
              </div>
            </div>
            <div id="trk-hist-output" class="pt-2 border-t border-slate-100 text-xs text-slate-500">
              Select a rider and date to inspect duty sessions, distance travelled, and replay the GPS route on the map.
            </div>
          </div>

          <div id="trk-panel-alerts" class="hidden flex flex-col max-h-[540px]">
            ${
              canEdit
                ? `
                  <div class="px-4 py-2 border-b border-slate-100 flex items-center justify-between text-xs">
                    <span class="text-slate-500">Recent tracking events</span>
                    <button type="button" id="trk-ack-all" class="text-blue-600 hover:text-blue-800 font-medium">Acknowledge All</button>
                  </div>
                `
                : ''
            }
            <div id="trk-alerts-list" class="divide-y divide-slate-100 overflow-y-auto"></div>
          </div>

          ${
            canEdit
              ? `
                <div id="trk-panel-pin" class="hidden p-4 space-y-3">
                  <p class="text-xs text-slate-500 leading-relaxed">Select a consented rider, then click anywhere on the map or use browser GPS to record their hub pin manually.</p>
                  <select id="trk-assign-rider" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                    <option value="">Select consented rider...</option>
                  </select>
                  <input id="trk-assign-label" type="text" placeholder="Optional hub or area label" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
                  <div class="flex gap-2">
                    <button type="button" id="trk-use-gps" class="flex-1 px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg flex items-center justify-center gap-1.5 whitespace-nowrap">${ICONS.locate} Use My GPS</button>
                    <button type="button" id="trk-pin-mode" class="flex-1 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap">Click Map to Pin</button>
                  </div>
                  <div id="trk-pin-hint" class="hidden text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-md px-3 py-2">Pin mode active: click a location on the map inside India.</div>
                </div>
              `
              : ''
          }
        </div>
      </div>
    </div>
  `;

  const mapEl = root.querySelector<HTMLElement>('#trk-map')!;
  const streamEl = root.querySelector<HTMLElement>('#trk-stream-status')!;
  const clearRouteBtn = root.querySelector<HTMLButtonElement>('#trk-clear-route')!;
  const kpiDutyEl = root.querySelector<HTMLElement>('#trk-kpi-duty')!;
  const kpiOnlineEl = root.querySelector<HTMLElement>('#trk-kpi-online')!;
  const kpiOfflineEl = root.querySelector<HTMLElement>('#trk-kpi-offline')!;
  const kpiAlertsEl = root.querySelector<HTMLElement>('#trk-kpi-alerts')!;
  const consentedSummaryEl = root.querySelector<HTMLElement>('#trk-consented-summary')!;
  const fleetPanel = root.querySelector<HTMLElement>('#trk-panel-fleet')!;
  const historyPanel = root.querySelector<HTMLElement>('#trk-panel-history')!;
  const alertsPanel = root.querySelector<HTMLElement>('#trk-panel-alerts')!;
  const pinPanel = root.querySelector<HTMLElement>('#trk-panel-pin');
  const alertsListEl = root.querySelector<HTMLElement>('#trk-alerts-list')!;
  const alertsTabCountEl = root.querySelector<HTMLElement>('#trk-alerts-tab-count')!;
  const clientFilterSel = root.querySelector<HTMLSelectElement>('#trk-client-filter')!;
  const histRiderSel = root.querySelector<HTMLSelectElement>('#trk-hist-rider')!;
  const histDateInput = root.querySelector<HTMLInputElement>('#trk-hist-date')!;
  const histOutputEl = root.querySelector<HTMLElement>('#trk-hist-output')!;
  const assignSel = root.querySelector<HTMLSelectElement>('#trk-assign-rider');
  const assignLabelEl = root.querySelector<HTMLInputElement>('#trk-assign-label');
  const pinHintEl = root.querySelector<HTMLElement>('#trk-pin-hint');

  const clearLiveMarkers = () => {
    for (const m of liveMarkers) m.map = null;
    liveMarkers = [];
  };

  const clearHistoryOverlay = () => {
    for (const m of historyMarkers) m.map = null;
    historyMarkers = [];
    if (historyPolyline) {
      historyPolyline.setMap(null);
      historyPolyline = null;
    }
    currentHistory = null;
    clearRouteBtn.classList.add('hidden');
  };

  const updateStreamStatus = (connected: boolean) => {
    sseConnected = connected;
    streamEl.textContent = connected ? 'Live' : 'Reconnecting...';
    streamEl.className = `text-xs font-medium ${connected ? 'text-emerald-700' : 'text-amber-700'}`;
  };

  const switchTab = (tab: RightTab) => {
    activeTab = tab;
    root.querySelectorAll<HTMLButtonElement>('[data-trk-tab]').forEach((btn) => {
      const isActive = btn.dataset.trkTab === tab;
      btn.className = `flex-1 py-2.5 px-2 text-center border-b-2 transition-colors whitespace-nowrap ${
        isActive
          ? 'border-blue-600 text-blue-700 bg-white font-semibold'
          : 'border-transparent text-slate-600 hover:text-slate-900'
      }`;
    });
    fleetPanel.classList.toggle('hidden', tab !== 'fleet');
    historyPanel.classList.toggle('hidden', tab !== 'history');
    alertsPanel.classList.toggle('hidden', tab !== 'alerts');
    if (pinPanel) pinPanel.classList.toggle('hidden', tab !== 'pin');
  };

  const getFilteredRiders = (): TrackingRiderItem[] => {
    const all = trackingData?.trackedRiders || [];
    const q = searchQuery.trim().toLowerCase();
    return all.filter((r) => {
      if (clientFilter && String(r.clientId) !== clientFilter) return false;
      if (statusFilter === 'on_duty' && r.dutyStatus !== 'on_duty') return false;
      if (statusFilter === 'online' && r.gpsStatus !== 'online') return false;
      if (statusFilter === 'offline' && r.gpsStatus === 'online') return false;
      if (
        statusFilter === 'issue' &&
        r.gpsStatus !== 'gps_disabled' &&
        r.gpsStatus !== 'permission_denied'
      ) {
        return false;
      }
      if (q) {
        const hay = `${r.fullName} ${r.riderCode} ${r.mobile} ${r.clientName} ${r.city || ''} ${r.locationLabel || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  };

  const updateSummaryUi = () => {
    const s = trackingData?.summary;
    if (!s) return;
    kpiDutyEl.textContent = String(s.onDuty ?? 0);
    kpiOnlineEl.textContent = String(s.online ?? 0);
    kpiOfflineEl.textContent = String(s.offline ?? 0);
    kpiAlertsEl.textContent = String(s.unreadAlerts ?? 0);
    alertsTabCountEl.textContent = s.unreadAlerts > 0 ? `(${s.unreadAlerts})` : '';
    consentedSummaryEl.textContent = `${s.consented} consented · ${s.withoutConsent} without consent`;
  };

  const populateRiderDropdowns = () => {
    const consented = trackingData?.trackedRiders || [];
    const optionsHtml =
      '<option value="">Select consented rider...</option>' +
      consented
        .map(
          (r) =>
            `<option value="${r.id}">${escapeHtml(r.fullName)} (${escapeHtml(r.riderCode)}) · ${escapeHtml(r.clientName)}</option>`,
        )
        .join('');

    const prevHist = histRiderSel.value;
    histRiderSel.innerHTML = optionsHtml;
    histRiderSel.value = historyRiderId ? String(historyRiderId) : prevHist;

    if (assignSel) {
      const prevAssign = assignSel.value;
      assignSel.innerHTML = optionsHtml;
      assignSel.value = prevAssign;
    }
  };

  const renderLiveFleetAndMarkers = (fitBounds = false) => {
    if (isDisposed) return;
    const filtered = getFilteredRiders();

    if (filtered.length === 0) {
      fleetPanel.innerHTML = `<div class="px-4 py-8 text-center text-xs text-slate-500">No consented riders match your current filters.</div>`;
    } else {
      fleetPanel.innerHTML = filtered
        .map((r) => {
          const st = gpsStatusLabel(r.gpsStatus);
          const hasCoords = r.lastLat != null && r.lastLng != null;
          return `
            <button type="button" data-focus-rider="${r.id}" class="w-full text-left px-4 py-3 hover:bg-slate-50 transition-colors">
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm font-medium text-slate-900 truncate">${escapeHtml(r.fullName)}</span>
                <span class="text-xs shrink-0 ${st.colorClass}">${st.label}</span>
              </div>
              <div class="flex items-center justify-between gap-2 text-xs text-slate-500 mt-0.5">
                <span class="truncate">${escapeHtml(r.clientName)} · ${escapeHtml(r.riderCode)}</span>
                <span class="shrink-0 ${r.dutyStatus === 'on_duty' ? 'text-emerald-700 font-medium' : 'text-slate-400'}">${r.dutyStatus === 'on_duty' ? 'On Duty' : 'Off Duty'}</span>
              </div>
              <div class="flex items-center justify-between gap-2 text-xs text-slate-400 mt-1 tabular-nums">
                <span class="truncate">${escapeHtml(r.locationLabel || r.city || (hasCoords ? 'GPS fix' : 'No pin yet'))}</span>
                <span class="font-mono shrink-0">${Number(r.todayDistanceKm || 0).toFixed(1)} km · ${formatRelativeTime(r.locationUpdatedAt)}</span>
              </div>
            </button>
          `;
        })
        .join('');
    }

    if (!mapInstance || !mapsLib || currentHistory) return;

    clearLiveMarkers();
    const bounds = new mapsLib.LatLngBounds();
    const markerById = new Map<
      number,
      { marker: google.maps.marker.AdvancedMarkerElement; openInfo: () => void; lat: number; lng: number }
    >();

    for (const r of filtered) {
      if (r.lastLat == null || r.lastLng == null) continue;
      const st = gpsStatusLabel(r.gpsStatus);
      const pin = document.createElement('div');
      pin.style.cssText = `background:${st.hex};color:#fff;padding:4px 8px;border-radius:6px;font-size:11px;font-weight:600;font-family:"DM Sans",sans-serif;box-shadow:0 2px 8px rgba(15,23,42,0.28);border:2px solid #fff;white-space:nowrap;cursor:pointer;`;
      pin.textContent = r.fullName.split(' ')[0] || r.riderCode;

      const marker = new mapsLib.AdvancedMarkerElement({
        map: mapInstance,
        position: { lat: r.lastLat, lng: r.lastLng },
        title: `${r.fullName} (${r.clientName}) — ${st.label}`,
      });
      marker.append(pin);

      const openInfo = () => {
        const kyc = kycStatusLabel(r.kycStatus);
        const speedKmh = r.lastSpeedMps != null ? `${(r.lastSpeedMps * 3.6).toFixed(1)} km/h` : '—';
        const accM = r.lastAccuracyM != null ? `±${Math.round(r.lastAccuracyM)} m` : '—';
        const html = `
          <div style="font-family:'DM Sans',sans-serif;min-width:220px;color:#0f172a;">
            <div style="font-weight:600;font-size:14px;">${escapeHtml(r.fullName)}</div>
            <div style="font-size:12px;color:#475569;margin-top:2px;">${escapeHtml(r.clientName)} · ${escapeHtml(r.riderCode)}</div>
            <div style="font-size:12px;margin-top:6px;">Status: <strong style="color:${st.hex}">${st.label}</strong> · ${r.dutyStatus === 'on_duty' ? 'On Duty' : 'Off Duty'}</div>
            <div style="font-size:12px;margin-top:2px;">Mobile: <span style="font-family:'IBM Plex Mono',monospace;">${escapeHtml(r.mobile)}</span></div>
            <div style="font-size:12px;margin-top:2px;">KYC: <strong>${kyc.label}</strong> · Today: <strong>${Number(r.todayDistanceKm || 0).toFixed(2)} km</strong></div>
            <div style="font-size:11px;color:#64748b;margin-top:4px;">Speed: ${speedKmh} · Accuracy: ${accM}</div>
            <div style="font-size:11px;color:#64748b;margin-top:2px;">${escapeHtml(r.locationLabel || 'Pinned coordinate')} · ${formatRelativeTime(r.locationUpdatedAt)}</div>
            <div style="font-size:11px;color:#94a3b8;margin-top:2px;font-family:'IBM Plex Mono',monospace;">${r.lastLat!.toFixed(5)}, ${r.lastLng!.toFixed(5)}</div>
            <button type="button" id="iw-hist-${r.id}" style="margin-top:8px;width:100%;padding:5px 8px;font-size:11px;font-weight:600;color:#1d4ed8;background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;cursor:pointer;">View Route History</button>
          </div>
        `;
        infoWindow?.setContent(html);
        infoWindow?.open({ anchor: marker, map: mapInstance! });
        window.setTimeout(() => {
          document.getElementById(`iw-hist-${r.id}`)?.addEventListener('click', () => {
            historyRiderId = r.id;
            histRiderSel.value = String(r.id);
            switchTab('history');
            void loadHistoryRoute();
          });
        }, 40);
      };

      pin.addEventListener('click', openInfo);
      marker.addListener('click', openInfo);
      liveMarkers.push(marker);
      bounds.extend({ lat: r.lastLat, lng: r.lastLng });
      markerById.set(r.id, { marker, openInfo, lat: r.lastLat, lng: r.lastLng });
    }

    fleetPanel.querySelectorAll<HTMLButtonElement>('[data-focus-rider]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.focusRider);
        const item = markerById.get(id);
        if (item && mapInstance) {
          mapInstance.panTo({ lat: item.lat, lng: item.lng });
          mapInstance.setZoom(14);
          item.openInfo();
        } else {
          showToast('This rider has no GPS coordinates recorded yet.', 'info');
        }
      });
    });

    if (fitBounds && liveMarkers.length === 1) {
      const only = Array.from(markerById.values())[0];
      mapInstance.setCenter({ lat: only.lat, lng: only.lng });
      mapInstance.setZoom(13);
    } else if (fitBounds && liveMarkers.length > 1) {
      mapInstance.fitBounds(bounds, 60);
    }
  };

  const renderAlertsList = () => {
    if (alertsList.length === 0) {
      alertsListEl.innerHTML = `<div class="px-4 py-8 text-center text-xs text-slate-500">No tracking alerts recorded yet.</div>`;
      return;
    }
    alertsListEl.innerHTML = alertsList
      .map((a) => {
        const sevColor =
          a.severity === 'critical'
            ? 'text-red-700'
            : a.severity === 'warning'
              ? 'text-amber-700'
              : 'text-blue-700';
        return `
          <div class="px-4 py-3 ${a.isAcknowledged ? 'opacity-60' : 'bg-white'}">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="text-xs font-semibold ${sevColor}">${alertTypeLabel(a.alertType)}</div>
                <div class="text-xs text-slate-800 mt-0.5 leading-snug">${escapeHtml(a.message)}</div>
                <div class="text-[11px] text-slate-400 mt-1 tabular-nums">${escapeHtml(a.clientName || '—')} · ${formatRelativeTime(a.createdAt)}</div>
              </div>
              ${
                canEdit && !a.isAcknowledged
                  ? `<button type="button" data-ack-id="${a.id}" class="text-[11px] font-medium text-blue-600 hover:text-blue-800 shrink-0">Ack</button>`
                  : `<span class="text-[11px] text-slate-400 shrink-0">${a.isAcknowledged ? 'Done' : ''}</span>`
              }
            </div>
          </div>
        `;
      })
      .join('');

    alertsListEl.querySelectorAll<HTMLButtonElement>('[data-ack-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.ackId);
        try {
          await api.ackTrackingAlert(id);
          const item = alertsList.find((x) => x.id === id);
          if (item) item.isAcknowledged = true;
          if (trackingData && trackingData.summary.unreadAlerts > 0) {
            trackingData.summary.unreadAlerts -= 1;
            updateSummaryUi();
          }
          renderAlertsList();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to acknowledge alert.', 'error');
        }
      });
    });
  };

  const loadHistoryRoute = async () => {
    const rId = Number(histRiderSel.value || historyRiderId || 0);
    const d = histDateInput.value || getTodayIso();
    if (!rId) {
      showToast('Select a rider to load route history.', 'info');
      return;
    }
    historyRiderId = rId;
    historyDate = d;
    histOutputEl.innerHTML = `<div class="py-4 text-center text-xs text-slate-500">Loading route history...</div>`;

    try {
      const data = await api.getRiderHistory(rId, d);
      clearHistoryOverlay();
      clearLiveMarkers();
      currentHistory = data;
      clearRouteBtn.classList.remove('hidden');

      const sessionsHtml = data.sessions.length
        ? data.sessions
            .map(
              (s) => `
                <div class="border border-slate-200 rounded-lg p-2.5 space-y-1 text-xs">
                  <div class="flex items-center justify-between">
                    <span class="font-medium text-slate-900">${s.status === 'active' ? 'Active Duty' : 'Completed Shift'}</span>
                    <span class="font-mono text-slate-700 tabular-nums">${Number(s.distanceKm || 0).toFixed(2)} km</span>
                  </div>
                  <div class="text-slate-500 tabular-nums">${formatDateTime(s.startedAt)} → ${s.endedAt ? formatDateTime(s.endedAt) : 'Ongoing'}</div>
                  <div class="text-[11px] text-slate-400 tabular-nums">${s.pingCount} pings recorded</div>
                </div>
              `,
            )
            .join('')
        : `<div class="text-xs text-slate-500">No duty sessions recorded on ${escapeHtml(d)}.</div>`;

      histOutputEl.innerHTML = `
        <div class="space-y-3">
          <div class="flex items-center justify-between border-b border-slate-100 pb-2">
            <div>
              <div class="font-semibold text-slate-900">${escapeHtml(data.rider.fullName)}</div>
              <div class="text-[11px] text-slate-500">${escapeHtml(data.rider.clientName)} · ${escapeHtml(data.date)}</div>
            </div>
            <div class="text-right">
              <div class="font-mono text-sm font-semibold text-slate-900 tabular-nums">${Number(data.totalDistanceKm || 0).toFixed(2)} km</div>
              <div class="text-[11px] text-slate-400 tabular-nums">${data.points.length} GPS points</div>
            </div>
          </div>
          <div class="space-y-2">${sessionsHtml}</div>
        </div>
      `;

      if (mapInstance && mapsLib && data.points.length > 0) {
        const path = data.points.map((p) => ({ lat: p.lat, lng: p.lng }));
        historyPolyline = new mapsLib.Polyline({
          path,
          geodesic: true,
          strokeColor: '#2563eb',
          strokeOpacity: 0.9,
          strokeWeight: 4,
          map: mapInstance,
        });

        const bounds = new mapsLib.LatLngBounds();
        for (const pt of path) bounds.extend(pt);

        const makeDot = (label: string, bg: string) => {
          const el = document.createElement('div');
          el.style.cssText = `background:${bg};color:#fff;padding:3px 7px;border-radius:6px;font-size:10px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 6px rgba(15,23,42,0.3);`;
          el.textContent = label;
          return el;
        };

        const startPt = data.points[0];
        const endPt = data.points[data.points.length - 1];
        const startMarker = new mapsLib.AdvancedMarkerElement({
          map: mapInstance,
          position: { lat: startPt.lat, lng: startPt.lng },
          title: `Start: ${formatDateTime(startPt.recordedAt)}`,
        });
        startMarker.append(makeDot('Start', '#15803d'));
        historyMarkers.push(startMarker);

        if (data.points.length > 1) {
          const endMarker = new mapsLib.AdvancedMarkerElement({
            map: mapInstance,
            position: { lat: endPt.lat, lng: endPt.lng },
            title: `End: ${formatDateTime(endPt.recordedAt)}`,
          });
          endMarker.append(makeDot('End', '#b91c1c'));
          historyMarkers.push(endMarker);
        }

        if (data.points.length === 1) {
          mapInstance.setCenter({ lat: startPt.lat, lng: startPt.lng });
          mapInstance.setZoom(14);
        } else {
          mapInstance.fitBounds(bounds, 60);
        }
      }
    } catch (err) {
      histOutputEl.innerHTML = `<div class="text-xs text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Unable to load route history.')}</div>`;
    }
  };

  const loadAllData = async (fitBounds = false) => {
    try {
      const [tracking, clientsRes, alertsRes] = await Promise.all([
        api.getTrackingRiders(),
        allClients.length ? Promise.resolve({ clients: allClients }) : api.listClients(),
        api.listTrackingAlerts(false),
      ]);
      if (isDisposed) return;
      trackingData = tracking;
      allClients = clientsRes.clients;
      alertsList = alertsRes.alerts;

      if (clientFilterSel.options.length <= 1 && allClients.length > 0) {
        clientFilterSel.innerHTML =
          '<option value="">All Clients</option>' +
          allClients
            .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
            .join('');
      }

      updateSummaryUi();
      populateRiderDropdowns();
      renderLiveFleetAndMarkers(fitBounds);
      renderAlertsList();
    } catch (err) {
      if (!isDisposed) {
        showToast(err instanceof Error ? err.message : 'Unable to load tracking data.', 'error');
      }
    }
  };

  const handleStreamEvent = (ev: TrackingStreamEvent) => {
    if (isDisposed || ev.type === 'connected') return;

    if (ev.type === 'alert' && ev.payload) {
      void api.listTrackingAlerts(false).then((res) => {
        if (isDisposed) return;
        alertsList = res.alerts;
        if (trackingData) {
          trackingData.summary.unreadAlerts = alertsList.filter((a) => !a.isAcknowledged).length;
          updateSummaryUi();
        }
        renderAlertsList();
      });
      return;
    }

    if (!trackingData || !ev.riderId) return;
    const rider = trackingData.trackedRiders.find((r) => r.id === ev.riderId);
    if (!rider) {
      // Refresh if a newly consented rider appeared
      void loadAllData(false);
      return;
    }

    const p = ev.payload || {};
    if (typeof p.lat === 'number') rider.lastLat = p.lat;
    if (typeof p.lng === 'number') rider.lastLng = p.lng;
    if (typeof p.accuracyM === 'number') rider.lastAccuracyM = p.accuracyM;
    if (typeof p.speedMps === 'number') rider.lastSpeedMps = p.speedMps;
    if (typeof p.heading === 'number') rider.lastHeading = p.heading;
    if (typeof p.locationLabel === 'string') rider.locationLabel = p.locationLabel;
    if (typeof p.locationUpdatedAt === 'string') rider.locationUpdatedAt = p.locationUpdatedAt;
    if (typeof p.gpsStatus === 'string') rider.gpsStatus = p.gpsStatus as TrackingRiderItem['gpsStatus'];
    if (typeof p.dutyStatus === 'string') rider.dutyStatus = p.dutyStatus as TrackingRiderItem['dutyStatus'];
    if (typeof p.sessionDistanceKm === 'number') rider.todayDistanceKm = p.sessionDistanceKm;

    trackingData.summary.onDuty = trackingData.trackedRiders.filter((r) => r.dutyStatus === 'on_duty').length;
    trackingData.summary.online = trackingData.trackedRiders.filter((r) => r.gpsStatus === 'online').length;
    trackingData.summary.offline = trackingData.trackedRiders.filter((r) => r.gpsStatus !== 'online').length;

    updateSummaryUi();
    renderLiveFleetAndMarkers(false);
  };

  // Wire tabs
  switchTab('fleet');
  root.querySelectorAll<HTMLButtonElement>('[data-trk-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.trkTab as RightTab);
    });
  });

  // Wire filters
  root.querySelector('#trk-search')?.addEventListener('input', (e) => {
    searchQuery = (e.currentTarget as HTMLInputElement).value;
    renderLiveFleetAndMarkers(false);
  });
  clientFilterSel.addEventListener('change', () => {
    clientFilter = clientFilterSel.value;
    renderLiveFleetAndMarkers(true);
  });
  root.querySelector('#trk-status-filter')?.addEventListener('change', (e) => {
    statusFilter = (e.currentTarget as HTMLSelectElement).value as typeof statusFilter;
    renderLiveFleetAndMarkers(false);
  });

  // Wire History controls
  root.querySelector('#trk-hist-load')?.addEventListener('click', () => {
    void loadHistoryRoute();
  });
  clearRouteBtn.addEventListener('click', () => {
    clearHistoryOverlay();
    renderLiveFleetAndMarkers(true);
  });

  // Wire Alerts ack all
  root.querySelector('#trk-ack-all')?.addEventListener('click', async () => {
    try {
      const res = await api.ackAllTrackingAlerts();
      alertsList.forEach((a) => {
        a.isAcknowledged = true;
      });
      if (trackingData) {
        trackingData.summary.unreadAlerts = 0;
        updateSummaryUi();
      }
      renderAlertsList();
      showToast(`Acknowledged ${res.acknowledgedCount} alerts.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to acknowledge alerts.', 'error');
    }
  });

  // Wire Retention settings modal
  root.querySelector('#trk-retention-btn')?.addEventListener('click', async () => {
    try {
      const { retentionDays } = await api.getTrackingSettings();
      openModal({
        title: 'Location History Retention',
        subtitle: 'Configure how long GPS pings are retained in Cloud SQL.',
        maxWidthClass: 'max-w-md',
        bodyHtml: `
          <div class="space-y-4">
            <div>
              <label for="ret-days" class="block text-xs font-medium text-slate-700 mb-1.5">Retention Period (7–365 days)</label>
              <input id="ret-days" type="number" min="7" max="365" value="${retentionDays}" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums" />
            </div>
            <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <button type="button" id="ret-purge-now" class="px-3 py-2 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-lg">Purge Expired Now</button>
              <button type="button" id="ret-save" class="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg">Save Setting</button>
            </div>
          </div>
        `,
        onMount: (overlay, close) => {
          overlay.querySelector('#ret-save')?.addEventListener('click', async () => {
            const val = Number(overlay.querySelector<HTMLInputElement>('#ret-days')!.value);
            try {
              const saved = await api.updateTrackingSettings(val);
              showToast(`Retention updated to ${saved.retentionDays} days.`, 'success');
              close();
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Unable to save retention.', 'error');
            }
          });
          overlay.querySelector('#ret-purge-now')?.addEventListener('click', async () => {
            try {
              const res = await api.purgeTrackingHistory();
              showToast(`Purged ${res.deletedCount} expired GPS pings.`, 'info');
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Unable to purge history.', 'error');
            }
          });
        },
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load retention settings.', 'error');
    }
  });

  // Wire Refresh & Center India
  root.querySelector('#trk-fit-india')?.addEventListener('click', () => {
    mapInstance?.panTo(INDIA_CENTER);
    mapInstance?.setZoom(5);
  });
  root.querySelector('#trk-refresh')?.addEventListener('click', () => {
    void loadAllData(false);
  });

  // Wire Manual Pin Controls
  root.querySelector('#trk-pin-mode')?.addEventListener('click', () => {
    if (!assignSel?.value) {
      showToast('Select a consented rider first.', 'info');
      return;
    }
    pinMode = !pinMode;
    pinHintEl?.classList.toggle('hidden', !pinMode);
  });
  root.querySelector('#trk-use-gps')?.addEventListener('click', () => {
    const riderId = Number(assignSel?.value || 0);
    if (!riderId) {
      showToast('Select a consented rider first.', 'info');
      return;
    }
    if (!navigator.geolocation) {
      showToast('Geolocation is not available in this browser.', 'error');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await api.updateRiderLocation(riderId, {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            locationLabel: assignLabelEl?.value.trim() || 'Live GPS check-in',
            locationSource: 'gps',
          });
          showToast('Saved live GPS coordinates.', 'success');
          await loadAllData(false);
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to save GPS coordinates.', 'error');
        }
      },
      (geoErr) => showToast(geoErr.message || 'Location permission denied.', 'error'),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  });

  // Initialize Google Maps
  void (async () => {
    try {
      mapsLib = await loadGoogleMapsLibraries();
      if (isDisposed) return;
      mapEl.textContent = '';
      mapInstance = new mapsLib.Map(mapEl, {
        center: INDIA_CENTER,
        zoom: 5,
        mapId: 'DEMO_MAP_ID',
        internalUsageAttributionIds: [GMP_ATTRIBUTION_ID],
        streetViewControl: false,
        mapTypeControl: true,
        fullscreenControl: true,
      });
      infoWindow = new mapsLib.InfoWindow();
      sessionToken = new mapsLib.AutocompleteSessionToken();

      mapInstance.addListener('click', async (ev: google.maps.MapMouseEvent) => {
        if (!pinMode || !ev.latLng) return;
        const riderId = Number(assignSel?.value || 0);
        if (!riderId) {
          showToast('Select a consented rider first.', 'info');
          return;
        }
        const lat = ev.latLng.lat();
        const lng = ev.latLng.lng();
        try {
          await api.updateRiderLocation(riderId, {
            lat,
            lng,
            locationLabel: assignLabelEl?.value.trim() || `Pinned (${lat.toFixed(3)}, ${lng.toFixed(3)})`,
            locationSource: 'map_pin',
          });
          pinMode = false;
          pinHintEl?.classList.add('hidden');
          showToast('Rider location pinned and saved.', 'success');
          await loadAllData(false);
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to save location.', 'error');
        }
      });

      if (trackingData) {
        renderLiveFleetAndMarkers(true);
      }
    } catch (err) {
      if (!isDisposed) {
        mapEl.innerHTML = `<div class="p-6 text-center text-sm text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Unable to initialize Google Maps.')}</div>`;
      }
    }
  })();

  // Places API (New) Autocomplete search
  const placeInput = root.querySelector<HTMLInputElement>('#trk-place-search')!;
  const placeResults = root.querySelector<HTMLElement>('#trk-place-results')!;
  let acTimer: number | undefined;
  let acLatchedError = false;

  placeInput.addEventListener('input', () => {
    const q = placeInput.value.trim();
    clearTimeout(acTimer);
    if (!q || q.length < 3 || !mapsLib || acLatchedError) {
      placeResults.classList.add('hidden');
      return;
    }
    acTimer = window.setTimeout(async () => {
      try {
        if (!sessionToken) sessionToken = new mapsLib!.AutocompleteSessionToken();
        const { suggestions } = await mapsLib!.AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input: q,
          includedRegionCodes: ['in'],
          sessionToken,
        });
        if (!suggestions.length) {
          placeResults.classList.add('hidden');
          return;
        }
        placeResults.innerHTML = suggestions
          .slice(0, 5)
          .map((s, idx) => {
            const pred = s.placePrediction;
            if (!pred) return '';
            return `<button type="button" data-ac-idx="${idx}" class="w-full text-left px-3 py-2 text-xs hover:bg-slate-50 border-b border-slate-100 last:border-b-0">${escapeHtml(pred.text.toString())}</button>`;
          })
          .join('');
        placeResults.classList.remove('hidden');

        placeResults.querySelectorAll<HTMLButtonElement>('[data-ac-idx]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const s = suggestions[Number(btn.dataset.acIdx)];
            const pred = s?.placePrediction;
            if (!pred) return;
            try {
              const place = pred.toPlace();
              await place.fetchFields({ fields: ['location', 'displayName', 'formattedAddress'] });
              sessionToken = new mapsLib!.AutocompleteSessionToken();
              if (place.location && mapInstance) {
                mapInstance.panTo(place.location);
                mapInstance.setZoom(13);
              }
              placeInput.value = place.displayName || pred.text.toString();
              if (assignLabelEl) assignLabelEl.value = place.formattedAddress || placeInput.value;
              placeResults.classList.add('hidden');
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Unable to fetch place details.', 'error');
            }
          });
        });
      } catch (err) {
        console.error('Autocomplete error:', err);
        const msg = String(err);
        if (msg.includes('429') || msg.includes('OVER_QUERY_LIMIT') || msg.includes('RESOURCE_EXHAUSTED')) {
          acLatchedError = true;
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        placeResults.classList.add('hidden');
      }
    }, 300);
  });

  // Google Maps Grounding Q&A via server-side Gemini
  const groundingForm = root.querySelector<HTMLFormElement>('#trk-grounding-form')!;
  const groundingInput = root.querySelector<HTMLInputElement>('#trk-grounding-input')!;
  const groundingBtn = root.querySelector<HTMLButtonElement>('#trk-grounding-btn')!;
  const groundingOut = root.querySelector<HTMLElement>('#trk-grounding-output')!;

  groundingForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const query = groundingInput.value.trim();
    if (!query) return;
    groundingBtn.disabled = true;
    groundingBtn.textContent = 'Searching...';
    groundingOut.classList.remove('hidden');
    groundingOut.innerHTML = `<div class="text-xs text-slate-500">Querying live Google Maps data...</div>`;

    const center = mapInstance?.getCenter();
    try {
      const res = await api.queryMapsGrounding({
        query,
        latitude: center ? center.lat() : INDIA_CENTER.lat,
        longitude: center ? center.lng() : INDIA_CENTER.lng,
      });

      const placesHtml = res.places.length
        ? `
          <div class="pt-3 border-t border-slate-100 space-y-2">
            <div class="text-xs font-medium text-slate-500">Google Maps Places</div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
              ${res.places
                .map(
                  (p) => `
                    <a href="${escapeHtml(sanitizeHref(p.url))}" target="_blank" rel="noopener noreferrer" class="block border border-slate-200 hover:border-blue-300 rounded-lg p-2.5 text-xs transition-colors">
                      <div class="font-medium text-blue-700 flex items-center justify-between gap-2">
                        <span class="truncate">${escapeHtml(p.name)}</span>
                        ${ICONS.external}
                      </div>
                      ${
                        p.reviewSnippets.length
                          ? `<div class="text-slate-500 mt-1 line-clamp-2">${escapeHtml(p.reviewSnippets[0])}</div>`
                          : ''
                      }
                    </a>
                  `,
                )
                .join('')}
            </div>
          </div>
        `
        : '';

      groundingOut.innerHTML = `
        <div class="prose-ops">${renderSafeMarkdown(res.answer)}</div>
        ${placesHtml}
      `;
    } catch (err) {
      groundingOut.innerHTML = `<div class="text-xs text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Unable to query Google Maps data.')}</div>`;
    } finally {
      groundingBtn.disabled = false;
      groundingBtn.textContent = 'Search Maps Data';
    }
  });

  // Load initial data & subscribe to real-time SSE stream
  void loadAllData(true);
  subscribeTrackingStream(handleStreamEvent, updateStreamStatus, streamAbort.signal);

  // Refresh relative timestamps every 15s
  relTimer = window.setInterval(() => {
    if (!isDisposed && activeTab === 'fleet' && !currentHistory && sseConnected) {
      renderLiveFleetAndMarkers(false);
    }
  }, 15_000);

  return () => {
    isDisposed = true;
    streamAbort.abort();
    clearTimeout(acTimer);
    if (relTimer != null) window.clearInterval(relTimer);
    clearLiveMarkers();
    clearHistoryOverlay();
  };
}
