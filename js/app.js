import { db, save, getCustomer, getVehicle, getDeal, uid, nextNumber, putDoc, getDoc, deleteDoc, docBlob, audit, currentUser, hashPin } from './store.js';
import { inArtifact } from './platform.js';
import { initCloud, cloudEnabled } from './cloud.js';
import { initDbSync } from './dbsync.js';
import { cap } from './platform.js';
import { editTermsModal, deferModal, dueDateModal, repoModal, chargeOffModal, pickupPayModal, printPaidInFull, printCoupons, printBillOfSale } from './servicing.js';
import { serviceAccount, todayISO, addDays, daysBetween, fmtMoney, fmtDate, BUCKETS, FREQUENCIES, scheduledBetween, r2 } from './finance.js';
import { esc, $, $$, modal, closeModal, toast, field, formData, printHTML, statusBadge, bucketBadge, badge, ask, downloadFile } from './ui.js';
import { buildQueue, autoSend, vehicleName, smsLink, fillTemplate } from './reminders.js';
import { viewDealDesk, viewImport, viewCustomers, viewCustomer, viewInventory, viewVehicle } from './views-deals.js';
import { viewCollections, viewReminders, viewInsurance, viewReports, viewSettings } from './views-ops.js';

export const money = fmtMoney;
export const date = fmtDate;
export const custName = (c) => c ? `${c.firstName || ''} ${c.lastName || ''}`.trim() : 'Unknown';

// Status of one deal, cached per render
const cache = new Map();
export function acct(d, asOf) {
  const k = d.id + (asOf || '');
  if (!asOf && cache.has(k)) return cache.get(k);
  const s = serviceAccount(d, db().settings, asOf || todayISO());
  if (!asOf) cache.set(k, s);
  return s;
}
export function invalidate() { cache.clear(); }

// Mark accounts as paid when the balance reaches zero.
function syncStatuses() {
  let changed = false;
  for (const d of db().deals) {
    if (['active', 'repo', 'chargeoff'].includes(d.status)) {
      const s = acct(d);
      if (s.paidOffDate) { d.status = 'paid'; d.paidOffDate = s.paidOffDate; changed = true; }
    }
  }
  if (changed) save();
}

// ---------------- Router ----------------
const routes = {
  dashboard: viewDashboard, accounts: viewAccounts, account: viewAccount,
  'new-deal': viewDealDesk, import: viewImport, customers: viewCustomers, customer: viewCustomer,
  inventory: viewInventory, vehicle: viewVehicle, collections: viewCollections, reminders: viewReminders,
  insurance: viewInsurance, reports: viewReports, settings: viewSettings,
};

export function go(path) { location.hash = '#/' + path; }

export function render() {
  invalidate();
  syncStatuses();
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, id] = (path || 'dashboard').split('/');
  const params = Object.fromEntries(new URLSearchParams(query || ''));
  const view = routes[name] || viewDashboard;
  $$('.nav a').forEach(a => a.classList.toggle('active', a.dataset.route === name || (name === 'account' && a.dataset.route === 'accounts') || (name === 'customer' && a.dataset.route === 'customers') || (name === 'vehicle' && a.dataset.route === 'inventory')));
  // Fresh element each render so view-level listeners never stack up
  const old = $('#main');
  const main = old.cloneNode(false);
  old.replaceWith(main);
  view(main, id, params);
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  updateBadges();
  document.body.classList.remove('nav-open');
}

function updateBadges() {
  const pastDue = db().deals.filter(d => d.status === 'active' && acct(d).daysLate > 0).length;
  const q = buildQueue().length;
  const set = (r, n) => { const el = $(`.nav a[data-route="${r}"] .count`); if (el) { el.textContent = n || ''; el.hidden = !n; } };
  set('collections', pastDue); set('reminders', q);
  $('#dealer-name').textContent = db().settings.dealerName;
}

export function pageHead(title, sub = '', actions = '') {
  return `<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}</div><div class="head-actions">${actions}</div></div>`;
}
export function kpi(label, value, note = '', kind = '') {
  return `<div class="kpi ${kind}"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${value}</div>${note ? `<div class="kpi-note">${note}</div>` : ''}</div>`;
}
export function empty(msg, action = '') { return `<div class="empty"><p>${msg}</p>${action}</div>`; }

// ---------------- Dashboard ----------------
function viewDashboard(el) {
  const { deals, settings } = db();
  const today = todayISO();
  const active = deals.filter(d => d.status === 'active');
  const stats = active.map(d => ({ d, s: acct(d) }));
  const principal = stats.reduce((a, x) => a + x.s.principal, 0);
  const pastDueAmt = stats.reduce((a, x) => a + x.s.pastDue, 0);
  const late = stats.filter(x => x.s.daysLate > 0);
  const monthStart = today.slice(0, 8) + '01';
  const allPays = deals.flatMap(d => (d.payments || []).filter(p => !p.reversed).map(p => ({ ...p, d })));
  const collectedMonth = allPays.filter(p => p.date >= monthStart && p.date <= today).reduce((a, p) => a + p.amount, 0);
  const collectedToday = allPays.filter(p => p.date === today).reduce((a, p) => a + p.amount, 0);
  const expected7 = active.reduce((a, d) => a + scheduledBetween(d, today, addDays(today, 6)), 0);
  const buckets = Object.fromEntries(BUCKETS.map(b => [b, { n: 0, amt: 0 }]));
  stats.forEach(({ s }) => { buckets[s.bucket].n++; buckets[s.bucket].amt += s.principal; });
  const maxB = Math.max(1, ...BUCKETS.map(b => buckets[b].amt));
  const promisesToday = active.flatMap(d => (d.promises || []).filter(p => p.date === today && !p.kept).map(p => ({ p, d })));
  const followUps = active.filter(d => d.followUp && d.followUp <= today);
  const insuranceIssues = active.filter(d => !d.insurance?.expires || daysBetween(today, d.insurance.expires) <= settings.insuranceWarnDays);
  const queue = buildQueue();
  const recent = allPays.sort((a, b) => b.date.localeCompare(a.date) || b.receipt - a.receipt).slice(0, 8);
  const upcoming = stats.filter(x => x.s.nextDue && x.s.daysLate === 0 && daysBetween(today, x.s.nextDue) <= 7).sort((a, b) => a.s.nextDue.localeCompare(b.s.nextDue)).slice(0, 8);

  el.innerHTML = `
    ${pageHead('Dashboard', fmtDate(today), `<a class="btn" href="#/import">Upload contract</a><a class="btn primary" href="#/new-deal">New deal</a>`)}
    ${!deals.length ? `<div class="callout"><strong>Welcome.</strong> Start by adding your dealership info in <a href="#/settings">Settings</a>, then desk a deal or upload a signed contract. Want to look around first? <button class="link" id="demo">Load sample data</button></div>` : ''}
    <div class="kpis">
      ${kpi('Portfolio balance', money(principal), `${active.length} active accounts`)}
      ${kpi('Collected this month', money(collectedMonth), `Today: ${money(collectedToday)}`, 'good')}
      ${kpi('Past due', money(pastDueAmt), `${late.length} accounts · ${active.length ? Math.round(late.length / active.length * 100) : 0}% delinquent`, late.length ? 'bad' : '')}
      ${kpi('Due next 7 days', money(expected7), 'Scheduled installments')}
    </div>
    <div class="grid-2">
      <section class="card">
        <h3>Aging</h3>
        <div class="aging">
          ${BUCKETS.map(b => `<a class="aging-row" href="#/collections?bucket=${b}">
            <span class="aging-label">${b === 'current' ? 'Current' : b + ' days'}</span>
            <span class="aging-bar"><span class="bar b-${b.replace('+', 'p')}" style="width:${(buckets[b].amt / maxB * 100).toFixed(1)}%"></span></span>
            <span class="aging-n">${buckets[b].n}</span><span class="aging-amt">${money(buckets[b].amt)}</span></a>`).join('')}
        </div>
      </section>
      <section class="card">
        <h3>Today's work</h3>
        <ul class="tasks">
          <li><a href="#/reminders"><span>Reminders ready to send</span><b>${queue.length}</b></a></li>
          <li><a href="#/collections?view=promises"><span>Promises to pay due today</span><b>${promisesToday.length}</b></a></li>
          <li><a href="#/collections?view=followup"><span>Collection follow-ups due</span><b>${followUps.length}</b></a></li>
          <li><a href="#/collections"><span>Past-due accounts</span><b>${late.length}</b></a></li>
          <li><a href="#/insurance"><span>Insurance missing or expiring</span><b>${insuranceIssues.length}</b></a></li>
        </ul>
      </section>
    </div>
    <div class="grid-2">
      <section class="card">
        <h3>Due this week</h3>
        ${upcoming.length ? `<table class="tbl"><tbody>${upcoming.map(({ d, s }) => `<tr data-href="#/account/${d.id}"><td>${esc(custName(getCustomer(d.customerId)))}</td><td>${fmtDate(s.nextDue)}</td><td class="num">${money(s.nextAmount)}</td></tr>`).join('')}</tbody></table>` : empty('Nothing due in the next 7 days.')}
      </section>
      <section class="card">
        <h3>Recent payments</h3>
        ${recent.length ? `<table class="tbl"><tbody>${recent.map(p => `<tr data-href="#/account/${p.d.id}"><td>${esc(custName(getCustomer(p.d.customerId)))}</td><td>${fmtDate(p.date)}</td><td>${esc(p.method)}</td><td class="num">${money(p.amount)}</td></tr>`).join('')}</tbody></table>` : empty('No payments yet.')}
      </section>
    </div>`;
  $('#demo', el)?.addEventListener('click', async () => { const m = await import('./demo.js'); m.loadDemo(); toast('Sample data loaded'); render(); });
}

