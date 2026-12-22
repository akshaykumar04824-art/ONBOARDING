import { api } from '../api.ts';
import type { Manager, ManagerRole, ManagerStatus } from '../types.ts';
import { escapeHtml, formatDateTime, ICONS, ROLE_LABELS } from '../utils.ts';
import { openModal, showToast } from '../ui/feedback.ts';

export async function renderManagersView(
  root: HTMLElement,
  deps: { manager: Manager },
): Promise<void> {
  const isOwner = deps.manager.role === 'owner_admin';

  const openInviteModal = () => {
    openModal({
      title: 'Add Operations Manager',
      subtitle: 'Pre-authorize a Google account email to sign in and manage operations.',
      maxWidthClass: 'max-w-md',
      bodyHtml: `
        <form id="mgr-invite-form" class="space-y-4">
          <div>
            <label class="block text-xs font-medium text-slate-700 mb-1">Full name *</label>
            <input name="displayName" type="text" required placeholder="e.g., Priya Sharma" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          </div>
          <div>
            <label class="block text-xs font-medium text-slate-700 mb-1">Google email address *</label>
            <input name="email" type="email" required placeholder="manager@company.com" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-medium text-slate-700 mb-1">Role</label>
              <select name="role" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                <option value="ops_manager">Ops Manager</option>
                <option value="kyc_reviewer">KYC Reviewer</option>
                <option value="owner_admin">Owner Admin</option>
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-700 mb-1">Region</label>
              <input name="region" type="text" value="Pan-India" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
            </div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" data-mi-cancel class="px-4 py-2 text-sm font-medium border border-slate-200 rounded-lg">Cancel</button>
            <button type="submit" class="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg">Add Manager</button>
          </div>
        </form>
      `,
      onMount: (overlay, close) => {
        overlay.querySelector('[data-mi-cancel]')?.addEventListener('click', close);
        overlay.querySelector<HTMLFormElement>('#mgr-invite-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget as HTMLFormElement);
          try {
            await api.inviteManager({
              displayName: String(fd.get('displayName') || '').trim(),
              email: String(fd.get('email') || '').trim(),
              role: String(fd.get('role') || 'ops_manager') as ManagerRole,
              region: String(fd.get('region') || 'Pan-India').trim(),
            });
            showToast('Manager authorized and added.', 'success');
            close();
            await load();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Unable to add manager.', 'error');
          }
        });
      },
    });
  };

  const load = async () => {
    try {
      const { managers } = await api.listManagers();
      root.innerHTML = `
        <div class="space-y-5">
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 class="text-2xl font-semibold text-slate-900 font-display tracking-tight">Operations Managers</h1>
              <p class="text-sm text-slate-500 mt-0.5">Role-based access control for multiple Operations Managers and KYC Reviewers.</p>
            </div>
            ${
              isOwner
                ? `<button type="button" data-invite-mgr class="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0">${ICONS.plus} Add Manager</button>`
                : ''
            }
          </div>

          <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div class="overflow-x-auto">
              <table class="w-full text-sm">
                <thead>
                  <tr class="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-500">
                    <th class="px-5 py-2.5">Manager</th>
                    <th class="px-4 py-2.5">Region</th>
                    <th class="px-4 py-2.5">Role</th>
                    <th class="px-4 py-2.5">Access</th>
                    <th class="px-4 py-2.5">Last Login</th>
                    ${isOwner ? `<th class="px-5 py-2.5 text-right">Controls</th>` : ''}
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${managers
                    .map((m) => {
                      const statusColor =
                        m.status === 'active'
                          ? 'text-emerald-700 font-medium'
                          : m.status === 'pending'
                            ? 'text-amber-700 font-medium'
                            : 'text-red-700 font-medium';
                      return `
                        <tr class="hover:bg-slate-50">
                          <td class="px-5 py-3">
                            <div class="font-medium text-slate-900">${escapeHtml(m.displayName)}${m.id === deps.manager.id ? ' <span class="text-xs font-normal text-slate-400">(You)</span>' : ''}</div>
                            <div class="text-xs text-slate-500">${escapeHtml(m.email)}</div>
                          </td>
                          <td class="px-4 py-3 text-slate-600">${escapeHtml(m.region)}</td>
                          <td class="px-4 py-3">
                            ${
                              isOwner
                                ? `<select data-mgr-role="${m.id}" class="px-2 py-1 text-xs border border-slate-200 rounded bg-white">
                                    ${(['owner_admin', 'ops_manager', 'kyc_reviewer'] as ManagerRole[])
                                      .map((role) => `<option value="${role}" ${m.role === role ? 'selected' : ''}>${ROLE_LABELS[role]}</option>`)
                                      .join('')}
                                  </select>`
                                : `<span class="text-xs text-slate-700">${ROLE_LABELS[m.role]}</span>`
                            }
                          </td>
                          <td class="px-4 py-3 text-xs ${statusColor}">${m.status[0].toUpperCase() + m.status.slice(1)}</td>
                          <td class="px-4 py-3 text-xs text-slate-500 tabular-nums">${formatDateTime(m.lastLoginAt)}</td>
                          ${
                            isOwner
                              ? `<td class="px-5 py-3 text-right whitespace-nowrap space-x-1">
                                  ${
                                    m.status !== 'active'
                                      ? `<button type="button" data-mgr-status="${m.id}" data-next="active" class="px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 border border-emerald-200 rounded">Approve</button>`
                                      : `<button type="button" data-mgr-status="${m.id}" data-next="suspended" class="px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 border border-red-200 rounded">Suspend</button>`
                                  }
                                </td>`
                              : ''
                          }
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="bg-slate-50 border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600">
            <div><div class="font-semibold text-slate-900 mb-1">Owner Admin</div>Full access: manage riders, clients, KYC documents, backups, and approve or suspend managers.</div>
            <div><div class="font-semibold text-slate-900 mb-1">Ops Manager</div>Add/edit/bulk update riders, manage clients, mark attendance, track consented riders, and export backups.</div>
            <div><div class="font-semibold text-slate-900 mb-1">KYC Reviewer</div>View rider profiles, upload and verify/reject encrypted KYC documents, and run file analysis.</div>
          </div>
        </div>
      `;

      root.querySelector('[data-invite-mgr]')?.addEventListener('click', openInviteModal);

      root.querySelectorAll<HTMLSelectElement>('[data-mgr-role]').forEach((sel) => {
        sel.addEventListener('change', async () => {
          try {
            await api.updateManager(Number(sel.dataset.mgrRole), {
              role: sel.value as ManagerRole,
            });
            showToast('Manager role updated.', 'success');
            await load();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Unable to update role.', 'error');
            await load();
          }
        });
      });

      root.querySelectorAll<HTMLButtonElement>('[data-mgr-status]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const next = btn.dataset.next as ManagerStatus;
          try {
            await api.updateManager(Number(btn.dataset.mgrStatus), { status: next });
            showToast(`Manager marked ${next}.`, 'success');
            await load();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Unable to update status.', 'error');
          }
        });
      });
    } catch (err) {
      root.innerHTML = `<div class="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Unable to load managers.')}</div>`;
    }
  };

  await load();
}

