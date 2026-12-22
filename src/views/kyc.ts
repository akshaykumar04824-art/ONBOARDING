import { api } from '../api.ts';
import type { Manager, RiderDocument, StandaloneFile } from '../types.ts';
import {
  DOC_TYPE_LABELS,
  escapeHtml,
  formatBytes,
  formatDateTime,
  ICONS,
  kycStatusLabel,
  renderSafeMarkdown,
} from '../utils.ts';
import { confirmAction, openModal, showToast } from '../ui/feedback.ts';

export async function renderKycView(root: HTMLElement, deps: { manager: Manager }): Promise<void> {
  let activeTab: 'kyc' | 'analyzer' = 'kyc';
  const canDelete = deps.manager.role === 'owner_admin' || deps.manager.role === 'ops_manager';

  const docFilters = { docType: '', status: '' };

  const renderShell = () => {
    root.innerHTML = `
      <div class="space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 class="text-2xl font-semibold text-slate-900 font-display tracking-tight">KYC Records &amp; Document Analyzer</h1>
            <p class="text-sm text-slate-500 mt-0.5">Encrypted rider documents (AES-256-GCM) and file summarization for PDF, DOCX, XLSX, PPTX, and images.</p>
          </div>
          <div class="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg shrink-0">
            <button type="button" data-tab="kyc" class="px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
              activeTab === 'kyc' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }">Rider KYC Vault</button>
            <button type="button" data-tab="analyzer" class="px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
              activeTab === 'analyzer' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }">Document Analyzer</button>
          </div>
        </div>
        <div id="kyc-tab-body"></div>
      </div>
    `;

    root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab as 'kyc' | 'analyzer';
        renderShell();
      });
    });

    const body = root.querySelector<HTMLElement>('#kyc-tab-body')!;
    if (activeTab === 'kyc') {
      renderKycTab(body);
    } else {
      renderAnalyzerTab(body);
    }
  };

  const openQaModal = (params: {
    title: string;
    subtitle: string;
    analysis?: RiderDocument['aiExtractedJson'];
    askFn: (question: string) => Promise<string>;
  }) => {
    const a = params.analysis;
    openModal({
      title: params.title,
      subtitle: params.subtitle,
      maxWidthClass: 'max-w-2xl',
      bodyHtml: `
        <div class="space-y-4">
          ${
            a
              ? `
                <div class="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3 text-sm">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="font-semibold text-slate-900">${escapeHtml(a.documentTypeDetected || 'Document Summary')}</div>
                    ${a.issueOrExpiryDate ? `<div class="text-xs font-mono text-slate-500">${escapeHtml(a.issueOrExpiryDate)}</div>` : ''}
                  </div>
                  <p class="text-slate-700 leading-relaxed">${escapeHtml(a.summary)}</p>
                  ${
                    a.holderName || a.idNumberMasked || a.address
                      ? `<div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-200 text-xs">
                          ${a.holderName ? `<div><span class="text-slate-500">Holder:</span> <span class="font-medium text-slate-900">${escapeHtml(a.holderName)}</span></div>` : ''}
                          ${a.idNumberMasked ? `<div><span class="text-slate-500">ID (Masked):</span> <span class="font-mono text-slate-900">${escapeHtml(a.idNumberMasked)}</span></div>` : ''}
                          ${a.address ? `<div class="sm:col-span-2"><span class="text-slate-500">Address:</span> <span class="text-slate-800">${escapeHtml(a.address)}</span></div>` : ''}
                        </div>`
                      : ''
                  }
                  ${
                    a.keyFacts?.length
                      ? `<div class="pt-2 border-t border-slate-200">
                          <div class="text-xs font-medium text-slate-500 mb-1.5">Extracted Key Data</div>
                          <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                            ${a.keyFacts.map((kf) => `<div class="bg-white border border-slate-200 rounded px-2.5 py-1.5"><span class="text-slate-500">${escapeHtml(kf.label)}:</span> <span class="text-slate-900 font-medium">${escapeHtml(kf.value)}</span></div>`).join('')}
                          </div>
                        </div>`
                      : ''
                  }
                  ${
                    a.warnings?.length
                      ? `<div class="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
                          <span class="font-semibold">Warnings:</span> ${a.warnings.map(escapeHtml).join(' · ')}
                        </div>`
                      : ''
                  }
                </div>
              `
              : ''
          }
          <form id="doc-qa-modal-form" class="space-y-2">
            <label class="block text-xs font-medium text-slate-700">Ask a question grounded in this file</label>
            <div class="flex gap-2">
              <input id="doc-qa-input" type="text" required placeholder="e.g., What is the validity date or main action items?" class="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg focus:border-blue-600 focus:outline-none" />
              <button type="submit" id="doc-qa-btn" class="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap shrink-0">Ask</button>
            </div>
          </form>
          <div id="doc-qa-history" class="space-y-3"></div>
        </div>
      `,
      onMount: (overlay) => {
        const form = overlay.querySelector<HTMLFormElement>('#doc-qa-modal-form')!;
        const input = overlay.querySelector<HTMLInputElement>('#doc-qa-input')!;
        const btn = overlay.querySelector<HTMLButtonElement>('#doc-qa-btn')!;
        const history = overlay.querySelector<HTMLElement>('#doc-qa-history')!;

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const q = input.value.trim();
          if (!q) return;
          btn.disabled = true;
          btn.textContent = 'Reading...';
          const block = document.createElement('div');
          block.className = 'border border-slate-200 rounded-lg p-3 space-y-1.5';
          block.innerHTML = `<div class="text-xs font-medium text-slate-500">Q: ${escapeHtml(q)}</div><div class="text-xs text-slate-400">Analyzing file...</div>`;
          history.prepend(block);
          try {
            const answer = await params.askFn(q);
            block.innerHTML = `<div class="text-xs font-medium text-slate-500">Q: ${escapeHtml(q)}</div><div class="prose-ops mt-1">${renderSafeMarkdown(answer)}</div>`;
            input.value = '';
          } catch (err) {
            block.innerHTML = `<div class="text-xs font-medium text-slate-500">Q: ${escapeHtml(q)}</div><div class="text-xs text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Unable to answer.')}</div>`;
          } finally {
            btn.disabled = false;
            btn.textContent = 'Ask';
          }
        });
      },
    });
  };

  const renderKycTab = async (body: HTMLElement) => {
    body.innerHTML = `
      <div class="space-y-4">
        <div class="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap gap-3 items-center">
          <select id="kyc-filter-type" class="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            <option value="">All Document Types</option>
            ${Object.entries(DOC_TYPE_LABELS)
              .map(([val, label]) => `<option value="${val}" ${docFilters.docType === val ? 'selected' : ''}>${label}</option>`)
              .join('')}
          </select>
          <select id="kyc-filter-status" class="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
            <option value="">All Verification Status</option>
            <option value="pending" ${docFilters.status === 'pending' ? 'selected' : ''}>Pending</option>
            <option value="in_review" ${docFilters.status === 'in_review' ? 'selected' : ''}>In Review</option>
            <option value="verified" ${docFilters.status === 'verified' ? 'selected' : ''}>Verified</option>
            <option value="rejected" ${docFilters.status === 'rejected' ? 'selected' : ''}>Rejected</option>
          </select>
        </div>
        <div id="kyc-table-container" class="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div class="px-5 py-10 text-center text-sm text-slate-500">Loading KYC records...</div>
        </div>
      </div>
    `;

    const tableContainer = body.querySelector<HTMLElement>('#kyc-table-container')!;
    const loadDocs = async () => {
      try {
        const { documents } = await api.listDocuments(docFilters);
        if (documents.length === 0) {
          tableContainer.innerHTML = `
            <div class="px-6 py-14 text-center">
              <div class="text-sm font-medium text-slate-900">No KYC documents uploaded yet</div>
              <p class="text-xs text-slate-500 mt-1">Open any rider inside Rider Database to upload Rider Photo, Aadhaar, PAN, Driving Licence, Bike RC, or Electricity Bill.</p>
            </div>
          `;
          return;
        }
        tableContainer.innerHTML = `
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-500">
                  <th class="px-4 py-2.5">Rider / Client</th>
                  <th class="px-4 py-2.5">Document</th>
                  <th class="px-4 py-2.5">Masked ID</th>
                  <th class="px-4 py-2.5">Size</th>
                  <th class="px-4 py-2.5">Status</th>
                  <th class="px-4 py-2.5">Uploaded</th>
                  <th class="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${documents
                  .map((d) => {
                    const st = kycStatusLabel(d.verificationStatus);
                    return `
                      <tr class="hover:bg-slate-50">
                        <td class="px-4 py-3">
                          <div class="font-medium text-slate-900">${escapeHtml(d.riderName || '')}</div>
                          <div class="text-xs text-slate-500">${escapeHtml(d.clientName || '')} · <span class="font-mono">${escapeHtml(d.riderCode || '')}</span></div>
                        </td>
                        <td class="px-4 py-3">
                          <div class="text-slate-900">${DOC_TYPE_LABELS[d.docType]}</div>
                          <div class="text-xs text-slate-500 truncate max-w-[200px]">${escapeHtml(d.originalFilename)}</div>
                        </td>
                        <td class="px-4 py-3 font-mono text-xs text-slate-700">${escapeHtml(d.docNumberMasked || '—')}</td>
                        <td class="px-4 py-3 font-mono text-xs tabular-nums text-slate-500">${formatBytes(d.sizeBytes)}</td>
                        <td class="px-4 py-3 text-xs whitespace-nowrap ${d.fileAvailable === false ? 'text-amber-700 font-medium' : st.colorClass}">${d.fileAvailable === false ? `${st.label} · File missing` : st.label}</td>
                        <td class="px-4 py-3 text-xs text-slate-500 whitespace-nowrap tabular-nums">${formatDateTime(d.createdAt)}</td>
                        <td class="px-4 py-3 text-right whitespace-nowrap">
                          ${
                            d.fileAvailable === false
                              ? `<span class="text-xs text-amber-700 mr-1.5">Re-upload in Rider Profile</span>`
                              : `
                                ${
                                  d.docType === 'photo' || d.mimeType.startsWith('image/')
                                    ? `<button type="button" data-kdoc-preview="${d.id}" data-label="${escapeHtml(DOC_TYPE_LABELS[d.docType])} · ${escapeHtml(d.riderName || '')}" data-name="${escapeHtml(d.originalFilename)}" class="px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded">Preview</button>`
                                    : ''
                                }
                                <button type="button" data-kdoc-analyze="${d.id}" class="px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 rounded">Analyze / Q&amp;A</button>
                                <button type="button" data-kdoc-download="${d.id}" data-name="${escapeHtml(d.originalFilename)}" class="px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded">Download</button>
                              `
                          }
                          <button type="button" data-kdoc-verify="${d.id}" class="px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 rounded">Verify</button>
                          <button type="button" data-kdoc-reject="${d.id}" class="px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 rounded">Reject</button>
                          ${
                            canDelete
                              ? `<button type="button" data-kdoc-del="${d.id}" class="px-2 py-1 text-xs font-medium text-slate-500 hover:text-red-700 rounded">Del</button>`
                              : ''
                          }
                        </td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        `;

        tableContainer.querySelectorAll<HTMLButtonElement>('[data-kdoc-preview]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = Number(btn.dataset.kdocPreview);
            const title = btn.dataset.label || 'Image Preview';
            const filename = btn.dataset.name || 'image';
            let previewUrl: string | null = null;
            openModal({
              title,
              subtitle: `${filename} · AES-256-GCM decrypted in session`,
              maxWidthClass: 'max-w-xl',
              bodyHtml: `<div data-preview-box class="min-h-[240px] flex items-center justify-center bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs text-slate-500">Decrypting image...</div>`,
              onMount: async (overlay) => {
                const box = overlay.querySelector<HTMLElement>('[data-preview-box]')!;
                try {
                  previewUrl = await api.fetchAuthenticatedBlobUrl(`/api/documents/${id}/download`);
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
          });
        });

        tableContainer.querySelectorAll<HTMLButtonElement>('[data-kdoc-download]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.downloadAuthenticatedFile(
                `/api/documents/${btn.dataset.kdocDownload}/download`,
                btn.dataset.name || 'document',
              );
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Download failed.', 'error');
            }
          });
        });

        tableContainer.querySelectorAll<HTMLButtonElement>('[data-kdoc-verify]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.verifyDocument(Number(btn.dataset.kdocVerify), 'verified');
              showToast('Document verified.', 'success');
              await loadDocs();
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Failed to verify.', 'error');
            }
          });
        });

        tableContainer.querySelectorAll<HTMLButtonElement>('[data-kdoc-reject]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.verifyDocument(Number(btn.dataset.kdocReject), 'rejected', 'Rejected in KYC Vault.');
              showToast('Document rejected.', 'info');
              await loadDocs();
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Failed to reject.', 'error');
            }
          });
        });

        tableContainer.querySelectorAll<HTMLButtonElement>('[data-kdoc-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const ok = await confirmAction({
              title: 'Delete Document',
              message: 'Permanently delete this encrypted KYC document from storage?',
              confirmText: 'Delete',
              danger: true,
            });
            if (!ok) return;
            try {
              await api.deleteDocument(Number(btn.dataset.kdocDel));
              showToast('Document deleted.', 'success');
              await loadDocs();
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
            }
          });
        });

        tableContainer.querySelectorAll<HTMLButtonElement>('[data-kdoc-analyze]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = Number(btn.dataset.kdocAnalyze);
            const doc = documents.find((x) => x.id === id);
            if (!doc) return;
            let analysis = doc.aiExtractedJson;
            if (!analysis) {
              btn.disabled = true;
              btn.textContent = 'Analyzing...';
              try {
                const res = await api.analyzeDocument(id);
                analysis = res.analysis || null;
                doc.aiExtractedJson = analysis;
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'Analysis failed.', 'error');
                btn.disabled = false;
                btn.textContent = 'Analyze / Q&A';
                return;
              } finally {
                btn.disabled = false;
                btn.textContent = 'Analyze / Q&A';
              }
            }
            openQaModal({
              title: `${DOC_TYPE_LABELS[doc.docType]} · ${doc.riderName || ''}`,
              subtitle: doc.originalFilename,
              analysis,
              askFn: async (q) => (await api.analyzeDocument(id, q)).answer || '',
            });
          });
        });
      } catch (err) {
        tableContainer.innerHTML = `<div class="px-5 py-10 text-center text-sm text-red-700">${escapeHtml(err instanceof Error ? err.message : 'Unable to load KYC records.')}</div>`;
      }
    };

    body.querySelector<HTMLSelectElement>('#kyc-filter-type')?.addEventListener('change', (e) => {
      docFilters.docType = (e.target as HTMLSelectElement).value;
      loadDocs();
    });
    body.querySelector<HTMLSelectElement>('#kyc-filter-status')?.addEventListener('change', (e) => {
      docFilters.status = (e.target as HTMLSelectElement).value;
      loadDocs();
    });

    await loadDocs();
  };

  const renderAnalyzerTab = async (body: HTMLElement) => {
    body.innerHTML = `
      <div class="space-y-5">
        <form id="fa-upload-form" class="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div class="md:col-span-4">
            <label class="block text-xs font-medium text-slate-700 mb-1" for="fa-title">Document label</label>
            <input id="fa-title" type="text" placeholder="e.g., Zomato March Roster or Onboarding Deck" class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
          </div>
          <div class="md:col-span-6">
            <label class="block text-xs font-medium text-slate-700 mb-1" for="fa-file">Upload file (.pdf, .docx, .xlsx, .pptx, image — max 15 MB)</label>
            <input id="fa-file" type="file" required accept=".pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png,.webp,.csv,.txt" class="w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3.5 file:rounded-lg file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100" />
          </div>
          <div class="md:col-span-2">
            <button type="submit" id="fa-submit-btn" class="w-full px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5">${ICONS.upload} Upload &amp; Analyze</button>
          </div>
        </form>

        <div id="fa-list" class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="md:col-span-2 text-sm text-slate-500 py-8 text-center">Loading uploaded files...</div>
        </div>
      </div>
    `;

    const listEl = body.querySelector<HTMLElement>('#fa-list')!;
    const loadFiles = async () => {
      try {
        const { files } = await api.listFiles();
        if (files.length === 0) {
          listEl.innerHTML = `
            <div class="md:col-span-2 bg-white border border-slate-200 rounded-xl px-6 py-12 text-center">
              <div class="text-sm font-medium text-slate-900">No operations files uploaded yet</div>
              <p class="text-xs text-slate-500 mt-1">Upload PDF contracts, Word SOPs, Excel rider sheets, or PowerPoint decks above to summarize key points and ask grounded questions.</p>
            </div>
          `;
          return;
        }
        listEl.innerHTML = files
          .map(
            (f: StandaloneFile) => `
              <div class="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3">
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0">
                    <div class="font-semibold text-slate-900 truncate">${escapeHtml(f.title)}</div>
                    <div class="text-xs text-slate-500 mt-0.5 truncate">${escapeHtml(f.originalFilename)} · <span class="tabular-nums">${formatBytes(f.sizeBytes)}</span> · ${formatDateTime(f.createdAt)}</div>
                  </div>
                  <button type="button" data-fa-del="${f.id}" class="p-1 text-slate-400 hover:text-red-600 shrink-0" aria-label="Delete file">${ICONS.trash}</button>
                </div>
                <p class="text-sm text-slate-700 leading-relaxed line-clamp-4">${escapeHtml(f.aiSummary || 'Uploaded securely. Click Open Analysis to summarize or ask questions.')}</p>
                <div class="mt-auto pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                  <button type="button" data-fa-open="${f.id}" class="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap">Open Analysis &amp; Q&amp;A</button>
                  <button type="button" data-fa-dl="${f.id}" data-name="${escapeHtml(f.originalFilename)}" class="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap">Download</button>
                </div>
              </div>
            `,
          )
          .join('');

        listEl.querySelectorAll<HTMLButtonElement>('[data-fa-dl]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.downloadAuthenticatedFile(
                `/api/files/${btn.dataset.faDl}/download`,
                btn.dataset.name || 'file',
              );
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Download failed.', 'error');
            }
          });
        });

        listEl.querySelectorAll<HTMLButtonElement>('[data-fa-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const ok = await confirmAction({
              title: 'Delete File',
              message: 'Delete this encrypted file and its extracted summary?',
              confirmText: 'Delete',
              danger: true,
            });
            if (!ok) return;
            try {
              await api.deleteStandaloneFile(Number(btn.dataset.faDel));
              showToast('File deleted.', 'success');
              await loadFiles();
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
            }
          });
        });

        listEl.querySelectorAll<HTMLButtonElement>('[data-fa-open]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = Number(btn.dataset.faOpen);
            const item = files.find((x) => x.id === id);
            if (!item) return;
            let analysis = item.aiExtractedJson;
            if (!analysis) {
              btn.disabled = true;
              btn.textContent = 'Analyzing...';
              try {
                const res = await api.analyzeStandaloneFile(id);
                analysis = res.analysis || null;
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'Analysis failed.', 'error');
                btn.disabled = false;
                btn.textContent = 'Open Analysis & Q&A';
                return;
              } finally {
                btn.disabled = false;
                btn.textContent = 'Open Analysis & Q&A';
              }
            }
            openQaModal({
              title: item.title,
              subtitle: item.originalFilename,
              analysis,
              askFn: async (q) => (await api.analyzeStandaloneFile(id, q)).answer || '',
            });
          });
        });
      } catch (err) {
        listEl.innerHTML = `<div class="md:col-span-2 text-sm text-red-700 py-8 text-center">${escapeHtml(err instanceof Error ? err.message : 'Failed to load files.')}</div>`;
      }
    };

    const form = body.querySelector<HTMLFormElement>('#fa-upload-form')!;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fileInput = body.querySelector<HTMLInputElement>('#fa-file')!;
      const file = fileInput.files?.[0];
      if (!file) return;
      const btn = body.querySelector<HTMLButtonElement>('#fa-submit-btn')!;
      btn.disabled = true;
      btn.textContent = 'Analyzing...';
      try {
        const res = await api.uploadStandaloneFile(
          file,
          body.querySelector<HTMLInputElement>('#fa-title')!.value.trim(),
        );
        if (res.analysisError) {
          showToast(`Uploaded, but analysis returned: ${res.analysisError}`, 'info');
        } else {
          showToast('File encrypted and analyzed.', 'success');
        }
        form.reset();
        await loadFiles();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Upload failed.', 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = `${ICONS.upload} Upload &amp; Analyze`;
      }
    });

    await loadFiles();
  };

  renderShell();
}
