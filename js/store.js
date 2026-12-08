// Local-first data store. Records live in localStorage (JSON); uploaded documents in IndexedDB.
const KEY = 'ihf.data.v1';

export const DEFAULT_SETTINGS = {
  dealerName: 'My Dealership',
  dealerAddress: '',
  dealerPhone: '',
  dealerEmail: '',
  taxRate: 6.25,          // Texas motor vehicle sales tax
  docFee: 150,
  titleFees: 120,
  defaultApr: 18,
  defaultTerm: 104,
  defaultFrequency: 'weekly',
  defaultInterestMethod: 'simple',
  autoFill: true,
  graceDays: 15,           // Tex. Fin. Code 348.107: late charge only after the 15th day past due
  lateFeePct: 5,           // ...and no more than 5% of the installment
  lateFeeMin: 0,
  lateFeeMax: 0,           // 0 = no dollar cap
  deferFee: 0,
  pinHash: '',
  staff: '',
  lockMinutes: 30,
  settingsVersion: 2,
  nsfFee: 30,
  maxPti: 25,              // max payment-to-income %
  remindDaysBefore: 2,
  remindOnDue: true,
  lateReminderDays: [1, 5, 10],
  insuranceWarnDays: 15,
  webhookUrl: '',
  autoSendWebhook: false,
  templates: {
    upcoming: 'Hi {first}, this is {dealer}. Friendly reminder: your payment of {amount} for your {vehicle} is due {due}. Thank you!',
    due: 'Hi {first}, your {dealer} payment of {amount} is due today ({due}). Pay in person or call {phone}. Thank you!',
    late: 'Hi {first}, your {dealer} account is {days} days past due. Amount past due: {pastdue}. Please call {phone} today to avoid additional fees.',
    insurance: 'Hi {first}, our records show insurance on your {vehicle} expires {date}. Please send proof of coverage to {dealer} ({phone}).',
  },
  templatesEs: {
    upcoming: 'Hola {first}, le saluda {dealer}. Le recordamos que su pago de {amount} por su {vehicle} vence el {due}. ¡Gracias!',
    due: 'Hola {first}, su pago de {amount} a {dealer} vence hoy ({due}). Puede pagar en persona o llamar al {phone}. ¡Gracias!',
    late: 'Hola {first}, su cuenta con {dealer} tiene {days} días de atraso. Monto vencido: {pastdue}. Por favor llame hoy al {phone} para evitar cargos adicionales.',
    insurance: 'Hola {first}, nuestros registros indican que el seguro de su {vehicle} vence el {date}. Por favor envíe comprobante de cobertura a {dealer} ({phone}).',
  },
};

const empty = () => ({
  settings: structuredClone(DEFAULT_SETTINGS),
  customers: [], vehicles: [], deals: [], documents: [], reminderLog: [], audit: [], counters: { deal: 1000, receipt: 5000 },
});

let state = load();
const listeners = new Set();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty();
    const data = JSON.parse(raw);
    const base = empty();
    const st = data.settings || {};
    // One-time move off the old defaults that were below Texas rules
    if (!st.settingsVersion) {
      if (st.graceDays === 10) st.graceDays = 15;
      if (st.lateFeeMax === 25) st.lateFeeMax = 0;
      st.settingsVersion = 2;
    }
    return {
      ...base, ...data,
      settings: { ...base.settings, ...st, templates: { ...base.settings.templates, ...(st.templates || {}) }, templatesEs: { ...base.settings.templatesEs, ...(st.templatesEs || {}) } },
      counters: { ...base.counters, ...(data.counters || {}) },
    };
  } catch (e) {
    console.warn('Could not load data', e);
    return empty();
  }
}

// Cloud sync (cloud.js) registers a hook so every save is also sent to Firebase.
let pushHook = null;
export const setPushHook = (fn) => { pushHook = fn; };
export function saveLocal() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch (e) { alertStorage(e); }
}
export function save() {
  saveLocal();
  listeners.forEach(fn => fn(state));
  if (pushHook) pushHook();
}
function alertStorage(e) { console.error(e); window.dispatchEvent(new CustomEvent('ihf-toast', { detail: 'Storage is full — export a backup.' })); }

export const db = () => state;

