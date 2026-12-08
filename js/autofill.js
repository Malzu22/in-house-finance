// VIN decoding (NHTSA vPIC, free) and US address auto-fill (Photon / OpenStreetMap + Zippopotam ZIP lookup).
// When "Auto-fill automatically" is on, lookups run as you type; when off, use the Decode / Look up buttons.
import { db, save } from './store.js';
import { esc, toast } from './ui.js';
import { inArtifact, askClaudeJSON } from './platform.js';

const STATES = { alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY' };
const stateAbbr = (s) => !s ? '' : s.length === 2 ? s.toUpperCase() : STATES[s.toLowerCase()] || s;
const titleCase = (s) => String(s || '').toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(Bmw|Gmc)\b/g, m => m.toUpperCase());

export const isAuto = () => db().settings.autoFill !== false;

// Checkbox shown on forms; same value as the Settings switch.
export function autofillToggle() {
  return `<label class="check autofill-toggle"><input type="checkbox" data-autofill-toggle ${isAuto() ? 'checked' : ''}> Auto-fill automatically (VIN &amp; address)</label>`;
}
function bindToggles(root) {
  root.querySelectorAll('[data-autofill-toggle]').forEach(cb => {
    cb.onchange = () => {
      db().settings.autoFill = cb.checked; save();
      root.querySelectorAll('[data-autofill-toggle]').forEach(o => { o.checked = cb.checked; });
      toast(cb.checked ? 'Auto-fill is on' : 'Auto-fill is off — use the Decode and Look up buttons');
    };
  });
}

// ---------- VIN ----------
export async function decodeVin(vin) {
  if (inArtifact) {
    // The artifact can't reach the NHTSA website, so Claude decodes the VIN's structure
    const r = await askClaudeJSON(`Decode this vehicle VIN: ${vin}\nUse the VIN's structure (WMI, model year code in position 10, VDS). Reply with only JSON: {"year": "", "make": "", "model": "", "trim": "", "body": "", "engine": "", "sure": true|false}. Use null for anything you can't tell from the VIN; set "sure" false if the model or trim is a guess.`, { modelTier: 'quick', cache: { gcTime: 86400000 } });
    if (!r?.make) throw new Error('VIN not recognized');
    return { year: r.year ? String(r.year) : '', make: titleCase(r.make), model: r.model || '', trim: r.trim || '', body: r.body || '', engine: r.engine || '', warning: r.sure === false ? 'Decoded by Claude — check the model and trim' : '' };
  }
  const res = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(vin)}?format=json`);
  if (!res.ok) throw new Error('VIN service unavailable');
  const r = (await res.json()).Results?.[0] || {};
  if (!r.Make) throw new Error('VIN not recognized');
  const engine = [r.DisplacementL && `${(+r.DisplacementL).toFixed(1)}L`, r.EngineCylinders && `${r.EngineCylinders}-cyl`].filter(Boolean).join(' ');
  return {
    year: r.ModelYear, make: titleCase(r.Make), model: r.Model, trim: r.Trim || r.Series || '',
    body: r.BodyClass, engine, drive: r.DriveType, fuel: r.FuelTypePrimary,
    warning: r.ErrorCode && !/^0/.test(r.ErrorCode) ? r.ErrorText : '',
  };
}

/** names: { vin, year, make, model, trim? } — form field names inside root */
export function wireVin(root, names) {
  bindToggles(root);
  const vinEl = root.querySelector(`[name="${names.vin}"]`);
  if (!vinEl || vinEl.dataset.wired) return;
  vinEl.dataset.wired = '1';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'btn sm inline-btn'; btn.textContent = 'Decode VIN';
  const status = document.createElement('div'); status.className = 'muted small af-status';
  vinEl.insertAdjacentElement('afterend', btn);
  btn.insertAdjacentElement('afterend', status);
  vinEl.parentElement.classList.add('has-inline');
  let last = '';
  const run = async (force) => {
    const vin = vinEl.value.trim().toUpperCase();
    vinEl.value = vin;
    if (vin.length !== 17) { if (force) status.textContent = 'A VIN is 17 characters.'; return; }
    if (!force && vin === last) return;
    if (/[IOQ]/.test(vin)) { status.textContent = 'VINs never contain I, O or Q — check for typos.'; return; }
    last = vin; status.textContent = 'Decoding…';
    try {
      const d = await decodeVin(vin);
      const set = (k, v) => { const el = names[k] && root.querySelector(`[name="${names[k]}"]`); if (el && v) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); } };
      set('year', d.year); set('make', d.make); set('model', d.model); set('trim', d.trim);
      status.innerHTML = `✓ ${esc([d.year, d.make, d.model, d.trim].filter(Boolean).join(' '))}${d.body ? ' · ' + esc(d.body) : ''}${d.engine ? ' · ' + esc(d.engine) : ''}${d.warning ? `<br><span class="neg">${esc(d.warning)}</span>` : ''}`;
    } catch (e) { status.textContent = e.message === 'Failed to fetch' ? 'Could not reach the VIN service — check your internet.' : e.message; last = ''; }
  };
  btn.onclick = () => run(true);
  vinEl.addEventListener('input', () => { if (isAuto() && vinEl.value.trim().length === 17) run(false); });
  vinEl.addEventListener('paste', () => setTimeout(() => { if (isAuto()) run(false); }, 0));
}

// ---------- Address ----------
async function searchAddress(q) {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lang=en&lat=29.42&lon=-98.49`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Address service unavailable');
  const js = await res.json();
  return (js.features || []).map(f => f.properties).filter(p => p.countrycode === 'US' && (p.street || p.name))
    .map(p => ({
      street: [p.housenumber, p.street || p.name].filter(Boolean).join(' '),
      city: p.city || p.town || p.village || p.county || '', state: stateAbbr(p.state), zip: (p.postcode || '').slice(0, 5),
    }))
    .filter((a, i, arr) => arr.findIndex(b => b.street === a.street && b.zip === a.zip) === i).slice(0, 6);
}
export async function zipLookup(zip) {
  if (inArtifact) {
    const r = await askClaudeJSON(`US ZIP code ${zip}: reply with only JSON {"city": "main city name", "state": "2-letter state"}`, { modelTier: 'quick', cache: { gcTime: 86400000 } });
    if (!r?.city) throw new Error('ZIP not found');
    return { city: r.city, state: String(r.state || '').toUpperCase() };
  }
  const res = await fetch(`https://api.zippopotam.us/us/${zip}`);
  if (!res.ok) throw new Error('ZIP not found');
  const p = (await res.json()).places?.[0];
  return { city: p['place name'], state: p['state abbreviation'] };
}

