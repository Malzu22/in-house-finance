// Account servicing tools: correct contract terms, deferments, due-date changes, repossession & sale,
// charge-off, pickup-payment receipts, and printable letters/forms.
import { db, save, getCustomer, getVehicle, uid, nextNumber, audit } from './store.js';
import { todayISO, addDays, daysBetween, fmtMoney as money, fmtDate, FREQUENCIES, r2, amortize } from './finance.js';
import { esc, $, modal, closeModal, toast, field, formData, printHTML, ask } from './ui.js';
import { render, acct, invalidate, custName, letterhead, printReceipt } from './app.js';
import { vehicleName } from './reminders.js';
import { METHOD_OPTIONS } from './views-deals.js';

const freqOptions = Object.entries(FREQUENCIES).map(([k, v]) => [k, v.label]);
const note = (d, type, text) => (d.notes = d.notes || []).push({ id: uid('n'), date: new Date().toISOString(), type, text });

// ---------- Correct contract terms ----------
export function editTermsModal(d) {
  modal('Correct contract terms', `
    <div class="alert warn">Use this only to fix entry mistakes so the account matches the signed contract. Every change is recorded in the audit log.</div>
    <form id="f" class="form-grid mt">
      ${field('Contract date', 'contractDate', d.contractDate, { type: 'date' })}${field('First payment due', 'firstDue', d.firstDue, { type: 'date' })}
      ${field('Amount financed', 'amountFinanced', d.amountFinanced, { type: 'number', step: '0.01' })}${field('APR %', 'apr', d.apr, { type: 'number' })}
      ${field('Payment', 'payment', d.payment, { type: 'number', step: '0.01' })}${field('Number of payments', 'term', d.term, { type: 'number' })}
      ${field('Frequency', 'frequency', d.frequency, { options: freqOptions })}${field('Interest method', 'interestMethod', d.interestMethod || 'simple', { options: METHOD_OPTIONS })}
      ${field('Reason for the change', 'reason', '', { cls: 'span2', required: true })}
    </form>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Save corrections</button>`,
    onMount: m => $('#ok', m).onclick = () => {
      const f = formData($('#f', m));
      if (!f.reason) return toast('Say why the terms are changing');
      const keys = ['contractDate', 'firstDue', 'amountFinanced', 'apr', 'payment', 'term', 'frequency', 'interestMethod'];
      const changes = keys.filter(k => String(d[k] ?? '') !== String(f[k] ?? '')).map(k => `${k}: ${d[k]} → ${f[k]}`);
      if (!changes.length) return closeModal();
      keys.forEach(k => { d[k] = f[k]; });
      const rows = amortize(d.amountFinanced, d.apr, d.term, d.frequency, d.payment);
      d.totalOfPayments = r2(rows.reduce((a, x) => a + x.payment, 0));
      d.financeCharge = r2(d.totalOfPayments - d.amountFinanced);
      note(d, 'note', `Contract terms corrected (${f.reason}): ${changes.join('; ')}`);
      audit('edit terms', `${f.reason}: ${changes.join('; ')}`, d.id);
      save(); closeModal(); toast('Terms corrected'); render();
    },
  });
}