// ---------------- Accounts ----------------
function viewAccounts(el, _id, params) {
  const { deals } = db();
  const status = params.status || 'active';
  el.innerHTML = `
    ${pageHead('Accounts', 'Every financed deal and where it stands', `<a class="btn primary" href="#/new-deal">New deal</a>`)}
    <div class="toolbar">
      <input type="search" id="q" placeholder="Search name, account #, VIN, phone" value="${esc(params.q || '')}">
      <div class="seg">${['active', 'paid', 'repo', 'chargeoff', 'bankruptcy', 'all'].map(s => `<button data-s="${s}" class="${s === status ? 'on' : ''}">${{ active: 'Active', paid: 'Paid off', repo: 'Repo', chargeoff: 'Charged off', bankruptcy: 'Bankruptcy', all: 'All' }[s]}</button>`).join('')}</div>
    </div>
    <div id="list"></div>`;
  const draw = () => {
    const q = $('#q', el).value.toLowerCase();
    const rows = deals.filter(d => status === 'all' || d.status === status).map(d => ({ d, c: getCustomer(d.customerId), v: getVehicle(d.vehicleId), s: acct(d) }))
      .filter(({ d, c, v }) => !q || [custName(c), c?.phone, v?.vin, v?.stock, String(d.number), vehicleName(v)].join(' ').toLowerCase().includes(q))
      .sort((a, b) => b.s.daysLate - a.s.daysLate || String(a.c?.lastName).localeCompare(String(b.c?.lastName)));
    $('#list', el).innerHTML = rows.length ? `<div class="table-wrap"><table class="tbl">
      <thead><tr><th>Acct #</th><th>Customer</th><th>Vehicle</th><th>Terms</th><th class="num">Balance</th><th>Next due</th><th class="num">Past due</th><th>Status</th></tr></thead>
      <tbody>${rows.map(({ d, c, v, s }) => `<tr data-href="#/account/${d.id}">
        <td>${d.number}</td><td><strong>${esc(custName(c))}</strong><div class="muted small">${esc(c?.phone || '')}</div></td>
        <td>${esc(vehicleName(v))}<div class="muted small">${esc(v?.vin || '')}</div></td>
        <td>${money(d.payment)} ${esc(FREQUENCIES[d.frequency]?.label.toLowerCase() || '')}<div class="muted small">${d.apr}% · ${s.paymentsMade}/${d.term}</div></td>
        <td class="num">${money(s.payoff)}</td><td>${s.nextDue ? fmtDate(s.nextDue) : '—'}</td>
        <td class="num">${s.pastDue > 0 ? `<span class="neg">${money(s.pastDue)}</span>` : '—'}</td>
        <td>${d.status === 'active' ? bucketBadge(s.bucket) : statusBadge(d.status)}</td></tr>`).join('')}</tbody></table></div>`
      : empty('No accounts match.', `<a class="btn" href="#/new-deal">Desk a deal</a>`);
  };
  $('#q', el).addEventListener('input', draw);
  $$('.seg button', el).forEach(b => b.addEventListener('click', () => go(`accounts?status=${b.dataset.s}`)));
  draw();
}

