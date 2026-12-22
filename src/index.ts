import { onAuthStateChanged } from 'firebase/auth';
import { api } from './api.ts';
import { auth, logOut, signInWithGoogle } from './lib/firebase.ts';
import { installMapsQuotaDefense } from './maps.ts';
import type { Manager, ViewId } from './types.ts';
import { escapeHtml, ICONS, ROLE_LABELS } from './utils.ts';
import { showToast } from './ui/feedback.ts';
import { openRiderFormModal } from './ui/riderModal.ts';
import { renderDashboardView } from './views/dashboard.ts';
import { renderRidersView } from './views/riders.ts';
import { renderClientsView } from './views/clients.ts';
import { renderKycView } from './views/kyc.ts';
import { renderAttendanceView } from './views/attendance.ts';
import { renderTrackingView } from './views/tracking.ts';
import { renderLogsView, renderManagersView } from './views/managers.ts';
import { renderRiderTracker } from './views/riderTracker.ts';

installMapsQuotaDefense();

const rootEl = document.getElementById('root')!;
let currentManager: Manager | null = null;
let currentView: ViewId = 'dashboard';
let mapsQuotaReached = false;
let mobileMenuOpen = false;
let activeViewCleanup: (() => void) | null = null;

window.addEventListener('gmp-quota-exceeded', () => {
  mapsQuotaReached = true;
  const existing = document.getElementById('gmp-quota-banner');
  if (existing) existing.classList.remove('hidden');
});

function renderQuotaBannerHtml(): string {
  return `
    <div id="gmp-quota-banner" class="${mapsQuotaReached ? '' : 'hidden'} bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50">
      <span>
        Google Maps Platform quota reached. If you are the app owner, visit
        <a href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors" target="_blank" rel="noopener noreferrer" class="underline font-semibold text-amber-950 hover:text-amber-800">maps developer site</a>
        for instructions to update your account.
      </span>
    </div>
  `;
}

function renderLoadingScreen(): void {
  rootEl.innerHTML = `
    ${renderQuotaBannerHtml()}
    <div class="min-h-screen flex items-center justify-center bg-slate-50 px-6">
      <div class="text-sm text-slate-500">Verifying manager session...</div>
    </div>
  `;
}

function renderLoginScreen(errorMsg = ''): void {
  rootEl.innerHTML = `
    ${renderQuotaBannerHtml()}
    <div class="min-h-screen bg-slate-50 grid grid-cols-1 lg:grid-cols-12">
      <div class="lg:col-span-7 bg-slate-900 text-white p-10 lg:p-16 flex flex-col justify-between">
        <div>
          <div class="text-xl font-bold font-display tracking-tight">DATA</div>
        </div>
        <div class="max-w-xl my-12 lg:my-0">
          <div class="text-xs font-medium text-blue-300 mb-3">Admin Access Only</div>
          <h1 class="text-3xl lg:text-5xl font-semibold font-display tracking-tight leading-tight" style="text-wrap: balance;">
            Rider Onboarding &amp; Management System
          </h1>
          <p class="text-slate-300 text-base leading-relaxed mt-5">
            Centralized operations workspace for multi-manager rider registration, client fleet assignment, encrypted KYC verification, daily attendance, and consented live tracking across India.
          </p>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-6 mt-10 pt-8 border-t border-slate-800 text-sm">
            <div>
              <div class="font-semibold text-white">Riders</div>
              <div class="text-xs text-slate-400 mt-1">All onboarding &amp; family contacts</div>
            </div>
            <div>
              <div class="font-semibold text-white">Clients</div>
              <div class="text-xs text-slate-400 mt-1">ZIPPEE SDD, Zomato, Swiggy &amp; more</div>
            </div>
            <div>
              <div class="font-semibold text-white">KYC Vault</div>
              <div class="text-xs text-slate-400 mt-1">AES-256 encrypted documents</div>
            </div>
            <div>
              <div class="font-semibold text-white">Live Maps</div>
              <div class="text-xs text-slate-400 mt-1">Consent-gated tracking in India</div>
            </div>
          </div>
        </div>
        <div class="text-xs text-slate-400">
          Encrypted document storage · Role-based manager access · Full audit logging
        </div>
      </div>

      <div class="lg:col-span-5 flex items-center justify-center p-8 lg:p-14 bg-white">
        <div class="w-full max-w-sm space-y-6">
          <div>
            <h2 class="text-2xl font-semibold text-slate-900 font-display tracking-tight">Operations Manager Sign In</h2>
            <p class="text-sm text-slate-500 mt-1.5">Sign in with your authorized Google account. The first manager automatically becomes Owner Admin.</p>
          </div>
          ${
            errorMsg
              ? `<div class="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">${escapeHtml(errorMsg)}</div>`
              : ''
          }
          <button type="button" id="google-signin-btn" class="w-full px-5 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center justify-center gap-3 shadow-sm">
            <svg class="w-4 h-4 bg-white rounded-full p-0.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"/>
              <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"/>
              <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"/>
              <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"/>
            </svg>
            Sign in with Google
          </button>
          <div class="text-xs text-slate-500 flex items-center gap-2 pt-2 border-t border-slate-100">
            ${ICONS.lock}
            <span>Restricted to approved Operations Managers &amp; KYC Reviewers.</span>
          </div>
          <div class="pt-1 text-center">
            <a href="/?mode=rider" class="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-800">
              ${ICONS.locate}
              <span>Rider Mobile Duty Tracker</span>
            </a>
          </div>
        </div>
      </div>
    </div>
  `;

  document.getElementById('google-signin-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = 'Opening Google Sign-In...';
    try {
      await signInWithGoogle();
    } catch (err) {
      renderLoginScreen(err instanceof Error ? err.message : 'Sign-in was canceled or failed.');
    }
  });
}