// ---------- Deferment / extension ----------
export function deferModal(d) {
  const s = acct(d);
  const fromIdx = s.paymentsMade;
  const maxPeriods = Math.max(1, Math.round(3 * FREQUENCIES[d.frequency].perYear / 12));
  const next = s.schedule[fromIdx];
  if (!next) return toast('No installments left to defer');
  modal('Defer payments (extension)', `
    <p>Moves the next unpaid installment${s.daysLate ? ' (and all after it)' : ''} to later dates and adds the time to the end of the contract. Next unpaid installment: <b>#${fromIdx + 1}, due ${fmtDate(next.due)}</b>.</p>
    <form id="f" class="form-grid">
      ${field('Payments to defer', 'periods', 1, { type: 'number', attrs: `min="1" max="${maxPeriods}"` })}
      ${field('Deferment charge', 'fee', db().settings.deferFee || 0, { type: 'number', step: '0.01' })}
      ${field('Note', 'note', '', { cls: 'span2' })}
    </form>
    <p class="muted small">Texas (Fin. Code §348.114) limits one deferment to three months of installments; up to ${maxPeriods} ${FREQUENCIES[d.frequency].label.toLowerCase()} payment(s) here. Get the buyer's signed deferment agreement and keep it in Documents.${d.interestMethod !== 'fixed' ? ' On simple interest, interest keeps accruing daily during the deferment.' : ''}</p>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Defer</button>`,
    onMount: m => $('#ok', m).onclick = async () => {
      const f = formData($('#f', m));
      const periods = Math.round(+f.periods || 0);
      if (periods < 1 || periods > maxPeriods) return toast(`Choose 1 to ${maxPeriods}`);
      (d.scheduleChanges = d.scheduleChanges || []).push({ type: 'defer', fromIdx, periods, date: todayISO(), fee: +f.fee || 0 });
      if (+f.fee > 0) (d.adjustments = d.adjustments || []).push({ id: uid('a'), date: todayISO(), type: 'fee', amount: +f.fee, note: 'Deferment charge' });
      invalidate();
      const after = acct(d);
      note(d, 'note', `Deferred ${periods} payment(s) from installment #${fromIdx + 1}. New next due ${fmtDate(after.schedule[fromIdx].due)}.${f.note ? ' ' + f.note : ''}`);
      audit('deferment', `${periods} payment(s) from #${fromIdx + 1}`, d.id);
      save(); closeModal(); toast('Payments deferred'); render();
      if (await ask('Print a deferment agreement for the buyer to sign?', { ok: 'Print', cancel: 'Not now' })) printDeferment(d, periods, fromIdx, +f.fee || 0);
    },
  });
}
function printDeferment(d, periods, fromIdx, fee) {
  const c = getCustomer(d.customerId) || {}, v = getVehicle(d.vehicleId) || {};
  const s = acct(d);
  printHTML(`<div class="doc-print">${letterhead()}<h3>Deferment agreement — Account #${d.number}</h3>
    <p>Buyer: <b>${esc(custName(c))}</b> · Vehicle: ${esc(vehicleName(v))}, VIN ${esc(v.vin || '')}</p>
    <p>At the buyer's request, ${periods} scheduled installment(s) beginning with installment #${fromIdx + 1} are deferred. The new due date of installment #${fromIdx + 1} is <b>${fmtDate(s.schedule[fromIdx].due)}</b>, and the final installment is now due <b>${fmtDate(s.schedule[s.schedule.length - 1].due)}</b>.</p>
    <p>Deferment charge: <b>${money(fee)}</b>. All other terms of the retail installment contract stay the same.</p>
    <p class="sig">Buyer ____________________ Date ________</p><p class="sig">Dealer ____________________ Date ________</p>
    <p class="small">Have your attorney or forms provider review this wording for your contracts.</p></div>`);
}

// ---------- Change due date ----------
export function dueDateModal(d) {
  const s = acct(d);
  const idx = s.paymentsMade;
  const next = s.schedule[idx];
  if (!next) return toast('No installments left');
  modal('Change due date', `<p>Next unpaid installment #${idx + 1} is due <b>${fmtDate(next.due)}</b>. Pick the new date; every later payment moves by the same number of days (for example to match the customer's payday).</p>
    <form id="f" class="form-grid">${field('New due date', 'date', next.due, { type: 'date' })}${field('Note', 'note', '')}</form>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Change</button>`,
    onMount: m => $('#ok', m).onclick = () => {
      const f = formData($('#f', m));
      const days = daysBetween(next.due, f.date);
      if (!days) return closeModal();
      (d.scheduleChanges = d.scheduleChanges || []).push({ type: 'shift', fromIdx: idx, days, date: todayISO() });
      note(d, 'note', `Due date moved from ${fmtDate(next.due)} to ${fmtDate(f.date)} (${days > 0 ? '+' : ''}${days} days).${f.note ? ' ' + f.note : ''}`);
      audit('due date change', `${next.due} → ${f.date}`, d.id);
      save(); closeModal(); render();
    },
  });
}

