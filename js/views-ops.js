import { db, save, getCustomer, getVehicle, replaceAll, resetAll, allDocs, putDoc, DEFAULT_SETTINGS } from './store.js';
import { todayISO, addDays, daysBetween, fmtMoney as money, fmtDate, BUCKETS, scheduledBetween, r2, FREQUENCIES } from './finance.js';
import { esc, $, $$, field, formData, toast, downloadFile, toCSV, bucketBadge, badge } from './ui.js';
import { go, render, pageHead, empty, custName, acct, kpi, paymentModal, noteModal, promiseModal } from './app.js';
import { buildQueue, smsLink, mailLink, logSent, sendWebhook, vehicleName, fillTemplate } from './reminders.js';

// ---------------- Collections ----------------
export function viewCollections(el, _id, params) {
  const { deals, settings } = db();
  const today = todayISO();
  const view = params.view || 'pastdue';
  const bucket = params.bucket || 'all';
  const rows = deals.filter(d => d.status === 'active').map(d => {
    const s = acct(d);
    const c = getCustomer(d.customerId) || {};
    const v = getVehicle(d.vehicleId);
    const lastPay = (d.payments || []).filter(p => !p.reversed).sort((a, b) => b.date.localeCompare(a.date))[0];
    const promise = (d.promises || []).filter(p => !p.kept).sort((a, b) => b.date.localeCompare(a.date))[0];
    const lastContact = (d.notes || []).filter(n => ['call', 'text', 'visit', 'email'].includes(n.type)).sort((a, b) => b.date.localeCompare(a.date))[0];
    return { d, s, c, v, lastPay, promise, lastContact };
  });
  let list;
  if (view === 'promises') list = rows.filter(r => r.promise && r.promise.date <= addDays(today, 1));
  else if (view === 'broken') list = rows.filter(r => r.promise && r.promise.date < today);
  else if (view === 'followup') list = rows.filter(r => r.d.followUp && r.d.followUp <= today);
  else if (view === 'pickup') list = rows.filter(r => (r.d.deferred || []).some(x => !x.paidDate && x.date <= today));
  else list = rows.filter(r => r.s.daysLate > 0 && (bucket === 'all' || r.s.bucket === bucket));
  list.sort((a, b) => b.s.daysLate - a.s.daysLate);
  const totalPD = rows.reduce((a, r) => a + r.s.pastDue, 0);
  const counts = {
    pastdue: rows.filter(r => r.s.daysLate > 0).length,
    promises: rows.filter(r => r.promise && r.promise.date <= addDays(today, 1)).length,
    broken: rows.filter(r => r.promise && r.promise.date < today).length,
    followup: rows.filter(r => r.d.followUp && r.d.followUp <= today).length,
    pickup: rows.filter(r => (r.d.deferred || []).some(x => !x.paidDate && x.date <= today)).length,
  };

  el.innerHTML = `${pageHead('Collections', `${counts.pastdue} accounts past due · ${money(totalPD)}`)}
    <div class="toolbar">
      <div class="seg">${[['pastdue', 'Past due'], ['promises', 'Promises due'], ['broken', 'Broken promises'], ['followup', 'Follow-ups'], ['pickup', 'Pickup payments']].map(([k, l]) => `<button data-v="${k}" class="${k === view ? 'on' : ''}">${l} <span class="muted">${counts[k]}</span></button>`).join('')}</div>
      ${view === 'pastdue' ? `<select id="bucket">${['all', ...BUCKETS.slice(1)].map(b => `<option value="${b}" ${b === bucket ? 'selected' : ''}>${b === 'all' ? 'All buckets' : b + ' days'}</option>`).join('')}</select>` : ''}
    </div>
    ${list.length ? `<div class="coll-list">${list.map(({ d, s, c, v, lastPay, promise, lastContact }) => `
      <div class="coll card">
        <div class="coll-main">
          <div class="coll-who"><a href="#/account/${d.id}"><strong>${esc(custName(c))}</strong></a> ${bucketBadge(s.bucket)} ${d.gps?.device ? badge('GPS', 'muted') : ''} ${d.gps?.starterInterrupt ? badge('Starter int.', 'muted') : ''}
            <div class="muted small">#${d.number} · ${esc(vehicleName(v))} · ${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : 'no phone'}</div></div>
          <div class="coll-nums">
            <div><span>Days late</span><b class="${s.daysLate > 30 ? 'neg' : ''}">${s.daysLate}</b></div>
            <div><span>Past due</span><b>${money(s.pastDue)}</b></div>
            <div><span>Fees</span><b>${money(s.feesOwed)}</b></div>
            <div><span>Payoff</span><b>${money(s.payoff)}</b></div>
          </div>
        </div>
        <div class="coll-meta muted small">
          Last paid: ${lastPay ? `${fmtDate(lastPay.date)} (${money(lastPay.amount)})` : 'never'} ·
          Last contact: ${lastContact ? `${new Date(lastContact.date).toLocaleDateString()} — ${esc(lastContact.text.slice(0, 70))}` : 'none'}
          ${promise ? ` · Promise ${money(promise.amount)} ${fmtDate(promise.date)}${promise.date < today ? ' <span class="neg">broken</span>' : ''}` : ''}
          ${(d.deferred || []).filter(x => !x.paidDate && x.date <= today).map(x => ` · Pickup ${money(x.amount)} due ${fmtDate(x.date)}`).join('')}
        </div>
        <div class="coll-actions">
          <button class="btn sm primary" data-pay="${d.id}">Take payment</button>
          <button class="btn sm" data-note="${d.id}">Log call</button>
          <button class="btn sm" data-prom="${d.id}">Promise</button>
          ${c.phone ? `<a class="btn sm" href="${smsLink(c.phone, fillTemplate(settings.templates.late, { first: c.firstName, dealer: settings.dealerName, phone: settings.dealerPhone, days: s.daysLate, pastdue: money(s.pastDue + s.feesOwed) }))}">Text</a>` : ''}
        </div>
      </div>`).join('')}</div>` : empty(view === 'pastdue' ? 'No past-due accounts. Nice.' : 'Nothing here right now.')}`;

  $$('.seg button', el).forEach(b => b.onclick = () => go('collections?view=' + b.dataset.v));
  $('#bucket', el)?.addEventListener('change', e => go(`collections?view=pastdue&bucket=${e.target.value}`));
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const d = db().deals.find(x => x.id === (b.dataset.pay || b.dataset.note || b.dataset.prom));
    if (!d) return;
    if (b.dataset.pay) paymentModal(d);
    if (b.dataset.note) noteModal(d);
    if (b.dataset.prom) promiseModal(d, acct(d));
  });
}

