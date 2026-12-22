import { api } from '../api.ts';
import type { ClientItem, Manager } from '../types.ts';
import { escapeHtml, ICONS } from '../utils.ts';
import { confirmAction, openModal, showToast } from '../ui/feedback.ts';

export async function renderClientsView(
  root: HTMLElement,
  deps: { manager: Manager },
): Promise<void> {
  const canEdit = deps.manager.role === 'owner_admin' || deps.manager.role === 'ops_manager';
  const isOwner = deps.manager.role === 'owner_admin';

  const openClientModal = (client?: ClientItem) => {
    const isEdit = Boolean(client);
    openModal({
      title: isEdit ? `Edit Client · ${client!.name}` : 'Add New Client',
      maxWidthClass: 'max-w-lg',
      bodyHtml: `
        <form id="client-form" class="space-y-4">
          <div>
            <label class="block text-xs font-medium text-slate-700 mb-1">Client name *</label>
            <input name="name" type="text" required value="${escapeHtml(client?.name || '')}" placeholder="e.g., Blinkit, Zepto" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-medium text-slate-700 mb-1">Code</label>
              <input name="code" type="text" value="${escapeHtml(client?.code || '')}" placeholder="AUTO" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono uppercase" />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-700 mb-1">Category</label>
              <input name="category" type="text" value="${escapeHtml(client?.category || 'Quick Commerce')}" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
            </div>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-medium text-slate-700 mb-1">Headquarters</label>
              <input name="headquarters" type="text" value="${escapeHtml(client?.headquarters || '')}" placeholder="City" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-700 mb-1">Contact phone</label>
              <input name="contactPhone" type="tel" value="${escapeHtml(client?.contactPhone || '')}" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums" />
            </div>
          </div>
          <div>
            <label class="block text-xs font-medium text-slate-700 mb-1">Ops contact person</label>
            <input name="contactPerson" type="text" value="${escapeHtml(client?.contactPerson || '')}" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          </div>
          <label class="flex items-center gap-2 text-sm text-slate-700">
            <input name="isActive" type="checkbox" ${client?.isActive !== false ? 'checked' : ''} class="w-4 h-4 rounded border-slate-300 text-blue-600" />
            <span>Active for new rider onboarding</span>
          </label>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" data-cl-cancel class="px-4 py-2 text-sm font-medium border border-slate-200 rounded-lg">Cancel</button>
            <button type="submit" class="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg">${isEdit ? 'Save Client' : 'Create Client'}</button>
          </div>
        </form>
      `,
      onMount: (overlay, close) => {
        overlay.querySelector('[data-cl-cancel]')?.addEventListener('click', close);
        overlay.querySelector<HTMLFormElement>('#client-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const form = e.currentTarget as HTMLFormElement;
          const fd = new FormData(form);
          const payload = {
            name: String(fd.get('name') || '').trim(),
            code: String(fd.get('code') || '').trim() || undefined,
            category: String(fd.get('category') || 'Quick Commerce').trim(),
            headquarters: String(fd.get('headquarters') || '').trim(),
            contactPerson: String(fd.get('contactPerson') || '').trim(),
            contactPhone: String(fd.get('contactPhone') || '').trim(),
            isActive: Boolean(form.querySelector<HTMLInputElement>('input[name="isActive"]')?.checked),
          };
          try {
            if (isEdit) {
              await api.updateClient(client!.id, payload);
              showToast(`Updated ${payload.name}.`, 'success');
            } else {
              await api.createClient(payload);
              showToast(`Added ${payload.name}.`, 'success');
            }
            close();
            await load();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Unable to save client.', 'error');
          }
        });
      },
    });
  };

  const load = async () => {
    try {
      const { clients } = await api.listClients();
      root.innerHTML = `
        <div class="space-y-5">
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 class="text-2xl font-semibold text-slate-900 font-display tracking-tight">Client Management</h1>
              <p class="text-sm text-slate-500 mt-0.5">${clients.length} partner clients configured for rider onboarding across India.</p>
            </div>
            ${
              canEdit
                ? `<button type="button" data-add-client class="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0">${ICONS.plus} Add New Client</button>`
                : ''
            }
          </div>

          <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div class="overflow-x-auto">
              <table class="w-full text-sm">
                <thead>
                  <tr class="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-500">
                    <th class="px-5 py-2.5">Client Name</th>
                    <th class="px-4 py-2.5">Code</th>
                    <th class="px-4 py-2.5">Category</th>
                    <th class="px-4 py-2.5">HQ</th>
                    <th class="px-4 py-2.5 text-right">Riders</th>
                    <th class="px-4 py-2.5 text-right">Verified</th>
                    <th class="px-4 py-2.5">Status</th>
                    <th class="px-5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${clients
                    .map(
                      (c) => `
                        <tr class="hover:bg-slate-50">
                          <td class="px-5 py-3 font-medium text-slate-900">${escapeHtml(c.name)}</td>
                          <td class="px-4 py-3 font-mono text-xs text-slate-500">${escapeHtml(c.code)}</td>
                          <td class="px-4 py-3 text-slate-600">${escapeHtml(c.category)}</td>
                          <td class="px-4 py-3 text-slate-600">${escapeHtml(c.headquarters || '—')}</td>
                          <td class="px-4 py-3 text-right font-mono tabular-nums text-slate-900">${c.riderCount}</td>
                          <td class="px-4 py-3 text-right font-mono tabular-nums text-emerald-700">${c.verifiedCount}</td>
                          <td class="px-4 py-3 text-xs ${c.isActive ? 'text-emerald-700 font-medium' : 'text-slate-400'}">${c.isActive ? 'Active' : 'Inactive'}</td>
                          <td class="px-5 py-3 text-right whitespace-nowrap">
                            ${
                              canEdit
                                ? `<button type="button" data-edit-client="${c.id}" class="px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded">Edit</button>`
                                : ''
                            }
                            ${
                              isOwner
                                ? `<button type="button" data-del-client="${c.id}" class="px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 rounded">Delete</button>`
                                : ''
                            }
                          </td>
                        </tr>
                      `,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;

      root.querySelector('[data-add-client]')?.addEventListener('click', () => openClientModal());
      root.querySelectorAll<HTMLButtonElement>('[data-edit-client]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const found = clients.find((c) => c.id === Number(btn.dataset.editClient));
          if (found) openClientModal(found);
        });
      });
      root.querySelectorAll<HTMLButtonElement>('[data-del-client]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = Number(btn.dataset.delClient);
          const found = clients.find((c) => c.id === id);
          if (!found) return;
          const ok = await confirmAction({
            title: 'Delete Client',
            message: `Delete ${found.name}? Clients with linked riders cannot be deleted.`,
            confirmText: 'Delete Client',
            danger: true,
          });
          if (!ok) return;
          try {
            await api.deleteClient(id);
            showToast(`Deleted ${found.name}.`, 'success');
            await load();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Unable to delete client.', 'error');
          }
        });
      });
    } catch (err) {
      root.innerHTML = `<div class="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Unable to load clients.')}</div>`;
    }
  };

  await load();
}