// ---------- Repossession, sale, charge-off ----------
export function repoModal(d) {
  const r = d.repo || {};
  const v = getVehicle(d.vehicleId) || {};
  const s = acct(d);
  const inRepo = d.status === 'repo';
  const noticeOk = r.noticeSent && r.saleDate ? daysBetween(r.noticeSent, r.saleDate) >= 10 : null;
  modal(inRepo ? 'Repossession' : 'Record repossession', `
    <form id="f" class="form-grid">
      <h4 class="span2">Recovery</h4>
      ${field('Repo date', 'date', r.date || todayISO(), { type: 'date' })}${field('Repo agent / company', 'agent', r.agent || '')}
      ${field('Repo fee', 'repoFee', r.repoFee ?? '', { type: 'number', step: '0.01' })}${field('Storage fee', 'storageFee', r.storageFee ?? '', { type: 'number', step: '0.01' })}
      ${field('Vehicle location', 'location', r.location || '')}${field('Mileage at recovery', 'mileage', r.mileage || '', { type: 'number' })}
      ${field('Personal property found / returned', 'property', r.property || '', { type: 'textarea', cls: 'span2' })}
      <h4 class="span2">Notice & sale</h4>
      ${field('Notice of sale sent', 'noticeSent', r.noticeSent || '', { type: 'date' })}${field('Planned sale date', 'saleDate', r.saleDate || '', { type: 'date' })}
      ${inRepo ? `${field('Sold for', 'salePrice', r.salePrice ?? '', { type: 'number', step: '0.01' })}${field('Sale costs (auction, recon, transport)', 'saleCosts', r.saleCosts ?? '', { type: 'number', step: '0.01' })}` : ''}
    </form>
    ${noticeOk === false ? '<div class="alert bad mt">The sale is less than 10 days after the notice was sent.</div>' : ''}
    <p class="muted small">Send the buyer (and any co-signer) a written notice of the sale before selling — commonly at least 10 days ahead (Tex. Bus. & Com. Code ch. 9). Return personal property found in the vehicle. Have your attorney review your repo letters.</p>
    ${inRepo ? `<p>Balance today: <b>${money(s.payoff)}</b>. Entering the sale price posts the proceeds as a payment and shows any deficiency or surplus.</p>` : ''}`, {
    wide: true,
    actions: `<button class="btn" data-close>Cancel</button>${inRepo ? '<button class="btn" id="reinstate">Reinstate (customer redeemed)</button>' : ''}<button class="btn primary" id="ok">${inRepo ? 'Save' : 'Mark repossessed'}</button>`,
    onMount: m => {
      $('#reinstate', m)?.addEventListener('click', async () => {
        if (!await ask('Reinstate this account and give the vehicle back to the customer?')) return;
        d.status = 'active'; if (v.id) v.status = 'sold';
        note(d, 'note', 'Account reinstated; vehicle returned to customer.'); audit('reinstate', '', d.id);
        save(); closeModal(); render();
      });
      $('#ok', m).onclick = () => {
        const f = formData($('#f', m));
        const prev = d.repo || {};
        d.repo = { ...prev, ...f };
        d.adjustments = d.adjustments || [];
        const addFee = (key, label) => {
          const amt = +f[key] || 0;
          const had = d.adjustments.find(a => a.repoKey === key);
          if (had) { had.amount = amt; had.date = f.date; } else if (amt > 0) d.adjustments.push({ id: uid('a'), date: f.date, type: 'fee', amount: amt, note: label, repoKey: key });
        };
        addFee('repoFee', 'Repossession fee'); addFee('storageFee', 'Storage fee'); addFee('saleCosts', 'Costs of sale');
        if (!inRepo) {
          d.status = 'repo'; d.statusDate = f.date; if (v.id) v.status = 'repo';
          note(d, 'note', `Vehicle repossessed${f.agent ? ' by ' + f.agent : ''}${f.location ? ', at ' + f.location : ''}.`);
          audit('repossession', f.agent || '', d.id);
        }
        if (inRepo && +f.salePrice > 0) {
          const had = (d.payments || []).find(p => p.repoSale && !p.reversed);
          if (had) { had.amount = r2(+f.salePrice); had.date = f.saleDate || todayISO(); }
          else (d.payments = d.payments || []).push({ id: uid('p'), date: f.saleDate || todayISO(), amount: r2(+f.salePrice), method: 'Repo sale proceeds', ref: 'Collateral sale', receipt: nextNumber('receipt'), repoSale: true });
          if (v.id) v.status = 'sold';
          invalidate();
          const after = acct(d);
          const surplus = after.allocations[(d.payments.find(p => p.repoSale) || {}).id]?.overpay || 0;
          d.repo.deficiency = after.payoff; d.repo.surplus = surplus;
          note(d, 'note', `Collateral sold for ${money(f.salePrice)}. ${after.payoff > 0 ? 'Deficiency balance ' + money(after.payoff) + '.' : surplus > 0 ? 'Surplus of ' + money(surplus) + ' is owed to the buyer.' : 'Balance paid in full.'}`);
          audit('repo sale', money(f.salePrice), d.id);
        }
        save(); closeModal(); render();
      };
    },
  });
}

