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
  graceDays: 10,
  lateFeePct: 5,
  lateFeeMin: 0,
  lateFeeMax: 25,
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
};

const empty = () => ({
  settings: structuredClone(DEFAULT_SETTINGS),
  customers: [], vehicles: [], deals: [], reminderLog: [], counters: { deal: 1000, receipt: 5000 },
});

let state = load();
const listeners = new Set();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty();
    const data = JSON.parse(raw);
    const base = empty();
    return {
      ...base, ...data,
      settings: { ...base.settings, ...data.settings, templates: { ...base.settings.templates, ...(data.settings?.templates || {}) } },
      counters: { ...base.counters, ...(data.counters || {}) },
    };
  } catch (e) {
    console.warn('Could not load data', e);
    return empty();
  }
}

export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch (e) { alertStorage(e); }
  listeners.forEach(fn => fn(state));
}
function alertStorage(e) { console.error(e); window.dispatchEvent(new CustomEvent('ihf-toast', { detail: 'Storage is full — export a backup.' })); }

export const db = () => state;
export const onChange = (fn) => listeners.add(fn);
export const uid = (p = '') => p + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);

export function replaceAll(data) {
  const base = empty();
  state = { ...base, ...data, settings: { ...base.settings, ...(data.settings || {}), templates: { ...base.settings.templates, ...(data.settings?.templates || {}) } } };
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

// ---- Documents (IndexedDB) ----
const DB_NAME = 'ihf-docs';
function idb() {
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('docs', { keyPath: 'id' });
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
export async function putDoc(doc) {
  const d = await idb();
  return new Promise((res, rej) => {
    const tx = d.transaction('docs', 'readwrite');
    tx.objectStore('docs').put(doc);
    tx.oncomplete = () => res(doc.id);
    tx.onerror = () => rej(tx.error);
  });
}
export async function getDoc(id) {
  const d = await idb();
  return new Promise((res, rej) => {
    const r = d.transaction('docs').objectStore('docs').get(id);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
export async function allDocs() {
  const d = await idb();
  return new Promise((res, rej) => {
    const r = d.transaction('docs').objectStore('docs').getAll();
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
export async function deleteDoc(id) {
  const d = await idb();
  return new Promise((res) => {
    const tx = d.transaction('docs', 'readwrite');
    tx.objectStore('docs').delete(id);
    tx.oncomplete = () => res();
  });
}