// ---------------- Account detail ----------------
function viewAccount(el, id, params) {
  const d = getDeal(id);
  if (!d) { el.innerHTML = empty('Account not found.', '<a class="btn" href="#/accounts">Back to accounts</a>'); return; }
  const c = getCustomer(d.customerId) || {};
  const v = getVehicle(d.vehicleId) || {};
  const s = acct(d);
  const { settings } = db();
  const tab = params.tab || 'payments';
  const lastPay = [...(d.payments || [])].filter(p => !p.reversed).sort((a, b) => b.date.localeCompare(a.date))[0];
  const openPromise = (d.promises || []).filter(p => !p.kept).sort((a, b) => b.date.localeCompare(a.date))[0];
  const ins = d.insurance || {};
  const insDays = ins.expires ? daysBetween(todayISO(), ins.expires) : null;

  el.innerHTML = `
    <a class="back" href="#/accounts">← Accounts</a>
    ${pageHead(`${custName(c)}`, `Account #${d.number} · ${esc(vehicleName(v))} · ${esc(v.vin || '')} &nbsp; ${d.status === 'active' ? bucketBadge(s.bucket) : statusBadge(d.status)}`,
      `${d.status !== 'paid' ? `<button class="btn primary" id="pay">${d.status === 'active' ? 'Take payment' : 'Post recovery payment'}</button>` : ''}
       <button class="btn" id="note">Log contact</button>
       <div class="menu"><button class="btn" id="more">More ▾</button><div class="menu-list" hidden>
         <button data-a="payoff">Payoff quote</button><button data-a="statement">Print statement</button>
         <button data-a="promise">Promise to pay</button><button data-a="adjust">Fee / adjustment</button>
         <button data-a="text">Text customer</button><button data-a="insurance">Insurance & GPS</button>
         ${d.status === 'active' ? '<button data-a="defer">Defer payments (extension)</button><button data-a="duedate">Change due date</button>' : ''}
         ${d.status !== 'paid' ? `<button data-a="repo">${d.status === 'repo' ? 'Repossession & sale' : 'Record repossession'}</button>` : ''}
         ${['active', 'repo', 'bankruptcy'].includes(d.status) ? '<button data-a="chargeoff">Charge off</button>' : ''}
         <button data-a="status">Change status</button><button data-a="edit">Correct contract terms</button>
         <div class="menu-sep"></div>
         <button data-a="til">Print TIL & schedule</button><button data-a="coupons">Print payment coupons</button><button data-a="bos">Print bill of sale</button>
         ${d.status === 'paid' ? '<button data-a="pif">Print paid-in-full / lien release</button>' : ''}
         <div class="menu-sep"></div>
         <button data-a="delete" class="danger">Delete account</button>
       </div></div>`)}
    <div class="kpis">
      ${kpi('Payoff today', money(s.payoff), `Principal ${money(s.principal)} · Interest ${money(s.interestOwed)} · Fees ${money(s.feesOwed)}`)}
      ${kpi('Past due', money(s.pastDue), s.daysLate ? `${s.daysLate} days late` : 'Current', s.daysLate ? 'bad' : 'good')}
      ${kpi('Next payment', s.nextDue ? money(s.nextAmount) : '—', s.nextDue ? `Due ${fmtDate(s.nextDue)}` : (s.paidOffDate ? `Paid off ${fmtDate(s.paidOffDate)}` : ''))}
      ${kpi('Paid to date', money(s.totalPaid), `${s.paymentsMade} of ${d.term} payments · last ${lastPay ? fmtDate(lastPay.date) : 'none'}`)}
    </div>
    <div class="alerts">
      ${openPromise ? `<div class="alert ${openPromise.date < todayISO() ? 'bad' : 'info'}">Promise to pay ${money(openPromise.amount)} on ${fmtDate(openPromise.date)}${openPromise.date < todayISO() ? ' — broken' : ''}</div>` : ''}
      ${d.followUp ? `<div class="alert info">Follow up ${fmtDate(d.followUp)}</div>` : ''}
      ${d.status === 'active' && (!ins.expires || insDays < 0) ? `<div class="alert bad">${ins.expires ? 'Insurance lapsed ' + fmtDate(ins.expires) : 'No insurance on file'}</div>` : insDays !== null && insDays <= settings.insuranceWarnDays && d.status === 'active' ? `<div class="alert warn">Insurance expires ${fmtDate(ins.expires)}</div>` : ''}
      ${d.status === 'repo' ? `<div class="alert bad">Repossessed ${fmtDate(d.repo?.date)}${d.repo?.noticeSent ? ' · notice sent ' + fmtDate(d.repo.noticeSent) : ' · notice of sale not sent yet'}${d.repo?.saleDate ? ' · sale ' + fmtDate(d.repo.saleDate) : ''}</div>` : ''}
      ${d.status === 'chargeoff' && d.chargeOff ? `<div class="alert bad">Charged off ${money(d.chargeOff.amount)} on ${fmtDate(d.chargeOff.date)} — ${esc(d.chargeOff.reason)}</div>` : ''}
      ${(d.deferred || []).filter(x => !x.paidDate).map(x => `<div class="alert ${x.date < todayISO() ? 'bad' : 'info'}">Pickup payment ${money(x.amount)} due ${fmtDate(x.date)}</div>`).join('')}
    </div>
    <div class="grid-side">
      <div>
        <div class="tabs">${[['payments', 'Payments'], ['schedule', 'Schedule'], ['notes', 'Notes & promises'], ['pickup', 'Pickup payments'], ['docs', 'Documents']].map(([k, l]) => `<a href="#/account/${d.id}?tab=${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</div>
        <div id="tab"></div>
      </div>
      <aside class="card side">
        <h3>Customer</h3>
        <p><a href="#/customer/${c.id}"><strong>${esc(custName(c))}</strong></a><br>
        ${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a><br>` : ''}${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a><br>` : ''}
        <span class="muted">${esc([c.address, c.city, c.state, c.zip].filter(Boolean).join(', '))}</span></p>
        <p class="muted small">Employer: ${esc(c.employer || '—')}${c.income ? ` · ${money(c.income)}/mo` : ''}</p>
        <h3>Contract</h3>
        <dl class="dl">
          <dt>Contract date</dt><dd>${fmtDate(d.contractDate)}</dd>
          <dt>Amount financed</dt><dd>${money(d.amountFinanced)}</dd>
          <dt>APR</dt><dd>${d.apr}%</dd>
          <dt>Interest</dt><dd>${d.interestMethod === 'fixed' ? 'Fixed payment' : 'Simple, daily'}</dd>
          <dt>Payment</dt><dd>${money(d.payment)} ${esc(FREQUENCIES[d.frequency]?.label || '')}</dd>
          <dt>Term</dt><dd>${d.term} payments</dd>
          <dt>First due</dt><dd>${fmtDate(d.firstDue)}</dd>
          <dt>Interest paid</dt><dd>${money(s.totalInterestPaid)}</dd>
          <dt>Late fees paid</dt><dd>${money(s.totalFeesPaid)}</dd>
        </dl>
        <h3>Collateral</h3>
        <dl class="dl">
          <dt>Vehicle</dt><dd><a href="#/vehicle/${v.id}">${esc(vehicleName(v))}</a></dd>
          <dt>Stock #</dt><dd>${esc(v.stock || '—')}</dd>
          <dt>GPS</dt><dd>${esc(d.gps?.device || 'None')}${d.gps?.starterInterrupt ? ' · starter interrupt' : ''}</dd>
          <dt>Insurance</dt><dd>${esc(ins.carrier || '—')}${ins.expires ? ' · exp ' + fmtDate(ins.expires) : ''}</dd>
        </dl>
      </aside>
    </div>`;

  // Tabs
  const tabEl = $('#tab', el);
  if (tab === 'payments') {
    const pays = [...(d.payments || [])].sort((a, b) => b.date.localeCompare(a.date) || b.receipt - a.receipt);
    const adj = [...(d.adjustments || [])].sort((a, b) => b.date.localeCompare(a.date));
    tabEl.innerHTML = `${pays.length ? `<div class="table-wrap"><table class="tbl">
      <thead><tr><th>Date</th><th>Receipt</th><th>Method</th><th class="num">Amount</th><th class="num">Fees</th><th class="num">Interest</th><th class="num">Principal</th><th class="num">Balance</th><th></th></tr></thead>
      <tbody>${pays.map(p => { const a = s.allocations[p.id] || {}; return `<tr class="${p.reversed ? 'reversed' : ''}">
        <td>${fmtDate(p.date)}</td><td>#${p.receipt}</td><td>${esc(p.method)}${p.ref ? `<div class="muted small">${esc(p.ref)}</div>` : ''}</td>
        <td class="num">${money(p.amount)}</td><td class="num">${p.reversed ? '' : money(a.fees)}</td><td class="num">${p.reversed ? '' : money(a.interest)}</td><td class="num">${p.reversed ? '' : money(a.principal)}</td>
        <td class="num">${p.reversed ? '<span class="badge bad">Reversed</span>' : money(a.balanceAfter)}</td>
        <td class="row-actions"><button class="link" data-receipt="${p.id}">Receipt</button>${p.reversed ? '' : `<button class="link danger" data-reverse="${p.id}">Reverse</button>`}</td></tr>`; }).join('')}</tbody></table></div>` : empty('No payments posted yet.')}
      ${adj.length || s.feeLog.length ? `<h3 class="mt">Fees & adjustments</h3><table class="tbl"><tbody>
        ${s.feeLog.map(f => `<tr><td>${fmtDate(f.date)}</td><td>Late fee — installment ${f.installment}</td><td class="num">${money(f.amount)}</td><td><button class="link" data-waive="${f.installment - 1}">Waive</button></td></tr>`).join('')}
        ${adj.map(a => `<tr><td>${fmtDate(a.date)}</td><td>${esc({ fee: 'Fee', nsf: 'NSF fee', waive: 'Fee waived', principal: 'Principal adjustment' }[a.type])}${a.note ? ' — ' + esc(a.note) : ''}</td><td class="num">${money(a.amount)}</td><td><button class="link danger" data-deladj="${a.id}">Remove</button></td></tr>`).join('')}
      </tbody></table>` : ''}`;
  } else if (tab === 'schedule') {
    tabEl.innerHTML = `<div class="table-wrap"><table class="tbl"><thead><tr><th>#</th><th>Due</th><th class="num">Payment</th><th class="num">Interest*</th><th class="num">Principal*</th><th class="num">Balance*</th><th>Status</th></tr></thead><tbody>
      ${s.schedule.map((x, i) => { const paid = i < s.paymentsMade; const due = x.due <= todayISO(); return `<tr><td>${x.n}</td><td>${fmtDate(x.due)}</td><td class="num">${money(x.payment)}</td><td class="num">${money(x.interest)}</td><td class="num">${money(x.principal)}</td><td class="num">${money(x.balance)}</td><td>${paid ? badge('Paid', 'ok') : due ? badge('Past due', 'bad') : ''}</td></tr>`; }).join('')}
      </tbody></table></div><p class="muted small">${d.interestMethod === 'fixed' ? 'Fixed-payment contract: each payment is split exactly as shown, whatever day it is paid.' : '*Original schedule. Interest is charged daily on the actual balance, so early or late payments change the split.'}</p>`;
  } else if (tab === 'notes') {
    const notes = [...(d.notes || [])].sort((a, b) => b.date.localeCompare(a.date));
    const proms = [...(d.promises || [])].sort((a, b) => b.date.localeCompare(a.date));
    tabEl.innerHTML = `<div class="row-gap"><button class="btn" id="n2">Log contact</button><button class="btn" id="p2">Add promise</button></div>
      ${proms.length ? `<h3>Promises to pay</h3><table class="tbl"><tbody>${proms.map(p => `<tr><td>${fmtDate(p.date)}</td><td class="num">${money(p.amount)}</td><td>${p.kept ? badge('Kept', 'ok') : p.date < todayISO() ? badge('Broken', 'bad') : badge('Open', 'warn')}</td><td class="row-actions">${!p.kept ? `<button class="link" data-kept="${p.id}">Mark kept</button>` : ''}<button class="link danger" data-delprom="${p.id}">Remove</button></td></tr>`).join('')}</tbody></table>` : ''}
      <h3>Activity</h3>
      ${notes.length ? `<ul class="timeline">${notes.map(n => `<li><span class="tl-type t-${esc(n.type)}">${esc(n.type)}</span><div><div class="muted small">${new Date(n.date).toLocaleString()}</div>${esc(n.text)}</div></li>`).join('')}</ul>` : empty('No activity logged.')}`;
    $('#n2', tabEl).onclick = () => noteModal(d);
    $('#p2', tabEl).onclick = () => promiseModal(d, s);
  } else if (tab === 'pickup') {
    const list = d.deferred || [];
    tabEl.innerHTML = `<p class="muted">Deferred down payments ("pickup payments") collected after delivery. They are tracked separately from the loan.</p>
      ${list.length ? `<table class="tbl"><thead><tr><th>Due</th><th class="num">Amount</th><th>Status</th><th></th></tr></thead><tbody>${list.map(x => `<tr><td>${fmtDate(x.date)}</td><td class="num">${money(x.amount)}</td><td>${x.paidDate ? badge('Paid ' + fmtDate(x.paidDate), 'ok') : x.date < todayISO() ? badge('Past due', 'bad') : badge('Open', 'warn')}</td><td class="row-actions">${x.paidDate ? '' : `<button class="link" data-pickpay="${x.id}">Mark paid</button>`}<button class="link danger" data-pickdel="${x.id}">Remove</button></td></tr>`).join('')}</tbody></table>` : empty('No pickup payments.')}
      <button class="btn mt" id="addpick">Add pickup payment</button>`;
    $('#addpick', tabEl).onclick = () => modal('Add pickup payment', `<form id="f" class="form-grid">${field('Due date', 'date', addDays(todayISO(), 7), { type: 'date' })}${field('Amount', 'amount', '', { type: 'number', required: true })}</form>`, {
      actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Add</button>`,
      onMount: m => $('#ok', m).onclick = () => { const f = formData($('#f', m)); if (!f.amount) return; (d.deferred = d.deferred || []).push({ id: uid('df'), date: f.date, amount: f.amount, paidDate: null }); save(); closeModal(); render(); },
    });
  } else if (tab === 'docs') {
    tabEl.innerHTML = `<div class="dropzone" id="dz"><p><strong>Drop files here</strong> or <label class="link">browse<input type="file" id="file" multiple hidden></label></p><p class="muted small">Contract, title, ID, proof of income, insurance card, photos${cloudEnabled() ? ' — files are kept on this computer only' : ''}</p></div><div id="doclist" class="doclist"></div>`;
    drawDocs(d, $('#doclist', tabEl));
    const add = async (files) => {
      for (const f of files) {
        const docId = uid('doc');
        await putDoc({ id: docId, name: f.name, type: f.type, size: f.size, added: new Date().toISOString(), dealId: d.id, blob: f });
        (d.docIds = d.docIds || []).push(docId);
      }
      save(); toast('Saved'); drawDocs(d, $('#doclist', tabEl));
    };
    $('#file', tabEl).onchange = e => add(e.target.files);
    const dz = $('#dz', tabEl);
    dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); };
    dz.ondragleave = () => dz.classList.remove('over');
    dz.ondrop = e => { e.preventDefault(); dz.classList.remove('over'); add(e.dataTransfer.files); };
  }

  // Row actions
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.receipt) { const p = d.payments.find(x => x.id === t.dataset.receipt); printReceipt(d, p); }
    if (t.dataset.reverse) reverseModal(d, t.dataset.reverse);
    if (t.dataset.waive) { if (await ask('Waive this late fee?', { ok: 'Waive fee' })) { (d.waivedFees = d.waivedFees || []).push(+t.dataset.waive); save(); render(); } }
    if (t.dataset.deladj) { d.adjustments = d.adjustments.filter(a => a.id !== t.dataset.deladj); save(); render(); }
    if (t.dataset.kept) { const p = d.promises.find(x => x.id === t.dataset.kept); p.kept = true; save(); render(); }
    if (t.dataset.delprom) { d.promises = d.promises.filter(x => x.id !== t.dataset.delprom); save(); render(); }
    if (t.dataset.pickpay) { const x = d.deferred.find(y => y.id === t.dataset.pickpay); pickupPayModal(d, x); }
    if (t.dataset.pickdel) { d.deferred = d.deferred.filter(y => y.id !== t.dataset.pickdel); save(); render(); }
  });

  $('#pay', el)?.addEventListener('click', () => paymentModal(d));
  $('#note', el).addEventListener('click', () => noteModal(d));
  const menu = $('.menu-list', el);
  $('#more', el).addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; });
  document.addEventListener('click', () => { if (menu) menu.hidden = true; }, { once: true });
  menu.addEventListener('click', (e) => {
    const a = e.target.dataset.a; if (!a) return;
    menu.hidden = true;
    ({
      payoff: () => payoffModal(d), statement: () => printStatement(d), promise: () => promiseModal(d, s), adjust: () => adjustModal(d),
      insurance: () => insuranceModal(d), status: () => statusModal(d), til: () => printTIL(d),
      text: () => { const msg = fillTemplate(s.daysLate ? settings.templates.late : settings.templates.upcoming, { first: c.firstName, dealer: settings.dealerName, phone: settings.dealerPhone, amount: money(s.daysLate ? s.pastDue + s.feesOwed : s.nextAmount), due: fmtDate(s.nextDue), days: s.daysLate, pastdue: money(s.pastDue + s.feesOwed), vehicle: vehicleName(v) }); location.href = smsLink(c.phone, msg); },
      defer: () => deferModal(d), duedate: () => dueDateModal(d), repo: () => repoModal(d), chargeoff: () => chargeOffModal(d), edit: () => editTermsModal(d),
      coupons: () => printCoupons(d), bos: () => printBillOfSale(d), pif: () => printPaidInFull(d),
      delete: async () => { if (await ask('Delete this account and its payment history? This cannot be undone.', { ok: 'Delete account', danger: true })) { audit('delete account', `#${d.number} ${custName(c)}`, d.id); db().deals = db().deals.filter(x => x.id !== d.id); if (v.id) v.status = 'available'; save(); go('accounts'); } },
    })[a]?.();
  });
}

