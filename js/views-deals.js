import { db, save, upsert, getCustomer, getVehicle, uid, putDoc, nextNumber } from './store.js';
import { deskDeal, todayISO, addDays, fmtMoney as money, fmtDate, FREQUENCIES, termForPayment, r2, amortize, dueDate, paymentAmount } from './finance.js';
import { esc, $, $$, field, formData, toast, modal, closeModal, ask } from './ui.js';
import { go, render, pageHead, empty, custName, acct, kpi, printTIL } from './app.js';
import { badge } from './ui.js';
import { vehicleName } from './reminders.js';
import { pdfText, extractContract, ocrFile, readContractWithClaude } from './contract-import.js';
import { inArtifact, cap } from './platform.js';
import { autofillToggle, wireVin, wireAddress } from './autofill.js';

export const METHOD_OPTIONS = [['simple', 'Simple interest (daily)'], ['fixed', 'Fixed payment (precomputed)']];

const freqOptions = Object.entries(FREQUENCIES).map(([k, v]) => [k, v.label]);
const STATES = 'TX AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN UT VT VA WA WV WI WY DC'.split(' ');

export function customerFields(c = {}, prefix = '') {
  const n = (k) => prefix + k;
  return `
    ${field('First name', n('firstName'), c.firstName, { required: true })}${field('Last name', n('lastName'), c.lastName, { required: true })}
    ${field('Mobile phone', n('phone'), c.phone, { type: 'tel' })}${field('Email', n('email'), c.email, { type: 'email' })}
    ${field('Street address', n('address'), c.address, { cls: 'span2' })}
    ${field('City', n('city'), c.city || 'San Antonio')}<div class="field-pair">${field('State', n('state'), c.state || 'TX', { options: STATES })}${field('ZIP', n('zip'), c.zip)}</div>
    ${field('Date of birth', n('dob'), c.dob, { type: 'date' })}${field("Driver's license #", n('dl'), c.dl)}
    ${field('Employer', n('employer'), c.employer)}${field('Employer phone', n('employerPhone'), c.employerPhone, { type: 'tel' })}
    ${field('Gross monthly income', n('income'), c.income, { type: 'number' })}${field('Time on job', n('timeOnJob'), c.timeOnJob)}
    ${field('Residence', n('residenceType'), c.residenceType || 'Rent', { options: ['Rent', 'Own', 'Family', 'Other'] })}${field('Rent / mortgage', n('housing'), c.housing, { type: 'number' })}
    ${field('Co-buyer name', n('coBuyer'), c.coBuyer)}${field('Co-buyer phone', n('coBuyerPhone'), c.coBuyerPhone, { type: 'tel' })}
    ${field('Reminder language', n('language'), c.language || 'en', { options: [['en', 'English'], ['es', 'Español (Spanish)']] })}
    ${field('Prefers text reminders', n('prefersText'), c.prefersText !== false, { type: 'checkbox' })}`;
}
function referencesBlock(refs = []) {
  const rows = [...refs, {}, {}].slice(0, Math.max(3, refs.length + 1));
  return `<div class="refs span2"><label>References</label>${rows.map((r, i) => `<div class="ref-row"><input name="ref_name_${i}" placeholder="Name" value="${esc(r.name || '')}"><input name="ref_phone_${i}" placeholder="Phone" value="${esc(r.phone || '')}"><input name="ref_rel_${i}" placeholder="Relationship" value="${esc(r.relation || '')}"></div>`).join('')}</div>`;
}
function readRefs(f) {
  const refs = [];
  for (let i = 0; i < 10; i++) if (f['ref_name_' + i]) refs.push({ name: f['ref_name_' + i], phone: f['ref_phone_' + i], relation: f['ref_rel_' + i] });
  return refs;
}
const pick = (f, prefix, keys) => Object.fromEntries(keys.map(k => [k, f[prefix + k]]));
const CUST_KEYS = ['language', 'firstName', 'lastName', 'phone', 'email', 'address', 'city', 'state', 'zip', 'dob', 'dl', 'employer', 'employerPhone', 'income', 'timeOnJob', 'residenceType', 'housing', 'coBuyer', 'coBuyerPhone', 'prefersText'];

function vehicleFields(v = {}) {
  return `${field('Stock #', 'stock', v.stock)}${field('VIN', 'vin', v.vin, { attrs: 'maxlength="17" style="text-transform:uppercase"' })}
    ${field('Year', 'year', v.year)}${field('Make', 'make', v.make)}${field('Model', 'model', v.model)}${field('Trim', 'trim', v.trim)}
    ${field('Color', 'color', v.color)}${field('Mileage', 'mileage', v.mileage, { type: 'number' })}
    ${field('Purchase cost', 'cost', v.cost, { type: 'number' })}${field('Recon cost', 'reconCost', v.reconCost, { type: 'number' })}
    ${field('Asking price', 'price', v.price, { type: 'number' })}${field('Status', 'status', v.status || 'available', { options: [['available', 'Available'], ['hold', 'On hold'], ['sold', 'Sold'], ['repo', 'Repo — needs recon']] })}
    ${field('Purchased', 'purchasedDate', v.purchasedDate || todayISO(), { type: 'date' })}${field('Source', 'source', v.source, { placeholder: 'Auction, trade-in, private…' })}
    ${field('Notes', 'notes', v.notes, { type: 'textarea', cls: 'span2' })}`;
}