// ---- Who is using the app (picked on the lock screen) & audit trail ----
let cloudUser = '';
let viewerId = '';
export const setViewerId = (id) => { viewerId = id || ''; };
export const setCloudUser = (email) => { cloudUser = email || ''; };
export const currentUser = () => { try { return sessionStorage.getItem('ihf.user') || cloudUser; } catch { return cloudUser; } };
export function audit(action, detail = '', dealId = null) {
  (state.audit = state.audit || []).push({ id: uid('au'), at: new Date().toISOString(), user: currentUser(), by: viewerId || undefined, action, detail, dealId });
  if (state.audit.length > 5000) state.audit = state.audit.slice(-5000);
}
export async function hashPin(pin) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('ihf:' + pin));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export const onChange = (fn) => listeners.add(fn);
export const uid = (p = '') => p + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);

export function replaceAll(data) {
  const base = empty();
  state = { ...base, ...data, settings: { ...base.settings, ...(data.settings || {}), templates: { ...base.settings.templates, ...(data.settings?.templates || {}) }, templatesEs: { ...base.settings.templatesEs, ...(data.settings?.templatesEs || {}) } } };
  save();
}
export function resetAll() { state = empty(); save(); }

// ---- Entity helpers ----
export const getCustomer = (id) => state.customers.find(c => c.id === id);
export const getVehicle = (id) => state.vehicles.find(v => v.id === id);
export const getDeal = (id) => state.deals.find(d => d.id === id);

export function upsert(collection, rec) {
  const list = state[collection];
  const i = list.findIndex(x => x.id === rec.id);
  if (i >= 0) list[i] = { ...list[i], ...rec, updatedAt: new Date().toISOString() };
  else list.push({ ...rec, id: rec.id || uid(collection[0]), createdAt: new Date().toISOString() });
  save();
  return i >= 0 ? list[i] : list[list.length - 1];
}
export function remove(collection, id) {
  state[collection] = state[collection].filter(x => x.id !== id);
  save();
}
export function nextNumber(kind) {
  state.counters[kind] = (state.counters[kind] || 0) + 1;
  return state.counters[kind];
}

// ---- Documents ----
// In the artifact: files go to the artifact's asset storage and their details to state.documents
// (synced with everything else). On the website: files stay in this browser's IndexedDB.
import { inArtifact, cap } from './platform.js';
async function assetsNS() { return inArtifact ? cap('assets') : null; }
export async function putDoc(doc) {
  const as = await assetsNS();
  if (!as) return putDocLocal(doc);
  const a = await as.upload(doc.blob);
  const meta = { id: doc.id, assetId: a.id, url: a.url, name: doc.name, type: doc.type || a.contentType, size: doc.size || a.sizeBytes, added: doc.added || new Date().toISOString(), dealId: doc.dealId || null };
  state.documents = (state.documents || []).filter(x => x.id !== doc.id).concat(meta);
  save();
  return doc.id;
}
export async function getDoc(id) {
  const meta = (state.documents || []).find(x => x.id === id);
  if (meta) return { ...meta };
  return getDocLocal(id);
}
export async function docBlob(doc) {
  if (doc.blob) return doc.blob;
  const r = await fetch(doc.url || '/_blob/' + doc.assetId);
  if (!r.ok) throw new Error('File not available');
  return r.blob();
}
export async function deleteDoc(id) {
  const meta = (state.documents || []).find(x => x.id === id);
  if (meta) {
    const as = await assetsNS();
    if (as && meta.assetId) await as.delete(meta.assetId).catch(() => {});
    state.documents = state.documents.filter(x => x.id !== id);
    save();
    return;
  }
  return deleteDocLocal(id);
}
export async function allDocs() {
  const local = await allDocsLocal().catch(() => []);
  return [...local, ...(state.documents || [])];
}
// Browser-only storage (IndexedDB)
const DB_NAME = 'ihf-docs';
function idb() {
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('docs', { keyPath: 'id' });
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
async function putDocLocal(doc) {
  const d = await idb();
  return new Promise((res, rej) => {
    const tx = d.transaction('docs', 'readwrite');
    tx.objectStore('docs').put(doc);
    tx.oncomplete = () => res(doc.id);
    tx.onerror = () => rej(tx.error);
  });
}
async function getDocLocal(id) {
  const d = await idb();
  return new Promise((res, rej) => {
    const r = d.transaction('docs').objectStore('docs').get(id);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function allDocsLocal() {
  const d = await idb();
  return new Promise((res, rej) => {
    const r = d.transaction('docs').objectStore('docs').getAll();
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function deleteDocLocal(id) {
  const d = await idb();
  return new Promise((res) => {
    const tx = d.transaction('docs', 'readwrite');
    tx.objectStore('docs').delete(id);
    tx.oncomplete = () => res();
  });
}
