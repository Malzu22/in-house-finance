// Artifact mode: keeps the app's records in the artifact's own database (the `db` capability), so the
// same accounts appear on every device where you open the artifact, and for anyone you share it with
// as an Editor. Each record is one document; changes from other devices arrive live.
import { db, saveLocal, setPushHook, setViewerId, uid } from './store.js';
import { cap } from './platform.js';
import { ask } from './ui.js';

const COLLS = ['customers', 'vehicles', 'deals', 'documents', 'reminderLog', 'audit'];
const META = ['settings', 'counters'];
const AUDIT_KEEP = 2000;          // newest audit entries kept
const REMINDER_DAYS = 150;        // reminder history kept (enough to avoid repeats)

let store = null;
let status = 'local';
let unsubs = [];
const sent = {};
const sentMeta = {};
let pushTimer, pushing = false, pushAgain = false;
let onRemote = () => {};

export const dbStatus = () => status;
function setStatus(s) { status = s; window.dispatchEvent(new CustomEvent('ihf-cloud', { detail: s })); }
const toast = (m) => window.dispatchEvent(new CustomEvent('ihf-toast', { detail: m }));
const clone = (x) => JSON.parse(JSON.stringify(x));
function assignInPlace(target, data) {
  Object.keys(target).forEach(k => { if (!(k in data)) delete target[k]; });
  Object.assign(target, data);
}

export async function initDbSync({ onChange, onNoAccess }) {
  onRemote = onChange;
  setStatus('connecting');
  const [dbns, user] = await Promise.all([cap('db'), cap('user')]);
  if (user) {
    const me = await user.me().catch(() => null);
    if (me?.id) setViewerId(me.id);
    const canEdit = await user.canEdit().catch(() => null);
    if (canEdit === false) { setStatus('error'); onNoAccess?.(); return false; }
  }
  if (!dbns) { setStatus('local'); toast('Saved data is not available in this view — working in this browser only'); return false; }
  store = dbns;
  startSync();
  return true;
}

function startSync() {
  const firstTime = localStorage.getItem('ihf.db.merged') !== '1';
  const pending = new Set([...COLLS, ...META]);
  const candidates = {};
  let timer = setTimeout(() => { if (pending.size) { setStatus('offline'); toast('Can\'t reach your saved data yet — showing what this browser has'); } }, 10000);

  const firstDone = async () => {
    if (pending.size) return;
    clearTimeout(timer);
    const n = (k) => (candidates[k] || []).length;
    if (n('customers') + n('vehicles') + n('deals')) {
      const ok = await ask(`This browser has ${n('deals')} account(s), ${n('customers')} customer(s) and ${n('vehicles')} vehicle(s) that aren't saved in the artifact yet.\n\nSave them so they show up on all your devices?`, { ok: 'Save them', cancel: 'Leave them out' });
      if (!ok) {
        try { localStorage.setItem('ihf.data.before-artifact', JSON.stringify(db())); } catch { /* ignore */ }
        ['customers', 'vehicles', 'deals', 'documents'].forEach(k => { candidates[k] = []; });
      }
    }
    Object.entries(candidates).forEach(([k, list]) => { db()[k].push(...list); });
    try { localStorage.setItem('ihf.db.merged', '1'); } catch { /* ignore */ }
    saveLocal();
    setPushHook(schedulePush);
    await pushNow();
    onRemote();
  };

  COLLS.forEach(c => {
    let ready = false;
    const map = sent[c] = new Map();
    unsubs.push(store.collection(c).onSnapshot((snap) => {
      const state = db();
      if (!ready) {
        if (snap.metadata.fromCache) return;        // wait for the store's definitive answer
        ready = true;
        const remote = snap.docs.map(d => clone(d.data()));
        const ids = new Set(remote.map(r => r.id));
        candidates[c] = firstTime ? (state[c] || []).filter(r => r.id && !ids.has(r.id)) : [];
        const byId = new Map((state[c] || []).map(r => [r.id, r]));
        state[c] = remote.map(r => { const o = byId.get(r.id); if (o) { assignInPlace(o, r); return o; } return r; });
        if (c === 'audit') state[c].sort((x, y) => String(x.at).localeCompare(String(y.at)));
        remote.forEach(r => map.set(r.id, JSON.stringify(r)));
        pending.delete(c); firstDone();
        return;
      }
      let changed = false;
      snap.docChanges().forEach(ch => {
        const data = clone(ch.doc.data() || {});
        const id = ch.doc.id;
        const list = state[c] || (state[c] = []);
        const i = list.findIndex(r => r.id === id);
        if (ch.type === 'removed') {
          if (i >= 0) { list.splice(i, 1); changed = true; }
          map.delete(id);
          return;
        }
        const json = JSON.stringify(data);
        if (map.get(id) === json && i >= 0) return;   // our own write coming back
        map.set(id, json);
        if (i >= 0) assignInPlace(list[i], data); else list.push(data);
        changed = true;
      });
      if (changed) { saveLocal(); onRemote(); }
    }, (e) => { setStatus('error'); console.warn('db listener', c, e); }));
  });

  META.forEach(id => {
    let ready = false;
    unsubs.push(store.doc('meta/' + id).onSnapshot((snap) => {
      if (!ready && snap.metadata.fromCache) return;
      const state = db();
      if (snap.exists && !(ready && snap.metadata.hasPendingWrites)) {
        const data = clone(snap.data());
        if (id === 'settings') state.settings = { ...state.settings, ...data };
        else Object.keys(data).forEach(k => { state.counters[k] = Math.max(state.counters[k] || 0, +data[k] || 0); });
        sentMeta[id] = JSON.stringify(id === 'settings' ? state.settings : state.counters);
        if (ready) { saveLocal(); onRemote(); }
      }
      if (!ready) { ready = true; pending.delete(id); firstDone(); }
    }, (e) => { setStatus('error'); console.warn('db listener', id, e); }));
  });
}

