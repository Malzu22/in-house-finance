import { db, save, getCustomer, getVehicle, replaceAll, resetAll, allDocs, putDoc, DEFAULT_SETTINGS, audit, hashPin } from './store.js';
import { todayISO, addDays, daysBetween, fmtMoney as money, fmtDate, BUCKETS, scheduledBetween, r2, FREQUENCIES } from './finance.js';
import { esc, $, $$, field, formData, toast, downloadFile, toCSV, bucketBadge, badge, printHTML, ask } from './ui.js';
import { go, render, pageHead, empty, custName, acct, kpi, paymentModal, noteModal, promiseModal, letterhead } from './app.js';
import { cloudEnabled, cloudEmail, cloudStatus, signOut } from './cloud.js';
import { inArtifact, cap } from './platform.js';
import { dbStatus } from './dbsync.js';
const syncOn = () => cloudEnabled() || inArtifact;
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
          <button class="btn sm" data-copy="${i}">Copy</button><button class="link" data-i="${i}" data-ch="manual">Mark sent</button></td></tr>`).join('')}
    </tbody></table></div>` : empty('All caught up — no reminders due today.')}
    <h3 class="mt">Recently sent</h3>
    ${recent.length ? `<table class="tbl"><tbody>${recent.map(r => { const d = db().deals.find(x => x.id === r.dealId); return `<tr><td>${new Date(r.date).toLocaleString()}</td><td>${esc(custName(getCustomer(d?.customerId)))}</td><td>${esc(labels[r.type] || r.type)}</td><td>${esc(r.channel)}</td></tr>`; }).join('')}</tbody></table>` : '<p class="muted">Nothing sent yet.</p>'}`;
  el.addEventListener('click', async e => {
    const cp = e.target.closest('[data-copy]');
    if (cp) { try { await navigator.clipboard.writeText(q[+cp.dataset.copy].message); toast('Message copied — paste it into your texting app'); } catch { toast('Copy did not work here'); } return; }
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
  const tabs = [['portfolio', 'Portfolio'], ['aging', 'Aging'], ['payments', 'Payments & daily close'], ['forecast', 'Cash forecast'], ['inventory', 'Inventory'], ['deals', 'Deal log'], ['losses', 'Repos & charge-offs'], ['credit', 'Credit reporting'], ['audit', 'Audit log']];
  el.innerHTML = `${pageHead('Reports')}<div class="tabs">${tabs.map(([k, l]) => `<a href="#/reports?r=${k}" class="${k === r ? 'on' : ''}">${l}</a>`).join('')}</div><div id="rep"></div>`;
  const rep = $('#rep', el);
  ({ portfolio: repPortfolio, aging: repAging, payments: repPayments, forecast: repForecast, inventory: repInventory, deals: repDeals, losses: repLosses, credit: repCredit, audit: repAudit })[r]?.(rep, params);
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
  el.innerHTML = `<form class="toolbar" id="rng">${field('From', 'from', from, { type: 'date' })}${field('To', 'to', to, { type: 'date' })}<button class="btn">Run</button>${exportBtn()}<button type="button" class="btn" id="close">Print daily close</button><button type="button" class="btn sm" id="today">Today</button></form>
    <div class="kpis">${kpi('Total collected', money(total), `${pays.length} payments`, 'good')}${kpi('Principal', money(t('principal')))}${kpi('Interest', money(t('interest')))}${kpi('Fees', money(t('fees')))}</div>
    <section class="card"><h3>By method (for your deposit)</h3><table class="tbl"><tbody>${Object.entries(byMethod).map(([m, a]) => `<tr><td>${esc(m)}</td><td class="num">${money(a)}</td></tr>`).join('') || '<tr><td class="muted">No payments</td></tr>'}</tbody></table></section>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Receipt</th><th>Customer</th><th>Method</th><th class="num">Amount</th><th class="num">Interest</th><th class="num">Principal</th></tr></thead><tbody>
    ${pays.map(({ p, d, a, c }) => `<tr data-href="#/account/${d.id}"><td>${fmtDate(p.date)}</td><td>#${p.receipt}</td><td>${esc(custName(c))}</td><td>${esc(p.method)}</td><td class="num">${money(p.amount)}</td><td class="num">${money(a.interest)}</td><td class="num">${money(a.principal)}</td></tr>`).join('')}
    </tbody></table></div>`;
  $('#rng', el).onsubmit = (e) => { e.preventDefault(); const f = formData(e.target); go(`reports?r=payments&from=${f.from}&to=${f.to}`); };
  $('#today', el).onclick = () => go(`reports?r=payments&from=${todayISO()}&to=${todayISO()}`);
  // Pickup payments are collected outside the loan, so they're listed for the deposit too
  const pickups = db().deals.flatMap(d => (d.deferred || []).filter(x => x.paidDate && x.paidDate >= from && x.paidDate <= to).map(x => ({ x, d })));
  $('#close', el).onclick = () => {
    const pk = pickups.reduce((a, y) => a + (y.x.paidAmount || y.x.amount), 0);
    const methods = { ...byMethod };
    pickups.forEach(({ x }) => { const m = (x.method || 'Cash') + ' (pickup)'; methods[m] = (methods[m] || 0) + (x.paidAmount || x.amount); });
    printHTML(`<div class="doc-print">${letterhead()}<h3>Daily close — ${from === to ? fmtDate(from) : fmtDate(from) + ' to ' + fmtDate(to)}</h3>
      <table class="tbl"><thead><tr><th>Method</th><th class="num">Amount</th></tr></thead><tbody>${Object.entries(methods).map(([m, a]) => `<tr><td>${esc(m)}</td><td class="num">${money(a)}</td></tr>`).join('')}
      <tr><td><b>Total to deposit</b></td><td class="num"><b>${money(total + pk)}</b></td></tr></tbody></table>
      <p>Loan payments: ${pays.length} (${money(total)}) · principal ${money(t('principal'))} · interest ${money(t('interest'))} · fees ${money(t('fees'))}${pickups.length ? ` · pickup payments ${pickups.length} (${money(pk)})` : ''}</p>
      <table class="tbl"><thead><tr><th>Receipt</th><th>Customer</th><th>Method</th><th class="num">Amount</th><th>By</th></tr></thead><tbody>
      ${pays.map(({ p, c }) => `<tr><td>#${p.receipt}</td><td>${esc(custName(c))}</td><td>${esc(p.method)}</td><td class="num">${money(p.amount)}</td><td>${esc(p.by || '')}</td></tr>`).join('')}
      ${pickups.map(({ x, d }) => `<tr><td>#${x.receipt || ''}</td><td>${esc(custName(getCustomer(d.customerId)))} (pickup)</td><td>${esc(x.method || '')}</td><td class="num">${money(x.paidAmount || x.amount)}</td><td></td></tr>`).join('')}</tbody></table>
      <p class="sig">Counted by ____________ Verified by ____________</p></div>`);
  };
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
  el.innerHTML = `${pageHead('Settings', '<span id="savedind" class="small muted">Changes save automatically</span>')}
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
      ${field('Maximum late fee $ (0 = no cap)', 'lateFeeMax', s.lateFeeMax, { type: 'number' })}${field('NSF / returned payment fee $', 'nsfFee', s.nsfFee, { type: 'number' })}${field('Deferment charge $', 'deferFee', s.deferFee, { type: 'number' })}</div>
      <p class="muted small">Texas (Fin. Code §348.107): a late charge is allowed only when an installment is unpaid after the 15th day past due, at most 5% of the installment, once per installment. Payments always go to the installments due first, so an unpaid late fee never makes the next payment late (FTC Credit Practices Rule, 16 CFR 444.4). Texas caps the NSF fee at $30 (Bus. & Com. Code §3.506).</p>
      ${s.graceDays < 15 || s.lateFeePct > 5 ? '<div class="alert bad">These late-fee settings are stricter on the customer than Texas allows.</div>' : ''}</section>
    <section class="card" id="automation"><h3>Reminders</h3><div class="form-grid three">
      ${field('Remind days before due', 'remindDaysBefore', s.remindDaysBefore, { type: 'number' })}${field('Late reminder days (comma list)', 'lateReminderDays', (s.lateReminderDays || []).join(', '))}${field('Insurance warning (days)', 'insuranceWarnDays', s.insuranceWarnDays, { type: 'number' })}
      ${field('Remind on the due date', 'remindOnDue', s.remindOnDue, { type: 'checkbox' })}</div>
      <h4>Message templates</h4><p class="muted small">Placeholders: {first} {last} {amount} {due} {days} {pastdue} {payoff} {vehicle} {dealer} {phone} {date}</p>
      <div class="form-grid">${field('Upcoming payment', 'tpl_upcoming', s.templates.upcoming, { type: 'textarea' })}${field('Due today', 'tpl_due', s.templates.due, { type: 'textarea' })}${field('Past due', 'tpl_late', s.templates.late, { type: 'textarea' })}${field('Insurance', 'tpl_insurance', s.templates.insurance, { type: 'textarea' })}</div>
      <h4>Spanish messages <span class="muted small">(for customers set to Español)</span></h4>
      <div class="form-grid">${field('Próximo pago', 'es_upcoming', s.templatesEs.upcoming, { type: 'textarea' })}${field('Vence hoy', 'es_due', s.templatesEs.due, { type: 'textarea' })}${field('Atrasado', 'es_late', s.templatesEs.late, { type: 'textarea' })}${field('Seguro', 'es_insurance', s.templatesEs.insurance, { type: 'textarea' })}</div>
      ${inArtifact ? '<p class="muted small">Automatic texts and emails through a webhook work on the website version of this app; inside Claude, send each reminder with one tap from the Reminders page.</p><div hidden>' : ''}
      <h4>Automatic sending</h4>
      <p class="muted small">Paste a webhook from Zapier, Make or n8n that sends a text (Twilio) and/or an email (Gmail). Each reminder is posted as JSON: <code>type, message, phone, email, customer, subject</code>. With auto-send on, today's queue goes out whenever the app is open.</p>
      <div class="form-grid">${field('Webhook URL', 'webhookUrl', s.webhookUrl, { type: 'url', placeholder: 'https://hooks.zapier.com/…', cls: 'span2' })}${field('Send reminders automatically', 'autoSendWebhook', s.autoSendWebhook, { type: 'checkbox' })}<div><button type="button" class="btn sm" id="test">Send a test</button></div></div>${inArtifact ? '</div>' : ''}
    </section>
    <section class="card"><h3>Staff & security</h3><div class="form-grid three">
      ${field('Staff names (comma separated)', 'staff', s.staff, { placeholder: 'Mohammed, Sara, Ali', cls: 'span2' })}${field('Auto-lock after minutes idle', 'lockMinutes', s.lockMinutes, { type: 'number' })}
      ${field(s.pinHash ? 'New PIN (leave blank to keep)' : 'App PIN (4–8 digits, saved with the button)', 'newPin', '', { type: 'text', attrs: 'inputmode="numeric" autocomplete="off" data-lpignore="true" style="-webkit-text-security:disc"' })}
      ${s.pinHash ? field('Remove PIN', 'removePin', false, { type: 'checkbox' }) : ''}</div>
      <p class="muted small">With staff names set, each person picks their name when opening the app; payments, reversals and changes are recorded under that name in the audit log. The PIN keeps casual eyes out on a shared computer — it is not bank-grade security, because the data itself lives in this browser.</p></section>
    <div class="row-gap"><button class="btn primary">Save settings</button></div>
  </form>
  <section class="card mt"><h3>${inArtifact ? 'Saved data' : 'Cloud sync'}</h3>
    ${inArtifact ? `<p>Your accounts, customers, vehicles, payments, settings and uploaded files are saved in this artifact (status: ${esc(dbStatus())}). They show up wherever you open it while signed in to Claude.</p>
      <p class="muted small">Only you and people you share it with as <b>Editor</b> can see or change the data. Viewers and commenters see nothing.</p>
      <div class="row-gap" id="installrow" hidden><button class="btn" id="install">Install as PC app</button><span class="muted small" id="installnote"></span></div>`
    : cloudEnabled() ? `<p>Signed in as <b>${esc(cloudEmail() || '—')}</b> · status: ${esc(cloudStatus())}</p>
      <p class="muted small">Accounts, customers, vehicles, payments and settings are saved to your Firebase database and shared with every signed-in staff login. Uploaded document files stay on the computer they were added on.</p>
      <div class="row-gap"><button class="btn" id="signout">Sign out</button></div>`
    : `<p class="muted small">Not set up — data is saved only in this browser. Add your Firebase project settings to <code>js/firebase-config.js</code> to share the same data across computers, phones and staff.</p>`}
  </section>
  <section class="card mt"><h3>Data</h3>
    <p class="muted">${syncOn() ? 'Export a backup now and then as an extra copy. Importing a backup replaces the shared data for everyone.' : 'Everything is stored in this browser on this computer. Export a backup regularly, and import it on another device to move your data.'}</p>
    <div class="row-gap"><button class="btn" id="exp">Export backup</button><label class="btn">Import backup<input type="file" id="imp" accept="application/json" hidden></label><button class="btn" id="demo">Load sample data</button><button class="btn" id="undemo">Remove sample data</button><button class="btn danger" id="reset">Erase all data</button></div>
  </section>`;
  // Settings save by themselves as you type; the button also saves (and sets a new PIN)
  const persist = async ({ explicit = false } = {}) => {
    const f = formData($('#sf', el));
    const st = db().settings;
    Object.keys(DEFAULT_SETTINGS).forEach(k => { if (k in f) st[k] = f[k]; });
    st.lateReminderDays = String(f.lateReminderDays).split(/[,\s]+/).map(Number).filter(n => n > 0);
    st.templates = { upcoming: f.tpl_upcoming, due: f.tpl_due, late: f.tpl_late, insurance: f.tpl_insurance };
    st.templatesEs = { upcoming: f.es_upcoming, due: f.es_due, late: f.es_late, insurance: f.es_insurance };
    let pinMsg = '';
    if (explicit) {
      if (f.removePin) st.pinHash = '';
      else if (f.newPin) {
        if (!/^\d{4,8}$/.test(f.newPin)) pinMsg = 'PIN not changed — it must be 4 to 8 digits';
        else {
          st.pinHash = await hashPin(f.newPin);
          try { sessionStorage.setItem('ihf.unlocked', '1'); } catch { /* ignore */ }
        }
      }
      audit('settings', 'Settings saved');
    }
    save();
    const nm = $('#dealer-name'); if (nm) nm.textContent = st.dealerName;
    const ind = $('#savedind', el); if (ind) { ind.textContent = 'All changes saved ✓'; ind.className = 'small pos'; }
    if (explicit) { toast(pinMsg || 'Settings saved'); if (!pinMsg) render(); }
  };
  let autoT;
  const pending = () => { const ind = $('#savedind', el); if (ind) { ind.textContent = 'Saving…'; ind.className = 'small muted'; } };
  $('#sf', el).addEventListener('input', (e) => {
    if (['newPin', 'removePin'].includes(e.target.name)) return;
    pending(); clearTimeout(autoT); autoT = setTimeout(() => persist(), 700);
  });
  $('#sf', el).addEventListener('change', (e) => {
    if (['newPin', 'removePin'].includes(e.target.name)) return;
    clearTimeout(autoT); persist();
  });
  $('#sf', el).onsubmit = async (e) => { e.preventDefault(); clearTimeout(autoT); await persist({ explicit: true }); };
  $('#test', el).onclick = async () => {
    const url = $('[name=webhookUrl]', el).value.trim();
    if (!url) return toast('Paste a webhook URL first');
    try { await fetch(url, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ type: 'test', message: `Test reminder from ${s.dealerName}`, phone: s.dealerPhone, email: s.dealerEmail, customer: 'Test', subject: 'Test reminder' }) }); toast('Test sent — check your automation'); }
    catch { toast('Could not reach that URL'); }
  };
  $('#exp', el).onclick = async () => {
    const docs = await allDocs();
    const enc = await Promise.all(docs.filter(d => d.blob).map(d => new Promise(res => { const r = new FileReader(); r.onload = () => res({ ...d, blob: undefined, dataUrl: r.result }); r.readAsDataURL(d.blob); })));
    downloadFile(`in-house-finance-backup-${todayISO()}.json`, JSON.stringify({ app: 'in-house-finance', version: 1, exportedAt: new Date().toISOString(), data: db(), docs: enc }), 'application/json');
  };
  $('#imp', el).onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const json = JSON.parse(await file.text());
      if (!json.data) throw new Error('Not a backup file');
      if (!await ask('Replace all current data with this backup?', { ok: 'Replace', danger: true })) return;
      replaceAll(json.data);
      for (const d of json.docs || []) { const blob = await (await fetch(d.dataUrl)).blob(); await putDoc({ ...d, dataUrl: undefined, blob }); }
      toast('Backup restored'); go('dashboard');
    } catch (err) { toast('Could not import: ' + err.message); }
  };
  $('#demo', el).onclick = async () => { const m = await import('./demo.js'); m.loadDemo(); toast('Sample data added'); go('dashboard'); };
  $('#signout', el)?.addEventListener('click', async () => { await signOut(); });
  if (inArtifact) cap('desktop').then(async dk => {
    const st = await dk?.install?.state?.().catch(() => null);
    if (!st || st === 'unavailable') return;
    const row = $('#installrow', el); if (!row) return;
    row.hidden = false;
    const btn = $('#install', el);
    const set = (state) => { btn.textContent = state === 'installed' ? 'Open the PC app' : 'Install as PC app'; $('#installnote', el).textContent = state === 'installed' ? 'Installed on this computer.' : 'Opens in its own window, prints directly.'; };
    set(st);
    btn.onclick = async () => { const s2 = await (st === 'installed' && dk.install.open ? dk.install.open() : dk.install.request()).catch(() => null); if (s2) set(s2 === 'opened' ? 'installed' : s2); };
  });
  $('#undemo', el).onclick = async () => { if (!await ask('Remove the sample customers, vehicles and accounts? Your own records stay.', { ok: 'Remove sample data' })) return; const m = await import('./demo.js'); m.removeDemo(); toast('Sample data removed'); go('dashboard'); };
  $('#reset', el).onclick = async () => { if (await ask(syncOn() ? 'Erase ALL customers, accounts and payments FOR EVERYONE using this app? Export a backup first.' : 'Erase ALL customers, accounts and payments in this browser? Export a backup first.', { ok: 'Erase everything', danger: true, typeToConfirm: 'ERASE' })) { resetAll(); toast('All data erased'); go('dashboard'); } };
}

// ---------------- Repos & charge-offs ----------------
function repLosses(el) {
  const ds = db().deals.filter(d => ['repo', 'chargeoff'].includes(d.status) || d.repo);
  const rows = ds.map(d => { const s = acct(d); const v = getVehicle(d.vehicleId) || {}; const recov = (d.payments || []).filter(p => !p.reversed && d.chargeOff && p.date > d.chargeOff.date).reduce((a, p) => a + p.amount, 0); return { d, s, v, recov }; });
  const data = rows.map(({ d, s, v, recov }) => ({ account: d.number, customer: custName(getCustomer(d.customerId)), vehicle: vehicleName(v), status: d.status, repo_date: d.repo?.date || '', notice_sent: d.repo?.noticeSent || '', sale_date: d.repo?.saleDate || '', sale_price: d.repo?.salePrice || '', deficiency: s.payoff, charged_off: d.chargeOff?.amount || '', recoveries: recov }));
  el.innerHTML = `<div class="row-gap">${exportBtn()}</div>
    <div class="kpis">${kpi('In repo', rows.filter(r => r.d.status === 'repo').length)}${kpi('Charged off', money(rows.reduce((a, r) => a + (r.d.chargeOff?.amount || 0), 0)), '', 'bad')}${kpi('Recovered after charge-off', money(rows.reduce((a, r) => a + r.recov, 0)), '', 'good')}</div>
    ${rows.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Acct</th><th>Customer</th><th>Vehicle</th><th>Status</th><th>Repo</th><th>Notice</th><th>Sold</th><th class="num">Balance</th></tr></thead><tbody>
    ${rows.map(({ d, s, v }) => `<tr data-href="#/account/${d.id}"><td>${d.number}</td><td>${esc(custName(getCustomer(d.customerId)))}</td><td>${esc(vehicleName(v))}</td><td>${esc(d.status)}</td><td>${d.repo?.date ? fmtDate(d.repo.date) : '—'}</td><td>${d.repo?.noticeSent ? fmtDate(d.repo.noticeSent) : (d.status === 'repo' ? '<span class="neg">not sent</span>' : '—')}</td><td>${d.repo?.salePrice ? money(d.repo.salePrice) : '—'}</td><td class="num">${money(s.payoff)}</td></tr>`).join('')}
    </tbody></table></div>` : empty('No repossessions or charge-offs.')}`;
  bindCSV(el, 'repos-chargeoffs', data);
}

