import { api } from '../api.ts';
import type { ClientItem, KycStatus, Manager, RiderItem, RiderStatus } from '../types.ts';
import { escapeHtml, formatDateOnly, ICONS, kycStatusLabel, riderStatusLabel } from '../utils.ts';
import { confirmAction, openModal, showToast } from '../ui/feedback.ts';
import { openRiderDetailModal, openRiderFormModal } from '../ui/riderModal.ts';

export async function renderRidersView(
  root: HTMLElement,
  deps: { manager: Manager },
): Promise<void> {
  const canEdit = deps.manager.role === 'owner_admin' || deps.manager.role === 'ops_manager';

  let clients: ClientItem[] = [];
  let riders: RiderItem[] = [];
  const selectedIds = new Set<number>();

  const filters = {
    search: '',
    clientId: '',
    riderStatus: '',
    kycStatus: '',
    consent: '',
  };

  root.innerHTML = `
    <div class="space-y-5">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold text-slate-900 font-display tracking-tight">Rider Database</h1>
          <p class="text-sm text-slate-500 mt-0.5">Search, filter, register, bulk update, and manage KYC records for all riders.</p>
        </div>
        <div class="flex items-center gap-2">
          ${
            canEdit
              ? `
                <button type="button" data-export-csv class="px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap shrink-0">${ICONS.download} CSV</button>
                <button type="button" data-export-json class="px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap shrink-0">${ICONS.download} Backup</button>
                <button type="button" data-add-rider class="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0">${ICONS.plus} Add Rider</button>
              `
              : ''
          }
        </div>
      </div>

      <div class="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
        <div class="md:col-span-4 relative">
          <span class="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none">${ICONS.search}</span>
          <input id="rd-search" type="text" placeholder="Search name, mobile, code, mother's name, city..." class="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:border-blue-600 focus:outline-none" />
        </div>
        <div class="md:col-span-2">
          <select id="rd-filter-client" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            <option value="">All Clients</option>
          </select>
        </div>
        <div class="md:col-span-2">
          <select id="rd-filter-status" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            <option value="">All Status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </div>
        <div class="md:col-span-2">
          <select id="rd-filter-kyc" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            <option value="">All KYC Status</option>
            <option value="pending">Pending</option>
            <option value="in_review">In Review</option>
            <option value="verified">Verified</option>
            <option value="rejected">Rejected</option>
            <option value="suspended">Suspended</option>
          </select>
        </div>
        <div class="md:col-span-2">
          <select id="rd-filter-consent" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            <option value="">All Consent</option>
            <option value="true">Consent Granted</option>
            <option value="false">No Consent</option>
          </select>
        </div>
      </div>

      <div id="rd-bulk-bar" class="hidden bg-slate-900 text-white rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div class="text-sm tabular-nums"><span id="rd-bulk-count" class="font-semibold">0</span> rider(s) selected</div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" data-bulk-update class="px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 rounded-lg whitespace-nowrap">Bulk Update</button>
          <button type="button" data-bulk-delete class="px-3 py-1.5 text-xs font-medium bg-red-600 hover:bg-red-500 rounded-lg whitespace-nowrap">Bulk Delete</button>
          <button type="button" data-bulk-clear class="px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap">Clear</button>
        </div>
      </div>

      <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div id="rd-table-wrap" class="overflow-x-auto">
          <div class="px-5 py-12 text-center text-sm text-slate-500">Loading riders...</div>
        </div>
      </div>
    </div>
  `;

  const bulkBar = root.querySelector<HTMLElement>('#rd-bulk-bar')!;
  const bulkCountEl = root.querySelector<HTMLElement>('#rd-bulk-count')!;
  const tableWrap = root.querySelector<HTMLElement>('#rd-table-wrap')!;
  const clientSelect = root.querySelector<HTMLSelectElement>('#rd-filter-client')!;

  const updateBulkBar = () => {
    if (canEdit && selectedIds.size > 0) {
      bulkBar.classList.remove('hidden');
      bulkCountEl.textContent = String(selectedIds.size);
    } else {
      bulkBar.classList.add('hidden');
    }
  };

  const renderTable = () => {
    if (riders.length === 0) {
      tableWrap.innerHTML = `
        <div class="px-6 py-14 text-center">
          <div class="text-sm font-medium text-slate-900">No riders match the current filters</div>
          <p class="text-xs text-slate-500 mt-1">Register a new rider or clear search filters to view records.</p>
          ${
            canEdit
              ? `<button type="button" data-empty-add class="mt-4 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg">Register First Rider</button>`
              : ''
          }
        </div>
      `;
      tableWrap.querySelector('[data-empty-add]')?.addEventListener('click', () => {
        openRiderFormModal({ clients, onSaved: loadData });
      });
      return;
    }

    const allSelected = riders.length > 0 && riders.every((r) => selectedIds.has(r.id));

    tableWrap.innerHTML = `
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-500">
            ${
              canEdit
                ? `<th class="pl-4 pr-2 py-2.5 w-10"><input type="checkbox" id="rd-check-all" ${allSelected ? 'checked' : ''} class="w-4 h-4 rounded border-slate-300 text-blue-600" aria-label="Select all" /></th>`
                : ''
            }
            <th class="px-4 py-2.5">Rider</th>
            <th class="px-4 py-2.5">Client</th>
            <th class="px-4 py-2.5">Mobile</th>
            <th class="px-4 py-2.5 whitespace-nowrap">Joining Date</th>
            <th class="px-4 py-2.5">Status</th>
            <th class="px-4 py-2.5">City / Hub</th>
            <th class="px-4 py-2.5 text-center">Docs</th>
            <th class="px-4 py-2.5">KYC Status</th>
            <th class="px-4 py-2.5">Tracking</th>
            <th class="px-4 py-2.5 text-right">Actions</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          ${riders
            .map((r) => {
              const st = kycStatusLabel(r.kycStatus);
              const rst = riderStatusLabel(r.riderStatus);
              const checked = selectedIds.has(r.id);
              return `
                <tr class="hover:bg-slate-50 ${checked ? 'bg-blue-50/40' : ''}">
                  ${
                    canEdit
                      ? `<td class="pl-4 pr-2 py-3"><input type="checkbox" data-row-check="${r.id}" ${checked ? 'checked' : ''} class="w-4 h-4 rounded border-slate-300 text-blue-600" aria-label="Select ${escapeHtml(r.fullName)}" /></td>`
                      : ''
                  }
                  <td class="px-4 py-3">
                    <button type="button" data-view-rider="${r.id}" class="font-medium text-slate-900 hover:text-blue-700 text-left">${escapeHtml(r.fullName)}</button>
                    <div class="text-xs text-slate-400 font-mono tabular-nums">${escapeHtml(r.riderCode)}</div>
                  </td>
                  <td class="px-4 py-3 text-slate-700 whitespace-nowrap">${escapeHtml(r.clientName)}</td>
                  <td class="px-4 py-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">${escapeHtml(r.mobile)}</td>
                  <td class="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">${escapeHtml(formatDateOnly(r.joiningDate))}</td>
                  <td class="px-4 py-3 text-xs whitespace-nowrap ${rst.colorClass}">${rst.label}</td>
                  <td class="px-4 py-3 text-slate-600">${escapeHtml(r.city || '—')}</td>
                  <td class="px-4 py-3 text-center font-mono tabular-nums text-xs text-slate-600">${r.verifiedDocCount ?? 0}/${r.docCount ?? 0}</td>
                  <td class="px-4 py-3 text-xs whitespace-nowrap ${st.colorClass}">${st.label}</td>
                  <td class="px-4 py-3 text-xs whitespace-nowrap ${r.trackingConsent ? 'text-emerald-700' : 'text-slate-400'}">${r.trackingConsent ? 'Consented' : 'Off'}</td>
                  <td class="px-4 py-3 text-right whitespace-nowrap">
                    <button type="button" data-view-rider="${r.id}" class="px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 rounded">View</button>
                    ${
                      canEdit
                        ? `
                          <button type="button" data-edit-rider="${r.id}" class="px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded">Edit</button>
                          <button type="button" data-del-rider="${r.id}" class="px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 rounded">Delete</button>
                        `
                        : ''
                    }
                  </td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    `;

    tableWrap.querySelector<HTMLInputElement>('#rd-check-all')?.addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      for (const r of riders) {
        if (checked) selectedIds.add(r.id);
        else selectedIds.delete(r.id);
      }
      renderTable();
      updateBulkBar();
    });

    tableWrap.querySelectorAll<HTMLInputElement>('[data-row-check]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = Number(cb.dataset.rowCheck);
        if (cb.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        updateBulkBar();
      });
    });

    tableWrap.querySelectorAll<HTMLButtonElement>('[data-view-rider]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openRiderDetailModal({
          riderId: Number(btn.dataset.viewRider),
          manager: deps.manager,
          clients,
          onUpdated: loadData,
        });
      });
    });

    tableWrap.querySelectorAll<HTMLButtonElement>('[data-edit-rider]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const found = riders.find((r) => r.id === Number(btn.dataset.editRider));
        if (found) openRiderFormModal({ clients, rider: found, onSaved: loadData });
      });
    });

    tableWrap.querySelectorAll<HTMLButtonElement>('[data-del-rider]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.delRider);
        const found = riders.find((r) => r.id === id);
        if (!found) return;
        const ok = await confirmAction({
          title: 'Delete Rider Record',
          message: `Delete ${found.fullName} (${found.riderCode}) along with all encrypted KYC documents and attendance logs? This cannot be undone.`,
          confirmText: 'Delete Rider',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.deleteRider(id);
          selectedIds.delete(id);
          showToast(`Deleted ${found.fullName}.`, 'success');
          await loadData();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
        }
      });
    });
  };

  const loadData = async () => {
    try {
      const [clientsRes, ridersRes] = await Promise.all([
        api.listClients(),
        api.listRiders(filters),
      ]);
      clients = clientsRes.clients;
      riders = ridersRes.riders;

      const prevClientVal = clientSelect.value;
      clientSelect.innerHTML =
        '<option value="">All Clients</option>' +
        clients
          .map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${c.riderCount})</option>`)
          .join('');
      clientSelect.value = prevClientVal;

      // Prune deleted IDs
      const liveSet = new Set(riders.map((r) => r.id));
      for (const id of Array.from(selectedIds)) {
        if (!liveSet.has(id)) selectedIds.delete(id);
      }
      renderTable();
      updateBulkBar();
    } catch (err) {
      tableWrap.innerHTML = `<div class="px-5 py-10 text-center text-sm text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Failed to load riders.')}</div>`;
    }
  };

  let searchTimer: number | undefined;
  root.querySelector<HTMLInputElement>('#rd-search')?.addEventListener('input', (e) => {
    filters.search = (e.target as HTMLInputElement).value.trim();
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(loadData, 250);
  });

  clientSelect.addEventListener('change', () => {
    filters.clientId = clientSelect.value;
    loadData();
  });

  root.querySelector<HTMLSelectElement>('#rd-filter-status')?.addEventListener('change', (e) => {
    filters.riderStatus = (e.target as HTMLSelectElement).value;
    loadData();
  });

  root.querySelector<HTMLSelectElement>('#rd-filter-kyc')?.addEventListener('change', (e) => {
    filters.kycStatus = (e.target as HTMLSelectElement).value;
    loadData();
  });

  root.querySelector<HTMLSelectElement>('#rd-filter-consent')?.addEventListener('change', (e) => {
    filters.consent = (e.target as HTMLSelectElement).value;
    loadData();
  });

  root.querySelector('[data-add-rider]')?.addEventListener('click', () => {
    openRiderFormModal({ clients, onSaved: loadData });
  });

  root.querySelector('[data-export-csv]')?.addEventListener('click', async () => {
    try {
      await api.downloadAuthenticatedFile(
        '/api/backup/export?format=csv',
        `data-riders-backup-${new Date().toISOString().slice(0, 10)}.csv`,
      );
      showToast('CSV backup downloaded.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Export failed.', 'error');
    }
  });

  root.querySelector('[data-export-json]')?.addEventListener('click', async () => {
    try {
      await api.downloadAuthenticatedFile(
        '/api/backup/export?format=json',
        `data-ops-backup-${new Date().toISOString().slice(0, 10)}.json`,
      );
      showToast('JSON database backup downloaded.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Export failed.', 'error');
    }
  });

  root.querySelector('[data-bulk-clear]')?.addEventListener('click', () => {
    selectedIds.clear();
    renderTable();
    updateBulkBar();
  });

  root.querySelector('[data-bulk-delete]')?.addEventListener('click', async () => {
    const ids = Array.from(selectedIds);
    const ok = await confirmAction({
      title: `Delete ${ids.length} Rider(s)`,
      message: `Permanently delete ${ids.length} selected rider(s) and their encrypted documents?`,
      confirmText: 'Delete Selected',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api.bulkDeleteRiders(ids);
      selectedIds.clear();
      showToast(`Deleted ${res.deletedCount} rider(s).`, 'success');
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bulk delete failed.', 'error');
    }
  });

  root.querySelector('[data-bulk-update]')?.addEventListener('click', () => {
    const ids = Array.from(selectedIds);
    openModal({
      title: `Bulk Update ${ids.length} Rider(s)`,
      subtitle: 'Leave a field unchanged to keep existing values.',
      maxWidthClass: 'max-w-md',
      bodyHtml: `
        <form id="bulk-update-form" class="space-y-4">
          <div>
            <label class="block text-xs font-medium text-slate-700 mb-1">Reassign Client</label>
            <select name="clientId" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
              <option value="">No change</option>
              ${clients.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="block text-xs font-medium text-slate-700 mb-1">Rider Status</label>
            <select name="riderStatus" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
              <option value="">No change</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-medium text-slate-700 mb-1">KYC Status</label>
            <select name="kycStatus" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
              <option value="">No change</option>
              <option value="pending">Pending</option>
              <option value="in_review">In Review</option>
              <option value="verified">Verified</option>
              <option value="rejected">Rejected</option>
              <option value="suspended">Suspended</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-medium text-slate-700 mb-1">Tracking Consent</label>
            <select name="trackingConsent" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
              <option value="">No change</option>
              <option value="true">Mark Consented</option>
              <option value="false">Revoke Consent</option>
            </select>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" data-bu-cancel class="px-4 py-2 text-sm font-medium border border-slate-200 rounded-lg">Cancel</button>
            <button type="submit" class="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg">Apply Update</button>
          </div>
        </form>
      `,
      onMount: (overlay, close) => {
        overlay.querySelector('[data-bu-cancel]')?.addEventListener('click', close);
        overlay.querySelector<HTMLFormElement>('#bulk-update-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget as HTMLFormElement);
          const payload: {
            ids: number[];
            clientId?: number;
            riderStatus?: RiderStatus;
            kycStatus?: KycStatus;
            trackingConsent?: boolean;
          } = { ids };
          if (fd.get('clientId')) payload.clientId = Number(fd.get('clientId'));
          if (fd.get('riderStatus')) payload.riderStatus = String(fd.get('riderStatus')) as RiderStatus;
          if (fd.get('kycStatus')) payload.kycStatus = String(fd.get('kycStatus')) as KycStatus;
          if (fd.get('trackingConsent') === 'true') payload.trackingConsent = true;
          if (fd.get('trackingConsent') === 'false') payload.trackingConsent = false;

          try {
            const res = await api.bulkUpdateRiders(payload);
            showToast(`Updated ${res.updatedCount} rider(s).`, 'success');
            close();
            await loadData();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Bulk update failed.', 'error');
          }
        });
      },
    });
  });

  await loadData();
}