// ---------------- Deal desk ----------------
export function viewDealDesk(el, _id, params) {
  const { settings, customers, vehicles } = db();
  let draft = {};
  try { draft = window.__ihfDraft || JSON.parse(sessionStorage.getItem('ihf.draft') || '{}'); window.__ihfDraft = null; sessionStorage.removeItem('ihf.draft'); } catch { draft = window.__ihfDraft || {}; window.__ihfDraft = null; }
  const custId = params.customer || draft.customerId || '';
  const vehId = params.vehicle || draft.vehicleId || '';
  const avail = vehicles.filter(v => v.status === 'available' || v.status === 'repo' || v.status === 'hold' || v.id === vehId);
  const dv = draft.deal || {};
  const veh = vehicles.find(v => v.id === vehId);
  const D = {
    cashPrice: dv.cashPrice ?? veh?.price ?? '', docFee: dv.docFee ?? settings.docFee, titleFees: dv.titleFees ?? settings.titleFees, taxRate: dv.taxRate ?? settings.taxRate,
    serviceContract: dv.serviceContract ?? 0, gap: dv.gap ?? 0, otherFees: dv.otherFees ?? 0, tradeAllowance: dv.tradeAllowance ?? 0, tradePayoff: dv.tradePayoff ?? 0,
    cashDown: dv.cashDown ?? '', apr: dv.apr ?? settings.defaultApr, term: dv.term ?? settings.defaultTerm, frequency: dv.frequency ?? settings.defaultFrequency,
    contractDate: dv.contractDate ?? todayISO(), firstDue: dv.firstDue ?? '',
    interestMethod: dv.interestMethod ?? settings.defaultInterestMethod ?? 'simple',
  };

  el.innerHTML = `
    ${pageHead('Desk a deal', 'Structure the deal, check affordability, and open the account', `<a class="btn" href="#/import">Upload signed contract instead</a>`)}
    <form id="deal" class="desk" autocomplete="off">
      <div class="desk-main">
        <section class="card">
          <div class="card-head"><h3>Buyer</h3>${autofillToggle()}</div>
          <div class="form-grid">${field('Customer', 'customerId', custId, { options: [['', '+ New customer'], ...customers.map(c => [c.id, custName(c) + (c.phone ? ' · ' + c.phone : '')])], cls: 'span2' })}</div>
          <div id="newcust" class="form-grid" ${custId ? 'hidden' : ''}>${customerFields(draft.customer || {}, 'c_')}${referencesBlock(draft.customer?.references || [])}</div>
        </section>
        <section class="card">
          <div class="card-head"><h3>Vehicle</h3>${autofillToggle()}</div>
          <div class="form-grid">${field('Vehicle', 'vehicleId', vehId, { options: [['', '+ Add vehicle'], ...avail.map(v => [v.id, `${vehicleName(v)} · ${v.stock || ''} · ${money(v.price)}`])], cls: 'span2' })}</div>
          <div id="newveh" class="form-grid" ${vehId ? 'hidden' : ''}>
            ${field('VIN', 'v_vin', draft.vehicle?.vin || '', { attrs: 'maxlength="17" style="text-transform:uppercase"' })}${field('Stock #', 'v_stock', draft.vehicle?.stock || '')}
            ${field('Year', 'v_year', draft.vehicle?.year || '')}${field('Make', 'v_make', draft.vehicle?.make || '')}${field('Model', 'v_model', draft.vehicle?.model || '')}${field('Trim', 'v_trim', draft.vehicle?.trim || '')}${field('Mileage', 'v_mileage', draft.vehicle?.mileage || '', { type: 'number' })}
            ${field('Cost', 'v_cost', draft.vehicle?.cost || '', { type: 'number' })}${field('Color', 'v_color', draft.vehicle?.color || '')}
          </div>
        </section>
        <section class="card">
          <h3>Price, fees & trade</h3>
          <div class="form-grid three">
            ${field('Cash price', 'cashPrice', D.cashPrice, { type: 'number', required: true })}${field('Doc fee', 'docFee', D.docFee, { type: 'number' })}${field('Sales tax %', 'taxRate', D.taxRate, { type: 'number' })}
            ${field('Title, license & registration', 'titleFees', D.titleFees, { type: 'number' })}${field('Service contract', 'serviceContract', D.serviceContract, { type: 'number' })}${field('GAP', 'gap', D.gap, { type: 'number' })}
            ${field('Other fees', 'otherFees', D.otherFees, { type: 'number' })}${field('Trade allowance', 'tradeAllowance', D.tradeAllowance, { type: 'number' })}${field('Trade payoff owed', 'tradePayoff', D.tradePayoff, { type: 'number' })}
          </div>
        </section>
        <section class="card">
          <h3>Down payment & terms</h3>
          <div class="form-grid three">
            ${field('Cash down today', 'cashDown', D.cashDown, { type: 'number' })}${field('APR %', 'apr', D.apr, { type: 'number' })}${field('Frequency', 'frequency', D.frequency, { options: freqOptions })}
            ${field('Number of payments', 'term', D.term, { type: 'number' })}${field('Contract date', 'contractDate', D.contractDate, { type: 'date' })}${field('First payment due', 'firstDue', D.firstDue, { type: 'date' })}
            ${field('Interest method', 'interestMethod', D.interestMethod, { options: METHOD_OPTIONS })}
            ${field('Payment setup', 'payMode', 'term', { options: [['term', 'Choose number of payments'], ['fixed', 'Choose a fixed payment amount']] })}
            ${field('Fixed payment amount', 'fixedPayment', '', { type: 'number', placeholder: 'e.g. 125', cls: 'fixed-only' })}
            ${field('Payment override (from contract)', 'paymentOverride', dv.payment || '', { type: 'number', placeholder: 'Leave blank to calculate', cls: 'term-only' })}
          </div>
          <div class="pickups"><label>Pickup (deferred down) payments</label><div id="pk"></div><button type="button" class="link" id="addpk">+ Add pickup payment</button></div>
        </section>
        <section class="card">
          <h3>Collateral & insurance</h3>
          <div class="form-grid three">
            ${field('GPS provider', 'gpsProvider', '')}${field('GPS device serial', 'gpsDevice', '')}${field('Starter interrupt', 'starterInterrupt', false, { type: 'checkbox' })}
            ${field('Insurance carrier', 'insCarrier', '')}${field('Policy #', 'insPolicy', '')}${field('Expires', 'insExpires', '', { type: 'date' })}
          </div>
        </section>
      </div>
      <aside class="desk-side">
        <div class="card sticky"><div id="summary"></div>
          <button type="submit" class="btn primary block">Create account</button>
          <p class="muted small center">Marks the vehicle sold and opens the customer's account.</p></div>
      </aside>
    </form>`;

  const form = $('#deal', el);
  const pickups = (dv.deferred || []).map(x => ({ ...x }));
  const drawPickups = () => {
    $('#pk', el).innerHTML = pickups.map((p, i) => `<div class="ref-row"><input type="date" data-pk="${i}" data-k="date" value="${p.date}"><input type="number" step="0.01" data-pk="${i}" data-k="amount" value="${p.amount}" placeholder="Amount"><button type="button" class="link danger" data-pkdel="${i}">Remove</button></div>`).join('');
  };
  drawPickups();
  $('#addpk', el).onclick = () => { pickups.push({ date: addDays(todayISO(), 14), amount: 250 }); drawPickups(); calc(); };
  $('#pk', el).addEventListener('input', e => { const i = e.target.dataset.pk; if (i != null) { pickups[i][e.target.dataset.k] = e.target.dataset.k === 'amount' ? Number(e.target.value) : e.target.value; calc(); } });
  $('#pk', el).addEventListener('click', e => { if (e.target.dataset.pkdel != null) { pickups.splice(+e.target.dataset.pkdel, 1); drawPickups(); calc(); } });

  const firstDueDefault = (f) => {
    const days = { weekly: 7, biweekly: 14, semimonthly: 15, monthly: 30 }[f.frequency] || 30;
    return addDays(f.contractDate || todayISO(), days);
  };

  let last = null;
  function calc() {
    const f = formData(form);
    if (!f.firstDue) f.firstDue = firstDueDefault(f);
    const deferredDown = pickups.reduce((a, p) => a + (+p.amount || 0), 0);
    const fixedMode = f.payMode === 'fixed';
    $$('.fixed-only', el).forEach(x => { x.hidden = !fixedMode; });
    $$('.term-only', el).forEach(x => { x.hidden = fixedMode; });
    const termEl = $('[name=term]', el);
    termEl.readOnly = fixedMode;
    let termWarn = '';
    if (fixedMode) {
      f.paymentOverride = '';
      const base = deskDeal({ ...f, deferredDown });
      if (f.fixedPayment > 0) {
        const n = termForPayment(base.amountFinanced, f.apr, f.fixedPayment, f.frequency);
        if (!isFinite(n)) termWarn = 'That payment does not even cover the interest — raise it.';
        else if (n > 520) termWarn = `That payment takes ${n} payments — too long.`;
        else { f.term = n; termEl.value = n; f.paymentOverride = r2(f.fixedPayment); }
      } else termWarn = 'Enter the fixed payment amount.';
    }
    const r = deskDeal({ ...f, deferredDown });
    let payment = r.payment, totalOfPayments = r.totalOfPayments, financeCharge = r.financeCharge, lastPayment = r.lastPayment;
    if (f.paymentOverride > 0) {
      payment = r2(f.paymentOverride);
      const rows = amortize(r.amountFinanced, f.apr, f.term, f.frequency, payment);
      lastPayment = rows.length ? rows[rows.length - 1].payment : payment;
      totalOfPayments = r2(rows.reduce((a, x) => a + x.payment, 0));
      financeCharge = r2(totalOfPayments - r.amountFinanced);
    }
    const perYear = FREQUENCIES[f.frequency].perYear;
    const monthly = payment * perYear / 12;
    const cust = getCustomer(f.customerId);
    const income = +(cust?.income || f.c_income || 0);
    const pti = income ? monthly / income * 100 : null;
    const custInfo = cust || pick(f, 'c_', CUST_KEYS);
    const refs = cust ? (cust.references || []).length : readRefs(f).length;
    const score = dealScore({ pti, maxPti: settings.maxPti, downPct: (+f.cashPrice ? r.totalDown / +f.cashPrice * 100 : 0), timeOnJob: custInfo.timeOnJob, residence: custInfo.residenceType, refs, phone: custInfo.phone, employer: custInfo.employer });
    const veh = getVehicle(f.vehicleId);
    const cost = veh ? (+veh.cost || 0) + (+veh.reconCost || 0) : +(f.v_cost || 0);
    const profit = cost ? r2((+f.cashPrice || 0) - cost) : null;
    const ltv = cost ? r.amountFinanced / cost * 100 : null;
    const lastDue = dueDate(f.firstDue, f.frequency, Math.max(0, f.term - 1));
    last = { f, r: { ...r, payment, totalOfPayments, financeCharge, totalSalePrice: r2(totalOfPayments + r.totalDown) }, deferredDown };
    $('#summary', el).innerHTML = `
      <h3>Deal summary</h3>
      <div class="pay-hero"><span>${esc(FREQUENCIES[f.frequency].label)} payment${fixedMode ? ' · fixed' : ''}</span><b>${money(payment)}</b><small>${f.term} payments · ${fmtDate(f.firstDue)} → ${fmtDate(lastDue)}${Math.abs(lastPayment - payment) > 0.009 ? ` · last payment ${money(lastPayment)}` : ''}</small></div>
      ${termWarn ? `<div class="alert warn">${esc(termWarn)}</div>` : ''}
      <div class="til small-til">
        <div><span>APR</span><b>${(+f.apr || 0).toFixed(2)}%</b></div>
        <div><span>Finance charge</span><b>${money(financeCharge)}</b></div>
        <div><span>Amount financed</span><b>${money(r.amountFinanced)}</b></div>
        <div><span>Total of payments</span><b>${money(totalOfPayments)}</b></div>
        <div><span>Total sale price</span><b>${money(r2(totalOfPayments + r.totalDown))}</b></div>
      </div>
      <dl class="dl">
        <dt>Interest</dt><dd>${f.interestMethod === 'fixed' ? 'Fixed (precomputed)' : 'Simple, daily'}</dd>
        <dt>Sales tax</dt><dd>${money(r.salesTax)}</dd><dt>Cash price incl. fees</dt><dd>${money(r.totalCashPrice)}</dd>
        <dt>Total down</dt><dd>${money(r.totalDown)}${deferredDown ? ` <span class="muted small">(${money(deferredDown)} deferred)</span>` : ''}</dd>
        <dt>Monthly equivalent</dt><dd>${money(monthly)}</dd>
        <dt>Payment-to-income</dt><dd>${pti == null ? '<span class="muted">Add income</span>' : `<span class="${pti > settings.maxPti ? 'neg' : 'pos'}">${pti.toFixed(1)}%</span> <span class="muted small">max ${settings.maxPti}%</span>`}</dd>
        ${profit != null ? `<dt>Front-end gross</dt><dd>${money(profit)}</dd><dt>Advance vs. cost</dt><dd>${ltv.toFixed(0)}%</dd><dt>Cash in vs. cost</dt><dd>${(r.totalDown / cost * 100).toFixed(0)}%</dd>` : ''}
      </dl>
      <div class="score score-${score.grade}"><div><span>Deal score</span><b>${score.points}/100 · ${score.grade}</b></div><small>${esc(score.notes.join(' · '))}</small></div>
      ${pti != null && pti > settings.maxPti ? `<div class="alert warn">Payment is ${pti.toFixed(0)}% of income — above your ${settings.maxPti}% limit. Consider more down or a longer term.</div>` : ''}
      ${r.amountFinanced <= 0 ? '<div class="alert bad">Nothing to finance — check price and down payment.</div>' : ''}
      ${dv.contractAmountFinanced && Math.abs(dv.contractAmountFinanced - r.amountFinanced) > 1 ? `<div class="alert warn">The contract shows ${money(dv.contractAmountFinanced)} financed; this desk adds up to ${money(r.amountFinanced)}. Adjust the fees, tax or down payment until they match.</div>` : dv.contractAmountFinanced ? `<div class="alert info">Matches the contract: ${money(dv.contractAmountFinanced)} financed.</div>` : ''}`;
  }
  form.addEventListener('input', calc);
  form.addEventListener('change', (e) => {
    if (e.target.name === 'customerId') $('#newcust', el).hidden = !!e.target.value;
    if (e.target.name === 'vehicleId') {
      $('#newveh', el).hidden = !!e.target.value;
      const v = getVehicle(e.target.value);
      if (v?.price) { $('[name=cashPrice]', el).value = v.price; }
    }
    calc();
  });
  wireVin(form, { vin: 'v_vin', year: 'v_year', make: 'v_make', model: 'v_model', trim: 'v_trim' });
  wireAddress(form, { address: 'c_address', city: 'c_city', state: 'c_state', zip: 'c_zip' });
  calc();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { f, r } = last;
    if (!f.customerId && !(f.c_firstName && f.c_lastName)) return toast('Enter the buyer name');
    if (!(r.amountFinanced > 0)) return toast('Amount financed must be above zero');
    if (f.payMode === 'fixed' && !(f.paymentOverride > 0)) return toast('Fix the payment amount first');
    let customer = getCustomer(f.customerId);
    if (!customer) customer = upsert('customers', { ...pick(f, 'c_', CUST_KEYS), references: readRefs(f) });
    else if (draft.customer) {
      // Existing customer: fill in anything their file is missing from the uploaded paperwork
      const fill = {};
      Object.entries(draft.customer).forEach(([k, val]) => { if (k !== 'references' && val !== '' && val != null && (customer[k] === undefined || customer[k] === '' || customer[k] === null)) fill[k] = val; });
      if (!(customer.references || []).length && (draft.customer.references || []).length) fill.references = draft.customer.references;
      if (Object.keys(fill).length) customer = upsert('customers', { id: customer.id, ...fill });
    }
    let vehicle = getVehicle(f.vehicleId);
    if (!vehicle) vehicle = upsert('vehicles', { vin: (f.v_vin || '').toUpperCase(), stock: f.v_stock, year: f.v_year, make: f.v_make, model: f.v_model, trim: f.v_trim, mileage: f.v_mileage, cost: f.v_cost, color: f.v_color, price: f.cashPrice, status: 'sold', purchasedDate: todayISO() });
    vehicle.status = 'sold'; vehicle.soldDate = f.contractDate;
    const deal = {
      id: uid('d'), number: nextNumber('deal'), customerId: customer.id, vehicleId: vehicle.id,
      contractDate: f.contractDate, firstDue: f.firstDue || firstDueDefault(f), frequency: f.frequency, term: f.term, apr: +f.apr || 0,
      interestMethod: f.interestMethod || 'simple',
      payment: r.payment, amountFinanced: r.amountFinanced, cashPrice: f.cashPrice, docFee: f.docFee, titleFees: f.titleFees, salesTax: r.salesTax, taxRate: f.taxRate,
      serviceContract: f.serviceContract, gap: f.gap, otherFees: f.otherFees, tradeAllowance: f.tradeAllowance, tradePayoff: f.tradePayoff, cashDown: f.cashDown || 0,
      totalOfPayments: r.totalOfPayments, financeCharge: r.financeCharge, status: 'active',
      payments: [], adjustments: [], waivedFees: [], notes: [{ id: uid('n'), date: new Date().toISOString(), type: 'note', text: 'Account opened.' }], promises: [],
      deferred: pickups.filter(p => p.amount > 0).map(p => ({ id: uid('df'), date: p.date, amount: +p.amount, paidDate: null })),
      gps: { provider: f.gpsProvider, device: f.gpsDevice, starterInterrupt: f.starterInterrupt },
      insurance: { carrier: f.insCarrier, policy: f.insPolicy, expires: f.insExpires },
      docIds: draft.docId ? [draft.docId] : [], createdAt: new Date().toISOString(),
    };
    db().deals.push(deal);
    save();
    toast(`Account #${deal.number} created`);
    go(`account/${deal.id}`);
    setTimeout(async () => { if (await ask(`Account #${deal.number} created. Print the Truth-in-Lending summary and payment schedule?`, { ok: 'Print', cancel: 'Not now' })) printTIL(deal); }, 300);
  });
}

