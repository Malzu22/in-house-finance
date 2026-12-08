// Cloud sync with Firebase (Authentication + Cloud Firestore).
// Every record (customer, vehicle, account, reminder, audit entry) is its own Firestore document under
// dealers/main/... so several people and devices can work at the same time. Firestore's offline cache
// keeps the app working without internet and syncs when the connection is back.
import { firebaseConfig } from './firebase-config.js';
import { db, saveLocal, setPushHook, setCloudUser, uid } from './store.js';
import { esc } from './ui.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2';
const DEALER = 'main';
const COLLS = ['customers', 'vehicles', 'deals', 'reminderLog', 'audit'];
const APPEND_ONLY = new Set(['reminderLog', 'audit']); // history: never deleted from the cloud

let fb = null;
let user = null;
let status = 'local';
let unsubs = [];
const sent = {};           // collection -> Map(id -> JSON last written/seen)
const sentMeta = {};       // settings / counters JSON
let pushTimer, pushing = false, pushAgain = false;
let onRemote = () => {};

export const cloudEnabled = () => !!firebaseConfig;
export const cloudStatus = () => status;
export const cloudEmail = () => user?.email || '';

function setStatus(s) {
  status = s;
  window.dispatchEvent(new CustomEvent('ihf-cloud', { detail: s }));
}
const toast = (msg) => window.dispatchEvent(new CustomEvent('ihf-toast', { detail: msg }));

export async function initCloud({ onChange }) {
  if (!firebaseConfig) return false;
  onRemote = onChange;
  setStatus('connecting');
  try {
    const [a, au, f] = await Promise.all([import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-auth.js`), import(`${SDK}/firebase-firestore.js`)]);
    const app = a.initializeApp(firebaseConfig);
    const auth = au.getAuth(app);
    await au.setPersistence(auth, au.browserLocalPersistence);
    let fs;
    try { fs = f.initializeFirestore(app, { localCache: f.persistentLocalCache({ tabManager: f.persistentMultipleTabManager() }) }); }
    catch { fs = f.getFirestore(app); }
    fb = { auth, fs, au, f };
  } catch (e) {
    console.error(e); setStatus('error');
    toast('Could not load cloud sync — working offline in this browser');
    return false;
  }
  fb.au.onAuthStateChanged(fb.auth, async (u) => {
    user = u;
    if (!u) {
      stopSync(); setCloudUser(''); setStatus('signed-out'); showLogin();
      return;
    }
    setCloudUser(u.email);
    hideLogin();
    try { await startSync(); }
    catch (e) {
      console.error(e); setStatus('error');
      toast(e.code === 'permission-denied' ? `${u.email} is not allowed to use this dealership's data. Ask the owner to add this email.` : 'Cloud sync error — check your connection');
    }
  });
  return true;
}

// ---------- Reading ----------
const colRef = (c) => fb.f.collection(fb.fs, 'dealers', DEALER, c);
const metaRef = (id) => fb.f.doc(fb.fs, 'dealers', DEALER, 'meta', id);
function queryFor(c) {
  const { f } = fb;
  if (c === 'audit') return f.query(colRef(c), f.orderBy('at', 'desc'), f.limit(2000));
  if (c === 'reminderLog') {
    const since = new Date(Date.now() - 120 * 864e5).toISOString();
    return f.query(colRef(c), f.where('date', '>=', since));
  }
  return colRef(c);
}

// Replace an object's contents but keep the same object, so open screens keep a live reference.
function assignInPlace(target, data) {
  Object.keys(target).forEach(k => { if (!(k in data)) delete target[k]; });
  Object.assign(target, data);
}

