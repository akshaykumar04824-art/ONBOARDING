import type { RiderAppProfile } from '../types.ts';
import { escapeHtml, formatRelativeTime, gpsStatusLabel, ICONS } from '../utils.ts';
import { showToast } from '../ui/feedback.ts';

const RIDER_TOKEN_KEY = 'data_rider_token';
const PING_INTERVAL_MS = 12_000;

interface OtpRequestResponse {
  ok: boolean;
  riderCode: string;
  fullName: string;
  mobileMasked: string;
  expiresInSeconds: number;
  previewOtp?: string;
  smsConfigured: boolean;
}

function getRiderToken(): string {
  try {
    return localStorage.getItem(RIDER_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function setRiderToken(token: string): void {
  try {
    if (token) {
      localStorage.setItem(RIDER_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(RIDER_TOKEN_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

async function riderFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const token = getRiderToken();
  const headers = new Headers(options.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      (data as { error?: string }).error || `Request failed (${res.status})`,
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

function isWithinIndiaBounds(lat: number, lng: number): boolean {
  return lat >= 6 && lat <= 38 && lng >= 68 && lng <= 98;
}

export function renderRiderTracker(rootEl: HTMLElement): () => void {
  let profile: RiderAppProfile | null = null;
  let pendingIdentifier = '';
  let otpMeta: OtpRequestResponse | null = null;
  let watchId: number | null = null;
  let pingTimer: number | null = null;
  let clockTimer: number | null = null;
  let wakeLock: { release: () => Promise<void> } | null = null;
  let lastCoords: {
    lat: number;
    lng: number;
    accuracyM: number | null;
    speedMps: number | null;
    heading: number | null;
  } | null = null;
  let lastSentAt: string | null = null;
  let sessionPings = 0;
  let gpsErrorNote = '';
  let lastReportedStatus = '';
  let isDisposed = false;

  const stopTrackingLoops = () => {
    if (watchId != null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    if (pingTimer != null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
    if (clockTimer != null) {
      window.clearInterval(clockTimer);
      clockTimer = null;
    }
    if (wakeLock) {
      void wakeLock.release().catch(() => {});
      wakeLock = null;
    }
  };

  const requestWakeLock = async () => {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
      };
      if (nav.wakeLock && !wakeLock) {
        wakeLock = await nav.wakeLock.request('screen');
      }
    } catch {
      // Optional enhancement; ignore unsupported browsers
    }
  };

  const reportGpsStatus = async (
    status: 'gps_disabled' | 'permission_denied' | 'offline' | 'online',
    message = '',
  ) => {
    if (lastReportedStatus === status && !message) return;
    lastReportedStatus = status;
    try {
      await riderFetch('/api/rider-app/gps-status', {
        method: 'POST',
        body: JSON.stringify({ status, message }),
      });
      if (profile) {
        profile.rider.gpsStatus = status;
        updateTelemetryDom();
      }
    } catch {
      // Non-fatal
    }
  };

  const sendLocationPing = async (coords = lastCoords) => {
    if (!coords || !profile || profile.rider.dutyStatus !== 'on_duty' || isDisposed) return;
    if (!isWithinIndiaBounds(coords.lat, coords.lng)) {
      gpsErrorNote = `Current device coordinates (${coords.lat.toFixed(3)}, ${coords.lng.toFixed(3)}) are outside India bounds (lat 6–38, lng 68–98).`;
      updateTelemetryDom();
      return;
    }
    try {
      const res = await riderFetch<{
        ok: boolean;
        recordedAt: string;
        distanceKm: number;
        pingCount: number;
      }>('/api/rider-app/location', {
        method: 'POST',
        body: JSON.stringify({
          lat: coords.lat,
          lng: coords.lng,
          accuracyM: coords.accuracyM,
          speedMps: coords.speedMps,
          heading: coords.heading,
          label: 'Live mobile GPS',
        }),
      });
      lastSentAt = res.recordedAt;
      sessionPings = res.pingCount;
      gpsErrorNote = '';
      lastReportedStatus = 'online';
      if (profile) {
        profile.rider.gpsStatus = 'online';
        profile.rider.lastLat = coords.lat;
        profile.rider.lastLng = coords.lng;
        profile.rider.lastAccuracyM = coords.accuracyM;
        profile.rider.lastSpeedMps = coords.speedMps;
        profile.rider.locationUpdatedAt = res.recordedAt;
        profile.todayDistanceKm = res.distanceKm;
      }
      updateTelemetryDom();
    } catch (err) {
      if ((err as { status?: number }).status === 401) {
        setRiderToken('');
        stopTrackingLoops();
        profile = null;
        renderLoginScreen('Session expired. Please sign in again.');
        return;
      }
      gpsErrorNote = err instanceof Error ? err.message : 'Unable to send GPS ping.';
      updateTelemetryDom();
    }
  };

  const startTrackingLoops = () => {
    stopTrackingLoops();
    if (!navigator.geolocation) {
      gpsErrorNote = 'GPS geolocation is not supported on this device/browser.';
      void reportGpsStatus('gps_disabled', 'Browser lacks geolocation support.');
      updateTelemetryDom();
      return;
    }

    void requestWakeLock();

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const nextCoords = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyM: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
          speedMps:
            pos.coords.speed != null && Number.isFinite(pos.coords.speed) && pos.coords.speed >= 0
              ? pos.coords.speed
              : null,
          heading:
            pos.coords.heading != null && Number.isFinite(pos.coords.heading) && pos.coords.heading >= 0
              ? pos.coords.heading
              : null,
        };
        const isFirst = !lastCoords;
        lastCoords = nextCoords;
        gpsErrorNote = '';
        updateTelemetryDom();
        if (isFirst) {
          void sendLocationPing(nextCoords);
        }
      },
      (geoErr) => {
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          gpsErrorNote = 'Location permission denied. Enable GPS permission in browser settings and retry.';
          void reportGpsStatus('permission_denied', 'Rider denied browser GPS permission.');
        } else {
          gpsErrorNote = 'GPS signal unavailable. Ensure device location/GPS is turned ON.';
          void reportGpsStatus('gps_disabled', geoErr.message || 'GPS signal unavailable.');
        }
        updateTelemetryDom();
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 },
    );

    pingTimer = window.setInterval(() => {
      void sendLocationPing();
    }, PING_INTERVAL_MS);

    clockTimer = window.setInterval(() => {
      const relEl = rootEl.querySelector('#rt-last-updated');
      if (relEl) {
        relEl.textContent = formatRelativeTime(lastSentAt || profile?.rider.locationUpdatedAt);
      }
    }, 5000);
  };

  const updateTelemetryDom = () => {
    if (!profile) return;
    const gpsEl = rootEl.querySelector('#rt-gps-status');
    const latLngEl = rootEl.querySelector('#rt-latlng');
    const accEl = rootEl.querySelector('#rt-accuracy');
    const speedEl = rootEl.querySelector('#rt-speed');
    const distEl = rootEl.querySelector('#rt-distance');
    const pingsEl = rootEl.querySelector('#rt-pings');
    const lastEl = rootEl.querySelector('#rt-last-updated');
    const errEl = rootEl.querySelector('#rt-gps-error');

    const st = gpsStatusLabel(profile.rider.gpsStatus);
    if (gpsEl) {
      gpsEl.textContent = st.label;
      gpsEl.className = `text-sm font-semibold ${st.colorClass}`;
    }
    const lat = lastCoords?.lat ?? profile.rider.lastLat;
    const lng = lastCoords?.lng ?? profile.rider.lastLng;
    if (latLngEl) {
      latLngEl.textContent = lat != null && lng != null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : 'Waiting for fix...';
    }
    const acc = lastCoords?.accuracyM ?? profile.rider.lastAccuracyM;
    if (accEl) {
      accEl.textContent = acc != null ? `±${Math.round(acc)} m` : '—';
    }
    const spd = lastCoords?.speedMps ?? profile.rider.lastSpeedMps;
    if (speedEl) {
      speedEl.textContent = spd != null ? `${(spd * 3.6).toFixed(1)} km/h` : '0.0 km/h';
    }
    if (distEl) {
      distEl.textContent = `${Number(profile.todayDistanceKm || 0).toFixed(2)} km`;
    }
    if (pingsEl) {
      pingsEl.textContent = String(sessionPings || profile.activeSession?.pingCount || 0);
    }
    if (lastEl) {
      lastEl.textContent = formatRelativeTime(lastSentAt || profile.rider.locationUpdatedAt);
    }
    if (errEl) {
      errEl.textContent = gpsErrorNote;
      errEl.classList.toggle('hidden', !gpsErrorNote);
    }
  };

  const renderShellHeader = (showLogout = false) => `
    <header class="bg-slate-900 text-white px-4 py-3.5 flex items-center justify-between sticky top-0 z-20">
      <div class="flex items-center gap-2.5">
        <span class="font-display font-bold tracking-tight text-base">DATA</span>
        <span class="text-slate-400 text-xs">· Rider Duty GPS</span>
      </div>
      <div class="flex items-center gap-3">
        <a href="/" class="text-xs text-slate-300 hover:text-white whitespace-nowrap">Admin Portal</a>
        ${
          showLogout
            ? `<button type="button" id="rt-signout" class="text-xs text-slate-300 hover:text-white whitespace-nowrap">Sign Out</button>`
            : ''
        }
      </div>
    </header>
  `;

  const renderLoginScreen = (errorMsg = '') => {
    stopTrackingLoops();
    rootEl.innerHTML = `
      <div class="min-h-screen bg-slate-50 flex flex-col">
        ${renderShellHeader(false)}
        <main class="flex-1 flex items-center justify-center p-4">
          <div class="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div>
              <h1 class="text-xl font-semibold text-slate-900 font-display tracking-tight">Rider Sign In</h1>
              <p class="text-sm text-slate-500 mt-1">Sign in with your registered mobile number or Rider ID to start duty GPS tracking.</p>
            </div>
            ${
              errorMsg
                ? `<div class="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5">${escapeHtml(errorMsg)}</div>`
                : ''
            }
            ${
              !otpMeta
                ? `
                  <form id="rt-req-form" class="space-y-4">
                    <div>
                      <label for="rt-identifier" class="block text-xs font-medium text-slate-700 mb-1.5">Mobile Number or Rider ID</label>
                      <input id="rt-identifier" type="text" required autocomplete="tel" placeholder="e.g. 9876543210 or RDR-0001" value="${escapeHtml(pendingIdentifier)}" class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:border-blue-600 focus:outline-none" />
                    </div>
                    <button type="submit" id="rt-req-btn" class="w-full py-2.5 px-4 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors">Send Verification OTP</button>
                  </form>
                `
                : `
                  <div class="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5 space-y-1">
                    <div>Rider: <strong class="text-slate-900">${escapeHtml(otpMeta.fullName)}</strong> (${escapeHtml(otpMeta.riderCode)})</div>
                    <div>Registered Mobile: <span class="font-mono">${escapeHtml(otpMeta.mobileMasked)}</span></div>
                  </div>
                  ${
                    !otpMeta.smsConfigured && otpMeta.previewOtp
                      ? `
                        <div class="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5">
                          <div class="font-semibold">Preview Verification Code</div>
                          <div class="mt-0.5">SMS gateway is not configured in this environment. Use OTP <span class="font-mono font-bold text-sm tracking-widest text-slate-900">${escapeHtml(otpMeta.previewOtp)}</span> (expires in 5 minutes).</div>
                        </div>
                      `
                      : ''
                  }
                  <form id="rt-verify-form" class="space-y-4">
                    <div>
                      <label for="rt-otp" class="block text-xs font-medium text-slate-700 mb-1.5">Enter 6-Digit OTP</label>
                      <input id="rt-otp" type="text" inputmode="numeric" maxlength="6" pattern="\\d{6}" required placeholder="000000" value="${escapeHtml(otpMeta.previewOtp || '')}" class="w-full px-3.5 py-2.5 text-center font-mono text-lg tracking-widest border border-slate-300 rounded-lg focus:border-blue-600 focus:outline-none" />
                    </div>
                    <button type="submit" id="rt-verify-btn" class="w-full py-2.5 px-4 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors">Verify &amp; Continue</button>
                    <div class="flex items-center justify-between text-xs pt-1">
                      <button type="button" id="rt-change-id" class="text-slate-600 hover:text-slate-900">Change Number / ID</button>
                      <button type="button" id="rt-resend-otp" class="text-blue-600 hover:text-blue-800 font-medium">Resend OTP</button>
                    </div>
                  </form>
                `
            }
            <div class="pt-3 border-t border-slate-100 text-xs text-slate-500 flex items-center gap-2">
              ${ICONS.lock}
              <span>GPS is only shared after your consent and while you are on active duty.</span>
            </div>
          </div>
        </main>
      </div>
    `;

    rootEl.querySelector('#rt-req-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = rootEl.querySelector<HTMLInputElement>('#rt-identifier')!;
      const btn = rootEl.querySelector<HTMLButtonElement>('#rt-req-btn')!;
      pendingIdentifier = input.value.trim();
      btn.disabled = true;
      btn.textContent = 'Requesting OTP...';
      try {
        otpMeta = await riderFetch<OtpRequestResponse>('/api/rider-app/otp/request', {
          method: 'POST',
          body: JSON.stringify({ identifier: pendingIdentifier }),
        });
        renderLoginScreen();
      } catch (err) {
        renderLoginScreen(err instanceof Error ? err.message : 'Unable to send OTP.');
      }
    });

    rootEl.querySelector('#rt-change-id')?.addEventListener('click', () => {
      otpMeta = null;
      renderLoginScreen();
    });

    rootEl.querySelector('#rt-resend-otp')?.addEventListener('click', async () => {
      try {
        otpMeta = await riderFetch<OtpRequestResponse>('/api/rider-app/otp/request', {
          method: 'POST',
          body: JSON.stringify({ identifier: pendingIdentifier }),
        });
        showToast('New OTP generated.', 'success');
        renderLoginScreen();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to resend OTP.', 'error');
      }
    });

    rootEl.querySelector('#rt-verify-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const otpInput = rootEl.querySelector<HTMLInputElement>('#rt-otp')!;
      const btn = rootEl.querySelector<HTMLButtonElement>('#rt-verify-btn')!;
      btn.disabled = true;
      btn.textContent = 'Verifying...';
      try {
        const res = await riderFetch<{ token: string; profile: RiderAppProfile }>(
          '/api/rider-app/otp/verify',
          {
            method: 'POST',
            body: JSON.stringify({ identifier: pendingIdentifier, otp: otpInput.value.trim() }),
          },
        );
        setRiderToken(res.token);
        otpMeta = null;
        profile = res.profile;
        renderCurrentState();
      } catch (err) {
        renderLoginScreen(err instanceof Error ? err.message : 'OTP verification failed.');
      }
    });
  };

  const renderConsentScreen = () => {
    if (!profile) return;
    stopTrackingLoops();
    rootEl.innerHTML = `
      <div class="min-h-screen bg-slate-50 flex flex-col">
        ${renderShellHeader(true)}
        <main class="flex-1 flex items-center justify-center p-4">
          <div class="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div class="text-xs font-semibold text-blue-700">GPS Permission &amp; Consent</div>
            <h1 class="text-xl font-semibold text-slate-900 font-display tracking-tight">Allow live duty location tracking</h1>
            <p class="text-sm text-slate-600 leading-relaxed">
              Hello <strong class="text-slate-900">${escapeHtml(profile.rider.fullName)}</strong> (${escapeHtml(profile.rider.riderCode)}).
              Before starting duty for <strong>${escapeHtml(profile.rider.clientName)}</strong>, please confirm that you consent to share your live GPS location during active duty hours.
            </p>
            <ul class="space-y-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
              <li>• Updates every 12 seconds only while you are On Duty.</li>
              <li>• Tracking stops immediately when you press End Duty.</li>
              <li>• Visible only to authorized Operations Managers.</li>
              <li>• You can revoke consent anytime from this screen.</li>
            </ul>
            <button type="button" id="rt-grant-consent" class="w-full py-2.5 px-4 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors">Allow GPS Tracking &amp; Continue</button>
          </div>
        </main>
      </div>
    `;

    rootEl.querySelector('#rt-signout')?.addEventListener('click', handleSignOut);
    rootEl.querySelector('#rt-grant-consent')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = 'Saving consent...';
      try {
        profile = await riderFetch<RiderAppProfile>('/api/rider-app/consent', {
          method: 'POST',
          body: JSON.stringify({ trackingConsent: true }),
        });
        showToast('GPS consent saved.', 'success');
        renderCurrentState();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = 'Allow GPS Tracking & Continue';
        showToast(err instanceof Error ? err.message : 'Unable to save consent.', 'error');
      }
    });
  };

  const renderDutyScreen = () => {
    if (!profile) return;
    const onDuty = profile.rider.dutyStatus === 'on_duty';
    const st = gpsStatusLabel(profile.rider.gpsStatus);

    rootEl.innerHTML = `
      <div class="min-h-screen bg-slate-50 flex flex-col">
        ${renderShellHeader(true)}
        <main class="flex-1 p-4 max-w-md w-full mx-auto space-y-4">
          <div class="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <div class="text-xs font-mono text-slate-500">${escapeHtml(profile.rider.riderCode)}</div>
                <h1 class="text-lg font-semibold text-slate-900 font-display truncate">${escapeHtml(profile.rider.fullName)}</h1>
                <div class="text-xs text-slate-600 mt-0.5">${escapeHtml(profile.rider.clientName)}${profile.rider.city ? ` · ${escapeHtml(profile.rider.city)}` : ''}</div>
              </div>
              <div class="text-right shrink-0">
                <div class="text-[11px] text-slate-400">Duty</div>
                <div class="text-sm font-semibold ${onDuty ? 'text-emerald-700' : 'text-slate-600'}">${onDuty ? 'On Duty' : 'Off Duty'}</div>
              </div>
            </div>

            <button
              type="button"
              id="rt-duty-toggle"
              class="w-full py-4 px-5 text-base font-semibold text-white rounded-xl transition-colors shadow-sm ${
                onDuty ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-600 hover:bg-emerald-700'
              }"
            >
              ${onDuty ? 'END DUTY' : 'START DUTY'}
            </button>

            <div id="rt-gps-error" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5"></div>

            <div class="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100 text-xs">
              <div>
                <div class="text-slate-400">GPS Status</div>
                <div id="rt-gps-status" class="text-sm font-semibold ${st.colorClass}">${st.label}</div>
              </div>
              <div>
                <div class="text-slate-400">Last Updated</div>
                <div id="rt-last-updated" class="text-sm font-medium text-slate-800">${formatRelativeTime(lastSentAt || profile.rider.locationUpdatedAt)}</div>
              </div>
              <div class="col-span-2">
                <div class="text-slate-400">Current Coordinates</div>
                <div id="rt-latlng" class="font-mono text-sm text-slate-900 tabular-nums mt-0.5">${
                  profile.rider.lastLat != null && profile.rider.lastLng != null
                    ? `${profile.rider.lastLat.toFixed(5)}, ${profile.rider.lastLng.toFixed(5)}`
                    : 'Waiting for GPS fix...'
                }</div>
              </div>
              <div>
                <div class="text-slate-400">Accuracy</div>
                <div id="rt-accuracy" class="font-mono text-sm text-slate-900 tabular-nums">${
                  profile.rider.lastAccuracyM != null ? `±${Math.round(profile.rider.lastAccuracyM)} m` : '—'
                }</div>
              </div>
              <div>
                <div class="text-slate-400">Speed</div>
                <div id="rt-speed" class="font-mono text-sm text-slate-900 tabular-nums">${
                  profile.rider.lastSpeedMps != null ? `${(profile.rider.lastSpeedMps * 3.6).toFixed(1)} km/h` : '0.0 km/h'
                }</div>
              </div>
              <div>
                <div class="text-slate-400">Today Distance</div>
                <div id="rt-distance" class="font-mono text-sm font-semibold text-slate-900 tabular-nums">${Number(profile.todayDistanceKm || 0).toFixed(2)} km</div>
              </div>
              <div>
                <div class="text-slate-400">Session Pings</div>
                <div id="rt-pings" class="font-mono text-sm text-slate-900 tabular-nums">${sessionPings || profile.activeSession?.pingCount || 0}</div>
              </div>
            </div>
          </div>

          <div class="bg-white border border-slate-200 rounded-xl p-4 space-y-2 text-xs text-slate-600">
            <div class="font-semibold text-slate-800">Mobile Tracking Note</div>
            <p class="leading-relaxed">Keep this page open while on duty for steady 12-second GPS updates. Mobile browsers may pause location updates when minimized or screen-locked; uninterrupted background tracking requires a native Android/iOS app.</p>
          </div>

          <div class="flex items-center justify-between px-1 text-xs">
            <button type="button" id="rt-ping-now" class="text-blue-600 hover:text-blue-800 font-medium ${onDuty ? '' : 'opacity-40 pointer-events-none'}">Send Ping Now</button>
            <button type="button" id="rt-revoke-consent" class="text-slate-500 hover:text-red-700">Revoke GPS Consent</button>
          </div>
        </main>
      </div>
    `;

    rootEl.querySelector('#rt-signout')?.addEventListener('click', handleSignOut);
    rootEl.querySelector('#rt-ping-now')?.addEventListener('click', () => {
      if (!navigator.geolocation) {
        showToast('Geolocation unavailable.', 'error');
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          lastCoords = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracyM: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
            speedMps: pos.coords.speed != null && pos.coords.speed >= 0 ? pos.coords.speed : null,
            heading: pos.coords.heading != null && pos.coords.heading >= 0 ? pos.coords.heading : null,
          };
          void sendLocationPing(lastCoords);
          showToast('Location ping sent.', 'success');
        },
        (err) => showToast(err.message || 'GPS unavailable.', 'error'),
        { enableHighAccuracy: true, timeout: 10000 },
      );
    });

    rootEl.querySelector('#rt-revoke-consent')?.addEventListener('click', async () => {
      try {
        stopTrackingLoops();
        profile = await riderFetch<RiderAppProfile>('/api/rider-app/consent', {
          method: 'POST',
          body: JSON.stringify({ trackingConsent: false }),
        });
        showToast('GPS consent revoked and duty ended.', 'info');
        renderCurrentState();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to revoke consent.', 'error');
      }
    });

    rootEl.querySelector('#rt-duty-toggle')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;

      if (profile!.rider.dutyStatus !== 'on_duty') {
        btn.textContent = 'Getting GPS & Starting...';
        let startCoords: { lat?: number; lng?: number; accuracyM?: number } = {};
        if (navigator.geolocation) {
          try {
            const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
              navigator.geolocation.getCurrentPosition(resolve, reject, {
                enableHighAccuracy: true,
                timeout: 8000,
              });
            });
            if (isWithinIndiaBounds(pos.coords.latitude, pos.coords.longitude)) {
              startCoords = {
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                accuracyM: pos.coords.accuracy,
              };
              lastCoords = {
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                accuracyM: pos.coords.accuracy,
                speedMps: pos.coords.speed != null && pos.coords.speed >= 0 ? pos.coords.speed : null,
                heading: pos.coords.heading != null && pos.coords.heading >= 0 ? pos.coords.heading : null,
              };
            }
          } catch (geoErr) {
            const code = (geoErr as GeolocationPositionError)?.code;
            if (code === 1) {
              gpsErrorNote = 'Location permission denied. Please allow GPS access in browser settings.';
              void reportGpsStatus('permission_denied', 'Permission denied on Start Duty.');
            }
          }
        }
        try {
          const res = await riderFetch<{ profile: RiderAppProfile }>('/api/rider-app/duty/start', {
            method: 'POST',
            body: JSON.stringify(startCoords),
          });
          profile = res.profile;
          sessionPings = profile.activeSession?.pingCount ?? 0;
          lastSentAt = new Date().toISOString();
          showToast('Duty started. Live tracking active.', 'success');
          renderCurrentState();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'START DUTY';
          showToast(err instanceof Error ? err.message : 'Unable to start duty.', 'error');
        }
      } else {
        btn.textContent = 'Ending Duty...';
        stopTrackingLoops();
        const endCoords =
          lastCoords && isWithinIndiaBounds(lastCoords.lat, lastCoords.lng)
            ? { lat: lastCoords.lat, lng: lastCoords.lng }
            : {};
        try {
          const res = await riderFetch<{ profile: RiderAppProfile }>('/api/rider-app/duty/end', {
            method: 'POST',
            body: JSON.stringify(endCoords),
          });
          profile = res.profile;
          sessionPings = 0;
          lastReportedStatus = 'offline';
          showToast('Duty ended. Tracking stopped.', 'info');
          renderCurrentState();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'END DUTY';
          showToast(err instanceof Error ? err.message : 'Unable to end duty.', 'error');
        }
      }
    });

    if (onDuty) {
      startTrackingLoops();
    } else {
      stopTrackingLoops();
    }
  };

  const handleSignOut = () => {
    stopTrackingLoops();
    setRiderToken('');
    profile = null;
    otpMeta = null;
    lastCoords = null;
    renderLoginScreen();
  };

  const renderCurrentState = () => {
    if (!profile) {
      renderLoginScreen();
    } else if (!profile.rider.trackingConsent) {
      renderConsentScreen();
    } else {
      renderDutyScreen();
    }
  };

  const bootstrap = async () => {
    const token = getRiderToken();
    if (!token) {
      renderLoginScreen();
      return;
    }
    rootEl.innerHTML = `
      <div class="min-h-screen bg-slate-50 flex flex-col">
        ${renderShellHeader(false)}
        <div class="flex-1 flex items-center justify-center text-sm text-slate-500">Loading rider duty profile...</div>
      </div>
    `;
    try {
      profile = await riderFetch<RiderAppProfile>('/api/rider-app/me');
      renderCurrentState();
    } catch {
      setRiderToken('');
      renderLoginScreen();
    }
  };

  void bootstrap();

  return () => {
    isDisposed = true;
    stopTrackingLoops();
  };
}