function renderBlockedScreen(manager: Manager): void {
  const suspended = manager.status === 'suspended';
  rootEl.innerHTML = `
    ${renderQuotaBannerHtml()}
    <div class="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div class="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8 space-y-5">
        <div class="text-xs font-semibold ${suspended ? 'text-red-700' : 'text-amber-700'}">
          ${suspended ? 'Account Suspended' : 'Pending Admin Approval'}
        </div>
        <h1 class="text-xl font-semibold text-slate-900 font-display">
          ${suspended ? 'Manager access is disabled' : 'Your access request has been logged'}
        </h1>
        <p class="text-sm text-slate-600 leading-relaxed">
          Signed in as <strong class="text-slate-900">${escapeHtml(manager.email)}</strong>.
          ${
            suspended
              ? 'An Owner Admin has suspended this account. Contact your operations lead to restore access.'
              : 'An existing Owner Admin must approve your email in the Managers panel before you can view rider or KYC records.'
          }
        </p>
        <div class="flex items-center gap-2.5 pt-2">
          <button type="button" id="retry-access-btn" class="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg">Check Status</button>
          <button type="button" id="signout-blocked-btn" class="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg">Sign Out</button>
        </div>
      </div>
    </div>
  `;
  document.getElementById('retry-access-btn')?.addEventListener('click', () => bootstrapSession());
  document.getElementById('signout-blocked-btn')?.addEventListener('click', () => logOut());
}

const NAV_ITEMS: Array<{ id: ViewId; label: string; icon: string }> = [
  { id: 'dashboard', label: 'Overview', icon: ICONS.dashboard },
  { id: 'riders', label: 'Rider Database', icon: ICONS.riders },
  { id: 'clients', label: 'Clients', icon: ICONS.clients },
  { id: 'kyc', label: 'KYC & Analyzer', icon: ICONS.kyc },
  { id: 'tracking', label: 'Live Tracking', icon: ICONS.map },
  { id: 'attendance', label: 'Attendance', icon: ICONS.attendance },
  { id: 'managers', label: 'Managers', icon: ICONS.managers },
  { id: 'logs', label: 'Activity Logs', icon: ICONS.logs },
];