export function chargeOffModal(d) {
  const s = acct(d);
  modal('Charge off account', `<p>Writes off the remaining balance of <b>${money(s.payoff)}</b> as a loss. The balance stays on the account so any later recovery payments are still applied.</p>
    <form id="f" class="form-grid">${field('Charge-off date', 'date', todayISO(), { type: 'date' })}${field('Reason', 'reason', d.status === 'repo' ? 'Deficiency after repossession' : 'Uncollectible', { options: ['Deficiency after repossession', 'Uncollectible', 'Skip — cannot locate', 'Bankruptcy', 'Deceased', 'Other'] })}</form>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn danger" id="ok">Charge off</button>`,
    onMount: m => $('#ok', m).onclick = () => {
      const f = formData($('#f', m));
      d.status = 'chargeoff'; d.statusDate = f.date; d.chargeOff = { date: f.date, amount: s.payoff, reason: f.reason };
      note(d, 'note', `Charged off ${money(s.payoff)} — ${f.reason}.`); audit('charge-off', `${money(s.payoff)} ${f.reason}`, d.id);
      save(); closeModal(); render();
    },
  });
}

// ---------- Pickup (deferred down) payment ----------
export function pickupPayModal(d, x) {
  modal('Take pickup payment', `<form id="f" class="form-grid">
    ${field('Amount', 'amount', x.amount, { type: 'number', step: '0.01' })}${field('Date', 'date', todayISO(), { type: 'date' })}
    ${field('Method', 'method', 'Cash', { options: ['Cash', 'Card', 'Debit card', 'ACH', 'Check', 'Money order', 'Cashier check', 'Zelle', 'Cash App'] })}${field('Reference', 'ref', '')}
    ${field('Print receipt', 'print', true, { type: 'checkbox', cls: 'span2' })}</form>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Record</button>`,
    onMount: m => $('#ok', m).onclick = () => {
      const f = formData($('#f', m));
      if (!(f.amount > 0)) return toast('Enter an amount');
      const left = r2(x.amount - f.amount);
      x.paidDate = f.date; x.receipt = nextNumber('receipt'); x.method = f.method; x.ref = f.ref; x.paidAmount = f.amount;
      if (left > 0.004) (d.deferred = d.deferred || []).push({ id: uid('df'), date: x.date, amount: left, paidDate: null });
      if (left > 0.004) x.amount = f.amount;
      note(d, 'note', `Pickup payment ${money(f.amount)} received (${f.method}).`);
      audit('pickup payment', money(f.amount), d.id);
      save(); closeModal(); render();
      if (f.print) printReceipt(d, { id: 'pickup', date: f.date, amount: f.amount, method: f.method, ref: f.ref, receipt: x.receipt, pickup: true });
    },
  });
}

