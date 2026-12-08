import { db, save, upsert, getCustomer, getVehicle, uid, putDoc, nextNumber } from './store.js';
import { deskDeal, todayISO, addDays, fmtMoney as money, fmtDate, FREQUENCIES, termForPayment, r2, amortize, dueDate } from './finance.js';
import { esc, $, $$, field, formData, toast, modal, closeModal } from './ui.js';
import { go, render, pageHead, empty, custName, acct, kpi, printTIL } from './app.js';
import { vehicleName } from './reminders.js';
import { pdfText, extractContract, ocrFile } from './contract-import.js';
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
  try { draft = JSON.parse(sessionStorage.getItem('ihf.draft') || '{}'); sessionStorage.removeItem('ihf.draft'); } catch { draft = {}; }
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
          <div id="newcust" class="form-grid" ${custId ? 'hidden' : ''}>${customerFields(draft.customer || {}, 'c_')}${referencesBlock()}</div>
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
      ${r.amountFinanced <= 0 ? '<div class="alert bad">Nothing to finance — check price and down payment.</div>' : ''}`;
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
    setTimeout(() => { if (confirm('Print the Truth-in-Lending summary and payment schedule?')) printTIL(deal); }, 300);
  });
}

// ---------------- Contract import ----------------
export function viewImport(el) {
  el.innerHTML = `
    ${pageHead('Upload a contract', 'Drop a signed retail installment contract (PDF). The customer file and account are filled in from it for you to review.')}
    <div class="dropzone big" id="dz">
      <p><strong>Drop the contract PDF here</strong></p>
      <p>or <label class="btn">Choose file<input type="file" id="file" accept="application/pdf,image/*" hidden></label></p>
      <p class="muted small">Works with e-contract PDFs, scanned PDFs and phone photos of a contract (scans are read with OCR — double-check the numbers).</p>
    </div>
    <div id="result"></div>`;
  const handle = async (file) => {
    if (!file) return;
    const res = $('#result', el);
    res.innerHTML = '<div class="card"><p>Reading contract…</p></div>';
    const docId = uid('doc');
    await putDoc({ id: docId, name: file.name, type: file.type, size: file.size, added: new Date().toISOString(), blob: file });
    let data = {}, text = '';
    if (file.type === 'application/pdf') {
      try { text = await pdfText(await file.arrayBuffer()); }
      catch (e) { console.warn(e); }
    }
    // Scanned PDF or a photo of the contract: read it with OCR
    if (text.replace(/\s/g, '').length < 80 && (file.type === 'application/pdf' || file.type.startsWith('image/'))) {
      try {
        res.innerHTML = '<div class="card"><p>This looks like a scan — reading the text with OCR… <b id="ocrp">0%</b></p><p class="muted small">This can take 20–60 seconds.</p></div>';
        text = await ocrFile(file, (pct) => { const e = $('#ocrp', res); if (e) e.textContent = pct + '%'; });
      } catch (e) { console.warn(e); toast('Could not read the scan — fill in manually'); }
    }
    if (text) data = extractContract(text);
    const found = Object.keys(data).length;
    // Match an existing customer / vehicle
    const existingC = db().customers.find(c => data.lastName && c.lastName?.toLowerCase() === data.lastName.toLowerCase() && c.firstName?.toLowerCase() === data.firstName?.toLowerCase());
    const existingV = db().vehicles.find(v => data.vin && v.vin === data.vin);
    res.innerHTML = `<section class="card">
      <h3>${found ? `Found ${found} fields in ${esc(file.name)}` : `No fields could be read from ${esc(file.name)}`}</h3>
      <p class="muted">Check everything below against the contract, then continue to the deal desk to confirm the numbers.</p>
      <form id="imp" class="form-grid">
        <h4 class="span2">Buyer ${existingC ? '— matches existing customer' : ''}</h4>
        ${field('First name', 'firstName', data.firstName)}${field('Last name', 'lastName', data.lastName)}
        ${field('Phone', 'phone', data.phone)}${field('Email', 'email', data.email)}
        ${field('Address', 'address', data.address, { cls: 'span2' })}${field('Co-buyer', 'coBuyer', data.coBuyer)}
        <h4 class="span2">Vehicle ${existingV ? '— matches inventory' : ''}</h4><div class="span2">${autofillToggle()}</div>
        ${field('VIN', 'vin', data.vin)}${field('Year', 'year', data.year)}${field('Make', 'make', data.make)}${field('Model', 'model', data.model)}
        <h4 class="span2">Terms</h4>
        ${field('Cash price', 'cashPrice', data.cashPrice, { type: 'number' })}${field('Cash down', 'cashDown', data.cashDown, { type: 'number' })}
        ${field('Doc fee', 'docFee', data.docFee ?? db().settings.docFee, { type: 'number' })}${field('Amount financed (contract)', 'amountFinanced', data.amountFinanced, { type: 'number' })}
        ${field('APR %', 'apr', data.apr, { type: 'number' })}${field('Number of payments', 'term', data.term, { type: 'number' })}
        ${field('Payment amount', 'payment', data.payment, { type: 'number' })}${field('Frequency', 'frequency', data.frequency || 'monthly', { options: freqOptions })}
        ${field('Contract date', 'contractDate', data.contractDate || todayISO(), { type: 'date' })}${field('First payment due', 'firstDue', data.firstDue, { type: 'date' })}
      </form>
      ${text ? `<details class="mt"><summary>Show text read from the PDF</summary><pre class="raw">${esc(text.slice(0, 6000))}</pre></details>` : ''}
      <div class="row-gap mt"><button class="btn primary" id="go">Continue to deal desk</button></div>
    </section>`;
    wireVin($('#imp', res), { vin: 'vin', year: 'year', make: 'make', model: 'model' });
    $('#go', res).onclick = () => {
      const f = formData($('#imp', res));
      const draft = {
        docId,
        customerId: existingC?.id, vehicleId: existingV?.id,
        customer: { firstName: f.firstName, lastName: f.lastName, phone: f.phone, email: f.email, address: f.address, coBuyer: f.coBuyer },
        vehicle: { vin: f.vin, year: f.year, make: f.make, model: f.model },
        deal: { cashPrice: f.cashPrice, cashDown: f.cashDown, docFee: f.docFee, apr: f.apr, term: f.term, payment: f.payment, frequency: f.frequency, contractDate: f.contractDate, firstDue: f.firstDue },
      };
      sessionStorage.setItem('ihf.draft', JSON.stringify(draft));
      if (f.amountFinanced) toast(`Contract shows ${money(f.amountFinanced)} financed — match it on the desk`);
      go('new-deal');
    };
  };
  $('#file', el).onchange = e => handle(e.target.files[0]);
  const dz = $('#dz', el);
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); };
  dz.ondragleave = () => dz.classList.remove('over');
  dz.ondrop = e => { e.preventDefault(); dz.classList.remove('over'); handle(e.dataTransfer.files[0]); };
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
  $('#del', el)?.addEventListener('click', () => { if (confirm('Delete this customer?')) { db().customers = db().customers.filter(x => x.id !== c.id); save(); go('customers'); } });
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
  $('#del', el)?.addEventListener('click', () => { if (confirm('Delete this vehicle?')) { db().vehicles = db().vehicles.filter(x => x.id !== v.id); save(); go('inventory'); } });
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