async function drawDocs(d, target) {
  const docs = (await Promise.all((d.docIds || []).map(getDoc))).filter(Boolean);
  target.innerHTML = docs.length ? docs.map(x => `<div class="doc"><span class="doc-ic">${x.type?.includes('pdf') ? 'PDF' : x.type?.startsWith('image') ? 'IMG' : 'FILE'}</span><div><strong>${esc(x.name)}</strong><div class="muted small">${(x.size / 1024).toFixed(0)} KB · ${new Date(x.added).toLocaleDateString()}</div></div><button class="link" data-open="${x.id}">Open</button><button class="link danger" data-del="${x.id}">Delete</button></div>`).join('') : '<p class="muted">No documents yet.</p>';
  target.onclick = async (e) => {
    const o = e.target.dataset.open, del = e.target.dataset.del;
    if (o) {
      const doc = await getDoc(o);
      try {
        const blob = await docBlob(doc);
        if (/^image\//.test(doc.type)) {
          const url = URL.createObjectURL(blob);
          modal(doc.name, `<img src="${url}" alt="" style="width:100%;border-radius:8px">`, { wide: true, actions: `<button class="btn" data-close>Close</button><button class="btn primary" id="dlf">Download</button>`, onMount: m => { $('#dlf', m).onclick = () => downloadFile(doc.name, blob); } });
        } else if (inArtifact) downloadFile(doc.name, blob);
        else window.open(URL.createObjectURL(blob), '_blank');
      } catch { toast('That file could not be opened'); }
    }
    if (del && await ask('Delete this document?', { ok: 'Delete', danger: true })) { await deleteDoc(del); d.docIds = d.docIds.filter(x => x !== del); save(); drawDocs(d, target); }
  };
}