// ---------- Printables ----------
export function printPaidInFull(d) {
  const c = getCustomer(d.customerId) || {}, v = getVehicle(d.vehicleId) || {};
  const s = acct(d);
  printHTML(`<div class="doc-print">${letterhead()}<p>${fmtDate(todayISO())}</p>
    <p><b>${esc(custName(c))}</b><br>${esc([c.address, c.city, c.state, c.zip].filter(Boolean).join(', '))}</p>
    <h3>Paid in full — lien release</h3>
    <p>Account #${d.number} for the ${esc(vehicleName(v))}, VIN ${esc(v.vin || '')}, was paid in full on <b>${fmtDate(s.paidOffDate || d.paidOffDate || todayISO())}</b>. Total paid: ${money(s.totalPaid)}.</p>
    <p>${esc(db().settings.dealerName)} releases its lien on this vehicle. The title (with the lien release signed) is being sent to the buyer, or the release may be filed with the Texas DMV (Form VTR-266, Release of Lien).</p>
    <p>Thank you for your business.</p>
    <p class="sig">____________________<br>Authorized signature, ${esc(db().settings.dealerName)}</p></div>`);
}

export function printCoupons(d) {
  const c = getCustomer(d.customerId) || {}, v = getVehicle(d.vehicleId) || {};
  const st = db().settings;
  const s = acct(d);
  const rows = s.schedule.slice(s.paymentsMade);
  printHTML(`<div class="doc-print"><h3 class="no-print-gap">${esc(st.dealerName)} — payment coupons</h3>
    <div class="coupons">${rows.map(x => `<div class="coupon">
      <div><b>${esc(st.dealerName)}</b><br><span class="small">${esc(st.dealerAddress)} ${esc(st.dealerPhone)}</span></div>
      <div class="cp-grid"><span>Account #</span><b>${d.number}</b><span>Customer</span><b>${esc(custName(c))}</b><span>Vehicle</span><b>${esc(vehicleName(v))}</b>
      <span>Payment #</span><b>${x.n} of ${d.term}</b><span>Due date</span><b>${fmtDate(x.due)}</b><span>Amount due</span><b>${money(x.payment)}</b>
      <span>Amount paid</span><b>________</b></div>
      <p class="small">Late charge may apply if not paid within ${st.graceDays} days of the due date.</p></div>`).join('')}</div></div>`);
}

export function printBillOfSale(d) {
  const c = getCustomer(d.customerId) || {}, v = getVehicle(d.vehicleId) || {};
  const st = db().settings;
  printHTML(`<div class="doc-print">${letterhead()}<h3>Bill of sale</h3>
    <dl class="dl"><dt>Date of sale</dt><dd>${fmtDate(d.contractDate)}</dd><dt>Seller</dt><dd>${esc(st.dealerName)}, ${esc(st.dealerAddress)}</dd>
    <dt>Buyer</dt><dd>${esc(custName(c))}${c.coBuyer ? ' and ' + esc(c.coBuyer) : ''}<br>${esc([c.address, c.city, c.state, c.zip].filter(Boolean).join(', '))}</dd>
    <dt>Vehicle</dt><dd>${esc([v.year, v.make, v.model, v.trim].filter(Boolean).join(' '))}</dd><dt>VIN</dt><dd>${esc(v.vin || '')}</dd><dt>Color</dt><dd>${esc(v.color || '')}</dd>
    <dt>Odometer</dt><dd>${v.mileage ? Number(v.mileage).toLocaleString() + ' miles' : '________'}</dd>
    <dt>Cash price</dt><dd>${money(d.cashPrice)}</dd><dt>Sales tax</dt><dd>${money(d.salesTax)}</dd><dt>Doc fee</dt><dd>${money(d.docFee)}</dd>
    <dt>Cash down</dt><dd>${money(d.cashDown)}</dd><dt>Amount financed</dt><dd>${money(d.amountFinanced)} (see retail installment contract #${d.number})</dd></dl>
    <p>The seller transfers ownership of the vehicle above to the buyer, subject to the seller's lien under the retail installment contract. Vehicle condition and warranty terms are as stated on the FTC Buyers Guide displayed on the vehicle, which is part of this sale.</p>
    <p class="sig">Seller ____________________ Date ________</p><p class="sig">Buyer ____________________ Date ________</p></div>`);
}