// ---------------- Reminders ----------------
export function viewReminders(el) {
  const { settings, reminderLog } = db();
  const q = buildQueue();
  const labels = { upcoming: 'Upcoming payment', due: 'Due today', late: 'Past due', insurance: 'Insurance' };
  const recent = [...reminderLog].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30);
  el.innerHTML = `${pageHead('Payment reminders', `${q.length} ready to send today`,
    `${settings.webhookUrl ? `<button class="btn primary" id="sendall" ${q.length ? '' : 'disabled'}>Send all automatically</button>` : `<a class="btn" href="#/settings#automation">Set up automatic sending</a>`}`)}
    <div class="callout small">Reminders go out ${settings.remindDaysBefore} day(s) before each due date${settings.remindOnDue ? ', on the due date' : ''}, and when an account is ${(settings.lateReminderDays || []).join(', ')} days late. ${settings.autoSendWebhook && settings.webhookUrl ? '<strong>Automatic sending is on</strong> — the queue is sent whenever the app is open.' : 'Tap Text or Email to send from your phone or computer, or turn on automatic sending in Settings.'}</div>
    ${q.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Customer</th><th>Type</th><th>Message</th><th></th></tr></thead><tbody>
      ${q.map((it, i) => `<tr><td><a href="#/account/${it.dealId}"><strong>${esc(custName(it.customer))}</strong></a><div class="muted small">${esc(it.phone || '')}</div></td>
        <td>${badge(labels[it.type], it.type === 'late' ? 'bad' : it.type === 'insurance' ? 'warn' : 'ok')}</td>
        <td class="msg">${esc(it.message)}</td>
        <td class="row-actions nowrap">${it.phone ? `<a class="btn sm" data-i="${i}" data-ch="text" href="${smsLink(it.phone, it.message)}">Text</a>` : ''}
          ${it.email ? `<a class="btn sm" data-i="${i}" data-ch="email" href="${mailLink(it.email, settings.dealerName + ' payment reminder', it.message)}">Email</a>` : ''}
          <button class="link" data-i="${i}" data-ch="manual">Mark sent</button></td></tr>`).join('')}
    </tbody></table></div>` : empty('All caught up — no reminders due today.')}
    <h3 class="mt">Recently sent</h3>
    ${recent.length ? `<table class="tbl"><tbody>${recent.map(r => { const d = db().deals.find(x => x.id === r.dealId); return `<tr><td>${new Date(r.date).toLocaleString()}</td><td>${esc(custName(getCustomer(d?.customerId)))}</td><td>${esc(labels[r.type] || r.type)}</td><td>${esc(r.channel)}</td></tr>`; }).join('')}</tbody></table>` : '<p class="muted">Nothing sent yet.</p>'}`;
  el.addEventListener('click', e => {
    const t = e.target.closest('[data-ch]'); if (!t) return;
    const it = q[+t.dataset.i];
    logSent(it, t.dataset.ch);
    if (t.dataset.ch === 'manual') render(); else setTimeout(render, 400);
  });
  $('#sendall', el)?.addEventListener('click', async (e) => {
    e.target.disabled = true; e.target.textContent = 'Sending…';
    try { const n = await sendWebhook(q); toast(`${n} reminders sent`); } catch (err) { toast(err.message); }
    render();
  });
}

// ---------------- Insurance ----------------
export function viewInsurance(el) {
  const { deals, settings } = db();
  const today = todayISO();
  const rows = deals.filter(d => d.status === 'active').map(d => {
    const i = d.insurance || {};
    const days = i.expires ? daysBetween(today, i.expires) : null;
    const state = !i.expires ? 'missing' : days < 0 ? 'lapsed' : days <= settings.insuranceWarnDays ? 'expiring' : 'ok';
    return { d, i, days, state, c: getCustomer(d.customerId) || {}, v: getVehicle(d.vehicleId) };
  }).sort((a, b) => ({ lapsed: 0, missing: 1, expiring: 2, ok: 3 }[a.state] - { lapsed: 0, missing: 1, expiring: 2, ok: 3 }[b.state]) || (a.days ?? 0) - (b.days ?? 0));
  const n = (s) => rows.filter(r => r.state === s).length;
  el.innerHTML = `${pageHead('Insurance tracking', 'Full coverage with you as lienholder protects the collateral')}
    <div class="kpis">${kpi('Lapsed', n('lapsed'), '', n('lapsed') ? 'bad' : '')}${kpi('No policy on file', n('missing'), '', n('missing') ? 'bad' : '')}${kpi(`Expiring in ${settings.insuranceWarnDays} days`, n('expiring'), '', n('expiring') ? 'warn' : '')}${kpi('Covered', n('ok'), '', 'good')}</div>
    ${rows.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Customer</th><th>Vehicle</th><th>Carrier</th><th>Policy</th><th>Expires</th><th>Lienholder</th><th>Status</th><th></th></tr></thead><tbody>
      ${rows.map(r => `<tr data-href="#/account/${r.d.id}"><td>${esc(custName(r.c))}</td><td>${esc(vehicleName(r.v))}</td><td>${esc(r.i.carrier || '—')}</td><td>${esc(r.i.policy || '')}</td><td>${r.i.expires ? fmtDate(r.i.expires) : '—'}</td><td>${r.i.lienholderListed ? '✓' : '<span class="neg">No</span>'}</td>
        <td>${{ lapsed: badge('Lapsed', 'bad'), missing: badge('Missing', 'bad'), expiring: badge(`${r.days} days`, 'warn'), ok: badge('OK', 'ok') }[r.state]}</td>
        <td>${r.state !== 'ok' && r.c.phone ? `<a class="btn sm" href="${smsLink(r.c.phone, fillTemplate(settings.templates.insurance, { first: r.c.firstName, vehicle: vehicleName(r.v), date: r.i.expires ? fmtDate(r.i.expires) : 'soon', dealer: settings.dealerName, phone: settings.dealerPhone }))}">Text</a>` : ''}</td></tr>`).join('')}
    </tbody></table></div>` : empty('No active accounts.')}`;
}