// ---------------- Modals ----------------
export function paymentModal(d) {
  const s = acct(d);
  const suggested = s.amountDueNow > 0 ? s.amountDueNow : s.nextAmount || s.payoff;
  modal('Take payment', `
    <div class="due-summary">
      <div><span>Past due</span><b>${money(s.pastDue)}</b></div>
      <div><span>Late fees</span><b>${money(s.feesOwed)}</b></div>
      <div><span>Next payment</span><b>${money(s.nextAmount)}</b></div>
      <div><span>Payoff</span><b>${money(s.payoff)}</b></div>
    </div>
    <form id="f" class="form-grid">
      ${field('Amount', 'amount', r2(suggested).toFixed(2), { type: 'number', step: '0.01', required: true })}
      ${field('Date', 'date', todayISO(), { type: 'date' })}
      ${field('Method', 'method', 'Cash', { options: ['Cash', 'Card', 'Debit card', 'ACH', 'Check', 'Money order', 'Cashier check', 'Zelle', 'Cash App'] })}
      ${field('Reference / check #', 'ref', '')}
      <div class="quick span2">${[['Past due + fees', s.amountDueNow], ['Next payment', s.nextAmount], ['Both', s.amountDueNow + s.nextAmount], ['Payoff', s.payoff]].filter(x => x[1] > 0).map(([l, a]) => `<button type="button" class="chip" data-amt="${r2(a).toFixed(2)}">${l} ${money(a)}</button>`).join('')}</div>
      ${field('Print receipt', 'print', true, { type: 'checkbox', cls: 'span2' })}
    </form>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Post payment</button>`,
    onMount: (m) => {
      $$('.chip', m).forEach(b => b.onclick = () => { $('[name=amount]', m).value = b.dataset.amt; });
      $('#ok', m).onclick = async () => {
        const f = formData($('#f', m));
        if (!(f.amount > 0)) return toast('Enter an amount');
        if (f.amount > s.payoff + 0.01 && !await ask(`${money(f.amount)} is more than the payoff of ${money(s.payoff)}. The extra ${money(f.amount - s.payoff)} would be owed back to the customer. Post it anyway?`)) return;
        const p = { id: uid('p'), date: f.date || todayISO(), amount: r2(f.amount), method: f.method, ref: f.ref, receipt: nextNumber('receipt'), postedAt: new Date().toISOString(), by: currentUser() };
        audit('payment', `${money(p.amount)} ${p.method} receipt #${p.receipt}`, d.id);
        (d.payments = d.payments || []).push(p);
        // Keep promises honest: a payment on/before promise date marks it kept
        (d.promises || []).forEach(pr => { if (!pr.kept && p.date <= pr.date && p.amount >= pr.amount - 0.01) pr.kept = true; });
        save(); closeModal(); invalidate(); toast(`Payment of ${money(p.amount)} posted`);
        if (f.print) printReceipt(d, p);
        render();
      };
    },
  });
}