function startSync() {
  stopSync();
  setStatus('syncing');
  const firstTime = localStorage.getItem('ihf.cloud.merged') !== user.uid;
  const pending = new Set([...COLLS, 'settings', 'counters']);
  const candidates = {};
  const { f } = fb;
  return new Promise((resolve, reject) => {
    const firstDone = () => {
      if (pending.size) return;
      // Records that exist only in this browser (e.g. entered before cloud sync was set up)
      const n = (k) => (candidates[k] || []).length;
      const main = n('customers') + n('vehicles') + n('deals');
      if (main) {
        const ok = confirm(`This browser has ${n('deals')} account(s), ${n('customers')} customer(s) and ${n('vehicles')} vehicle(s) that are not in the cloud yet.\n\nOK = upload them so everyone can see them.\nCancel = leave them out (they stay in this browser's last backup only).`);
        if (!ok) {
          try { localStorage.setItem('ihf.data.before-cloud', JSON.stringify(db())); } catch { /* ignore */ }
          ['customers', 'vehicles', 'deals'].forEach(k => { candidates[k] = []; });
        }
      }
      Object.entries(candidates).forEach(([k, list]) => { db()[k].push(...list); });
      localStorage.setItem('ihf.cloud.merged', user.uid);
      saveLocal();
      setPushHook(schedulePush);
      pushNow().finally(() => { onRemote(); resolve(); });
    };
    COLLS.forEach(c => {
      let first = true;
      unsubs.push(f.onSnapshot(queryFor(c), (snap) => {
        const state = db();
        const map = sent[c] || (sent[c] = new Map());
        if (first) {
          first = false;
          const remote = snap.docs.map(d => d.data());
          const ids = new Set(remote.map(r => r.id));
          // The first time this browser connects, keep anything it has that the cloud doesn't (it gets uploaded)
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
          const data = ch.doc.data();
          const id = ch.doc.id;
          const list = state[c] || (state[c] = []);
          const i = list.findIndex(r => r.id === id);
          if (ch.type === 'removed') {
            if (APPEND_ONLY.has(c)) return;
            if (i >= 0) { list.splice(i, 1); changed = true; }
            map.delete(id);
            return;
          }
          const json = JSON.stringify(data);
          if (map.get(id) === json && i >= 0) return; // our own write coming back
          map.set(id, json);
          if (i >= 0) assignInPlace(list[i], data); else list.push(data);
          changed = true;
        });
        if (changed) { saveLocal(); onRemote(); }
      }, (err) => { reject(err); setStatus('error'); }));
    });
    ['settings', 'counters'].forEach(id => {
      let first = true;
      unsubs.push(f.onSnapshot(metaRef(id), (snap) => {
        const state = db();
        if (snap.exists()) {
          const data = snap.data();
          if (id === 'settings') {
            if (first && firstTime && !snap.metadata.fromCache && !data.dealerName) { /* empty settings doc: keep local */ }
            else state.settings = { ...state.settings, ...data };
          } else {
            Object.keys(data).forEach(k => { state.counters[k] = Math.max(state.counters[k] || 0, +data[k] || 0); });
          }
          sentMeta[id] = JSON.stringify(id === 'settings' ? state.settings : state.counters);
          if (!first) { saveLocal(); onRemote(); }
        }
        if (first) { first = false; pending.delete(id); firstDone(); }
      }, (err) => { reject(err); setStatus('error'); }));
    });
  });
}

function stopSync() {
  unsubs.forEach(u => u()); unsubs = [];
  setPushHook(null);
  COLLS.forEach(c => { sent[c] = new Map(); });
}

