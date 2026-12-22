import { escapeHtml, ICONS } from '../utils.ts';

let toastContainer: HTMLElement | null = null;

function ensureToastContainer(): HTMLElement {
  if (!toastContainer || !document.body.contains(toastContainer)) {
    toastContainer = document.createElement('div');
    toastContainer.className = 'fixed bottom-5 right-5 z-[100] flex flex-col gap-2 max-w-sm pointer-events-none';
    document.body.appendChild(toastContainer);
  }
  return toastContainer;
}

export function showToast(message: string, kind: 'success' | 'error' | 'info' = 'info'): void {
  const container = ensureToastContainer();
  const el = document.createElement('div');
  const borderClass =
    kind === 'success'
      ? 'border-emerald-200 bg-white text-slate-900'
      : kind === 'error'
        ? 'border-red-200 bg-white text-red-900'
        : 'border-slate-200 bg-white text-slate-900';

  const label = kind === 'success' ? 'Done' : kind === 'error' ? 'Error' : 'Notice';
  const labelColor =
    kind === 'success'
      ? 'text-emerald-700'
      : kind === 'error'
        ? 'text-red-700'
        : 'text-blue-700';

  el.className = `pointer-events-auto border ${borderClass} rounded-lg shadow-lg px-4 py-3 text-sm animate-slide-up flex items-start justify-between gap-3`;
  el.innerHTML = `
    <div class="min-w-0">
      <div class="text-xs font-semibold ${labelColor}">${label}</div>
      <div class="text-slate-700 mt-0.5 break-words">${escapeHtml(message)}</div>
    </div>
    <button type="button" class="text-slate-400 hover:text-slate-700 p-0.5 shrink-0" aria-label="Dismiss">${ICONS.close}</button>
  `;
  el.querySelector('button')?.addEventListener('click', () => el.remove());
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, kind === 'error' ? 5500 : 3500);
}

export function openModal(params: {
  title: string;
  subtitle?: string;
  bodyHtml: string;
  maxWidthClass?: string;
  onMount?: (overlay: HTMLElement, close: () => void) => void;
  onClose?: () => void;
}): () => void {
  const overlay = document.createElement('div');
  overlay.className =
    'fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px] flex items-center justify-center p-4 animate-fade-in overflow-y-auto';

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onEsc);
    overlay.remove();
    params.onClose?.();
  };

  const onEsc = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onEsc);

  overlay.innerHTML = `
    <div class="w-full ${params.maxWidthClass || 'max-w-2xl'} bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col animate-slide-up" role="dialog" aria-modal="true">
      <div class="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 shrink-0">
        <div class="min-w-0">
          <h2 class="text-lg font-semibold text-slate-900 font-display truncate">${escapeHtml(params.title)}</h2>
          ${params.subtitle ? `<p class="text-xs text-slate-500 mt-0.5">${escapeHtml(params.subtitle)}</p>` : ''}
        </div>
        <button type="button" data-modal-close class="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition-colors shrink-0" aria-label="Close modal">${ICONS.close}</button>
      </div>
      <div class="p-6 overflow-y-auto flex-1" data-modal-body>
        ${params.bodyHtml}
      </div>
    </div>
  `;

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelector('[data-modal-close]')?.addEventListener('click', close);
  document.body.appendChild(overlay);
  params.onMount?.(overlay, close);
  return close;
}

export function confirmAction(params: {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: boolean, close: () => void) => {
      if (settled) return;
      settled = true;
      close();
      resolve(val);
    };
    openModal({
      title: params.title,
      maxWidthClass: 'max-w-md',
      bodyHtml: `
        <p class="text-sm text-slate-600 leading-relaxed">${escapeHtml(params.message)}</p>
        <div class="mt-6 flex items-center justify-end gap-2.5">
          <button type="button" data-cancel class="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0">Cancel</button>
          <button type="button" data-confirm class="px-4 py-2 text-sm font-medium text-white rounded-lg whitespace-nowrap shrink-0 ${
            params.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'
          }">${escapeHtml(params.confirmText || 'Confirm')}</button>
        </div>
      `,
      onMount: (overlay, close) => {
        overlay.querySelector('[data-cancel]')?.addEventListener('click', () => finish(false, close));
        overlay.querySelector('[data-confirm]')?.addEventListener('click', () => finish(true, close));
        overlay.querySelector('[data-modal-close]')?.addEventListener('click', () => {
          if (!settled) {
            settled = true;
            resolve(false);
          }
        });
      },
    });
  });
}