function reverseModal(d, pid) {
  const p = d.payments.find(x => x.id === pid);
  const { settings } = db();
  modal('Reverse payment', `<p>Reverse the ${money(p.amount)} payment from ${fmtDate(p.date)} (receipt #${p.receipt})?</p>
    <form id="f" class="form-grid">${field('Reason', 'reason', 'NSF / returned', { options: ['NSF / returned', 'Posted in error', 'Chargeback', 'Other'] })}${field(`Add NSF fee (${money(settings.nsfFee)})`, 'nsf', true, { type: 'checkbox' })}</form>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn danger" id="ok">Reverse</button>`,
    onMount: m => $('#ok', m).onclick = () => {
      const f = formData($('#f', m));
      p.reversed = true; p.reverseReason = f.reason; p.reversedAt = new Date().toISOString();
      audit('reverse payment', `#${p.receipt} ${money(p.amount)} — ${f.reason}`, d.id);
      if (f.nsf && settings.nsfFee) (d.adjustments = d.adjustments || []).push({ id: uid('a'), date: todayISO(), type: 'nsf', amount: settings.nsfFee, note: `Receipt #${p.receipt}` });
      (d.notes = d.notes || []).push({ id: uid('n'), date: new Date().toISOString(), type: 'note', text: `Payment #${p.receipt} of ${money(p.amount)} reversed: ${f.reason}` });
      save(); closeModal(); render();
    },
  });
}

export function noteModal(d) {
  modal('Log contact', `<form id="f" class="form-grid">
    ${field('Type', 'type', 'call', { options: [['call', 'Phone call'], ['text', 'Text'], ['email', 'Email'], ['visit', 'Visit / field'], ['note', 'Note']] })}
    ${field('Result', 'result', '', { options: ['', 'Spoke with customer', 'Left voicemail', 'No answer', 'Wrong number', 'Disconnected', 'Spoke with reference', 'Customer will pay'] })}
    ${field('Notes', 'text', '', { type: 'textarea', cls: 'span2' })}
    ${field('Follow up on', 'followUp', d.followUp || '', { type: 'date' })}
  </form>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Save</button>`,
    onMount: m => $('#ok', m).onclick = () => {
      const f = formData($('#f', m));
      const text = [f.result, f.text].filter(Boolean).join(' — ');
      if (!text) return toast('Add a note or result');
      (d.notes = d.notes || []).push({ id: uid('n'), date: new Date().toISOString(), type: f.type, text });
      d.followUp = f.followUp || null;
      save(); closeModal(); render();
    },
  });
}

export function promiseModal(d, s) {
  modal('Promise to pay', `<form id="f" class="form-grid">
    ${field('Date promised', 'date', addDays(todayISO(), 3), { type: 'date' })}
    ${field('Amount', 'amount', r2(s.amountDueNow || d.payment).toFixed(2), { type: 'number', step: '0.01' })}
    ${field('Note', 'note', '', { cls: 'span2' })}
  </form>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Save promise</button>`,
    onMount: m => $('#ok', m).onclick = () => {
      const f = formData($('#f', m));
      (d.promises = d.promises || []).push({ id: uid('pr'), date: f.date, amount: f.amount, createdAt: new Date().toISOString(), note: f.note });
      (d.notes = d.notes || []).push({ id: uid('n'), date: new Date().toISOString(), type: 'promise', text: `Promised ${money(f.amount)} by ${fmtDate(f.date)}${f.note ? ' — ' + f.note : ''}` });
      d.followUp = addDays(f.date, 1);
      save(); closeModal(); render();
    },
  });
}

function adjustModal(d) {
  modal('Fee or adjustment', `<form id="f" class="form-grid">
    ${field('Type', 'type', 'fee', { options: [['fee', 'Add fee (repo, storage, misc)'], ['waive', 'Waive fees owed'], ['principal', 'Principal adjustment (+/−)']] })}
    ${field('Amount', 'amount', '', { type: 'number', step: '0.01' })}
    ${field('Date', 'date', todayISO(), { type: 'date' })}
    ${field('Note', 'note', '')}
  </form><p class="muted small">Principal adjustments: use a negative number to reduce the balance (e.g. a goodwill credit).</p>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Save</button>`,
    onMount: m => $('#ok', m).onclick = () => {
      const f = formData($('#f', m));
      if (!f.amount) return toast('Enter an amount');
      (d.adjustments = d.adjustments || []).push({ id: uid('a'), ...f });
      save(); closeModal(); render();
    },
  });
}

function insuranceModal(d) {
  const i = d.insurance || {}, g = d.gps || {};
  modal('Insurance & GPS', `<form id="f" class="form-grid">
    <h4 class="span2">Insurance</h4>
    ${field('Carrier', 'carrier', i.carrier || '')}${field('Policy #', 'policy', i.policy || '')}
    ${field('Agent phone', 'agentPhone', i.agentPhone || '')}${field('Expires', 'expires', i.expires || '', { type: 'date' })}
    ${field('Dealer listed as lienholder / loss payee', 'lienholderListed', !!i.lienholderListed, { type: 'checkbox', cls: 'span2' })}
    <h4 class="span2">GPS / starter interrupt</h4>
    ${field('Provider', 'provider', g.provider || '')}${field('Device serial', 'device', g.device || '')}
    ${field('Starter interrupt installed', 'starterInterrupt', !!g.starterInterrupt, { type: 'checkbox', cls: 'span2' })}
  </form>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Save</button>`,
    onMount: m => $('#ok', m).onclick = () => {
      const f = formData($('#f', m));
      d.insurance = { carrier: f.carrier, policy: f.policy, agentPhone: f.agentPhone, expires: f.expires, lienholderListed: f.lienholderListed };
      d.gps = { provider: f.provider, device: f.device, starterInterrupt: f.starterInterrupt };
      save(); closeModal(); render();
    },
  });
}

