import { inArtifact, cap, desktopWindow } from './platform.js';
// Small UI toolkit: escaping, modal, toast, forms, CSV, printing.
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 2600);
}
window.addEventListener('ihf-toast', e => toast(e.detail));

export function modal(title, bodyHTML, { wide = false, onMount, actions = '' } = {}) {
  closeModal();
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    <header><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Close">✕</button></header>
    <div class="modal-body">${bodyHTML}</div>
    ${actions ? `<footer>${actions}</footer>` : ''}
  </div>`;
  wrap.addEventListener('click', e => { if (e.target === wrap || e.target.closest('[data-close]')) closeModal(); });
  document.body.appendChild(wrap);
  document.addEventListener('keydown', escClose);
  const first = wrap.querySelector('input,select,textarea');
  if (first) setTimeout(() => first.focus(), 30);
  onMount && onMount(wrap);
  return wrap;
}
function escClose(e) { if (e.key === 'Escape') closeModal(); }
export function closeModal() {
  document.querySelectorAll('.modal-backdrop').forEach(m => m.remove());
  document.removeEventListener('keydown', escClose);
}

// Read a form into an object; numeric inputs become numbers.
export function formData(form) {
  const o = {};
  $$('input,select,textarea', form).forEach(el => {
    if (!el.name) return;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'number') o[el.name] = el.value === '' ? '' : Number(el.value);
    else o[el.name] = el.value.trim();
  });
  return o;
}

export function field(label, name, value = '', { type = 'text', step, options, required, placeholder, cls = '', attrs = '' } = {}) {
  const id = 'f_' + name + '_' + Math.random().toString(36).slice(2, 6);
  let input;
  if (options) {
    input = `<select id="${id}" name="${name}" ${attrs}>${options.map(o => {
      const [v, l] = Array.isArray(o) ? o : [o, o];
      return `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`;
    }).join('')}</select>`;
  } else if (type === 'textarea') {
    input = `<textarea id="${id}" name="${name}" rows="3" ${attrs}>${esc(value)}</textarea>`;
  } else if (type === 'checkbox') {
    return `<label class="check ${cls}"><input type="checkbox" name="${name}" ${value ? 'checked' : ''} ${attrs}> ${esc(label)}</label>`;
  } else {
    input = `<input id="${id}" name="${name}" type="${type}" value="${esc(value)}" ${step ? `step="${step}"` : type === 'number' ? 'step="any"' : ''} ${required ? 'required' : ''} ${placeholder ? `placeholder="${esc(placeholder)}"` : ''} ${attrs}>`;
  }
  return `<div class="field ${cls}"><label for="${id}">${esc(label)}</label>${input}</div>`;
}

// In-page yes/no (and optional typed confirmation). Browsers' confirm()/prompt() don't work inside artifacts.
export function ask(message, { ok = 'OK', cancel = 'Cancel', danger = false, typeToConfirm = '' } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop ask-backdrop';
    wrap.innerHTML = `<div class="modal" role="alertdialog" aria-modal="true"><div class="modal-body"><p class="ask-msg"></p>
      ${typeToConfirm ? `<div class="field"><label>Type ${esc(typeToConfirm)} to confirm</label><input id="ask-input" autocomplete="off"></div>` : ''}</div>
      <footer><button class="btn" data-no>${esc(cancel)}</button><button class="btn ${danger ? 'danger-solid' : 'primary'}" data-yes>${esc(ok)}</button></footer></div>`;
    wrap.querySelector('.ask-msg').textContent = message;
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', key, true); resolve(v); };
    const yes = () => { if (typeToConfirm && wrap.querySelector('#ask-input').value.trim() !== typeToConfirm) { wrap.querySelector('#ask-input').focus(); return; } done(true); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } if (e.key === 'Enter') { e.preventDefault(); yes(); } };
    wrap.querySelector('[data-no]').onclick = () => done(false);
    wrap.querySelector('[data-yes]').onclick = yes;
    document.addEventListener('keydown', key, true);
    document.body.appendChild(wrap);
    setTimeout(() => (wrap.querySelector('#ask-input') || wrap.querySelector('[data-yes]')).focus(), 30);
  });
}

export async function downloadFile(name, content, type = 'text/plain') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  if (inArtifact) {
    const dl = await cap('downloads');
    if (!dl) { toast('Downloads are not available in this view'); return false; }
    try { await dl.save({ filename: name, data: blob }); return true; }
    catch (e) { if (e?.code !== 'declined') toast('Could not save the file'); return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function toCSV(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const q = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...rows.map(r => cols.map(c => q(r[c])).join(','))].join('\n');
}

// Print a document (receipt, statement, letter) without the app chrome.
// In the installed PC app: the system print dialog. In the artifact in a browser: a preview with Download.
// On the regular website: the browser's print dialog.
export async function printHTML(html, name = '') {
  if (!name) name = (html.match(/<h3[^>]*>([^<]+)/) || [])[1] || 'document';
  const win = inArtifact ? await desktopWindow() : null;
  const area = document.getElementById('print-area');
  if (!inArtifact || win) {
    area.innerHTML = html;
    document.body.classList.add('printing');
    await new Promise(r => setTimeout(r, 60));
    try { if (win) await win.print(); else window.print(); }
    catch { toast('Click in the app window, then try printing again'); }
    setTimeout(() => { document.body.classList.remove('printing'); area.innerHTML = ''; }, 300);
    return;
  }
  const css = [...document.styleSheets].map(sh => { try { return [...sh.cssRules].map(r => r.cssText).join('\n'); } catch { return ''; } }).join('\n');
  const file = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(name)}</title><style>${css}\nbody{display:block;background:#fff;color:#000;padding:24px}#print-area{display:block}</style></head><body class="printing"><div id="print-area">${html}</div><script>window.onload=()=>setTimeout(()=>window.print(),300)<\/script></body></html>`;
  modal('Print preview', `<div class="print-preview">${html}</div>`, {
    wide: true,
    actions: `<span class="muted small grow">Download, open the file, and it prints. Installed as a PC app, this prints directly.</span><button class="btn" data-close>Close</button><button class="btn primary" id="dlprint">Download to print</button>`,
    onMount: m => { $('#dlprint', m).onclick = () => downloadFile(name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.html', file, 'text/html'); },
  });
}

export function badge(text, kind = '') { return `<span class="badge ${kind}">${esc(text)}</span>`; }

export function statusBadge(status) {
  const map = { active: ['Active', 'ok'], paid: ['Paid off', 'muted'], repo: ['Repossessed', 'bad'], chargeoff: ['Charged off', 'bad'], bankruptcy: ['Bankruptcy', 'warn'] };
  const [l, k] = map[status] || [status, ''];
  return badge(l, k);
}
export function bucketBadge(b) {
  const k = { current: 'ok', '1-30': 'warn', '31-60': 'orange', '61-90': 'bad', '90+': 'bad', paid: 'muted' }[b] || '';
  return badge(b === 'current' ? 'Current' : b === 'paid' ? 'Paid' : b + ' days', k);
}