// ---------------- Contract import ----------------
const num = (v) => (v === null || v === undefined || v === '' || isNaN(+String(v).replace(/[$,]/g, ''))) ? null : +String(v).replace(/[$,]/g, '');
// Any common date form → YYYY-MM-DD (date boxes stay blank otherwise)
export function isoDate(v) {
  if (!v) return '';
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (m) { let y = +m[3]; if (y < 100) y += y > 30 ? 1900 : 2000; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
  const d = new Date(s);
  return isNaN(d) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// Flat fields from the website's pattern reader → the same shape Claude returns
function normalizeRegex(d) {
  return {
    buyer: { firstName: d.firstName, lastName: d.lastName, phone: d.phone, email: d.email, address: d.address },
    coBuyer: { name: d.coBuyer }, vehicle: { vin: d.vin, year: d.year, make: d.make, model: d.model },
    contractDate: d.contractDate, firstDue: d.firstDue, frequency: d.frequency, term: d.term, payment: d.payment,
    apr: d.apr, financeCharge: d.financeCharge, amountFinanced: d.amountFinanced, totalOfPayments: d.totalOfPayments,
    cashPrice: d.cashPrice, docFee: d.docFee, salesTax: d.salesTax, cashDown: d.cashDown, notes: [],
  };
}
// VIN check digit (position 9) — catches most misread characters
export function vinCheck(vin) {
  vin = String(vin || '').toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) return false;
  const map = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
  const w = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
  const sum = [...vin].reduce((a, ch, k) => a + (/\d/.test(ch) ? +ch : map[ch]) * w[k], 0);
  const c = sum % 11;
  return (c === 10 ? 'X' : String(c)) === vin[8];
}
function contractChecks(f, deferred) {
  const out = [];
  const close = (a, b, tol) => Math.abs(a - b) <= tol;
  const v = (k) => num(f[k]) || 0;
  if (f.vin) out.push(vinCheck(f.vin) ? ['ok', 'VIN check digit is valid'] : ['warn', f.vin.length === 17 ? 'VIN check digit does not match — a character may be misread (fine for some non-US vehicles)' : `VIN has ${f.vin.length} characters, should be 17`]);
  if (num(f.cashPrice) && num(f.amountFinanced) !== null) {
    const dd = deferred.reduce((a, x) => a + (+x.amount || 0), 0);
    const exp = r2(v('cashPrice') + v('docFee') + v('salesTax') + v('titleFees') + v('serviceContract') + v('gap') + v('otherFees') - v('tradeAllowance') + v('tradePayoff') - v('cashDown') - dd);
    out.push(close(exp, v('amountFinanced'), 1) ? ['ok', `Itemization adds up to the amount financed (${money(exp)})`] : ['warn', `Itemization adds up to ${money(exp)} but the contract says ${money(v('amountFinanced'))} financed — ${money(Math.abs(v('amountFinanced') - exp))} ${v('amountFinanced') > exp ? 'is missing: look for a fee line not entered above' : 'too much: a line may be counted twice'}`]);
  }
  if (num(f.amountFinanced) && num(f.apr) !== null && num(f.term) && num(f.payment)) {
    // A fixed payment with a smaller (or larger) last payment is normal — check the schedule it makes
    const rows = amortize(v('amountFinanced'), v('apr'), v('term'), f.frequency, v('payment'));
    const last = rows.length ? rows[rows.length - 1].payment : 0;
    const tol = Math.max(2, v('payment') * 0.02);
    const fin = num(f.finalPayment);
    const even = paymentAmount(v('amountFinanced'), v('apr'), v('term'), f.frequency);
    if (fin && Math.abs(fin - v('payment')) > 0.01) {
      out.push(rows.length === v('term') && close(last, fin, tol)
        ? ['ok', `${v('term') - 1} payments of ${money(v('payment'))} and a last payment of ${money(fin)} fit the APR`]
        : ['warn', `At ${v('apr')}%, ${money(v('payment'))} a payment would take ${rows.length} payments with a last one of ${money(last)} — the contract says ${v('term')} payments ending with ${money(fin)}. Check APR, term, frequency and payment`]);
    } else if (close(even, v('payment'), 1.5)) {
      out.push(['ok', `Payment matches the APR and term (${money(even)})`]);
    } else if (rows.length === v('term') && last < v('payment') - 0.01) {
      out.push(['ok', `Fixed payment of ${money(v('payment'))}: ${v('term') - 1} payments plus a last payment of about ${money(last)}${fin ? '' : ' — enter it as the final payment if the contract shows it'}`]);
    } else {
      out.push(['warn', `At ${v('apr')}% for ${v('term')} payments the payment would be ${money(even)}, not ${money(v('payment'))} — check APR, term, frequency and payment`]);
    }
  }
  if (num(f.totalOfPayments) && num(f.payment) && num(f.term)) {
    const tot = r2(v('payment') * (v('term') - 1) + (num(f.finalPayment) || v('payment')));
    out.push(close(tot, v('totalOfPayments'), 2 + v('term') * 0.01) ? ['ok', 'Total of payments matches the schedule'] : ['warn', `Payments add up to ${money(tot)}, contract says ${money(v('totalOfPayments'))}`]);
  }
  if (num(f.totalOfPayments) && num(f.amountFinanced) && num(f.financeCharge)) {
    out.push(close(v('totalOfPayments') - v('amountFinanced'), v('financeCharge'), 1) ? ['ok', 'Finance charge = total of payments − amount financed'] : ['warn', 'Finance charge does not equal total of payments minus amount financed']);
  }
  if (f.firstDue && f.contractDate && f.firstDue <= f.contractDate) out.push(['warn', 'First payment date is on or before the contract date']);
  return out;
}

export function viewImport(el) {
  let claudeOn = false;
  el.innerHTML = `
    ${pageHead('Upload a contract', inArtifact ? 'Claude reads the signed contract and fills in the customer, vehicle and loan for you to check.' : 'Drop a signed retail installment contract (PDF). The customer file and account are filled in from it for you to review.')}
    <div class="dropzone big" id="dz">
      <p><strong>Drop the contract here</strong> — PDF, scan or phone photo</p>
      <p><label class="btn primary">Choose file<input type="file" id="file" accept="application/pdf,image/jpeg,image/png,image/webp" hidden></label></p>
      <p class="muted small" id="howread">${inArtifact ? 'Claude looks at every page — printed text, checked boxes and handwriting — then the app double-checks the math.' : 'Works with e-contract PDFs, scanned PDFs and phone photos (scans are read with OCR — double-check the numbers).'}</p>
    </div>
    <div id="result"></div>`;
  if (inArtifact) cap('sample').then(sm => {
    claudeOn = !!sm;
    const h = $('#howread', el);
    if (h && !sm) h.textContent = 'Claude is not available in this view, so only text PDFs can be read — check every number.';
  });
  let busy = false;
  const handle = async (file) => {
    if (!file || busy) return;
    busy = true;
    const res = $('#result', el);
    const status = (t) => { res.innerHTML = `<div class="card reading"><div class="spinner"></div><p>${esc(t)}</p></div>`; };
    status('Saving the file…');
    const docId = uid('doc');
    try { await putDoc({ id: docId, name: file.name, type: file.type, size: file.size, added: new Date().toISOString(), blob: file }); }
    catch (e) { console.warn(e); toast('The file could not be stored — it will not be attached'); }
    let data = null, text = '', source = '', err = '';
    if (inArtifact && (claudeOn || await cap('sample'))) {
      try { ({ data, text } = await readContractWithClaude(file, status)); source = 'claude'; }
      catch (e) { err = e.message; console.warn(e); }
    }
    if (!data) {
      status('Reading the text…');
      if (file.type === 'application/pdf') { try { text = await pdfText(await file.arrayBuffer()); } catch (e) { console.warn(e); } }
      if (!inArtifact && text.replace(/\s/g, '').length < 80 && (file.type === 'application/pdf' || file.type.startsWith('image/'))) {
        try { status('This looks like a scan — reading it with OCR (20–60 s)…'); text = await ocrFile(file); } catch (e) { console.warn(e); }
      }
      data = normalizeRegex(text ? extractContract(text) : {});
      source = 'pattern';
    }
    busy = false;
    renderReview(res, data, { file, docId, text, source, err });
  };
  $('#file', el).onchange = e => handle(e.target.files[0]);
  const dz = $('#dz', el);
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); };
  dz.ondragleave = () => dz.classList.remove('over');
  dz.ondrop = e => { e.preventDefault(); dz.classList.remove('over'); handle(e.dataTransfer.files[0]); };
}