function statusModal(d) {
  modal('Change account status', `<form id="f" class="form-grid">
    ${field('Status', 'status', d.status, { options: [['active', 'Active'], ['repo', 'Repossessed'], ['chargeoff', 'Charged off'], ['bankruptcy', 'Bankruptcy'], ['paid', 'Paid off']] })}
    ${field('Date', 'date', todayISO(), { type: 'date' })}
    ${field('Note', 'note', '', { cls: 'span2' })}
  </form><p class="muted small">Marking a repo puts the vehicle back in inventory as "Repo" so you can recondition and resell it.</p>`, {
    actions: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Save</button>`,
    onMount: m => $('#ok', m).onclick = () => {
      const f = formData($('#f', m));
      const v = getVehicle(d.vehicleId);
      audit('status', `${d.status} → ${f.status}${f.note ? ' — ' + f.note : ''}`, d.id);
      d.status = f.status; d.statusDate = f.date;
      if (v) v.status = f.status === 'repo' ? 'repo' : f.status === 'active' || f.status === 'paid' ? 'sold' : v.status;
      (d.notes = d.notes || []).push({ id: uid('n'), date: new Date().toISOString(), type: 'note', text: `Status changed to ${f.status}${f.note ? ' — ' + f.note : ''}` });
      save(); closeModal(); render();
    },
  });
}

function payoffModal(d) {
  const draw = (m) => {
    const on = $('[name=asOf]', m).value || todayISO();
    const s = acct(d, on);
    const perDiem = d.interestMethod === 'fixed' ? 0 : r2(s.principal * d.apr / 100 / 365);
    $('#po', m).innerHTML = `<dl class="dl big"><dt>Principal</dt><dd>${money(s.principal)}</dd><dt>Interest to ${fmtDate(on)}</dt><dd>${money(s.interestOwed)}</dd><dt>Fees</dt><dd>${money(s.feesOwed)}</dd><dt><strong>Payoff</strong></dt><dd><strong>${money(s.payoff)}</strong></dd><dt>Per diem</dt><dd>${d.interestMethod === 'fixed' ? 'None — good until next due date' : money(perDiem) + '/day'}</dd></dl>`;
    return { s, on, perDiem };
  };
  modal('Payoff quote', `<form class="form-grid">${field('Payoff date', 'asOf', addDays(todayISO(), 0), { type: 'date' })}</form><div id="po"></div>`, {
    actions: `<button class="btn" data-close>Close</button><button class="btn primary" id="print">Print payoff letter</button>`,
    onMount: m => {
      draw(m);
      $('[name=asOf]', m).onchange = () => draw(m);
      $('#print', m).onclick = () => { const { s, on, perDiem } = draw(m); printPayoff(d, s, on, perDiem); };
    },
  });
}

// ---------------- Printables ----------------
export function letterhead() {
  const st = db().settings;
  return `<div class="ph"><div><h2>${esc(st.dealerName)}</h2><div>${esc(st.dealerAddress)}</div><div>${esc([st.dealerPhone, st.dealerEmail].filter(Boolean).join(' · '))}</div></div></div>`;
}
export function printReceipt(d, p) {
  const c = getCustomer(d.customerId) || {}, v = getVehicle(d.vehicleId) || {};
  const sNow = acct(d, p.date); invalidate();
  const a = sNow.allocations[p.id] || {};
  const by = p.by || currentUser();
  printHTML(`<div class="receipt">${letterhead()}<h3>Payment receipt #${p.receipt}</h3>
    <dl class="dl"><dt>Date</dt><dd>${fmtDate(p.date)}</dd><dt>Customer</dt><dd>${esc(custName(c))}</dd><dt>Account #</dt><dd>${d.number}</dd><dt>Vehicle</dt><dd>${esc(vehicleName(v))}<br>${esc(v.vin || '')}</dd>
    <dt>Method</dt><dd>${esc(p.method)}${p.ref ? ' · ' + esc(p.ref) : ''}</dd><dt><strong>Amount paid</strong></dt><dd><strong>${money(p.amount)}</strong></dd>
    ${p.pickup ? `<dt>Applied to</dt><dd>Deferred down payment (pickup)</dd>` : `<dt>Applied to fees</dt><dd>${money(a.fees)}</dd><dt>Applied to interest</dt><dd>${money(a.interest)}</dd><dt>Applied to principal</dt><dd>${money(a.principal)}</dd>`}
    <dt>Principal balance</dt><dd>${money(a.balanceAfter)}</dd><dt>Next payment due</dt><dd>${sNow.nextDue ? fmtDate(sNow.nextDue) + ' · ' + money(sNow.nextAmount) : '—'}</dd></dl>
    <p class="sig">Received by ${by ? esc(by) : '____________________'}</p><p class="small">Thank you for your payment.</p></div>`);
}
function printStatement(d) {
  const c = getCustomer(d.customerId) || {}, v = getVehicle(d.vehicleId) || {};
  const s = acct(d);
  const pays = [...(d.payments || [])].filter(p => !p.reversed).sort((a, b) => a.date.localeCompare(b.date));
  printHTML(`<div class="doc-print">${letterhead()}<h3>Account statement — ${fmtDate(todayISO())}</h3>
    <p><strong>${esc(custName(c))}</strong><br>${esc([c.address, c.city, c.state, c.zip].filter(Boolean).join(', '))}</p>
    <dl class="dl"><dt>Account #</dt><dd>${d.number}</dd><dt>Vehicle</dt><dd>${esc(vehicleName(v))} · ${esc(v.vin || '')}</dd><dt>Amount financed</dt><dd>${money(d.amountFinanced)} at ${d.apr}% APR</dd>
    <dt>Principal balance</dt><dd>${money(s.principal)}</dd><dt>Past due</dt><dd>${money(s.pastDue)}</dd><dt>Fees owed</dt><dd>${money(s.feesOwed)}</dd><dt>Next payment</dt><dd>${s.nextDue ? money(s.nextAmount) + ' due ' + fmtDate(s.nextDue) : '—'}</dd><dt>Payoff today</dt><dd>${money(s.payoff)}</dd></dl>
    <table class="tbl"><thead><tr><th>Date</th><th>Receipt</th><th class="num">Amount</th><th class="num">Interest</th><th class="num">Principal</th><th class="num">Balance</th></tr></thead><tbody>
    ${pays.map(p => { const a = s.allocations[p.id] || {}; return `<tr><td>${fmtDate(p.date)}</td><td>#${p.receipt}</td><td class="num">${money(p.amount)}</td><td class="num">${money(a.interest)}</td><td class="num">${money(a.principal)}</td><td class="num">${money(a.balanceAfter)}</td></tr>`; }).join('')}
    </tbody></table></div>`);
}
function printPayoff(d, s, on, perDiem) {
  const c = getCustomer(d.customerId) || {}, v = getVehicle(d.vehicleId) || {};
  printHTML(`<div class="doc-print">${letterhead()}<p>${fmtDate(todayISO())}</p><p><strong>${esc(custName(c))}</strong><br>${esc([c.address, c.city, c.state, c.zip].filter(Boolean).join(', '))}</p>
    <h3>Payoff letter — Account #${d.number}</h3><p>Vehicle: ${esc(vehicleName(v))}, VIN ${esc(v.vin || '')}</p>
    <p>The amount required to pay this account in full on <strong>${fmtDate(on)}</strong> is <strong>${money(s.payoff)}</strong>.</p>
    <dl class="dl"><dt>Principal</dt><dd>${money(s.principal)}</dd><dt>Interest</dt><dd>${money(s.interestOwed)}</dd><dt>Fees</dt><dd>${money(s.feesOwed)}</dd></dl>
    <p>${perDiem ? `If payment is received after that date, add ${money(perDiem)} per day.` : 'This amount is good until the next scheduled due date.'} Funds must be certified. The lien will be released and title mailed once payment clears.</p>
    <p class="sig">____________________<br>${esc(db().settings.dealerName)}</p></div>`);
}
export function printTIL(d) {
  const c = getCustomer(d.customerId) || {}, v = getVehicle(d.vehicleId) || {};
  const s = acct(d);
  printHTML(`<div class="doc-print">${letterhead()}<h3>Truth-in-Lending summary & payment schedule</h3>
    <p>${esc(custName(c))} · Account #${d.number} · ${esc(vehicleName(v))} · VIN ${esc(v.vin || '')}</p>
    <div class="til"><div><span>ANNUAL PERCENTAGE RATE</span><b>${d.apr.toFixed(2)}%</b></div><div><span>FINANCE CHARGE</span><b>${money(d.financeCharge)}</b></div><div><span>Amount Financed</span><b>${money(d.amountFinanced)}</b></div><div><span>Total of Payments</span><b>${money(d.totalOfPayments)}</b></div><div><span>Total Sale Price</span><b>${money(r2(d.totalOfPayments + (d.cashDown || 0) + (d.deferred || []).reduce((a, x) => a + x.amount, 0)))}</b></div></div>
    <p>${d.term} ${esc(FREQUENCIES[d.frequency]?.label.toLowerCase())} payments of ${money(d.payment)} beginning ${fmtDate(d.firstDue)}.</p>
    <table class="tbl"><thead><tr><th>#</th><th>Due</th><th class="num">Payment</th><th class="num">Balance</th></tr></thead><tbody>${s.schedule.map(x => `<tr><td>${x.n}</td><td>${fmtDate(x.due)}</td><td class="num">${money(x.payment)}</td><td class="num">${money(x.balance)}</td></tr>`).join('')}</tbody></table>
    <p class="small">This summary is for reference. The signed retail installment contract governs.</p></div>`);
}

// ---------------- Boot ----------------
function globalSearch() {
  const inp = $('#global-search');
  const box = $('#search-results');
  inp.addEventListener('input', () => {
    const q = inp.value.trim().toLowerCase();
    if (q.length < 2) { box.hidden = true; return; }
    const { deals, customers, vehicles } = db();
    const res = [];
    deals.forEach(d => { const c = getCustomer(d.customerId), v = getVehicle(d.vehicleId); if ([custName(c), c?.phone, v?.vin, String(d.number), v?.stock].join(' ').toLowerCase().includes(q)) res.push(`<a href="#/account/${d.id}"><b>${esc(custName(c))}</b><span>Acct #${d.number} · ${esc(vehicleName(v))}</span></a>`); });
    customers.filter(c => !deals.some(d => d.customerId === c.id)).forEach(c => { if ([custName(c), c.phone, c.email].join(' ').toLowerCase().includes(q)) res.push(`<a href="#/customer/${c.id}"><b>${esc(custName(c))}</b><span>Customer</span></a>`); });
    vehicles.filter(v => v.status !== 'sold').forEach(v => { if ([v.vin, v.stock, vehicleName(v)].join(' ').toLowerCase().includes(q)) res.push(`<a href="#/vehicle/${v.id}"><b>${esc(vehicleName(v))}</b><span>${esc(v.stock || '')} · ${esc(v.status)}</span></a>`); });
    box.innerHTML = res.slice(0, 8).join('') || '<div class="muted pad">No matches</div>';
    box.hidden = false;
  });
  box.addEventListener('click', () => { box.hidden = true; inp.value = ''; });
  document.addEventListener('click', e => { if (!e.target.closest('.search')) box.hidden = true; });
}