// ---------------- Reports ----------------
export function viewReports(el, _id, params) {
  const r = params.r || 'portfolio';
  const tabs = [['portfolio', 'Portfolio'], ['aging', 'Aging'], ['payments', 'Payments received'], ['forecast', 'Cash forecast'], ['inventory', 'Inventory'], ['deals', 'Deal log']];
  el.innerHTML = `${pageHead('Reports')}<div class="tabs">${tabs.map(([k, l]) => `<a href="#/reports?r=${k}" class="${k === r ? 'on' : ''}">${l}</a>`).join('')}</div><div id="rep"></div>`;
  const rep = $('#rep', el);
  ({ portfolio: repPortfolio, aging: repAging, payments: repPayments, forecast: repForecast, inventory: repInventory, deals: repDeals })[r]?.(rep, params);
}
function exportBtn(name) { return `<button class="btn sm" id="csv">Export CSV</button>`; }
function bindCSV(el, name, rows) { $('#csv', el)?.addEventListener('click', () => downloadFile(`${name}-${todayISO()}.csv`, toCSV(rows), 'text/csv')); }

function repPortfolio(el) {
  const { deals } = db();
  const all = deals.map(d => ({ d, s: acct(d) }));
  const active = all.filter(x => x.d.status === 'active');
  const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);
  const fin = sum(all, x => x.d.amountFinanced);
  const intCollected = sum(all, x => x.s.totalInterestPaid);
  const feeCollected = sum(all, x => x.s.totalFeesPaid);
  const principal = sum(active, x => x.s.principal);
  const lost = all.filter(x => ['repo', 'chargeoff'].includes(x.d.status));
  const avgApr = active.length ? sum(active, x => x.d.apr) / active.length : 0;
  const pastDue = sum(active, x => x.s.pastDue);
  el.innerHTML = `<div class="kpis">
    ${kpi('Active accounts', active.length, `${all.length} all time`)}${kpi('Outstanding principal', money(principal))}
    ${kpi('Total financed (all time)', money(fin))}${kpi('Interest collected', money(intCollected), `Fees collected ${money(feeCollected)}`, 'good')}
    ${kpi('Average APR (active)', avgApr.toFixed(2) + '%')}${kpi('Past due', money(pastDue), principal ? (pastDue / principal * 100).toFixed(1) + '% of portfolio' : '', pastDue ? 'bad' : '')}
    ${kpi('Repos / charge-offs', lost.length, money(sum(lost, x => x.s.principal)) + ' balance at loss', lost.length ? 'bad' : '')}${kpi('Paid off', all.filter(x => x.d.status === 'paid').length)}
  </div>
  <section class="card"><h3>By payment frequency</h3><table class="tbl"><thead><tr><th>Frequency</th><th class="num">Accounts</th><th class="num">Principal</th><th class="num">Past due</th></tr></thead><tbody>
  ${Object.entries(FREQUENCIES).map(([k, f]) => { const g = active.filter(x => x.d.frequency === k); return `<tr><td>${f.label}</td><td class="num">${g.length}</td><td class="num">${money(sum(g, x => x.s.principal))}</td><td class="num">${money(sum(g, x => x.s.pastDue))}</td></tr>`; }).join('')}
  </tbody></table></section>`;
}

