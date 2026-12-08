// Finance engine: deal math, amortization, simple-interest servicing, aging.
// All money values are numbers in dollars; rounded to cents with r2().

export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export const FREQUENCIES = {
  weekly: { label: 'Weekly', perYear: 52 },
  biweekly: { label: 'Bi-weekly', perYear: 26 },
  semimonthly: { label: 'Semi-monthly', perYear: 24 },
  monthly: { label: 'Monthly', perYear: 12 },
};

// ---------- Dates (local, date-only, ISO yyyy-mm-dd) ----------
export function todayISO() {
  const d = new Date();
  return toISO(d);
}
export function toISO(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
export function parseISO(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}
export function addDays(iso, n) {
  const d = parseISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}
export function daysBetween(a, b) {
  // b - a in whole days
  const ms = parseISO(b) - parseISO(a);
  return Math.round(ms / 86400000);
}
function addMonthsClamped(iso, months, anchorDay) {
  const d = parseISO(iso);
  const target = new Date(d.getFullYear(), d.getMonth() + months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(anchorDay, last));
  return toISO(target);
}

// Due date of installment i (0-based)
export function dueDate(firstDue, frequency, i) {
  const anchor = parseISO(firstDue).getDate();
  switch (frequency) {
    case 'weekly': return addDays(firstDue, 7 * i);
    case 'biweekly': return addDays(firstDue, 14 * i);
    case 'semimonthly': {
      // two payments a month, ~15 days apart, keeping the anchor pattern
      const months = Math.floor(i / 2);
      const base = addMonthsClamped(firstDue, months, anchor);
      return i % 2 === 0 ? base : addDays(base, 15);
    }
    default: return addMonthsClamped(firstDue, i, anchor);
  }
}

// ---------- Payment / deal math ----------
export function paymentAmount(principal, apr, n, frequency) {
  const k = FREQUENCIES[frequency]?.perYear || 12;
  const i = apr / 100 / k;
  if (n <= 0) return 0;
  if (i === 0) return Math.ceil((principal / n) * 100) / 100;
  const pmt = (principal * i) / (1 - Math.pow(1 + i, -n));
  return Math.ceil(pmt * 100) / 100;
}

// Solve number of payments for a target payment amount
export function termForPayment(principal, apr, payment, frequency) {
  const k = FREQUENCIES[frequency]?.perYear || 12;
  const i = apr / 100 / k;
  if (payment <= 0) return 0;
  if (i === 0) return Math.ceil(principal / payment);
  if (payment <= principal * i) return Infinity;
  return Math.ceil(-Math.log(1 - (principal * i) / payment) / Math.log(1 + i));
}

/**
 * Desk a deal. Input fields (numbers): cashPrice, docFee, titleFees, serviceContract, gap,
 * otherFees, tradeAllowance, tradePayoff, cashDown, deferredDown (sum), taxRate (%),
 * apr, term, frequency.
 */
export function deskDeal(d) {
  const price = +d.cashPrice || 0;
  const trade = +d.tradeAllowance || 0;
  const taxable = Math.max(0, price - trade);
  const salesTax = r2(taxable * ((+d.taxRate || 0) / 100));
  const totalCashPrice = r2(price + (+d.docFee || 0) + salesTax + (+d.titleFees || 0) +
    (+d.serviceContract || 0) + (+d.gap || 0) + (+d.otherFees || 0));
  const netTrade = trade - (+d.tradePayoff || 0);
  const totalDown = r2((+d.cashDown || 0) + (+d.deferredDown || 0) + Math.max(0, netTrade));
  const negativeEquity = Math.max(0, -netTrade);
  const amountFinanced = r2(totalCashPrice + negativeEquity - (+d.cashDown || 0) - (+d.deferredDown || 0) - Math.max(0, netTrade));
  const n = Math.max(1, Math.round(+d.term || 1));
  const apr = +d.apr || 0;
  const payment = paymentAmount(amountFinanced, apr, n, d.frequency);
  const sched = amortize(amountFinanced, apr, n, d.frequency, payment);
  const totalOfPayments = r2(sched.reduce((s, x) => s + x.payment, 0));
  const financeCharge = r2(totalOfPayments - amountFinanced);
  const totalSalePrice = r2(totalOfPayments + totalDown);
  return { salesTax, totalCashPrice, totalDown, amountFinanced, payment, totalOfPayments, financeCharge, totalSalePrice, n, apr, lastPayment: sched.length ? sched[sched.length - 1].payment : 0 };
}

// Precomputed (periodic-rate) amortization table — used for TIL disclosures & schedule view.
export function amortize(principal, apr, n, frequency, payment) {
  const k = FREQUENCIES[frequency]?.perYear || 12;
  const i = apr / 100 / k;
  let bal = principal;
  const rows = [];
  for (let p = 0; p < n; p++) {
    const interest = r2(bal * i);
    let pmt = payment;
    let princ = r2(pmt - interest);
    if (p === n - 1 || princ > bal) { princ = r2(bal); pmt = r2(princ + interest); }
    bal = r2(bal - princ);
    rows.push({ n: p + 1, payment: pmt, interest, principal: princ, balance: bal });
    if (bal <= 0) break;
  }
  return rows;
}

// Due date of installment i after deferments (extensions) and due-date changes
export function adjustedDue(deal, i) {
  let periods = 0, days = 0;
  for (const c of deal.scheduleChanges || []) {
    if (i < c.fromIdx) continue;
    if (c.type === 'defer') periods += +c.periods || 0;
    else if (c.type === 'shift') days += +c.days || 0;
  }
  return addDays(dueDate(deal.firstDue, deal.frequency, i + periods), days);
}

export function scheduleFor(deal) {
  const rows = amortize(deal.amountFinanced, deal.apr, deal.term, deal.frequency, deal.payment);
  let cum = 0;
  return rows.map((r, i) => {
    cum = r2(cum + r.payment);
    return { ...r, due: adjustedDue(deal, i), cumulative: cum };
  });
}

/**
 * Service an account as of a date by replaying its history with daily simple interest.
 * deal: { amountFinanced, apr, term, frequency, payment, firstDue, contractDate,
 *         payments:[{id,date,amount,method,reversed}], adjustments:[{id,date,type,amount,note}],
 *         waivedFees:[installmentIndex] }
 * settings: { graceDays, lateFeePct, lateFeeMax, lateFeeMin }
 * Adjustment types: 'fee' (adds a misc fee), 'waive' (removes owed fees), 'principal' (+/- principal),
 *                   'nsf' (adds NSF fee).
 */
export function serviceAccount(deal, settings, asOf = todayISO()) {
  const sched = scheduleFor(deal);
  const fixed = deal.interestMethod === 'fixed';
  const daily = fixed ? 0 : (deal.apr || 0) / 100 / 365;
  const grace = +settings.graceDays || 0;
  const waived = new Set(deal.waivedFees || []);

  let principal = deal.amountFinanced;
  let interestOwed = 0;
  let feesOwed = 0;
  let paidToInstallments = 0;
  let lastDate = deal.contractDate || deal.firstDue;
  let totalInterestPaid = 0, totalFeesPaid = 0, totalPrincipalPaid = 0, totalPaid = 0;
  const allocations = {};
  const feeLog = [];

  const events = [];
  (deal.payments || []).filter(p => !p.reversed && p.date <= asOf)
    .forEach(p => events.push({ date: p.date, kind: 'pay', order: 2, p }));
  (deal.adjustments || []).filter(a => a.date <= asOf)
    .forEach(a => events.push({ date: a.date, kind: 'adj', order: 1, a }));
  sched.forEach((s, idx) => {
    const check = addDays(s.due, grace + 1);
    if (check <= asOf) events.push({ date: check, kind: 'late', order: 0, idx });
    // Fixed-payment (precomputed) contracts earn each installment's scheduled interest on its due date
    if (fixed && s.due <= asOf) events.push({ date: s.due, kind: 'earn', order: -1, idx });
  });
  events.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order);

  const accrueTo = (date) => {
    if (date > lastDate && principal > 0) {
      interestOwed = r2(interestOwed + principal * daily * daysBetween(lastDate, date));
    }
    if (date > lastDate) lastDate = date;
  };

  let paidOffDate = null;
  for (const ev of events) {
    accrueTo(ev.date);
    if (ev.kind === 'earn') {
      if (!paidOffDate && principal > 0.004) interestOwed = r2(interestOwed + sched[ev.idx].interest);
    } else if (ev.kind === 'late') {
      if (paidOffDate) continue;
      const s = sched[ev.idx];
      if (paidToInstallments + 0.005 < s.cumulative && !waived.has(ev.idx)) {
        let fee = r2(s.payment * ((+settings.lateFeePct || 0) / 100));
        if (+settings.lateFeeMin) fee = Math.max(fee, +settings.lateFeeMin);
        if (+settings.lateFeeMax) fee = Math.min(fee, +settings.lateFeeMax);
        fee = r2(fee);
        if (fee > 0) { feesOwed = r2(feesOwed + fee); feeLog.push({ date: ev.date, installment: ev.idx + 1, amount: fee }); }
      }
    } else if (ev.kind === 'adj') {
      const a = ev.a, amt = +a.amount || 0;
      if (a.type === 'fee' || a.type === 'nsf') feesOwed = r2(feesOwed + amt);
      else if (a.type === 'waive') feesOwed = r2(Math.max(0, feesOwed - amt));
      else if (a.type === 'principal') principal = r2(principal + amt);
    } else if (ev.kind === 'pay') {
      // Installments due by this date are covered first, late fees only from any extra.
      // This keeps an unpaid late fee from making the next payment "late" (no fee pyramiding, 16 CFR 444.4).
      let amt = r2(ev.p.amount);
      totalPaid = r2(totalPaid + amt);
      let dueToDate = 0;
      for (const x of sched) { if (x.due <= ev.date) dueToDate = x.cumulative; else break; }
      const instPart = Math.min(amt, Math.max(0, r2(dueToDate - paidToInstallments)));
      let toInt = 0, toPrin = 0;
      const payInstallment = (cash) => {
        const i1 = Math.min(cash, interestOwed); interestOwed = r2(interestOwed - i1); cash = r2(cash - i1);
        const p1 = Math.min(cash, principal); principal = r2(principal - p1); cash = r2(cash - p1);
        toInt = r2(toInt + i1); toPrin = r2(toPrin + p1);
        return cash;
      };
      let left = r2(amt - instPart) + payInstallment(instPart);
      const toFees = Math.min(left, feesOwed); left = r2(left - toFees); feesOwed = r2(feesOwed - toFees);
      amt = payInstallment(left);
      const overpay = amt;
      totalFeesPaid = r2(totalFeesPaid + toFees); totalInterestPaid = r2(totalInterestPaid + toInt); totalPrincipalPaid = r2(totalPrincipalPaid + toPrin);
      paidToInstallments = r2(paidToInstallments + (ev.p.amount - toFees));
      allocations[ev.p.id] = { fees: r2(toFees), interest: r2(toInt), principal: r2(toPrin), overpay: r2(overpay), balanceAfter: principal };
      if (principal <= 0.004 && interestOwed <= 0.004 && feesOwed <= 0.004 && !paidOffDate) paidOffDate = ev.date;
    }
  }
  accrueTo(asOf);

  // Contractual status
  let scheduledToDate = 0, nextIdx = -1, firstUnpaidIdx = -1;
  for (let i = 0; i < sched.length; i++) {
    if (sched[i].due <= asOf) scheduledToDate = sched[i].cumulative;
    if (firstUnpaidIdx < 0 && paidToInstallments + 0.005 < sched[i].cumulative) firstUnpaidIdx = i;
  }
  for (let i = 0; i < sched.length; i++) if (sched[i].due > asOf) { nextIdx = i; break; }
  const pastDue = paidOffDate ? 0 : r2(Math.max(0, scheduledToDate - paidToInstallments));
  let daysLate = 0;
  if (!paidOffDate && firstUnpaidIdx >= 0 && sched[firstUnpaidIdx].due <= asOf) {
    daysLate = daysBetween(sched[firstUnpaidIdx].due, asOf);
  }
  const payoff = paidOffDate ? 0 : r2(principal + interestOwed + feesOwed);
  const next = nextIdx >= 0 ? sched[nextIdx] : null;
  // Amount needed by the next due date: past due + next installment (net of any prepayment)
  const creditAhead = r2(Math.max(0, paidToInstallments - scheduledToDate));
  const nextAmount = next ? r2(Math.max(0, next.payment - creditAhead)) : 0;
  const paymentsMade = sched.filter(s => paidToInstallments + 0.005 >= s.cumulative).length;

  return {
    principal: r2(Math.max(0, principal)), interestOwed, feesOwed, payoff, pastDue, daysLate,
    nextDue: next ? next.due : null, nextAmount, amountDueNow: r2(pastDue + feesOwed),
    paidOffDate, totalPaid, totalInterestPaid, totalFeesPaid, totalPrincipalPaid,
    paymentsMade, paymentsLeft: Math.max(0, sched.length - paymentsMade),
    allocations, feeLog, schedule: sched, bucket: agingBucket(daysLate, paidOffDate),
  };
}

export function agingBucket(daysLate, paidOff) {
  if (paidOff) return 'paid';
  if (daysLate <= 0) return 'current';
  if (daysLate <= 30) return '1-30';
  if (daysLate <= 60) return '31-60';
  if (daysLate <= 90) return '61-90';
  return '90+';
}
export const BUCKETS = ['current', '1-30', '31-60', '61-90', '90+'];

// Expected collections between two dates (scheduled installments) across accounts
export function scheduledBetween(deal, from, to) {
  return scheduleFor(deal).filter(s => s.due >= from && s.due <= to).reduce((s, x) => s + x.payment, 0);
}

export function fmtMoney(n) {
  return (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}
export function fmtDate(iso) {
  if (!iso) return '—';
  return parseISO(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