export async function renderLogsView(root: HTMLElement): Promise<void> {
  let entityType = '';

  const load = async () => {
    try {
      const { logs } = await api.listActivityLogs(entityType);
      root.innerHTML = `
        <div class="space-y-5">
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 class="text-2xl font-semibold text-slate-900 font-display tracking-tight">Activity &amp; Audit Logs</h1>
              <p class="text-sm text-slate-500 mt-0.5">Immutable trail of rider changes, encrypted document access, consent updates, and backups.</p>
            </div>
            <div class="flex items-center gap-2">
              <select id="log-filter" class="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                <option value="">All Actions</option>
                <option value="rider" ${entityType === 'rider' ? 'selected' : ''}>Riders</option>
                <option value="document" ${entityType === 'document' ? 'selected' : ''}>KYC Documents</option>
                <option value="client" ${entityType === 'client' ? 'selected' : ''}>Clients</option>
                <option value="attendance" ${entityType === 'attendance' ? 'selected' : ''}>Attendance</option>
                <option value="manager" ${entityType === 'manager' ? 'selected' : ''}>Managers</option>
                <option value="backup" ${entityType === 'backup' ? 'selected' : ''}>Backups</option>
                <option value="maps" ${entityType === 'maps' ? 'selected' : ''}>Maps Queries</option>
              </select>
              <button type="button" data-log-backup class="px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap">${ICONS.download} Export Backup</button>
            </div>
          </div>

          <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div class="overflow-x-auto">
              <table class="w-full text-sm">
                <thead>
                  <tr class="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-500">
                    <th class="px-5 py-2.5">Timestamp</th>
                    <th class="px-4 py-2.5">Manager</th>
                    <th class="px-4 py-2.5">Action</th>
                    <th class="px-5 py-2.5">Details</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${
                    logs.length === 0
                      ? `<tr><td colspan="4" class="px-5 py-12 text-center text-sm text-slate-500">No activity recorded yet.</td></tr>`
                      : logs
                          .map(
                            (l) => `
                              <tr class="hover:bg-slate-50">
                                <td class="px-5 py-2.5 font-mono text-xs text-slate-500 whitespace-nowrap tabular-nums">${formatDateTime(l.createdAt)}</td>
                                <td class="px-4 py-2.5 text-xs text-slate-700 whitespace-nowrap">${escapeHtml(l.managerEmail)}</td>
                                <td class="px-4 py-2.5 font-mono text-xs text-slate-600 whitespace-nowrap">${escapeHtml(l.action)}</td>
                                <td class="px-5 py-2.5 text-slate-800">${escapeHtml(l.summary)}</td>
                              </tr>
                            `,
                          )
                          .join('')
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;

      root.querySelector<HTMLSelectElement>('#log-filter')?.addEventListener('change', (e) => {
        entityType = (e.target as HTMLSelectElement).value;
        load();
      });

      root.querySelector('[data-log-backup]')?.addEventListener('click', async () => {
        try {
          await api.downloadAuthenticatedFile(
            '/api/backup/export?format=json',
            `data-ops-backup-${new Date().toISOString().slice(0, 10)}.json`,
          );
          showToast('Database backup exported.', 'success');
          await load();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Export failed.', 'error');
        }
      });
    } catch (err) {
      root.innerHTML = `<div class="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Unable to load activity logs.')}</div>`;
    }
  };

  await load();
}