function renderReview(res, data, { file, docId, text, source, err }) {
  const b = data.buyer || {}, cb = data.coBuyer || {}, v = data.vehicle || {};
  const deferred = (Array.isArray(data.deferredDown) ? data.deferredDown : []).filter(x => x && num(x.amount)).map(x => ({ date: isoDate(x.date), amount: num(x.amount) }));
  const refs = (Array.isArray(data.references) ? data.references : []).filter(r => r && r.name);
  const src = data.sources || {};
  const existingC = db().customers.find(c => b.lastName && c.lastName?.toLowerCase() === String(b.lastName).toLowerCase() && c.firstName?.toLowerCase() === String(b.firstName || '').toLowerCase());
  const vin = String(v.vin || '').toUpperCase().replace(/\s/g, '');
  const existingV = db().vehicles.find(x => vin && x.vin === vin);
  const notes = (Array.isArray(data.notes) ? data.notes : []).filter(Boolean);
  const freq = ['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(data.frequency) ? data.frequency : 'monthly';
  const conf = data.confidence;
  res.innerHTML = `<section class="card">
    <div class="card-head"><h3>${source === 'claude' ? 'Claude read ' : 'Read '}${esc(file.name)}</h3>${source === 'claude' && conf ? badge(`Confidence: ${conf}`, conf === 'high' ? 'ok' : conf === 'medium' ? 'warn' : 'bad') : ''}</div>
    ${err ? `<div class="alert warn">${esc(err)} Showing what could be read without Claude.</div>` : ''}
    ${data.seller && db().settings.dealerName && !String(data.seller).toLowerCase().includes(String(db().settings.dealerName).toLowerCase().split(' ')[0]) ? `<div class="alert warn">Seller on the contract: ${esc(data.seller)}</div>` : ''}
    ${notes.length ? `<div class="alert info"><b>Claude's notes</b><ul class="notes">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
    <div id="checks" class="checks"></div>
    <form id="imp" class="form-grid three">
      <h4>Buyer ${existingC ? badge('Existing customer', 'ok') : ''}</h4>
      ${field('First name', 'firstName', b.firstName || '')}${field('Last name', 'lastName', b.lastName || '')}${field('Mobile phone', 'phone', b.phone || '')}
      ${field('Email', 'email', b.email || '')}${field('Street address', 'address', b.address || '')}${field('City', 'city', b.city || '')}
      ${field('State', 'state', b.state || 'TX')}${field('ZIP', 'zip', b.zip || '')}${field('Date of birth' + (src.dob ? ` (page ${src.dob})` : ''), 'dob', isoDate(b.dob), { type: 'date' })}
      ${field("Driver's license #" + (src.dl ? ` (page ${src.dl})` : ''), 'dl', [b.dl, b.dlState].filter(Boolean).join(' ') || '')}${field('Co-buyer', 'coBuyer', cb.name || '')}${field('Co-buyer phone', 'coBuyerPhone', cb.phone || '')}
      ${field('Employer', 'employer', b.employer || '')}${field('Employer phone', 'employerPhone', b.employerPhone || '')}${field('Gross monthly income', 'income', num(b.monthlyIncome) ?? '', { type: 'number' })}
      ${field('Time on job', 'timeOnJob', b.timeOnJob || '')}${field('Residence', 'residenceType', ['Rent', 'Own', 'Family', 'Other'].includes(b.residenceType) ? b.residenceType : 'Rent', { options: ['Rent', 'Own', 'Family', 'Other'] })}${field('Rent / mortgage', 'housing', num(b.housingPayment) ?? '', { type: 'number' })}
      ${refs.length ? `<div class="span-all muted small">References: ${refs.map(r => esc([r.name, r.relation, r.phone].filter(Boolean).join(' · '))).join(' &nbsp;|&nbsp; ')}</div>` : ''}
      <h4>Vehicle ${existingV ? badge('In inventory', 'ok') : ''}</h4>
      ${field('VIN', 'vin', vin, { attrs: 'maxlength="17" style="text-transform:uppercase"' })}${field('Year', 'year', v.year || '')}${field('Make', 'make', v.make || '')}
      ${field('Model', 'model', v.model || '')}${field('Trim', 'trim', v.trim || '')}${field('Color', 'color', v.color || '')}
      ${field('Mileage', 'mileage', num(v.mileage) ?? '', { type: 'number' })}
      <h4>Truth in Lending</h4>
      ${field('APR %', 'apr', num(data.apr) ?? '', { type: 'number' })}${field('Finance charge', 'financeCharge', num(data.financeCharge) ?? '', { type: 'number' })}${field('Amount financed', 'amountFinanced', num(data.amountFinanced) ?? '', { type: 'number' })}
      ${field('Total of payments', 'totalOfPayments', num(data.totalOfPayments) ?? '', { type: 'number' })}${field('Total sale price', 'totalSalePrice', num(data.totalSalePrice) ?? '', { type: 'number' })}${field('Interest method', 'interestMethod', data.interestMethod === 'fixed' ? 'fixed' : 'simple', { options: METHOD_OPTIONS })}
      <h4>Payment schedule</h4>
      ${field('Payment', 'payment', num(data.payment) ?? '', { type: 'number' })}${field('Number of payments', 'term', num(data.term) ?? '', { type: 'number' })}${field('Frequency', 'frequency', freq, { options: freqOptions })}
      ${field('Final payment (if different)', 'finalPayment', num(data.finalPayment) ?? '', { type: 'number' })}${field('Contract date', 'contractDate', isoDate(data.contractDate) || todayISO(), { type: 'date' })}${field('First payment due', 'firstDue', isoDate(data.firstDue), { type: 'date' })}
      <h4>Itemization</h4>
      ${field('Cash price', 'cashPrice', num(data.cashPrice) ?? '', { type: 'number' })}${field('Doc fee', 'docFee', num(data.docFee) ?? '', { type: 'number' })}${field('Sales tax', 'salesTax', num(data.salesTax) ?? '', { type: 'number' })}
      ${field('Title, license & registration', 'titleFees', num(data.titleFees) ?? '', { type: 'number' })}${field('Service contract', 'serviceContract', num(data.serviceContract) ?? '', { type: 'number' })}${field('GAP', 'gap', num(data.gap) ?? '', { type: 'number' })}
      ${field('Other charges', 'otherFees', num(data.otherFees) ?? '', { type: 'number' })}${field('Trade allowance', 'tradeAllowance', num(data.tradeAllowance) ?? '', { type: 'number' })}${field('Trade payoff', 'tradePayoff', num(data.tradePayoff) ?? '', { type: 'number' })}
      ${field('Cash down', 'cashDown', num(data.cashDown) ?? '', { type: 'number' })}
      ${Array.isArray(data.charges) && data.charges.length ? `<details class="span-all lines"><summary>Every line Claude found on the itemization (${data.charges.length})</summary><table class="tbl"><tbody>
        ${data.charges.map(c => `<tr><td>${esc(c.label || '')}${c.secondLook ? ' ' + badge('found on second look', 'warn') : ''}</td><td class="muted small">${esc({ cashPrice: 'Cash price', salesTax: 'Sales tax', docFee: 'Doc fee', govFees: 'Title, license & registration', inventoryTax: 'Other charges', serviceContract: 'Service contract', gap: 'GAP', other: 'Other charges' }[c.kind] || 'Other charges')}${c.page ? ' · page ' + esc(c.page) : ''}</td><td class="num">${money(c.amount)}</td></tr>`).join('')}
        ${(data.credits || []).map(c => `<tr><td>${esc(c.label || '')}</td><td class="muted small">Credit${c.page ? ' · page ' + esc(c.page) : ''}</td><td class="num">−${money(c.amount)}</td></tr>`).join('')}
      </tbody></table></details>` : ''}
      <div class="span-all muted small">${deferred.length ? 'Pickup (deferred down) payments: ' + deferred.map(x => `${money(x.amount)} due ${x.date ? fmtDate(x.date) : '—'}`).join(' · ') : ''}${data.lateCharge ? `${deferred.length ? '<br>' : ''}Late charge on the contract: ${esc(data.lateCharge)}` : ''}</div>
    </form>
    ${text ? `<details class="mt"><summary>Text found in the PDF</summary><pre class="raw">${esc(text.slice(0, 8000))}</pre></details>` : ''}
    <div class="row-gap mt"><button class="btn primary" id="go">Continue to deal desk</button><span class="muted small">Nothing is saved until you click Create account on the desk.</span></div>
  </section>`;
  const form = $('#imp', res);
  const drawChecks = () => {
    const f = formData(form);
    const list = contractChecks(f, deferred);
    $('#checks', res).innerHTML = list.length ? `<ul>${list.map(([k, t]) => `<li class="chk-${k}">${k === 'ok' ? '✓' : '⚠'} ${esc(t)}</li>`).join('')}</ul>` : '';
  };
  form.addEventListener('input', drawChecks); drawChecks();
  wireVin(form, { vin: 'vin', year: 'year', make: 'make', model: 'model', trim: 'trim' });
  $('#go', res).onclick = () => {
    const f = formData(form);
    const taxable = (num(f.cashPrice) || 0) - (num(f.tradeAllowance) || 0);
    const taxRate = num(f.salesTax) !== null && taxable > 0 ? Math.round(num(f.salesTax) / taxable * 100000) / 1000 : undefined;
    const draft = {
      docId, customerId: existingC?.id, vehicleId: existingV?.id,
      customer: { firstName: f.firstName, lastName: f.lastName, phone: f.phone, email: f.email, address: f.address, city: f.city, state: f.state, zip: f.zip, dob: f.dob, dl: f.dl, coBuyer: f.coBuyer, coBuyerPhone: f.coBuyerPhone,
        employer: f.employer, employerPhone: f.employerPhone, income: f.income, timeOnJob: f.timeOnJob, residenceType: f.residenceType, housing: f.housing, references: refs.map(r => ({ name: r.name, phone: r.phone || '', relation: r.relation || '' })) },
      vehicle: { vin: (f.vin || '').toUpperCase(), year: f.year, make: f.make, model: f.model, trim: f.trim, color: f.color, mileage: f.mileage },
      deal: {
        cashPrice: f.cashPrice, docFee: f.docFee, titleFees: f.titleFees, serviceContract: f.serviceContract, gap: f.gap, otherFees: f.otherFees,
        tradeAllowance: f.tradeAllowance, tradePayoff: f.tradePayoff, cashDown: f.cashDown, taxRate,
        apr: f.apr, term: f.term, payment: f.payment, frequency: f.frequency, contractDate: f.contractDate, firstDue: f.firstDue,
        interestMethod: f.interestMethod, deferred: deferred.map(x => ({ date: x.date || addDays(todayISO(), 14), amount: +x.amount })),
        contractAmountFinanced: num(f.amountFinanced),
      },
    };
    try { sessionStorage.setItem('ihf.draft', JSON.stringify(draft)); } catch { /* ignore */ }
    window.__ihfDraft = draft;
    go('new-deal');
  };
}

// ---------------- Customers ----------------
export function viewCustomers(el) {
  const { customers, deals } = db();
  el.innerHTML = `${pageHead('Customers', `${customers.length} on file`, `<a class="btn primary" href="#/customer/new">Add customer</a>`)}
    <div class="toolbar"><input type="search" id="q" placeholder="Search name, phone, email"></div><div id="list"></div>`;
  const draw = () => {
    const q = $('#q', el).value.toLowerCase();
    const rows = customers.filter(c => !q || [custName(c), c.phone, c.email, c.employer].join(' ').toLowerCase().includes(q)).sort((a, b) => String(a.lastName).localeCompare(String(b.lastName)));
    $('#list', el).innerHTML = rows.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Name</th><th>Phone</th><th>Employer</th><th class="num">Income</th><th>Accounts</th></tr></thead><tbody>
      ${rows.map(c => { const ds = deals.filter(d => d.customerId === c.id); return `<tr data-href="#/customer/${c.id}"><td><strong>${esc(custName(c))}</strong><div class="muted small">${esc(c.email || '')}</div></td><td>${esc(c.phone || '')}</td><td>${esc(c.employer || '')}</td><td class="num">${c.income ? money(c.income) : ''}</td><td>${ds.map(d => `<a href="#/account/${d.id}">#${d.number}</a>`).join(' ') || '<span class="muted">—</span>'}</td></tr>`; }).join('')}
    </tbody></table></div>` : empty('No customers yet.', '<a class="btn" href="#/customer/new">Add customer</a>');
  };
  $('#q', el).oninput = draw; draw();
}