// ---------- Writing ----------
function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushNow, 300);
}
async function pushNow() {
  if (!user || !fb) return;
  if (pushing) { pushAgain = true; return; }
  pushing = true;
  const { f, fs } = fb;
  const state = db();
  const ops = [];
  for (const c of COLLS) {
    const map = sent[c] || (sent[c] = new Map());
    const ids = new Set();
    for (const r of state[c] || []) {
      if (!r.id) r.id = uid('x');
      ids.add(r.id);
      const clean = JSON.parse(JSON.stringify(r));
      const json = JSON.stringify(clean);
      if (map.get(r.id) !== json) { ops.push({ type: 'set', ref: f.doc(fs, 'dealers', DEALER, c, r.id), data: clean }); map.set(r.id, json); }
    }
    if (!APPEND_ONLY.has(c)) {
      for (const id of [...map.keys()]) if (!ids.has(id)) { ops.push({ type: 'del', ref: f.doc(fs, 'dealers', DEALER, c, id) }); map.delete(id); }
    }
  }
  for (const id of ['settings', 'counters']) {
    const data = JSON.parse(JSON.stringify(id === 'settings' ? state.settings : state.counters));
    const json = JSON.stringify(data);
    if (sentMeta[id] !== json) { ops.push({ type: 'set', ref: metaRef(id), data }); sentMeta[id] = json; }
  }
  if (!ops.length) { pushing = false; setStatus(navigator.onLine ? 'synced' : 'offline'); return; }
  setStatus(navigator.onLine ? 'saving' : 'offline');
  try {
    for (let i = 0; i < ops.length; i += 400) {
      const batch = f.writeBatch(fs);
      ops.slice(i, i + 400).forEach(o => o.type === 'set' ? batch.set(o.ref, o.data) : batch.delete(o.ref));
      await batch.commit();
    }
    setStatus('synced');
  } catch (e) {
    console.error(e);
    setStatus('error');
    // Forget what we think we sent so the next save retries everything that changed
    COLLS.forEach(c => { sent[c] = new Map(); }); Object.keys(sentMeta).forEach(k => delete sentMeta[k]);
    toast(e.code === 'permission-denied' ? 'This login is not allowed to change the data.' : 'Could not save to the cloud — will retry on the next change');
  }
  pushing = false;
  if (pushAgain) { pushAgain = false; schedulePush(); }
}
window.addEventListener('online', () => { if (user) schedulePush(); });

// ---------- Sign in / out ----------
const AUTH_MSG = {
  'auth/invalid-credential': 'Wrong email or password.', 'auth/wrong-password': 'Wrong email or password.', 'auth/user-not-found': 'No login with that email.',
  'auth/too-many-requests': 'Too many tries — wait a few minutes or reset your password.', 'auth/network-request-failed': 'No internet connection.',
  'auth/invalid-email': 'That email address is not valid.', 'auth/user-disabled': 'This login has been turned off.',
};
function showLogin() {
  if (document.querySelector('.cloud-login')) return;
  const st = db().settings;
  const wrap = document.createElement('div');
  wrap.className = 'lock cloud-login';
  wrap.innerHTML = `<form class="lock-box"><div class="logo">$</div><h2>${esc(st.dealerName || 'In-House Finance')}</h2><p class="muted small">Sign in to open your dealership's accounts.</p>
    <div class="field"><label>Email</label><input name="email" type="email" autocomplete="username" required></div>
    <div class="field"><label>Password</label><input name="password" type="password" autocomplete="current-password" required></div>
    <button class="btn primary block">Sign in</button>
    <button type="button" class="link" id="forgot">Forgot password?</button>
    <p class="small center" id="loginmsg"></p></form>`;
  document.body.appendChild(wrap);
  const msg = wrap.querySelector('#loginmsg');
  wrap.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const email = e.target.email.value.trim(), pw = e.target.password.value;
    msg.className = 'small center muted'; msg.textContent = 'Signing in…';
    try { await fb.au.signInWithEmailAndPassword(fb.auth, email, pw); }
    catch (err) { msg.className = 'small center neg'; msg.textContent = AUTH_MSG[err.code] || err.message; }
  };
  wrap.querySelector('#forgot').onclick = async () => {
    const email = wrap.querySelector('[name=email]').value.trim();
    if (!email) { msg.className = 'small center neg'; msg.textContent = 'Type your email first.'; return; }
    try { await fb.au.sendPasswordResetEmail(fb.auth, email); msg.className = 'small center pos'; msg.textContent = 'Check your email for a reset link.'; }
    catch (err) { msg.className = 'small center neg'; msg.textContent = AUTH_MSG[err.code] || err.message; }
  };
  setTimeout(() => wrap.querySelector('input')?.focus(), 50);
}
function hideLogin() { document.querySelectorAll('.cloud-login').forEach(x => x.remove()); }

export async function signOut() {
  if (!fb) return;
  await pushNow();
  await fb.au.signOut(fb.auth);
  try { sessionStorage.removeItem('ihf.user'); } catch { /* ignore */ }
}