function prune() {
  const st = db();
  if ((st.audit || []).length > AUDIT_KEEP) st.audit = st.audit.slice(-AUDIT_KEEP);
  const since = new Date(Date.now() - REMINDER_DAYS * 864e5).toISOString();
  st.reminderLog = (st.reminderLog || []).filter(r => !r.date || r.date >= since);
}

function schedulePush() { clearTimeout(pushTimer); pushTimer = setTimeout(pushNow, 400); }

// One write at a time, only for records that changed.
async function pushNow() {
  if (!store) return;
  if (pushing) { pushAgain = true; return; }
  pushing = true;
  prune();
  const st = db();
  const ops = [];
  for (const c of COLLS) {
    const map = sent[c] || (sent[c] = new Map());
    const ids = new Set();
    for (const r of st[c] || []) {
      if (!r.id) r.id = uid('x');
      ids.add(r.id);
      const data = clone(r);
      const json = JSON.stringify(data);
      if (map.get(r.id) !== json) ops.push({ c, id: r.id, data, json });
    }
    for (const id of [...map.keys()]) if (!ids.has(id)) ops.push({ c, id, del: true });
  }
  for (const id of META) {
    const data = clone(id === 'settings' ? st.settings : st.counters);
    const json = JSON.stringify(data);
    if (sentMeta[id] !== json) ops.push({ meta: id, data, json });
  }
  if (!ops.length) { pushing = false; setStatus('synced'); return; }
  setStatus('saving');
  let failed = 0;
  for (const op of ops) {
    try {
      // Record what we're writing first, so our own write echoing back isn't mistaken for someone else's
      if (op.meta) { const prev = sentMeta[op.meta]; sentMeta[op.meta] = op.json; op.undo = () => { sentMeta[op.meta] = prev; }; await store.doc('meta/' + op.meta).set(op.data); }
      else if (op.del) { const prev = sent[op.c].get(op.id); sent[op.c].delete(op.id); op.undo = () => sent[op.c].set(op.id, prev); await store.collection(op.c).doc(op.id).delete(); }
      else { const prev = sent[op.c].get(op.id); sent[op.c].set(op.id, op.json); op.undo = () => { if (prev === undefined) sent[op.c].delete(op.id); else sent[op.c].set(op.id, prev); }; await store.collection(op.c).doc(op.id).set(op.data); }
    } catch (e) {
      op.undo?.();
      failed++;
      console.warn('db write', op, e);
      if (e?.code === 'quota_exceeded') { toast('The artifact\'s storage is full — export a backup and remove old records'); break; }
      if (e?.code === 'invalid_argument' && op.data && JSON.stringify(op.data).length > 250000) toast('One account has grown too large to save');
      if (['revoked', 'not_granted'].includes(e?.code)) break;
    }
  }
  setStatus(failed ? 'error' : 'synced');
  if (failed) toast('Some changes could not be saved — they\'ll retry with your next change');
  pushing = false;
  if (pushAgain) { pushAgain = false; schedulePush(); }
}
window.addEventListener('online', () => { if (store) schedulePush(); });
// Save right away when the page is being hidden or closed, so nothing waits in the queue
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && store) { clearTimeout(pushTimer); pushNow(); } });
window.addEventListener('pagehide', () => { if (store) { clearTimeout(pushTimer); pushNow(); } });
