import { api } from '../api.ts';
import type { ClientItem, DocType, KycStatus, Manager, RiderDocument, RiderItem, RiderStatus } from '../types.ts';
import {
  DOC_TYPE_LABELS,
  escapeHtml,
  formatBytes,
  formatDateOnly,
  formatDateTime,
  ICONS,
  kycStatusLabel,
  renderSafeMarkdown,
  riderStatusLabel,
} from '../utils.ts';
import { confirmAction, openModal, showToast } from './feedback.ts';

export function openRiderFormModal(params: {
  clients: ClientItem[];
  rider?: RiderItem;
  onSaved: () => void;
}): void {
  const r = params.rider;
  const isEdit = Boolean(r);
  const clientOptions = params.clients
    .filter((c) => c.isActive || (r && c.id === r.clientId))
    .map(
      (c) =>
        `<option value="${c.id}" ${r?.clientId === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`,
    )
    .join('');

  const inputClass =
    'w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 focus:outline-none';
  const labelClass = 'block text-xs font-medium text-slate-700 mb-1';

  openModal({
    title: isEdit ? `Edit Rider · ${r!.riderCode}` : 'Register New Rider',
    subtitle: isEdit
      ? 'Update onboarding details, client assignment, addresses, and consent.'
      : 'All required onboarding fields are stored securely in PostgreSQL.',
    maxWidthClass: 'max-w-3xl',
    bodyHtml: `
      <form id="rider-form" class="space-y-5">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label class="${labelClass}" for="rf-name">Rider full name *</label>
            <input id="rf-name" name="fullName" type="text" required value="${escapeHtml(r?.fullName || '')}" placeholder="e.g., Arjun Kumar" class="${inputClass}" />
          </div>
          <div>
            <label class="${labelClass}" for="rf-client">Client name *</label>
            <select id="rf-client" name="clientId" required class="${inputClass}">
              <option value="">Select client...</option>
              ${clientOptions}
            </select>
          </div>
          <div>
            <label class="${labelClass}" for="rf-mobile">Mobile number *</label>
            <input id="rf-mobile" name="mobile" type="tel" required value="${escapeHtml(r?.mobile || '')}" placeholder="+91 98765 43210" class="${inputClass} font-mono tabular-nums" />
          </div>
          <div>
            <label class="${labelClass}" for="rf-alt-mobile">Alternate mobile number</label>
            <input id="rf-alt-mobile" name="alternateMobile" type="tel" value="${escapeHtml(r?.alternateMobile || '')}" placeholder="Optional backup number" class="${inputClass} font-mono tabular-nums" />
          </div>
          <div>
            <label class="${labelClass}" for="rf-mother">Mother's name *</label>
            <input id="rf-mother" name="motherName" type="text" required value="${escapeHtml(r?.motherName || '')}" placeholder="Full name" class="${inputClass}" />
          </div>
          <div>
            <label class="${labelClass}" for="rf-mother-phone">Mother's contact number *</label>
            <input id="rf-mother-phone" name="motherContact" type="tel" required value="${escapeHtml(r?.motherContact || '')}" placeholder="+91 98765 00000" class="${inputClass} font-mono tabular-nums" />
          </div>
        </div>

        <div class="pt-2 border-t border-slate-100 space-y-4">
          <div>
            <label class="${labelClass}" for="rf-present">Present address *</label>
            <textarea id="rf-present" name="presentAddress" rows="2" required placeholder="House/flat, street, area, landmark" class="${inputClass}">${escapeHtml(r?.presentAddress || '')}</textarea>
          </div>
          <label class="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer select-none">
            <input id="rf-same-addr" name="sameAddress" type="checkbox" ${r?.sameAddress ? 'checked' : ''} class="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600" />
            <span>Same as present address</span>
          </label>
          <div>
            <label class="${labelClass}" for="rf-perm">Hometown / permanent address *</label>
            <textarea id="rf-perm" name="permanentAddress" rows="2" required placeholder="Village/town, district, state, pincode" class="${inputClass}">${escapeHtml(r?.permanentAddress || '')}</textarea>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label class="${labelClass}" for="rf-city">City / Hub</label>
              <input id="rf-city" name="city" type="text" value="${escapeHtml(r?.city || '')}" placeholder="e.g., Bengaluru" class="${inputClass}" />
            </div>
            <div>
              <label class="${labelClass}" for="rf-state">State</label>
              <input id="rf-state" name="state" type="text" value="${escapeHtml(r?.state || '')}" placeholder="e.g., Karnataka" class="${inputClass}" />
            </div>
            <div>
              <label class="${labelClass}" for="rf-pin">Pincode</label>
              <input id="rf-pin" name="pincode" type="text" value="${escapeHtml(r?.pincode || '')}" placeholder="560034" class="${inputClass} font-mono tabular-nums" />
            </div>
            <div>
              <label class="${labelClass}" for="rf-vehicle">Vehicle number</label>
              <input id="rf-vehicle" name="vehicleNumber" type="text" value="${escapeHtml(r?.vehicleNumber || '')}" placeholder="KA-01-AB-1234" class="${inputClass} font-mono uppercase" />
            </div>
          </div>
        </div>

        <div class="pt-3 border-t border-slate-100 space-y-4">
          <div class="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
            <div>
              <label class="${labelClass}" for="rf-joining">Joining date</label>
              <input id="rf-joining" name="joiningDate" type="date" value="${escapeHtml(r?.joiningDate || new Date().toISOString().slice(0, 10))}" class="${inputClass} font-mono tabular-nums" />
            </div>
            <div>
              <label class="${labelClass}" for="rf-status">Rider status</label>
              <select id="rf-status" name="riderStatus" class="${inputClass}">
                <option value="active" ${(r?.riderStatus || 'active') === 'active' ? 'selected' : ''}>Active</option>
                <option value="inactive" ${r?.riderStatus === 'inactive' ? 'selected' : ''}>Inactive</option>
              </select>
            </div>
            <div>
              <label class="${labelClass}" for="rf-kyc">KYC verification status</label>
              <select id="rf-kyc" name="kycStatus" class="${inputClass}">
                ${(['pending', 'in_review', 'verified', 'rejected', 'suspended'] as KycStatus[])
                  .map(
                    (s) =>
                      `<option value="${s}" ${(r?.kycStatus || 'pending') === s ? 'selected' : ''}>${kycStatusLabel(s).label}</option>`,
                  )
                  .join('')}
              </select>
            </div>
          </div>
          <label class="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer select-none">
            <input id="rf-consent" name="trackingConsent" type="checkbox" ${r?.trackingConsent ? 'checked' : ''} class="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600" />
            <span>
              <span class="font-medium">Live location tracking consent</span>
              <span class="block text-xs text-slate-500">Required before pinning or tracking this rider on Google Maps. Revocable anytime.</span>
            </span>
          </label>
        </div>

        <div id="rf-error" class="hidden text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5"></div>

        <div class="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
          <button type="button" data-close-form class="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0">Cancel</button>
          <button type="submit" id="rf-submit" class="px-5 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap shrink-0">
            ${isEdit ? 'Save Changes' : 'Register Rider'}
          </button>
        </div>
      </form>
    `,
    onMount: (overlay, close) => {
      const form = overlay.querySelector<HTMLFormElement>('#rider-form')!;
      const presentEl = overlay.querySelector<HTMLTextAreaElement>('#rf-present')!;
      const permEl = overlay.querySelector<HTMLTextAreaElement>('#rf-perm')!;
      const sameEl = overlay.querySelector<HTMLInputElement>('#rf-same-addr')!;
      const errEl = overlay.querySelector<HTMLElement>('#rf-error')!;
      const submitBtn = overlay.querySelector<HTMLButtonElement>('#rf-submit')!;

      const syncAddress = () => {
        if (sameEl.checked) {
          permEl.value = presentEl.value;
          permEl.readOnly = true;
          permEl.classList.add('bg-slate-50', 'text-slate-600');
        } else {
          permEl.readOnly = false;
          permEl.classList.remove('bg-slate-50', 'text-slate-600');
        }
      };

      sameEl.addEventListener('change', syncAddress);
      presentEl.addEventListener('input', () => {
        if (sameEl.checked) permEl.value = presentEl.value;
      });
      syncAddress();

      overlay.querySelector('[data-close-form]')?.addEventListener('click', close);

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        errEl.classList.add('hidden');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving...';

        const fd = new FormData(form);
        const payload = {
          fullName: String(fd.get('fullName') || '').trim(),
          clientId: Number(fd.get('clientId')),
          mobile: String(fd.get('mobile') || '').trim(),
          alternateMobile: String(fd.get('alternateMobile') || '').trim(),
          motherName: String(fd.get('motherName') || '').trim(),
          motherContact: String(fd.get('motherContact') || '').trim(),
          presentAddress: String(fd.get('presentAddress') || '').trim(),
          sameAddress: sameEl.checked,
          permanentAddress: sameEl.checked
            ? String(fd.get('presentAddress') || '').trim()
            : String(fd.get('permanentAddress') || '').trim(),
          city: String(fd.get('city') || '').trim(),
          state: String(fd.get('state') || '').trim(),
          pincode: String(fd.get('pincode') || '').trim(),
          vehicleNumber: String(fd.get('vehicleNumber') || '').trim(),
          joiningDate: String(fd.get('joiningDate') || '').trim(),
          riderStatus: (String(fd.get('riderStatus') || 'active') as RiderStatus),
          kycStatus: String(fd.get('kycStatus') || 'pending'),
          trackingConsent: Boolean(overlay.querySelector<HTMLInputElement>('#rf-consent')?.checked),
        };

        try {
          if (isEdit) {
            await api.updateRider(r!.id, payload);
            showToast(`Updated ${payload.fullName}.`, 'success');
          } else {
            await api.createRider(payload);
            showToast(`Registered ${payload.fullName}.`, 'success');
          }
          close();
          params.onSaved();
        } catch (err) {
          errEl.textContent = err instanceof Error ? err.message : 'Unable to save rider.';
          errEl.classList.remove('hidden');
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = isEdit ? 'Save Changes' : 'Register Rider';
        }
      });
    },
  });
}

