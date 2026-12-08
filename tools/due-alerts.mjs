// Daily payment alert report, run by a scheduled task.
// Usage: node tools/due-alerts.mjs <data-dir> [daysAhead=2] [YYYY-MM-DD]
// <data-dir> holds the artifact's exported collections: deals/, customers/, vehicles/, meta/ (one JSON file per record).
import fs from 'node:fs';
import path from 'node:path';
import { serviceAccount, addDays, daysBetween, fmtMoney, fmtDate, todayISO } from '../js/finance.js';

const [dir, daysArg, dateArg] = process.argv.slice(2);
if (!dir) { console.error('usage: node tools/due-alerts.mjs <data-dir> [daysAhead] [date]'); process.exit(1); }
const ahead = Number(daysArg ?? 2);
const today = dateArg || todayISO();

const readCol = (name) => {
  const d = path.join(dir, name);
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => {
    const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
    return j && typeof j.data === 'object' && j.data ? j.data : j;
  });
};
const deals = readCol('deals');
const customers = Object.fromEntries(readCol('customers').map(c => [c.id, c]));
const vehicles = Object.fromEntries(readCol('vehicles').map(v => [v.id, v]));
const settingsFile = path.join(dir, 'meta', 'settings.json');
let settings = { graceDays: 15, lateFeePct: 5, lateFeeMax: 0, insuranceWarnDays: 15 };
if (fs.existsSync(settingsFile)) { const j = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); settings = { ...settings, ...(j.data && typeof j.data === 'object' ? j.data : j) }; }

const name = (d) => { const c = customers[d.customerId] || {}; return [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Unknown'; };
const phone = (d) => (customers[d.customerId] || {}).phone || 'no phone';
const car = (d) => { const v = vehicles[d.vehicleId] || {}; return [v.year, v.make, v.model].filter(Boolean).join(' '); };

const target = addDays(today, ahead);
const dueSoon = [], dueToday = [], late = [], promises = [], insurance = [];
for (const d of deals) {
  if (d.status !== 'active') continue;
  const s = serviceAccount(d, settings, today);
  if (s.paidOffDate) continue;
  const inst = s.schedule.find(x => x.due === target);
  if (inst && s.pastDue <= 0.005) dueSoon.push({ d, amount: s.nextDue === target ? s.nextAmount : inst.payment, due: target });
  const todayInst = s.schedule.find(x => x.due === today);
  if (todayInst && s.pastDue > 0.005 && s.daysLate === 0) dueToday.push({ d, amount: s.pastDue + s.feesOwed });
  if (s.daysLate > 0) late.push({ d, days: s.daysLate, amount: s.pastDue + s.feesOwed });
  for (const p of d.promises || []) if (!p.kept && p.date === today) promises.push({ d, amount: p.amount });
  const exp = d.insurance?.expires;
  if (exp && daysBetween(today, exp) >= 0 && daysBetween(today, exp) <= ahead) insurance.push({ d, exp });
}
late.sort((a, b) => b.days - a.days);

const lines = [];
lines.push(`${settings.dealerName || 'In-House Finance'} — payment alerts for ${fmtDate(today)}`);
lines.push('');
lines.push(`Due in ${ahead} day${ahead === 1 ? '' : 's'} (${fmtDate(target)}): ${dueSoon.length}`);
dueSoon.forEach(x => lines.push(`- ${name(x.d)} (#${x.d.number}, ${car(x.d)}): ${fmtMoney(x.amount)} · ${phone(x.d)}`));
if (dueToday.length) { lines.push(''); lines.push(`Due today: ${dueToday.length}`); dueToday.forEach(x => lines.push(`- ${name(x.d)} (#${x.d.number}): ${fmtMoney(x.amount)} · ${phone(x.d)}`)); }
if (promises.length) { lines.push(''); lines.push(`Promises to pay due today: ${promises.length}`); promises.forEach(x => lines.push(`- ${name(x.d)} (#${x.d.number}): ${fmtMoney(x.amount)} · ${phone(x.d)}`)); }
if (late.length) { lines.push(''); lines.push(`Past due: ${late.length} account(s), ${fmtMoney(late.reduce((a, x) => a + x.amount, 0))}`); late.slice(0, 15).forEach(x => lines.push(`- ${name(x.d)} (#${x.d.number}): ${x.days} days late, ${fmtMoney(x.amount)} · ${phone(x.d)}`)); }
if (insurance.length) { lines.push(''); lines.push(`Insurance expiring: ${insurance.length}`); insurance.forEach(x => lines.push(`- ${name(x.d)} (#${x.d.number}): expires ${fmtDate(x.exp)}`)); }
if (!dueSoon.length && !dueToday.length && !promises.length && !late.length && !insurance.length) lines.push('Nothing due and no late accounts today.');

console.log(lines.join('\n'));
console.log('\nSUMMARY ' + JSON.stringify({ dueSoon: dueSoon.length, dueToday: dueToday.length, promises: promises.length, late: late.length, insurance: insurance.length, activeAccounts: deals.filter(d => d.status === 'active').length }));