function repAging(el) {
  const rows = db().deals.filter(d => d.status === 'active').map(d => ({ d, s: acct(d), c: getCustomer(d.customerId) })).sort((a, b) => b.s.daysLate - a.s.daysLate);
  const data = rows.map(({ d, s, c }) => ({ account: d.number, customer: custName(c), phone: c?.phone || '', days_late: s.daysLate, bucket: s.bucket, past_due: s.pastDue, fees: s.feesOwed, principal: s.principal, payoff: s.payoff, next_due: s.nextDue || '' }));
  el.innerHTML = `<div class="row-gap">${exportBtn()}</div>
    <table class="tbl"><thead><tr><th>Bucket</th><th class="num">Accounts</th><th class="num">Past due</th><th class="num">Principal</th></tr></thead><tbody>
    ${BUCKETS.map(b => { const g = rows.filter(x => x.s.bucket === b); return `<tr><td>${bucketBadge(b)}</td><td class="num">${g.length}</td><td class="num">${money(g.reduce((a, x) => a + x.s.pastDue, 0))}</td><td class="num">${money(g.reduce((a, x) => a + x.s.principal, 0))}</td></tr>`; }).join('')}
    </tbody></table>
    <h3 class="mt">Detail</h3><div class="table-wrap"><table class="tbl"><thead><tr><th>Acct</th><th>Customer</th><th class="num">Days</th><th class="num">Past due</th><th class="num">Fees</th><th class="num">Payoff</th></tr></thead><tbody>
    ${rows.map(({ d, s, c }) => `<tr data-href="#/account/${d.id}"><td>${d.number}</td><td>${esc(custName(c))}</td><td class="num">${s.daysLate}</td><td class="num">${money(s.pastDue)}</td><td class="num">${money(s.feesOwed)}</td><td class="num">${money(s.payoff)}</td></tr>`).join('')}
    </tbody></table></div>`;
  bindCSV(el, 'aging', data);
}