document.addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-href]');
  if (tr && !e.target.closest('a,button')) location.hash = tr.dataset.href;
});
$('#menu-toggle').addEventListener('click', () => document.body.classList.toggle('nav-open'));
window.addEventListener('hashchange', render);
globalSearch();

// ---------- PIN lock & who's working ----------
function staffList() { return String(db().settings.staff || '').split(',').map(x => x.trim()).filter(Boolean); }
function isUnlocked() { try { return sessionStorage.getItem('ihf.unlocked') === '1'; } catch { return true; } }
export function lockScreen() {
  const st = db().settings;
  const staff = staffList();
  if (!st.pinHash && !staff.length) return false;
  if (!st.pinHash && currentUser()) return false;
  if (st.pinHash && isUnlocked() && (!staff.length || currentUser())) return false;
  const wrap = document.createElement('div');
  wrap.className = 'lock';
  wrap.innerHTML = `<form class="lock-box"><div class="logo">$</div><h2>${esc(st.dealerName)}</h2>
    ${staff.length ? `<div class="field"><label>Who's working?</label><select name="user">${staff.map(n => `<option ${n === currentUser() ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>` : ''}
    ${st.pinHash ? `<div class="field"><label>PIN</label><input name="pin" type="password" inputmode="numeric" autocomplete="off" autofocus></div>` : ''}
    <button class="btn primary block">Open</button><p class="muted small center" id="lockmsg"></p></form>`;
  document.body.appendChild(wrap);
  wrap.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const f = formData(e.target);
    if (st.pinHash && (await hashPin(f.pin || '')) !== st.pinHash) { $('#lockmsg', wrap).textContent = 'Wrong PIN'; return; }
    try { sessionStorage.setItem('ihf.unlocked', '1'); if (f.user) sessionStorage.setItem('ihf.user', f.user); } catch { /* ignore */ }
    audit('sign in', f.user || ''); save();
    wrap.remove(); render();
  };
  setTimeout(() => (wrap.querySelector('input,select'))?.focus(), 50);
  return true;
}
export function lockNow() { try { sessionStorage.removeItem('ihf.unlocked'); sessionStorage.removeItem('ihf.user'); } catch { /* ignore */ } lockScreen(); }
let idleTimer;
function resetIdle() {
  clearTimeout(idleTimer);
  const mins = +db().settings.lockMinutes || 0;
  if (db().settings.pinHash && mins > 0) idleTimer = setTimeout(lockNow, mins * 60000);
}
['click', 'keydown', 'mousemove', 'touchstart'].forEach(ev => document.addEventListener(ev, resetIdle, { passive: true }));
$('#lock-btn')?.addEventListener('click', lockNow);

render();
lockScreen();
resetIdle();

// Cloud sync: refresh the screen when someone else changes data, but never while you're typing or in a form
let remoteTimer;
function remoteRender() {
  clearTimeout(remoteTimer);
  const busy = document.querySelector('.modal-backdrop, .lock') || (document.activeElement && document.activeElement.closest('#main') && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName));
  if (busy) { remoteTimer = setTimeout(remoteRender, 2000); return; }
  // Screens with forms you're filling in keep what you typed; they show new data next time they open
  if (/^#\/(import|new-deal|customer\/|vehicle\/|settings)/.test(location.hash)) { invalidate(); return; }
  invalidate(); render();
}
const chip = $('#cloud-chip');
window.addEventListener('ihf-cloud', (e) => {
  if (!chip) return;
  const map = { connecting: ['Connecting…', ''], syncing: ['Syncing…', ''], saving: ['Saving…', ''], synced: ['Synced', 'ok'], offline: ['Offline — will sync', 'warn'], error: ['Sync problem', 'bad'], 'signed-out': ['Signed out', 'warn'] };
  const [label, kind] = map[e.detail] || ['', ''];
  chip.textContent = label; chip.className = 'badge sync-chip ' + kind; chip.hidden = !label;
});
window.addEventListener('offline', () => window.dispatchEvent(new CustomEvent('ihf-cloud', { detail: 'offline' })));
if (inArtifact) {
  initDbSync({
    onChange: remoteRender,
    onNoAccess: () => {
      const w = document.createElement('div');
      w.className = 'lock';
      w.innerHTML = '<div class="lock-box"><div class="logo">$</div><h2>Editor access needed</h2><p class="muted">This dealership\'s accounts are private. Ask the owner to share the artifact with you as an Editor.</p></div>';
      document.body.appendChild(w);
    },
  });
  // Installed as a PC app: give it its own icon
  cap('desktop').then(dk => {
    if (!dk?.app?.dock) return;
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#1f5f4a'; g.beginPath(); g.roundRect(8, 8, 240, 240, 52); g.fill();
    g.fillStyle = '#fff'; g.font = 'bold 150px Inter, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('$', 128, 138);
    dk.app.dock.setIcon(c.toDataURL('image/png')).catch(() => {});
  });
} else if (cloudEnabled()) initCloud({ onChange: remoteRender });
autoSend().then(n => { if (n) { toast(`${n} reminders sent automatically`); render(); } });
setInterval(() => autoSend().then(n => n && render()), 60 * 60 * 1000);