/** names: { address, city, state, zip } */
export function wireAddress(root, names) {
  bindToggles(root);
  const addr = root.querySelector(`[name="${names.address}"]`);
  if (!addr || addr.dataset.wired) return;
  addr.dataset.wired = '1';
  const el = (k) => root.querySelector(`[name="${names[k]}"]`);
  const wrap = addr.parentElement; wrap.classList.add('has-inline', 'af-wrap');
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'btn sm inline-btn'; btn.textContent = 'Look up';
  const list = document.createElement('div'); list.className = 'af-list'; list.hidden = true;
  addr.insertAdjacentElement('afterend', btn); btn.insertAdjacentElement('afterend', list);
  addr.setAttribute('autocomplete', 'off');

  let results = [], timer, seq = 0;
  const fill = (a) => {
    addr.value = a.street;
    if (a.city && el('city')) el('city').value = a.city;
    if (a.state && el('state')) el('state').value = a.state;
    if (a.zip && el('zip')) el('zip').value = a.zip;
    [addr, el('city'), el('state'), el('zip')].forEach(x => x && x.dispatchEvent(new Event('input', { bubbles: true })));
    list.hidden = true;
  };
  const show = async (force) => {
    const q = addr.value.trim();
    if (q.length < (force ? 3 : 6)) { list.hidden = true; return; }
    const my = ++seq;
    const near = [q, el('city')?.value, el('state')?.value].filter(Boolean).join(', ');
    try {
      results = await searchAddress(near);
      if (my !== seq) return;
      list.innerHTML = results.length ? results.map((a, i) => `<button type="button" data-i="${i}"><b>${esc(a.street)}</b><span>${esc([a.city, a.state, a.zip].filter(Boolean).join(', '))}</span></button>`).join('') : '<div class="pad muted small">No matching address — type it in.</div>';
      list.hidden = false;
    } catch (e) { list.innerHTML = '<div class="pad muted small">Address lookup unavailable.</div>'; list.hidden = !force; }
  };
  if (inArtifact) {
    btn.textContent = 'City from ZIP';
    btn.title = 'Fill city and state from the ZIP code';
    btn.onclick = async () => {
      const z = el('zip')?.value.trim();
      if (!/^\d{5}$/.test(z || '')) { toast('Type the 5-digit ZIP first'); return; }
      try { const r = await zipLookup(z); if (el('city')) el('city').value = r.city; if (el('state')) el('state').value = r.state; } catch (e) { toast(e.message); }
    };
  } else btn.onclick = () => show(true);
  addr.addEventListener('input', (e) => {
    if (inArtifact || !e.isTrusted || !isAuto()) return;
    clearTimeout(timer); timer = setTimeout(() => show(false), 350);
  });
  list.addEventListener('mousedown', (e) => { const b = e.target.closest('[data-i]'); if (b) { e.preventDefault(); fill(results[+b.dataset.i]); } });
  addr.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
  addr.addEventListener('keydown', (e) => { if (e.key === 'Escape') list.hidden = true; if (e.key === 'Enter' && !list.hidden && results[0]) { e.preventDefault(); fill(results[0]); } });

  // ZIP → city & state
  const zip = el('zip');
  if (zip) zip.addEventListener('input', async (e) => {
    if (!e.isTrusted || !isAuto()) return;
    const z = zip.value.trim();
    if (!/^\d{5}$/.test(z)) return;
    try { const r = await zipLookup(z); if (el('city')) el('city').value = r.city; if (el('state')) el('state').value = r.state; } catch { /* ignore */ }
  });
}
