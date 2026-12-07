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

export function downloadFile(name, content, type = 'text/plain') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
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
export function printHTML(html) {
  const area = document.getElementById('print-area');
  area.innerHTML = html;
  document.body.classList.add('printing');
  setTimeout(() => {
    window.print();
    setTimeout(() => { document.body.classList.remove('printing'); area.innerHTML = ''; }, 300);
  }, 50);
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