// ---------------- Credit reporting (Metro 2-style) ----------------
// Account status codes used by the credit bureaus' Metro 2 format.
function metroStatus(d, s) {
  if (d.status === 'paid') return '13';
  if (d.status === 'repo') return '96';
  if (d.status === 'chargeoff') return '97';
  const dl = s.daysLate;
  if (dl < 30) return '11';
  if (dl < 60) return '71';
  if (dl < 90) return '78';
  if (dl < 120) return '80';
  if (dl < 150) return '82';
  if (dl < 180) return '83';
  return '84';
}
function repCredit(el) {
  const freqCode = { weekly: 'W', biweekly: 'B', semimonthly: 'E', monthly: 'M' };
  const rows = db().deals.map(d => {
    const s = acct(d); const c = getCustomer(d.customerId) || {};
    const last = (d.payments || []).filter(p => !p.reversed).sort((a, b) => b.date.localeCompare(a.date))[0];
    return {
      consumer_account_number: d.number, portfolio_type: 'I', account_type: '00', date_opened: d.contractDate, highest_credit: d.amountFinanced,
      terms_duration: d.term, terms_frequency: freqCode[d.frequency], scheduled_payment: d.payment, actual_payment: last?.amount || 0,
      account_status: metroStatus(d, s), current_balance: s.payoff, amount_past_due: s.pastDue, charge_off_amount: d.chargeOff?.amount || 0,
      date_of_last_payment: last?.date || '', date_closed: d.status === 'paid' ? (d.paidOffDate || '') : '', first_delinquency: s.daysLate ? s.schedule[s.paymentsMade]?.due || '' : '',
      surname: c.lastName || '', first_name: c.firstName || '', dob: c.dob || '', address: c.address || '', city: c.city || '', state: c.state || '', zip: c.zip || '', phone: c.phone || '',
    };
  });
  el.innerHTML = `<div class="callout small">Reporting payment history to Equifax, Experian and TransUnion helps good customers build credit — and gives everyone a reason to pay on time. The bureaus only take files from approved data furnishers (or through a reporting service), in their Metro 2 format. This export has the fields they need, with Metro 2 status codes (11 current, 71/78/80/82/83/84 late 30–180+ days, 13 paid, 96 repossessed, 97 charged off), ready for your reporting service to convert. Social Security numbers are not stored in this app; your reporting service will need them. Keep your reports accurate and correct disputes on time (FCRA).</div>
    <div class="row-gap">${exportBtn()}</div>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Acct</th><th>Customer</th><th>Status code</th><th class="num">Balance</th><th class="num">Past due</th><th>Last paid</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${r.consumer_account_number}</td><td>${esc(r.first_name + ' ' + r.surname)}</td><td>${r.account_status}</td><td class="num">${money(r.current_balance)}</td><td class="num">${money(r.amount_past_due)}</td><td>${r.date_of_last_payment ? fmtDate(r.date_of_last_payment) : '—'}</td></tr>`).join('')}
    </tbody></table></div>`;
  bindCSV(el, 'credit-reporting', rows);
}

// ---------------- Audit log ----------------
function repAudit(el) {
  const log = [...(db().audit || [])].reverse().slice(0, 500);
  const data = log.map(a => ({ when: a.at, user: a.user, action: a.action, detail: a.detail, account: (db().deals.find(d => d.id === a.dealId) || {}).number || '' }));
  el.innerHTML = `<div class="row-gap">${exportBtn()}</div>${log.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Account</th><th>Detail</th></tr></thead><tbody>
    ${data.map((a, i) => `<tr ${log[i].dealId ? `data-href="#/account/${log[i].dealId}"` : ''}><td class="nowrap">${new Date(a.when).toLocaleString()}</td><td>${esc(a.user || '—')}</td><td>${esc(a.action)}</td><td>${a.account}</td><td>${esc(a.detail)}</td></tr>`).join('')}
    </tbody></table></div>` : empty('Nothing recorded yet.')}`;
  bindCSV(el, 'audit-log', data);
}