function renderAppShell(): void {
  const manager = currentManager!;
  const navHtml = NAV_ITEMS.map(
    (item) => `
      <button type="button" data-nav-id="${item.id}" class="w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg transition-colors whitespace-nowrap shrink-0 ${
        currentView === item.id
          ? 'bg-blue-600 text-white font-medium'
          : 'text-slate-300 hover:text-white hover:bg-slate-800/80'
      }">
        ${item.icon}
        <span>${item.label}</span>
      </button>
    `,
  ).join('');

  rootEl.innerHTML = `
    ${renderQuotaBannerHtml()}
    <div class="min-h-screen flex bg-slate-50">
      <aside class="hidden lg:flex w-60 shrink-0 bg-slate-900 text-white flex-col sticky top-0 h-screen">
        <div class="px-5 py-5 border-b border-slate-800">
          <div class="text-lg font-bold font-display tracking-tight">DATA</div>
          <div class="text-xs text-slate-400 mt-0.5">Rider Operations</div>
        </div>
        <nav class="flex-1 p-3 space-y-1 overflow-y-auto">
          ${navHtml}
        </nav>
        <div class="p-4 border-t border-slate-800 space-y-3">
          <div class="min-w-0">
            <div class="text-sm font-medium text-white truncate">${escapeHtml(manager.displayName)}</div>
            <div class="text-xs text-slate-400 truncate">${ROLE_LABELS[manager.role]} · ${escapeHtml(manager.email)}</div>
          </div>
          <button type="button" id="signout-btn" class="w-full flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white border border-slate-700 hover:bg-slate-800 rounded-lg transition-colors">
            ${ICONS.logout}
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      <div id="mobile-drawer" class="${mobileMenuOpen ? 'flex' : 'hidden'} lg:hidden fixed inset-0 z-40">
        <div class="fixed inset-0 bg-slate-950/50" data-close-drawer></div>
        <aside class="relative w-64 max-w-[80vw] bg-slate-900 text-white flex flex-col h-full">
          <div class="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
            <div class="text-lg font-bold font-display">DATA</div>
            <button type="button" data-close-drawer class="text-slate-400 hover:text-white p-1">${ICONS.close}</button>
          </div>
          <nav class="flex-1 p-3 space-y-1 overflow-y-auto">${navHtml}</nav>
          <div class="p-4 border-t border-slate-800">
            <button type="button" id="mobile-signout-btn" class="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-300 border border-slate-700 rounded-lg">${ICONS.logout} Sign Out</button>
          </div>
        </aside>
      </div>

      <div class="flex-1 min-w-0 flex flex-col">
        <header class="lg:hidden bg-white border-b border-slate-200 px-4 py-3 flex items-center justify-between sticky top-0 z-30">
          <button type="button" id="open-mobile-menu" class="px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 whitespace-nowrap">Menu</button>
          <div class="font-display font-bold text-slate-900">DATA</div>
          <div class="text-xs text-slate-500 truncate max-w-[120px]">${escapeHtml(manager.displayName)}</div>
        </header>
        <main id="view-root" class="flex-1 p-5 lg:p-8 max-w-[1440px] w-full mx-auto"></main>
      </div>
    </div>
  `;

  rootEl.querySelectorAll<HTMLButtonElement>('[data-nav-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      mobileMenuOpen = false;
      navigate(btn.dataset.navId as ViewId);
    });
  });

  rootEl.querySelector('#signout-btn')?.addEventListener('click', () => logOut());
  rootEl.querySelector('#mobile-signout-btn')?.addEventListener('click', () => logOut());
  rootEl.querySelector('#open-mobile-menu')?.addEventListener('click', () => {
    mobileMenuOpen = true;
    renderAppShell();
    mountCurrentView();
  });
  rootEl.querySelectorAll('[data-close-drawer]').forEach((el) => {
    el.addEventListener('click', () => {
      mobileMenuOpen = false;
      document.getElementById('mobile-drawer')?.classList.add('hidden');
      document.getElementById('mobile-drawer')?.classList.remove('flex');
    });
  });
}

function mountCurrentView(): void {
  activeViewCleanup?.();
  activeViewCleanup = null;
  const viewRoot = document.getElementById('view-root');
  if (!viewRoot || !currentManager) return;

  switch (currentView) {
    case 'dashboard':
      void renderDashboardView(viewRoot, {
        navigate,
        openAddRider: (clients) =>
          openRiderFormModal({
            clients,
            onSaved: () => mountCurrentView(),
          }),
      });
      break;
    case 'riders':
      void renderRidersView(viewRoot, { manager: currentManager });
      break;
    case 'clients':
      void renderClientsView(viewRoot, { manager: currentManager });
      break;
    case 'kyc':
      void renderKycView(viewRoot, { manager: currentManager });
      break;
    case 'tracking':
      activeViewCleanup = renderTrackingView(viewRoot, { manager: currentManager });
      break;
    case 'attendance':
      void renderAttendanceView(viewRoot, { manager: currentManager });
      break;
    case 'managers':
      void renderManagersView(viewRoot, { manager: currentManager });
      break;
    case 'logs':
      void renderLogsView(viewRoot);
      break;
  }
}

function navigate(view: ViewId): void {
  currentView = view;
  renderAppShell();
  mountCurrentView();
}

async function bootstrapSession(): Promise<void> {
  renderLoadingScreen();
  try {
    const { manager } = await api.getMe();
    currentManager = manager;
    if (manager.status !== 'active') {
      renderBlockedScreen(manager);
      return;
    }
    renderAppShell();
    mountCurrentView();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to verify manager access.';
    showToast(msg, 'error');
    renderLoginScreen(msg);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const params = new URLSearchParams(window.location.search);
  const isRiderMode =
    window.location.pathname === '/rider' || params.get('mode') === 'rider';

  if (isRiderMode) {
    activeViewCleanup = renderRiderTracker(rootEl);
    return;
  }

  renderLoadingScreen();
  onAuthStateChanged(auth, (user) => {
    if (!user) {
      activeViewCleanup?.();
      activeViewCleanup = null;
      currentManager = null;
      renderLoginScreen();
      return;
    }
    void bootstrapSession();
  });
});