export function viewCustomer(el, id) {
  const isNew = id === 'new';
  const c = isNew ? {} : getCustomer(id);
  if (!c) { el.innerHTML = empty('Customer not found.'); return; }
  const ds = isNew ? [] : db().deals.filter(d => d.customerId === c.id);
  el.innerHTML = `<a class="back" href="#/customers">← Customers</a>
    ${pageHead(isNew ? 'New customer' : custName(c), isNew ? '' : esc(c.phone || ''), isNew ? '' : `<a class="btn primary" href="#/new-deal?customer=${c.id}">New deal for ${esc(c.firstName)}</a>`)}
    ${ds.length ? `<section class="card"><h3>Accounts</h3><table class="tbl"><tbody>${ds.map(d => { const s = acct(d); return `<tr data-href="#/account/${d.id}"><td>#${d.number}</td><td>${esc(vehicleName(getVehicle(d.vehicleId)))}</td><td class="num">${money(s.payoff)}</td><td>${s.daysLate ? `<span class="neg">${s.daysLate} days late</span>` : d.status}</td></tr>`; }).join('')}</tbody></table></section>` : ''}
    <section class="card"><div class="card-head"><h3>Details</h3>${autofillToggle()}</div><form id="cf" class="form-grid">${customerFields(c)}${referencesBlock(c.references)}${field('Notes', 'notes', c.notes, { type: 'textarea', cls: 'span2' })}</form>
    <div class="row-gap mt"><button class="btn primary" id="save">Save</button>${!isNew && !ds.length ? '<button class="btn danger" id="del">Delete</button>' : ''}</div></section>`;
  wireAddress($('#cf', el), { address: 'address', city: 'city', state: 'state', zip: 'zip' });
  $('#save', el).onclick = () => {
    const f = formData($('#cf', el));
    if (!f.firstName || !f.lastName) return toast('First and last name are required');
    const rec = upsert('customers', { ...(isNew ? {} : { id: c.id }), ...pick(f, '', CUST_KEYS), notes: f.notes, references: readRefs(f) });
    toast('Saved'); if (isNew) go('customer/' + rec.id); else render();
  };
  $('#del', el)?.addEventListener('click', async () => { if (await ask('Delete this customer?', { ok: 'Delete', danger: true })) { db().customers = db().customers.filter(x => x.id !== c.id); save(); go('customers'); } });
}

