// Builds today's reminder queue from account status and sends via SMS/email links or a webhook.
import { db, save, getCustomer, getVehicle, audit, uid } from './store.js';
import { serviceAccount, todayISO, daysBetween, addDays, fmtMoney, fmtDate } from './finance.js';

export function vehicleName(v) { return v ? [v.year, v.make, v.model].filter(Boolean).join(' ') : 'vehicle'; }

export function fillTemplate(tpl, ctx) {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => ctx[k] ?? '');
}

export function buildQueue(asOf = todayISO()) {
  const { deals, settings, reminderLog } = db();
  const sent = new Set(reminderLog.map(r => r.key));
  const items = [];
  for (const d of deals) {
    if (d.status !== 'active') continue;
    const c = getCustomer(d.customerId); if (!c) continue;
    const v = getVehicle(d.vehicleId);
    const s = serviceAccount(d, settings, asOf);
    if (s.paidOffDate) continue;
    const ctx = {
      first: c.firstName, last: c.lastName, dealer: settings.dealerName, phone: settings.dealerPhone,
      vehicle: vehicleName(v), days: s.daysLate, pastdue: fmtMoney(s.pastDue + s.feesOwed), payoff: fmtMoney(s.payoff),
    };
    const tpl = c.language === 'es' ? { ...settings.templates, ...settings.templatesEs } : settings.templates;
    const push = (type, key, extra) => {
      if (sent.has(key)) return;
      const c2 = { ...ctx, ...extra };
      items.push({ key, type, dealId: d.id, customer: c, phone: c.phone, email: c.email, lang: c.language || 'en', message: fillTemplate(tpl[type], c2), daysLate: s.daysLate });
    };
    // Upcoming — any time inside the window, so a day the app wasn't opened is not missed
    const until = s.nextDue ? daysBetween(asOf, s.nextDue) : -1;
    if (s.nextDue && s.pastDue <= 0.005 && until >= 1 && until <= +settings.remindDaysBefore) {
      push('upcoming', `${d.id}|upcoming|${s.nextDue}`, { amount: fmtMoney(s.nextAmount), due: fmtDate(s.nextDue) });
    }
    // Due today
    const dueToday = s.schedule.find(x => x.due === asOf);
    if (settings.remindOnDue && dueToday && s.pastDue > 0.005 && s.daysLate === 0) {
      push('due', `${d.id}|due|${asOf}`, { amount: fmtMoney(s.pastDue + s.feesOwed), due: fmtDate(asOf) });
    }
    // Late
    // Late — the highest step reached (e.g. 1, 5, 10 days); each step is sent once per late installment
    const steps = (settings.lateReminderDays || []).map(Number).filter(n => n > 0).sort((a, b) => a - b);
    const step = steps.filter(n => n <= s.daysLate).pop();
    if (s.daysLate > 0 && step) {
      const lateSince = addDays(asOf, -s.daysLate);
      push('late', `${d.id}|late|${lateSince}|${step}`, { amount: fmtMoney(s.pastDue + s.feesOwed), due: fmtDate(lateSince) });
    }
    // Insurance
    const exp = d.insurance?.expires;
    if (exp && daysBetween(asOf, exp) <= +settings.insuranceWarnDays) {
      push('insurance', `${d.id}|insurance|${exp}`, { date: fmtDate(exp) });
    }
  }
  return items;
}

export function smsLink(phone, msg) {
  const p = String(phone || '').replace(/[^\d+]/g, '');
  return `sms:${p}?&body=${encodeURIComponent(msg)}`;
}
export function mailLink(email, subject, msg) {
  return `mailto:${encodeURIComponent(email || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(msg)}`;
}

export function logSent(item, channel) {
  const state = db();
  audit('reminder', `${item.type} by ${channel}`, item.dealId);
  state.reminderLog.push({ id: uid('rl'), key: item.key, type: item.type, dealId: item.dealId, channel, date: new Date().toISOString(), message: item.message });
  const d = state.deals.find(x => x.id === item.dealId);
  if (d) (d.notes = d.notes || []).push({ id: Math.random().toString(36).slice(2), date: new Date().toISOString(), type: 'reminder', text: `${item.type} reminder sent by ${channel}: ${item.message}` });
  save();
}

export async function sendWebhook(items) {
  const { settings } = db();
  if (!settings.webhookUrl) throw new Error('Add a webhook URL in Settings first.');
  let ok = 0;
  for (const it of items) {
    const payload = {
      type: it.type, message: it.message, phone: it.phone || '', email: it.email || '',
      customer: `${it.customer.firstName} ${it.customer.lastName}`, accountId: it.dealId,
      subject: `${settings.dealerName} payment reminder`, dealer: settings.dealerName,
    };
    try {
      await fetch(settings.webhookUrl, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(payload) });
      logSent(it, 'automation'); ok++;
    } catch (e) { console.warn('Webhook failed', e); }
  }
  return ok;
}

// Called on start-up and hourly: sends the queue automatically when enabled.
export async function autoSend() {
  if (typeof window.claude?.use === 'function') return 0; // webhooks can't be reached from inside an artifact
  const { settings } = db();
  if (!settings.autoSendWebhook || !settings.webhookUrl) return 0;
  const q = buildQueue();
  if (!q.length) return 0;
  return sendWebhook(q);
}