function repPayments(el, params) {
  const from = params.from || todayISO().slice(0, 8) + '01';
  const to = params.to || todayISO();
  const pays = db().deals.flatMap(d => {
    const s = acct(d);
    return (d.payments || []).filter(p => !p.reversed && p.date >= from && p.date <= to).map(p => ({ p, d, a: s.allocations[p.id] || {}, c: getCustomer(d.customerId) }));
  }).sort((a, b) => a.p.date.localeCompare(b.p.date) || a.p.receipt - b.p.receipt);
  const byMethod = {};
  pays.forEach(x => byMethod[x.p.method] = (byMethod[x.p.method] || 0) + x.p.amount);
  const t = (k) => pays.reduce((a, x) => a + (x.a[k] || 0), 0);
  const total = pays.reduce((a, x) => a + x.p.amount, 0);
  const data = pays.map(({ p, d, a, c }) => ({ date: p.date, receipt: p.receipt, account: d.number, customer: custName(c), method: p.method, reference: p.ref || '', amount: p.amount, fees: a.fees, interest: a.interest, principal: a.principal }));
  el.innerHTML = `<form class="toolbar" id="rng">${field('From', 'from', from, { type: 'date' })}${field('To', 'to', to, { type: 'date' })}<button class="btn">Run</button>${exportBtn()}</form>
    <div class="kpis">${kpi('Total collected', money(total), `${pays.length} payments`, 'good')}${kpi('Principal', money(t('principal')))}${kpi('Interest', money(t('interest')))}${kpi('Fees', money(t('fees')))}</div>
    <section class="card"><h3>By method (for your deposit)</h3><table class="tbl"><tbody>${Object.entries(byMethod).map(([m, a]) => `<tr><td>${esc(m)}</td><td class="num">${money(a)}</td></tr>`).join('') || '<tr><td class="muted">No payments</td></tr>'}</tbody></table></section>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Receipt</th><th>Customer</th><th>Method</th><th class="num">Amount</th><th class="num">Interest</th><th class="num">Principal</th></tr></thead><tbody>
    ${pays.map(({ p, d, a, c }) => `<tr data-href="#/account/${d.id}"><td>${fmtDate(p.date)}</td><td>#${p.receipt}</td><td>${esc(custName(c))}</td><td>${esc(p.method)}</td><td class="num">${money(p.amount)}</td><td class="num">${money(a.interest)}</td><td class="num">${money(a.principal)}</td></tr>`).join('')}
    </tbody></table></div>`;
  $('#rng', el).onsubmit = (e) => { e.preventDefault(); const f = formData(e.target); go(`reports?r=payments&from=${f.from}&to=${f.to}`); };
  bindCSV(el, 'payments', data);
}

function repForecast(el) {
  const active = db().deals.filter(d => d.status === 'active');
  const today = todayISO();
  const weeks = Array.from({ length: 8 }, (_, i) => {
    const from = addDays(today, i * 7), to = addDays(today, i * 7 + 6);
    return { from, to, amt: active.reduce((a, d) => a + scheduledBetween(d, from, to), 0) };
  });
  const pd = active.reduce((a, d) => a + acct(d).pastDue, 0);
  const max = Math.max(1, ...weeks.map(w => w.amt));
  el.innerHTML = `<div class="kpis">${kpi('Scheduled next 30 days', money(active.reduce((a, d) => a + scheduledBetween(d, today, addDays(today, 29)), 0)))}${kpi('Plus past due owed', money(pd), '', pd ? 'bad' : '')}</div>
    <section class="card"><h3>Scheduled installments by week</h3><div class="aging">${weeks.map(w => `<div class="aging-row"><span class="aging-label">${fmtDate(w.from).replace(/, \d{4}/, '')}</span><span class="aging-bar"><span class="bar b-current" style="width:${(w.amt / max * 100).toFixed(1)}%"></span></span><span></span><span class="aging-amt">${money(w.amt)}</span></div>`).join('')}</div></section>`;
}

function repInventory(el) {
  const vs = db().vehicles.filter(v => v.status !== 'sold');
  const today = todayISO();
  const data = vs.map(v => ({ stock: v.stock, vin: v.vin, year: v.year, make: v.make, model: v.model, status: v.status, cost: v.cost, recon: v.reconCost, price: v.price, days_in_stock: v.purchasedDate ? daysBetween(v.purchasedDate, today) : '' }));
  const cost = vs.reduce((a, v) => a + (+v.cost || 0) + (+v.reconCost || 0), 0);
  el.innerHTML = `<div class="row-gap">${exportBtn()}</div><div class="kpis">${kpi('Units in stock', vs.length)}${kpi('Invested', money(cost))}${kpi('Asking total', money(vs.reduce((a, v) => a + (+v.price || 0), 0)))}${kpi('Repos to recondition', vs.filter(v => v.status === 'repo').length)}</div>`;
  bindCSV(el, 'inventory', data);
}

function repDeals(el) {
  const ds = [...db().deals].sort((a, b) => b.contractDate.localeCompare(a.contractDate));
  const data = ds.map(d => { const v = getVehicle(d.vehicleId) || {}; return { account: d.number, date: d.contractDate, customer: custName(getCustomer(d.customerId)), vehicle: vehicleName(v), vin: v.vin, price: d.cashPrice, down: d.cashDown, financed: d.amountFinanced, apr: d.apr, term: d.term, frequency: d.frequency, payment: d.payment, cost: (+v.cost || 0) + (+v.reconCost || 0), status: d.status }; });
  el.innerHTML = `<div class="row-gap">${exportBtn()}</div><div class="table-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Acct</th><th>Customer</th><th>Vehicle</th><th class="num">Price</th><th class="num">Down</th><th class="num">Financed</th><th class="num">Gross</th><th>Status</th></tr></thead><tbody>
    ${data.map((x, i) => `<tr data-href="#/account/${ds[i].id}"><td>${fmtDate(x.date)}</td><td>${x.account}</td><td>${esc(x.customer)}</td><td>${esc(x.vehicle)}</td><td class="num">${money(x.price)}</td><td class="num">${money(x.down)}</td><td class="num">${money(x.financed)}</td><td class="num">${x.cost ? money(x.price - x.cost) : '—'}</td><td>${x.status}</td></tr>`).join('')}
    </tbody></table></div>`;
  bindCSV(el, 'deals', data);
}

// ---------------- Settings ----------------
export function viewSettings(el) {
  const s = db().settings;
  el.innerHTML = `${pageHead('Settings')}
  <form id="sf">
    <section class="card"><h3>Dealership</h3><div class="form-grid">
      ${field('Dealership name', 'dealerName', s.dealerName)}${field('Phone', 'dealerPhone', s.dealerPhone)}
      ${field('Address', 'dealerAddress', s.dealerAddress)}${field('Email', 'dealerEmail', s.dealerEmail)}</div></section>
    <section class="card"><h3>Deal defaults</h3><div class="form-grid three">
      ${field('Sales tax %', 'taxRate', s.taxRate, { type: 'number' })}${field('Doc fee', 'docFee', s.docFee, { type: 'number' })}${field('Title, license & registration', 'titleFees', s.titleFees, { type: 'number' })}
      ${field('Default APR %', 'defaultApr', s.defaultApr, { type: 'number' })}${field('Default number of payments', 'defaultTerm', s.defaultTerm, { type: 'number' })}${field('Default frequency', 'defaultFrequency', s.defaultFrequency, { options: Object.entries(FREQUENCIES).map(([k, v]) => [k, v.label]) })}
      ${field('Max payment-to-income %', 'maxPti', s.maxPti, { type: 'number' })}${field('Default interest method', 'defaultInterestMethod', s.defaultInterestMethod || 'simple', { options: [['simple', 'Simple interest (daily)'], ['fixed', 'Fixed payment (precomputed)']] })}
      ${field('Auto-fill VIN and address automatically', 'autoFill', s.autoFill !== false, { type: 'checkbox' })}</div>
      <p class="muted small"><b>Simple interest:</b> interest is charged daily on the balance, so paying early saves interest and paying late costs more. <b>Fixed payment:</b> each payment's interest is set by the schedule, so the payment and the split never change no matter what day it's paid (late fees still apply); an early payoff only owes interest already earned.</p>
      <p class="muted small">Confirm your rates, fees and late charges against Texas Finance Code ch. 348 (or your state's rules) and your contract forms.</p></section>
    <section class="card"><h3>Late fees</h3><div class="form-grid three">
      ${field('Grace period (days)', 'graceDays', s.graceDays, { type: 'number' })}${field('Late fee % of installment', 'lateFeePct', s.lateFeePct, { type: 'number' })}${field('Minimum late fee $', 'lateFeeMin', s.lateFeeMin, { type: 'number' })}
      ${field('Maximum late fee $', 'lateFeeMax', s.lateFeeMax, { type: 'number' })}${field('NSF / returned payment fee $', 'nsfFee', s.nsfFee, { type: 'number' })}</div></section>
    <section class="card" id="automation"><h3>Reminders</h3><div class="form-grid three">
      ${field('Remind days before due', 'remindDaysBefore', s.remindDaysBefore, { type: 'number' })}${field('Late reminder days (comma list)', 'lateReminderDays', (s.lateReminderDays || []).join(', '))}${field('Insurance warning (days)', 'insuranceWarnDays', s.insuranceWarnDays, { type: 'number' })}
      ${field('Remind on the due date', 'remindOnDue', s.remindOnDue, { type: 'checkbox' })}</div>
      <h4>Message templates</h4><p class="muted small">Placeholders: {first} {last} {amount} {due} {days} {pastdue} {payoff} {vehicle} {dealer} {phone} {date}</p>
      <div class="form-grid">${field('Upcoming payment', 'tpl_upcoming', s.templates.upcoming, { type: 'textarea' })}${field('Due today', 'tpl_due', s.templates.due, { type: 'textarea' })}${field('Past due', 'tpl_late', s.templates.late, { type: 'textarea' })}${field('Insurance', 'tpl_insurance', s.templates.insurance, { type: 'textarea' })}</div>
      <h4>Automatic sending</h4>
      <p class="muted small">Paste a webhook from Zapier, Make or n8n that sends a text (Twilio) and/or an email (Gmail). Each reminder is posted as JSON: <code>type, message, phone, email, customer, subject</code>. With auto-send on, today's queue goes out whenever the app is open.</p>
      <div class="form-grid">${field('Webhook URL', 'webhookUrl', s.webhookUrl, { type: 'url', placeholder: 'https://hooks.zapier.com/…', cls: 'span2' })}${field('Send reminders automatically', 'autoSendWebhook', s.autoSendWebhook, { type: 'checkbox' })}<div><button type="button" class="btn sm" id="test">Send a test</button></div></div>
    </section>
    <div class="row-gap"><button class="btn primary">Save settings</button></div>
  </form>
  <section class="card mt"><h3>Data</h3>
    <p class="muted">Everything is stored in this browser on this computer. Export a backup regularly, and import it on another device to move your data.</p>
    <div class="row-gap"><button class="btn" id="exp">Export backup</button><label class="btn">Import backup<input type="file" id="imp" accept="application/json" hidden></label><button class="btn" id="demo">Load sample data</button><button class="btn danger" id="reset">Erase all data</button></div>
  </section>`;
  $('#sf', el).onsubmit = (e) => {
    e.preventDefault();
    const f = formData(e.target);
    const st = db().settings;
    Object.keys(DEFAULT_SETTINGS).forEach(k => { if (k in f) st[k] = f[k]; });
    st.lateReminderDays = String(f.lateReminderDays).split(/[,\s]+/).map(Number).filter(n => n > 0);
    st.templates = { upcoming: f.tpl_upcoming, due: f.tpl_due, late: f.tpl_late, insurance: f.tpl_insurance };
    save(); toast('Settings saved'); render();
  };
  $('#test', el).onclick = async () => {
    const url = $('[name=webhookUrl]', el).value.trim();
    if (!url) return toast('Paste a webhook URL first');
    try { await fetch(url, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ type: 'test', message: `Test reminder from ${s.dealerName}`, phone: s.dealerPhone, email: s.dealerEmail, customer: 'Test', subject: 'Test reminder' }) }); toast('Test sent — check your automation'); }
    catch { toast('Could not reach that URL'); }
  };
  $('#exp', el).onclick = async () => {
    const docs = await allDocs();
    const enc = await Promise.all(docs.map(d => new Promise(res => { const r = new FileReader(); r.onload = () => res({ ...d, blob: undefined, dataUrl: r.result }); r.readAsDataURL(d.blob); })));
    downloadFile(`in-house-finance-backup-${todayISO()}.json`, JSON.stringify({ app: 'in-house-finance', version: 1, exportedAt: new Date().toISOString(), data: db(), docs: enc }), 'application/json');
  };
  $('#imp', el).onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const json = JSON.parse(await file.text());
      if (!json.data) throw new Error('Not a backup file');
      if (!confirm('Replace all current data with this backup?')) return;
      replaceAll(json.data);
      for (const d of json.docs || []) { const blob = await (await fetch(d.dataUrl)).blob(); await putDoc({ ...d, dataUrl: undefined, blob }); }
      toast('Backup restored'); go('dashboard');
    } catch (err) { toast('Could not import: ' + err.message); }
  };
  $('#demo', el).onclick = async () => { const m = await import('./demo.js'); m.loadDemo(); toast('Sample data added'); go('dashboard'); };
  $('#reset', el).onclick = () => { if (confirm('Erase ALL customers, accounts and payments in this browser? Export a backup first.') && prompt('Type ERASE to confirm') === 'ERASE') { resetAll(); toast('All data erased'); go('dashboard'); } };
}
