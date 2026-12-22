import { api } from '../api.ts';
import type { AttendanceRow, AttendanceStatus, ClientItem, Manager } from '../types.ts';
import { attendanceLabel, escapeHtml } from '../utils.ts';
import { showToast } from '../ui/feedback.ts';

export async function renderAttendanceView(
  root: HTMLElement,
  deps: { manager: Manager },
): Promise<void> {
  const canEdit = deps.manager.role === 'owner_admin' || deps.manager.role === 'ops_manager';
  let date = new Date().toISOString().slice(0, 10);
  let clientId = '';
  let clients: ClientItem[] = [];
  let rows: AttendanceRow[] = [];

  root.innerHTML = `
    <div class="space-y-5">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold text-slate-900 font-display tracking-tight">Daily Attendance</h1>
          <p class="text-sm text-slate-500 mt-0.5">Track rider check-ins, half days, leave, and absences across clients.</p>
        </div>
        ${
          canEdit
            ? `
              <div class="flex items-center gap-2">
                <button type="button" data-bulk-mark="present" class="px-3 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg whitespace-nowrap">Mark All Present</button>
                <button type="button" data-bulk-mark="absent" class="px-3 py-2 text-xs font-medium text-red-800 bg-red-50 border border-red-200 hover:bg-red-100 rounded-lg whitespace-nowrap">Mark All Absent</button>
              </div>
            `
            : ''
        }
      </div>

      <div class="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap gap-3 items-center justify-between">
        <div class="flex flex-wrap items-center gap-3">
          <input id="att-date" type="date" value="${date}" class="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono tabular-nums" />
          <select id="att-client" class="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            <option value="">All Clients</option>
          </select>
        </div>
        <div id="att-summary" class="text-xs text-slate-600 tabular-nums"></div>
      </div>

      <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div id="att-table" class="overflow-x-auto">
          <div class="px-5 py-10 text-center text-sm text-slate-500">Loading attendance roster...</div>
        </div>
      </div>
    </div>
  `;

  const clientSel = root.querySelector<HTMLSelectElement>('#att-client')!;
  const summaryEl = root.querySelector<HTMLElement>('#att-summary')!;
  const tableEl = root.querySelector<HTMLElement>('#att-table')!;

  const load = async () => {
    try {
      const [clientsRes, attRes] = await Promise.all([
        api.listClients(),
        api.getAttendance(date, clientId),
      ]);
      clients = clientsRes.clients;
      rows = attRes.records;

      const prev = clientSel.value;
      clientSel.innerHTML =
        '<option value="">All Clients</option>' +
        clients.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
      clientSel.value = prev;

      const present = rows.filter((r) => r.status === 'present').length;
      const half = rows.filter((r) => r.status === 'half_day').length;
      const absent = rows.filter((r) => r.status === 'absent').length;
      const leave = rows.filter((r) => r.status === 'leave').length;
      summaryEl.textContent = `${present} present · ${half} half day · ${leave} leave · ${absent} absent`;

      if (rows.length === 0) {
        tableEl.innerHTML = `<div class="px-6 py-12 text-center text-sm text-slate-500">No riders found for this filter. Register riders first to mark attendance.</div>`;
        return;
      }

      tableEl.innerHTML = `
        <table class="w-full text-sm">
          <thead>
            <tr class="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-500">
              <th class="px-4 py-2.5">Rider</th>
              <th class="px-4 py-2.5">Client</th>
              <th class="px-4 py-2.5">Status</th>
              <th class="px-4 py-2.5">Check-in</th>
              <th class="px-4 py-2.5">Hub</th>
              ${canEdit ? `<th class="px-4 py-2.5 text-right">Quick Mark</th>` : ''}
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            ${rows
              .map((r) => {
                const st = attendanceLabel(r.status);
                return `
                  <tr class="hover:bg-slate-50">
                    <td class="px-4 py-3">
                      <div class="font-medium text-slate-900">${escapeHtml(r.fullName)}</div>
                      <div class="text-xs font-mono text-slate-400 tabular-nums">${escapeHtml(r.riderCode)}</div>
                    </td>
                    <td class="px-4 py-3 text-slate-700">${escapeHtml(r.clientName)}</td>
                    <td class="px-4 py-3 text-xs ${st.colorClass}">${st.label}</td>
                    <td class="px-4 py-3 font-mono text-xs tabular-nums text-slate-600">${escapeHtml(r.checkInTime || '—')}</td>
                    <td class="px-4 py-3 text-slate-600 text-xs">${escapeHtml(r.hubName || r.city || '—')}</td>
                    ${
                      canEdit
                        ? `<td class="px-4 py-3 text-right whitespace-nowrap space-x-1">
                            ${(['present', 'half_day', 'leave', 'absent'] as AttendanceStatus[])
                              .map(
                                (s) => `
                                  <button type="button" data-mark-rider="${r.id}" data-mark-status="${s}" class="px-2 py-1 text-xs rounded border transition-colors ${
                                    r.status === s
                                      ? 'bg-slate-900 text-white border-slate-900'
                                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                                  }">${attendanceLabel(s).label}</button>
                                `,
                              )
                              .join('')}
                          </td>`
                        : ''
                    }
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      `;

      tableEl.querySelectorAll<HTMLButtonElement>('[data-mark-rider]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const riderId = Number(btn.dataset.markRider);
          const status = btn.dataset.markStatus as AttendanceStatus;
          const nowTime =
            status === 'present' || status === 'half_day'
              ? new Date().toTimeString().slice(0, 5)
              : '';
          try {
            await api.markAttendance({
              riderId,
              attendanceDate: date,
              status,
              checkInTime: nowTime,
            });
            await load();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Unable to mark attendance.', 'error');
          }
        });
      });
    } catch (err) {
      tableEl.innerHTML = `<div class="px-5 py-10 text-center text-sm text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Unable to load attendance.')}</div>`;
    }
  };

  root.querySelector<HTMLInputElement>('#att-date')?.addEventListener('change', (e) => {
    date = (e.target as HTMLInputElement).value;
    load();
  });

  clientSel.addEventListener('change', () => {
    clientId = clientSel.value;
    load();
  });

  root.querySelectorAll<HTMLButtonElement>('[data-bulk-mark]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (rows.length === 0) return;
      const status = btn.dataset.bulkMark as AttendanceStatus;
      try {
        const res = await api.bulkMarkAttendance({
          riderIds: rows.map((r) => r.id),
          attendanceDate: date,
          status,
          checkInTime: status === 'present' ? new Date().toTimeString().slice(0, 5) : '',
        });
        showToast(`Marked ${res.updatedCount} rider(s) as ${attendanceLabel(status).label}.`, 'success');
        await load();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Bulk mark failed.', 'error');
      }
    });
  });

  await load();
}
