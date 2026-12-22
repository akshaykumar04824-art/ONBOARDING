import { api } from '../api.ts';
import type { ClientItem, ViewId } from '../types.ts';
import { escapeHtml, formatDateTime, ICONS } from '../utils.ts';
import { showToast } from '../ui/feedback.ts';

export async function renderDashboardView(
  root: HTMLElement,
  deps: {
    navigate: (view: ViewId) => void;
    openAddRider: (clients: ClientItem[]) => void;
  },
): Promise<void> {
  root.innerHTML = `
    <div class="space-y-6 animate-pulse">
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
        ${Array(4).fill('<div class="h-24 bg-white border border-slate-200 rounded-xl"></div>').join('')}
      </div>
      <div class="h-72 bg-white border border-slate-200 rounded-xl"></div>
    </div>
  `;

  try {
    const data = await api.getDashboard();
    const attendanceTotal =
      data.attendanceToday.present +
      data.attendanceToday.halfDay +
      data.attendanceToday.absent +
      data.attendanceToday.leave;

    root.innerHTML = `
      <div class="space-y-6">
        <div class="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 class="text-2xl font-semibold text-slate-900 font-display tracking-tight">Operations Overview</h1>
            <p class="text-sm text-slate-500 mt-0.5">
              ${escapeHtml(data.date)} <span aria-hidden="true">·</span> ${data.managers.active} active manager${data.managers.active === 1 ? '' : 's'}${
                data.managers.pending > 0 ? ` <span aria-hidden="true">·</span> <span class="text-amber-700 font-medium">${data.managers.pending} pending approval</span>` : ''
              }
            </p>
          </div>
          <div class="flex items-center gap-2.5">
            <button type="button" data-dash-tracking class="px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 flex items-center gap-2 whitespace-nowrap shrink-0">${ICONS.map} Live Tracking</button>
            <button type="button" data-dash-add-rider class="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg flex items-center gap-2 whitespace-nowrap shrink-0">${ICONS.plus} Register Rider</button>
          </div>
        </div>

        <div class="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 bg-white rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
          <div class="p-5">
            <div class="text-xs font-medium text-slate-500">Total Riders</div>
            <div class="mt-1.5 text-3xl font-semibold text-slate-900 font-display tabular-nums">${data.riders.total}</div>
            <div class="mt-1 text-xs text-slate-500 tabular-nums">${data.riders.active} active · ${data.riders.inactive} inactive · ${data.riders.verified} verified</div>
          </div>
          <div class="p-5">
            <div class="text-xs font-medium text-slate-500">KYC Documents</div>
            <div class="mt-1.5 text-3xl font-semibold text-slate-900 font-display tabular-nums">${data.documents.total}</div>
            <div class="mt-1 text-xs text-slate-500 tabular-nums">${data.documents.verified} verified · ${data.documents.pending} awaiting review</div>
          </div>
          <div class="p-5">
            <div class="text-xs font-medium text-slate-500">Tracking Consent</div>
            <div class="mt-1.5 text-3xl font-semibold text-slate-900 font-display tabular-nums">${data.riders.consented}</div>
            <div class="mt-1 text-xs text-slate-500 tabular-nums">${data.riders.located} pinned on Google Maps</div>
          </div>
          <div class="p-5">
            <div class="text-xs font-medium text-slate-500">Today's Attendance</div>
            <div class="mt-1.5 text-3xl font-semibold text-slate-900 font-display tabular-nums">${data.attendanceToday.present}</div>
            <div class="mt-1 text-xs text-slate-500 tabular-nums">${attendanceTotal} marked · ${data.attendanceToday.absent} absent</div>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div class="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div class="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 class="text-sm font-semibold text-slate-900 font-display">Client Fleet Breakdown</h2>
              <button type="button" data-nav="clients" class="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap">Manage clients</button>
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-sm">
                <thead>
                  <tr class="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-500">
                    <th class="px-5 py-2.5">Client</th>
                    <th class="px-4 py-2.5">Category</th>
                    <th class="px-4 py-2.5 text-right">Riders</th>
                    <th class="px-4 py-2.5 text-right">Verified</th>
                    <th class="px-5 py-2.5 text-right">Status</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${data.clients
                    .map(
                      (c) => `
                        <tr class="hover:bg-slate-50">
                          <td class="px-5 py-2.5 font-medium text-slate-900">${escapeHtml(c.name)}</td>
                          <td class="px-4 py-2.5 text-slate-500">${escapeHtml(c.category)}</td>
                          <td class="px-4 py-2.5 text-right font-mono tabular-nums text-slate-800">${c.riderCount}</td>
                          <td class="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">${c.verifiedCount}</td>
                          <td class="px-5 py-2.5 text-right text-xs ${c.isActive ? 'text-emerald-700 font-medium' : 'text-slate-400'}">${c.isActive ? 'Active' : 'Inactive'}</td>
                        </tr>
                      `,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div class="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 class="text-sm font-semibold text-slate-900 font-display">Recent Activity</h2>
              <button type="button" data-nav="logs" class="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap">View all logs</button>
            </div>
            <div class="divide-y divide-slate-100">
              ${
                data.recentActivity.length === 0
                  ? `<div class="px-5 py-10 text-center text-sm text-slate-500">No manager actions logged yet. Register your first rider to begin.</div>`
                  : data.recentActivity
                      .map(
                        (log) => `
                          <div class="px-5 py-3">
                            <div class="text-sm text-slate-800 leading-snug">${escapeHtml(log.summary)}</div>
                            <div class="text-xs text-slate-400 mt-1 tabular-nums">${escapeHtml(log.managerEmail)} · ${formatDateTime(log.createdAt)}</div>
                          </div>
                        `,
                      )
                      .join('')
              }
            </div>
          </div>
        </div>
      </div>
    `;

    root.querySelector('[data-dash-add-rider]')?.addEventListener('click', () => {
      deps.openAddRider(data.clients);
    });
    root.querySelector('[data-dash-tracking]')?.addEventListener('click', () => {
      deps.navigate('tracking');
    });
    root.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => deps.navigate(btn.dataset.nav as ViewId));
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to load dashboard.';
    showToast(msg, 'error');
    root.innerHTML = `<div class="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-700">${escapeHtml(msg)}</div>`;
  }
}