export async function openRiderDetailModal(params: {
  riderId: number;
  manager: Manager;
  clients: ClientItem[];
  onUpdated: () => void;
}): Promise<void> {
  const canEdit = params.manager.role === 'owner_admin' || params.manager.role === 'ops_manager';

  let detail;
  try {
    detail = await api.getRider(params.riderId);
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Failed to load rider.', 'error');
    return;
  }

  const activeBlobUrls: string[] = [];
  let renderSeq = 0;
  let isClosed = false;

  const revokeBlobUrls = () => {
    while (activeBlobUrls.length > 0) {
      const url = activeBlobUrls.pop();
      if (url) URL.revokeObjectURL(url);
    }
  };

  const openPhotoPreview = (title: string, docId: number, filename: string) => {
    let previewUrl: string | null = null;
    openModal({
      title,
      subtitle: `${filename} · AES-256-GCM decrypted in session`,
      maxWidthClass: 'max-w-xl',
      bodyHtml: `<div data-preview-box class="min-h-[240px] flex items-center justify-center bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs text-slate-500">Decrypting image...</div>`,
      onMount: async (overlay) => {
        const box = overlay.querySelector<HTMLElement>('[data-preview-box]')!;
        try {
          previewUrl = await api.fetchAuthenticatedBlobUrl(`/api/documents/${docId}/download`);
          if (!overlay.isConnected) {
            URL.revokeObjectURL(previewUrl);
            previewUrl = null;
            return;
          }
          box.innerHTML = `<img src="${previewUrl}" alt="${escapeHtml(title)}" class="max-h-[70vh] w-auto rounded-md object-contain shadow-sm" />`;
        } catch (err) {
          box.innerHTML = `<div class="text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Unable to preview image.')}</div>`;
        }
      },
      onClose: () => {
        if (previewUrl) {
          URL.revokeObjectURL(previewUrl);
          previewUrl = null;
        }
      },
    });
  };

  const renderInner = (
    container: HTMLElement,
    rider: RiderItem,
    documents: RiderDocument[],
    closeModal: () => void,
  ) => {
    revokeBlobUrls();
    const mySeq = ++renderSeq;
    const kyc = kycStatusLabel(rider.kycStatus);
    const rst = riderStatusLabel(rider.riderStatus);
    const docsByType = new Map<DocType, RiderDocument[]>();
    for (const doc of documents) {
      const arr = docsByType.get(doc.docType) || [];
      arr.push(doc);
      docsByType.set(doc.docType, arr);
    }

    const latestPhoto = (docsByType.get('photo') || []).find((d) => d.fileAvailable !== false) || null;
    const isImageDoc = (doc: RiderDocument) => doc.docType === 'photo' || doc.mimeType.startsWith('image/');

    const requiredSlots: DocType[] = [
      'photo',
      'aadhaar',
      'pan',
      'driving_licence',
      'bike_rc',
      'electricity_bill',
      'other',
    ];

    container.innerHTML = `
      <div class="space-y-6">
        <div class="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div class="flex items-center gap-3.5 min-w-0">
            ${
              latestPhoto
                ? `<button type="button" data-header-photo-btn class="w-12 h-12 rounded-lg overflow-hidden border border-slate-200 bg-slate-100 shrink-0 hover:opacity-90 transition-opacity" title="Preview rider photo">
                    <div data-header-photo class="w-full h-full flex items-center justify-center text-slate-400">${ICONS.camera}</div>
                  </button>`
                : `<button type="button" data-quick-photo-trigger class="w-12 h-12 rounded-lg border border-dashed border-slate-300 bg-slate-50 text-slate-400 hover:text-blue-600 hover:border-blue-300 hover:bg-blue-50/40 flex items-center justify-center shrink-0 transition-colors" title="Upload rider photo">${ICONS.camera}</button>`
            }
            <div class="text-sm text-slate-600 flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
              <span class="font-mono text-xs text-slate-500">${escapeHtml(rider.riderCode)}</span>
              <span aria-hidden="true">·</span>
              <span class="font-medium text-slate-900">${escapeHtml(rider.clientName)}</span>
              <span aria-hidden="true">·</span>
              <span class="${rst.colorClass}">${rst.label}</span>
              <span aria-hidden="true">·</span>
              <span class="${kyc.colorClass}">KYC: ${kyc.label}</span>
              <span aria-hidden="true">·</span>
              <span class="${rider.trackingConsent ? 'text-emerald-700 font-medium' : 'text-slate-500'}">
                ${rider.trackingConsent ? 'Tracking consent granted' : 'Tracking consent not granted'}
              </span>
            </div>
          </div>
          <div class="flex items-center gap-2">
            ${
              canEdit
                ? `<button type="button" data-edit-rider class="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0">Edit Details</button>`
                : ''
            }
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-3 text-sm">
          <div><span class="text-slate-500 text-xs block">Joining Date</span><span class="font-mono tabular-nums text-slate-900">${escapeHtml(formatDateOnly(rider.joiningDate))}</span></div>
          <div><span class="text-slate-500 text-xs block">Rider Status</span><span class="${rst.colorClass}">${rst.label}</span></div>
          <div><span class="text-slate-500 text-xs block">Mobile / Alternate</span><span class="font-mono tabular-nums text-slate-900">${escapeHtml(rider.mobile)}${rider.alternateMobile ? ` · ${escapeHtml(rider.alternateMobile)}` : ''}</span></div>
          <div><span class="text-slate-500 text-xs block">Mother's Name / Contact</span><span class="text-slate-900">${escapeHtml(rider.motherName)}</span> <span class="text-slate-400">·</span> <span class="font-mono tabular-nums text-slate-700">${escapeHtml(rider.motherContact)}</span></div>
          <div><span class="text-slate-500 text-xs block">Present Address</span><span class="text-slate-800">${escapeHtml(rider.presentAddress)}</span></div>
          <div><span class="text-slate-500 text-xs block">Permanent / Hometown Address</span><span class="text-slate-800">${escapeHtml(rider.permanentAddress)}</span></div>
          <div><span class="text-slate-500 text-xs block">City / State / Pincode</span><span class="text-slate-800">${escapeHtml([rider.city, rider.state, rider.pincode].filter(Boolean).join(', ') || '—')}</span></div>
          <div><span class="text-slate-500 text-xs block">Vehicle &amp; Last Location</span><span class="font-mono text-slate-800">${escapeHtml(rider.vehicleNumber || '—')}</span> · <span class="text-slate-600">${
            rider.trackingConsent && rider.lastLat != null && rider.lastLng != null
              ? `${escapeHtml(rider.locationLabel || 'Pinned')} (${rider.lastLat.toFixed(4)}, ${rider.lastLng.toFixed(4)})`
              : 'Not pinned'
          }</span></div>
        </div>

        <div class="pt-4 border-t border-slate-200 flex flex-wrap items-end justify-between gap-4">
          <div class="flex items-end gap-2">
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1" for="rd-kyc-select">Update KYC Status</label>
              <select id="rd-kyc-select" class="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg">
                ${(['pending', 'in_review', 'verified', 'rejected', 'suspended'] as KycStatus[])
                  .map((s) => `<option value="${s}" ${rider.kycStatus === s ? 'selected' : ''}>${kycStatusLabel(s).label}</option>`)
                  .join('')}
              </select>
            </div>
            <button type="button" data-save-kyc class="px-3.5 py-1.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap shrink-0">Update Status</button>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            ${
              canEdit
                ? `<button type="button" data-toggle-status class="px-3.5 py-1.5 text-sm font-medium border rounded-lg whitespace-nowrap shrink-0 ${
                    rider.riderStatus === 'inactive'
                      ? 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                      : 'border-slate-300 text-slate-700 hover:bg-slate-50'
                  }">${rider.riderStatus === 'inactive' ? 'Mark Active' : 'Mark Inactive'}</button>`
                : ''
            }
            ${
              canEdit
                ? `<button type="button" data-toggle-consent class="px-3.5 py-1.5 text-sm font-medium border rounded-lg whitespace-nowrap shrink-0 ${
                    rider.trackingConsent
                      ? 'border-red-200 text-red-700 hover:bg-red-50'
                      : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                  }">${rider.trackingConsent ? 'Revoke Tracking Consent' : 'Record Tracking Consent'}</button>`
                : ''
            }
          </div>
        </div>

        <div class="pt-4 border-t border-slate-200">
          <div class="flex items-center justify-between gap-3 mb-3">
            <h3 class="text-sm font-semibold text-slate-900 font-display">Encrypted KYC Documents</h3>
            <span class="text-xs text-slate-500">AES-256-GCM encrypted at rest · PDF, DOCX, XLSX, PPTX, JPG, PNG</span>
          </div>

          <form id="rd-upload-form" class="grid grid-cols-1 md:grid-cols-12 gap-2.5 pb-4 mb-4 border-b border-slate-100 items-end">
            <div class="md:col-span-3">
              <label class="block text-xs text-slate-600 mb-1" for="rd-doc-type">Document type</label>
              <select id="rd-doc-type" name="docType" class="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg bg-white">
                ${requiredSlots.map((t) => `<option value="${t}">${DOC_TYPE_LABELS[t]}</option>`).join('')}
              </select>
            </div>
            <div class="md:col-span-3">
              <label class="block text-xs text-slate-600 mb-1" for="rd-doc-num">Doc number (masked)</label>
              <input id="rd-doc-num" name="docNumber" type="text" placeholder="Optional ID number" class="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg font-mono disabled:bg-slate-50 disabled:text-slate-400" />
            </div>
            <div class="md:col-span-4">
              <label class="block text-xs text-slate-600 mb-1" for="rd-doc-file">File (max 15 MB)</label>
              <input id="rd-doc-file" name="file" type="file" required accept=".pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png,.webp,.csv,.txt" class="w-full text-xs text-slate-600 file:mr-2 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-white file:text-slate-700 hover:file:bg-slate-50" />
            </div>
            <div class="md:col-span-2">
              <button type="submit" id="rd-upload-btn" class="w-full px-3 py-1.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5">${ICONS.upload} Upload</button>
            </div>
          </form>
          <input id="rd-quick-photo-input" type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" capture="user" class="hidden" />

          <div class="divide-y divide-slate-100 border border-slate-200 rounded-lg">
            ${requiredSlots
              .map((slot) => {
                const items = docsByType.get(slot) || [];
                if (items.length === 0) {
                  if (slot === 'photo') {
                    return `
                      <div class="px-4 py-2.5 flex items-center justify-between gap-2 text-sm">
                        <span class="font-medium text-slate-700">${DOC_TYPE_LABELS[slot]}</span>
                        <button type="button" data-quick-photo-trigger class="px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 border border-blue-200 rounded-md whitespace-nowrap flex items-center gap-1.5">${ICONS.camera} Upload Photo</button>
                      </div>
                    `;
                  }
                  return `
                    <div class="px-4 py-2.5 flex items-center justify-between text-sm">
                      <span class="font-medium text-slate-700">${DOC_TYPE_LABELS[slot]}</span>
                      <span class="text-xs text-slate-400">Not uploaded</span>
                    </div>
                  `;
                }
                return items
                  .map((doc) => {
                    const st = kycStatusLabel(doc.verificationStatus);
                    const img = isImageDoc(doc);
                    const missing = doc.fileAvailable === false;
                    return `
                      <div class="px-4 py-3 space-y-2">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                          <div class="flex items-center gap-3 min-w-0">
                            ${
                              img
                                ? missing
                                  ? `<div class="w-11 h-11 rounded-md border border-dashed border-amber-300 bg-amber-50 flex items-center justify-center text-amber-600 shrink-0" title="File missing — please re-upload">${ICONS.camera}</div>`
                                  : `<button type="button" data-doc-preview="${doc.id}" data-doc-name="${escapeHtml(doc.originalFilename)}" data-doc-label="${escapeHtml(DOC_TYPE_LABELS[slot])}" class="w-11 h-11 rounded-md overflow-hidden border border-slate-200 bg-slate-100 shrink-0 hover:opacity-90 transition-opacity" title="Preview image">
                                      <div data-doc-thumb="${doc.id}" class="w-full h-full flex items-center justify-center text-slate-400">${ICONS.camera}</div>
                                    </button>`
                                : ''
                            }
                            <div class="min-w-0">
                              <div class="text-sm font-medium text-slate-900">${DOC_TYPE_LABELS[slot]} · <span class="font-normal text-slate-600">${escapeHtml(doc.originalFilename)}</span></div>
                              <div class="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2">
                                <span class="${st.colorClass}">${st.label}</span>
                                ${missing ? `<span aria-hidden="true">·</span><span class="text-amber-700 font-medium">File missing — please re-upload</span>` : ''}
                                ${doc.docNumberMasked ? `<span aria-hidden="true">·</span><span class="font-mono">${escapeHtml(doc.docNumberMasked)}</span>` : ''}
                                <span aria-hidden="true">·</span>
                                <span class="tabular-nums">${formatBytes(doc.sizeBytes)}</span>
                                <span aria-hidden="true">·</span>
                                <span>${formatDateTime(doc.createdAt)}</span>
                              </div>
                            </div>
                          </div>
                          <div class="flex items-center gap-1.5 shrink-0">
                            ${
                              missing
                                ? `<button type="button" data-doc-reupload="${slot}" class="px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-50 border border-amber-300 rounded-md whitespace-nowrap">Re-upload</button>`
                                : `
                                  ${
                                    img
                                      ? `<button type="button" data-doc-preview="${doc.id}" data-doc-name="${escapeHtml(doc.originalFilename)}" data-doc-label="${escapeHtml(DOC_TYPE_LABELS[slot])}" class="px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 border border-slate-200 rounded-md whitespace-nowrap">Preview</button>`
                                      : ''
                                  }
                                  <button type="button" data-doc-analyze="${doc.id}" class="px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 border border-blue-200 rounded-md whitespace-nowrap">Analyze</button>
                                  <button type="button" data-doc-download="${doc.id}" data-doc-name="${escapeHtml(doc.originalFilename)}" class="px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 border border-slate-200 rounded-md whitespace-nowrap">Download</button>
                                `
                            }
                            <button type="button" data-doc-verify="${doc.id}" class="px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 border border-emerald-200 rounded-md whitespace-nowrap">Verify</button>
                            <button type="button" data-doc-reject="${doc.id}" class="px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 border border-red-200 rounded-md whitespace-nowrap">Reject</button>
                          </div>
                        </div>
                        ${
                          doc.aiSummary
                            ? `<div class="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">${escapeHtml(doc.aiSummary)}</div>`
                            : ''
                        }
                        <div data-doc-qa-area="${doc.id}" class="hidden space-y-2"></div>
                      </div>
                    `;
                  })
                  .join('');
              })
              .join('')}
          </div>
        </div>
      </div>
    `;

    container.querySelector('[data-edit-rider]')?.addEventListener('click', () => {
      closeModal();
      openRiderFormModal({
        clients: params.clients,
        rider,
        onSaved: () => params.onUpdated(),
      });
    });

    container.querySelector('[data-save-kyc]')?.addEventListener('click', async () => {
      const sel = container.querySelector<HTMLSelectElement>('#rd-kyc-select')!;
      try {
        await api.updateRiderKyc(rider.id, sel.value as KycStatus);
        showToast('KYC status updated.', 'success');
        const fresh = await api.getRider(rider.id);
        params.onUpdated();
        renderInner(container, fresh.rider, fresh.documents, closeModal);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to update KYC.', 'error');
      }
    });

    container.querySelector('[data-toggle-status]')?.addEventListener('click', async () => {
      const next: RiderStatus = rider.riderStatus === 'inactive' ? 'active' : 'inactive';
      try {
        await api.updateRider(rider.id, { riderStatus: next });
        showToast(`Rider marked ${next === 'active' ? 'Active' : 'Inactive'}.`, 'success');
        const fresh = await api.getRider(rider.id);
        params.onUpdated();
        renderInner(container, fresh.rider, fresh.documents, closeModal);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to update rider status.', 'error');
      }
    });

    container.querySelector('[data-toggle-consent]')?.addEventListener('click', async () => {
      const next = !rider.trackingConsent;
      const ok = await confirmAction({
        title: next ? 'Record Live Tracking Consent' : 'Revoke Live Tracking Consent',
        message: next
          ? `Confirm that ${rider.fullName} has provided explicit consent for location tracking during active shifts.`
          : `Revoking consent will remove ${rider.fullName} from the live Google Maps tracking view.`,
        confirmText: next ? 'Record Consent' : 'Revoke Consent',
        danger: !next,
      });
      if (!ok) return;
      try {
        await api.updateRiderConsent(rider.id, next);
        showToast(next ? 'Tracking consent recorded.' : 'Tracking consent revoked.', 'success');
        const fresh = await api.getRider(rider.id);
        params.onUpdated();
        renderInner(container, fresh.rider, fresh.documents, closeModal);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to update consent.', 'error');
      }
    });

    const docTypeSel = container.querySelector<HTMLSelectElement>('#rd-doc-type')!;
    const docNumInput = container.querySelector<HTMLInputElement>('#rd-doc-num')!;
    const docFileInput = container.querySelector<HTMLInputElement>('#rd-doc-file')!;
    const syncUploadInputs = () => {
      if (docTypeSel.value === 'photo') {
        docFileInput.accept = 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp';
        docNumInput.value = '';
        docNumInput.disabled = true;
        docNumInput.placeholder = 'Not required for photo';
      } else {
        docFileInput.accept = '.pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png,.webp,.csv,.txt';
        docNumInput.disabled = false;
        docNumInput.placeholder = 'Optional ID number';
      }
    };
    docTypeSel.addEventListener('change', syncUploadInputs);
    syncUploadInputs();

    const quickPhotoInput = container.querySelector<HTMLInputElement>('#rd-quick-photo-input')!;
    container.querySelectorAll<HTMLButtonElement>('[data-quick-photo-trigger]').forEach((btn) => {
      btn.addEventListener('click', () => quickPhotoInput.click());
    });
    quickPhotoInput.addEventListener('change', async () => {
      const file = quickPhotoInput.files?.[0];
      if (!file) return;
      const uploadBtn = container.querySelector<HTMLButtonElement>('#rd-upload-btn');
      if (uploadBtn) {
        uploadBtn.disabled = true;
        uploadBtn.textContent = 'Encrypting...';
      }
      try {
        await api.uploadRiderDocument(rider.id, { file, docType: 'photo' });
        showToast('Rider photo encrypted and uploaded.', 'success');
        const fresh = await api.getRider(rider.id);
        params.onUpdated();
        renderInner(container, fresh.rider, fresh.documents, closeModal);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Photo upload failed.', 'error');
      } finally {
        quickPhotoInput.value = '';
        if (uploadBtn) {
          uploadBtn.disabled = false;
          uploadBtn.innerHTML = `${ICONS.upload} Upload`;
        }
      }
    });

    if (latestPhoto) {
      container.querySelector('[data-header-photo-btn]')?.addEventListener('click', () => {
        openPhotoPreview(`Rider Photo · ${rider.fullName}`, latestPhoto.id, latestPhoto.originalFilename);
      });
    }

    container.querySelectorAll<HTMLButtonElement>('[data-doc-preview]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.docPreview);
        const label = btn.dataset.docLabel || 'Image';
        const name = btn.dataset.docName || 'image';
        openPhotoPreview(`${label} · ${rider.fullName}`, id, name);
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-doc-reupload]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = (btn.dataset.docReupload || 'other') as DocType;
        if (slot === 'photo') {
          quickPhotoInput.click();
          return;
        }
        docTypeSel.value = slot;
        syncUploadInputs();
        docFileInput.focus();
        docFileInput.click();
      });
    });

    // Asynchronously decrypt & render image thumbnails only when file bytes are available
    const imageDocs = documents.filter((d) => isImageDoc(d) && d.fileAvailable !== false);
    for (const doc of imageDocs) {
      api
        .fetchAuthenticatedBlobUrl(`/api/documents/${doc.id}/download`)
        .then((url) => {
          if (isClosed || mySeq !== renderSeq) {
            URL.revokeObjectURL(url);
            return;
          }
          activeBlobUrls.push(url);
          const thumbEl = container.querySelector<HTMLElement>(`[data-doc-thumb="${doc.id}"]`);
          if (thumbEl) {
            thumbEl.innerHTML = `<img src="${url}" alt="${escapeHtml(DOC_TYPE_LABELS[doc.docType])}" class="w-full h-full object-cover" />`;
          }
          if (latestPhoto && doc.id === latestPhoto.id) {
            const headerEl = container.querySelector<HTMLElement>('[data-header-photo]');
            if (headerEl) {
              headerEl.innerHTML = `<img src="${url}" alt="${escapeHtml(rider.fullName)}" class="w-full h-full object-cover" />`;
            }
          }
        })
        .catch(() => {
          // Leave icon placeholder on fetch error
        });
    }

    const uploadForm = container.querySelector<HTMLFormElement>('#rd-upload-form')!;
    uploadForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const file = docFileInput.files?.[0];
      if (!file) return;
      const btn = container.querySelector<HTMLButtonElement>('#rd-upload-btn')!;
      btn.disabled = true;
      btn.textContent = 'Encrypting...';
      try {
        const docType = docTypeSel.value as DocType;
        await api.uploadRiderDocument(rider.id, {
          file,
          docType,
          docNumber: docType === 'photo' ? '' : docNumInput.value.trim(),
        });
        showToast(
          docType === 'photo' ? 'Rider photo encrypted and uploaded.' : 'Document encrypted and uploaded.',
          'success',
        );
        const fresh = await api.getRider(rider.id);
        params.onUpdated();
        renderInner(container, fresh.rider, fresh.documents, closeModal);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Upload failed.', 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = `${ICONS.upload} Upload`;
      }
    });

    container.querySelectorAll<HTMLButtonElement>('[data-doc-download]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.docDownload);
        const name = btn.dataset.docName || 'document';
        try {
          await api.downloadAuthenticatedFile(`/api/documents/${id}/download`, name);
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Download failed.', 'error');
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-doc-verify]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.docVerify);
        try {
          await api.verifyDocument(id, 'verified');
          showToast('Document marked verified.', 'success');
          const fresh = await api.getRider(rider.id);
          params.onUpdated();
          renderInner(container, fresh.rider, fresh.documents, closeModal);
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Failed to verify.', 'error');
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-doc-reject]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.docReject);
        try {
          await api.verifyDocument(id, 'rejected', 'Rejected during manager KYC review.');
          showToast('Document marked rejected.', 'info');
          const fresh = await api.getRider(rider.id);
          params.onUpdated();
          renderInner(container, fresh.rider, fresh.documents, closeModal);
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Failed to reject.', 'error');
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-doc-analyze]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.docAnalyze);
        const area = container.querySelector<HTMLElement>(`[data-doc-qa-area="${id}"]`)!;
        area.classList.remove('hidden');
        area.innerHTML = `<div class="text-xs text-slate-500">Analyzing document securely on server...</div>`;
        btn.disabled = true;
        try {
          const { analysis } = await api.analyzeDocument(id);
          if (analysis) {
            area.innerHTML = `
              <div class="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2 text-xs">
                <div class="font-semibold text-slate-900">${escapeHtml(analysis.documentTypeDetected)} — Summary</div>
                <p class="text-slate-700">${escapeHtml(analysis.summary)}</p>
                <div class="grid grid-cols-2 gap-2 pt-1">
                  ${analysis.holderName ? `<div><span class="text-slate-500">Name:</span> ${escapeHtml(analysis.holderName)}</div>` : ''}
                  ${analysis.idNumberMasked ? `<div><span class="text-slate-500">ID (Masked):</span> <span class="font-mono">${escapeHtml(analysis.idNumberMasked)}</span></div>` : ''}
                  ${analysis.issueOrExpiryDate ? `<div><span class="text-slate-500">Date/Expiry:</span> ${escapeHtml(analysis.issueOrExpiryDate)}</div>` : ''}
                  ${analysis.address ? `<div class="col-span-2"><span class="text-slate-500">Address:</span> ${escapeHtml(analysis.address)}</div>` : ''}
                </div>
                ${
                  analysis.warnings.length
                    ? `<div class="text-amber-800 pt-1">Warnings: ${analysis.warnings.map(escapeHtml).join(' · ')}</div>`
                    : ''
                }
                <form class="flex gap-2 pt-2 border-t border-slate-200" data-qa-form="${id}">
                  <input type="text" placeholder="Ask a question about this file..." class="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md" required />
                  <button type="submit" class="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md whitespace-nowrap">Ask</button>
                </form>
                <div data-qa-answer="${id}" class="prose-ops text-xs"></div>
              </div>
            `;
            area.querySelector<HTMLFormElement>(`[data-qa-form="${id}"]`)?.addEventListener('submit', async (ev) => {
              ev.preventDefault();
              const input = ev.currentTarget as HTMLFormElement;
              const qInput = input.querySelector('input')!;
              const ansEl = area.querySelector<HTMLElement>(`[data-qa-answer="${id}"]`)!;
              ansEl.textContent = 'Reading file...';
              try {
                const res = await api.analyzeDocument(id, qInput.value.trim());
                ansEl.innerHTML = renderSafeMarkdown(res.answer || '');
              } catch (err) {
                ansEl.textContent = err instanceof Error ? err.message : 'Unable to answer question.';
              }
            });
          }
        } catch (err) {
          area.innerHTML = `<div class="text-xs text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Analysis failed.')}</div>`;
        } finally {
          btn.disabled = false;
        }
      });
    });
  };

  openModal({
    title: detail.rider.fullName,
    subtitle: `Rider Profile & Encrypted KYC Records`,
    maxWidthClass: 'max-w-4xl',
    bodyHtml: '<div data-detail-root></div>',
    onMount: (overlay, close) => {
      const root = overlay.querySelector<HTMLElement>('[data-detail-root]')!;
      renderInner(root, detail.rider, detail.documents, close);
    },
    onClose: () => {
      isClosed = true;
      renderSeq++;
      revokeBlobUrls();
    },
  });
}