// ---------------- Inventory ----------------
export function viewInventory(el, _id, params) {
  const { vehicles } = db();
  const st = params.status || 'available';
  el.innerHTML = `${pageHead('Inventory', 'Vehicles available to finance', `<a class="btn primary" href="#/vehicle/new">Add vehicle</a>`)}
    <div class="toolbar"><input type="search" id="q" placeholder="Search VIN, stock, make, model">
    <div class="seg">${[['available', 'Available'], ['hold', 'On hold'], ['repo', 'Repo'], ['sold', 'Sold'], ['all', 'All']].map(([k, l]) => `<button data-s="${k}" class="${k === st ? 'on' : ''}">${l} <span class="muted">${k === 'all' ? vehicles.length : vehicles.filter(v => v.status === k).length}</span></button>`).join('')}</div></div>
    <div id="list"></div>`;
  const draw = () => {
    const q = $('#q', el).value.toLowerCase();
    const rows = vehicles.filter(v => st === 'all' || v.status === st).filter(v => !q || [v.vin, v.stock, v.make, v.model, v.year].join(' ').toLowerCase().includes(q));
    const today = todayISO();
    $('#list', el).innerHTML = rows.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Stock</th><th>Vehicle</th><th>VIN</th><th class="num">Miles</th><th class="num">Cost + recon</th><th class="num">Price</th><th class="num">Days</th><th></th></tr></thead><tbody>
      ${rows.map(v => `<tr data-href="#/vehicle/${v.id}"><td>${esc(v.stock || '')}</td><td><strong>${esc(vehicleName(v))}</strong><div class="muted small">${esc(v.color || '')}</div></td><td class="mono">${esc(v.vin || '')}</td><td class="num">${v.mileage ? Number(v.mileage).toLocaleString() : ''}</td><td class="num">${money((+v.cost || 0) + (+v.reconCost || 0))}</td><td class="num">${money(v.price)}</td><td class="num">${v.purchasedDate && v.status !== 'sold' ? Math.max(0, Math.round((new Date(today) - new Date(v.purchasedDate)) / 864e5)) : ''}</td>
        <td>${v.status === 'available' || v.status === 'repo' ? `<a class="btn sm" href="#/new-deal?vehicle=${v.id}">Sell</a>` : ''}</td></tr>`).join('')}
    </tbody></table></div>` : empty('No vehicles here.', '<a class="btn" href="#/vehicle/new">Add vehicle</a>');
  };
  $('#q', el).oninput = draw;
  $$('.seg button', el).forEach(b => b.onclick = () => go('inventory?status=' + b.dataset.s));
  draw();
}

export function viewVehicle(el, id) {
  const isNew = id === 'new';
  const v = isNew ? {} : getVehicle(id);
  if (!v) { el.innerHTML = empty('Vehicle not found.'); return; }
  const deals = isNew ? [] : db().deals.filter(d => d.vehicleId === v.id);
  el.innerHTML = `<a class="back" href="#/inventory">← Inventory</a>
    ${pageHead(isNew ? 'Add vehicle' : vehicleName(v), isNew ? '' : esc(v.vin || ''), !isNew && (v.status === 'available' || v.status === 'repo') ? `<a class="btn primary" href="#/new-deal?vehicle=${v.id}">Sell this vehicle</a>` : '')}
    ${deals.length ? `<section class="card"><h3>Finance history</h3><table class="tbl"><tbody>${deals.map(d => `<tr data-href="#/account/${d.id}"><td>#${d.number}</td><td>${esc(custName(getCustomer(d.customerId)))}</td><td>${fmtDate(d.contractDate)}</td><td>${d.status}</td></tr>`).join('')}</tbody></table></section>` : ''}
    <section class="card"><div class="card-head"><h3>Vehicle details</h3>${autofillToggle()}</div><form id="vf" class="form-grid">${vehicleFields(v)}</form>
    <div class="row-gap mt"><button class="btn primary" id="save">Save</button>${!isNew && !deals.length ? '<button class="btn danger" id="del">Delete</button>' : ''}</div></section>`;
  wireVin($('#vf', el), { vin: 'vin', year: 'year', make: 'make', model: 'model', trim: 'trim' });
  $('#save', el).onclick = () => {
    const f = formData($('#vf', el));
    f.vin = (f.vin || '').toUpperCase();
    if (f.vin && f.vin.length !== 17) toast('Heads up: VINs are 17 characters');
    const rec = upsert('vehicles', { ...(isNew ? {} : { id: v.id }), ...f });
    toast('Saved'); if (isNew) go('vehicle/' + rec.id); else render();
  };
  $('#del', el)?.addEventListener('click', async () => { if (await ask('Delete this vehicle?', { ok: 'Delete', danger: true })) { db().vehicles = db().vehicles.filter(x => x.id !== v.id); save(); go('inventory'); } });
}

// Simple in-house approval scorecard (stability, ability to pay, skin in the game)
export function dealScore({ pti, maxPti = 25, downPct = 0, timeOnJob = '', residence = '', refs = 0, phone = '', employer = '' }) {
  let pts = 0; const notes = [];
  if (pti == null) notes.push('no income entered');
  else if (pti <= maxPti * 0.6) pts += 30; else if (pti <= maxPti * 0.8) pts += 24; else if (pti <= maxPti) pts += 16; else notes.push('payment too high for income');
  if (downPct >= 20) pts += 25; else if (downPct >= 12) pts += 18; else if (downPct >= 6) pts += 10; else notes.push('low down payment');
  const yrs = (() => { const m = String(timeOnJob).match(/(\d+(?:\.\d+)?)\s*(y|yr|year|m|mo|month)?/i); if (!m) return null; return /^m/i.test(m[2] || 'y') ? +m[1] / 12 : +m[1]; })();
  if (yrs == null) notes.push('time on job missing'); else if (yrs >= 2) pts += 20; else if (yrs >= 1) pts += 14; else if (yrs >= 0.5) pts += 8; else notes.push('new on the job');
  pts += { Own: 10, Rent: 6, Family: 5 }[residence] ?? 3;
  pts += Math.min(10, refs * 4); if (refs < 2) notes.push('fewer than 2 references');
  if (phone) pts += 3; if (employer) pts += 2;
  const grade = pts >= 75 ? 'A' : pts >= 60 ? 'B' : pts >= 45 ? 'C' : 'D';
  if (!notes.length) notes.push('solid file');
  return { points: Math.min(100, pts), grade, notes };
}
