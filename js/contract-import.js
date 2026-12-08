// Reads an uploaded retail installment contract (PDF) and pulls out the fields needed
// to open a customer file and an account. Text PDFs work best; scanned images need manual entry.
const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load PDF reader'));
    document.head.appendChild(s);
  });
}

export async function pdfText(arrayBuffer) {
  await loadScript(PDFJS);
  const pdfjs = window.pdfjsLib;
  pdfjs.GlobalWorkerOptions.workerSrc = WORKER;
  const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise;
  let out = '';
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    // rebuild lines using y positions
    const lines = {};
    tc.items.forEach(it => {
      const y = Math.round(it.transform[5]);
      (lines[y] = lines[y] || []).push({ x: it.transform[4], s: it.str });
    });
    Object.keys(lines).sort((a, b) => b - a).forEach(y => {
      out += lines[y].sort((a, b) => a.x - b.x).map(i => i.s).join(' ') + '\n';
    });
    out += '\n';
  }
  return out;
}

const money = (s) => s ? Number(String(s).replace(/[$,\s]/g, '')) : undefined;
const MONEY = '\\$?[ \\t]*([0-9]{1,3}(?:,?[0-9]{3})*(?:\\.[0-9]{2}))';

function find(text, labels, valueRe = MONEY) {
  for (const l of labels) {
    const re = new RegExp(l + '[^\\n$0-9]{0,40}' + valueRe, 'i');
    const m = text.match(re);
    if (m) return m[1];
  }
  return undefined;
}

function toISODate(s) {
  if (!s) return undefined;
  const m = s.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (!m) return undefined;
  let y = +m[3]; if (y < 100) y += 2000;
  return `${y}-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
}

// OCR for scanned contracts and photos (Tesseract, runs in the browser)
const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
export async function ocrFile(file, onProgress = () => {}) {
  await loadScript(TESS);
  const images = [];
  if (file.type === 'application/pdf') {
    await loadScript(PDFJS);
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER;
    const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    for (let p = 1; p <= Math.min(pdf.numPages, 4); p++) {
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width; canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      images.push(canvas);
    }
  } else images.push(file);
  const worker = await window.Tesseract.createWorker('eng', 1, { logger: m => m.status === 'recognizing text' && onProgress(Math.round(m.progress * 100)) });
  let text = '';
  for (let i = 0; i < images.length; i++) {
    const { data } = await worker.recognize(images[i]);
    text += data.text + '\n';
  }
  await worker.terminate();
  return text;
}

export function extractContract(text) {
  const t = text.replace(/ /g, ' ');
  const r = {};
  const vin = t.match(/\b([A-HJ-NPR-Z0-9]{17})\b/);
  if (vin) r.vin = vin[1];

  const ymm = t.match(/\b(19[89]\d|20[0-4]\d)\s+([A-Z][A-Za-z\-]+)\s+([A-Z0-9][A-Za-z0-9\-]+(?:\s[A-Z0-9][A-Za-z0-9\-]+)?)/);
  if (ymm) { r.year = ymm[1]; r.make = ymm[2]; r.model = ymm[3]; }

  const STOP = /^(co-?buyer|co|address|phone|date|seller|dealer|and|street|city|vin|email)$/i;
  const nameAfter = (re) => {
    const m = t.match(re); if (!m) return null;
    const words = [];
    for (const w of m[1].split(/[ \t]+/)) { if (STOP.test(w.replace(/[:]/g, '')) || /:$/.test(w)) break; words.push(w); if (words.length === 4) break; }
    return words.length >= 2 ? words : null;
  };
  const buyer = nameAfter(/(?:^|[^-])\b(?:Buyer(?:'s)?(?: Name)?|Purchaser|Borrower)[ \t]*[:\-]?[ \t]*([A-Z][^\n]{2,60})/);
  if (buyer) { r.firstName = buyer[0]; r.lastName = buyer.slice(1).join(' '); }
  const cob = nameAfter(/Co-?[ \t]?Buyer(?: Name)?[ \t]*[:\-]?[ \t]*([A-Z][^\n]{2,60})/);
  if (cob) r.coBuyer = cob.join(' ');

  const phone = t.match(/\(?\b(\d{3})\)?[\s\.\-]?(\d{3})[\s\.\-](\d{4})\b/);
  if (phone) r.phone = `(${phone[1]}) ${phone[2]}-${phone[3]}`;
  const email = t.match(/[\w.+-]+@[\w-]+\.[\w.]+/);
  if (email) r.email = email[0];
  const addr = t.match(/\b(\d{2,6}\s+[A-Za-z0-9 .]+?(?:St|Street|Rd|Road|Ave|Avenue|Dr|Drive|Ln|Lane|Blvd|Way|Ct|Court|Pkwy|Hwy|Trl|Loop|Cir)\b\.?[^\n]{0,60})/i);
  if (addr) r.address = addr[1].split(/\s{2,}|\bPhone\b|\(\d{3}\)|\S+@/i)[0].trim();

  const apr = t.match(/ANNUAL\s+PERCENTAGE\s+RATE[\s\S]{0,120}?(\d{1,2}(?:\.\d{1,3})?)\s*%/i) || t.match(/\bAPR\b[^\d]{0,20}(\d{1,2}(?:\.\d{1,3})?)\s*%/i);
  if (apr) r.apr = +apr[1];

  // Federal TIL box: labels on one line, values on the next, same order
  const lines = t.split('\n');
  const order = [['apr', /ANNUAL\s+PERCENTAGE\s+RATE/i], ['financeCharge', /FINANCE\s+CHARGE/i], ['amountFinanced', /Amount\s+Financed/i], ['totalOfPayments', /Total\s+of\s+Payments/i], ['totalSalePrice', /Total\s+Sale\s+Price/i]];
  for (let i = 0; i < lines.length - 1; i++) {
    const present = order.filter(([, re]) => re.test(lines[i])).map(([k, re]) => [k, lines[i].search(re)]).sort((a, b) => a[1] - b[1]);
    if (present.length >= 3) {
      const nums = (lines[i + 1].match(/\d[\d,]*\.\d{1,3}/g) || []).map(x => Number(x.replace(/,/g, '')));
      if (nums.length >= present.length) { present.forEach(([k], j) => { r['til_' + k] = nums[j]; }); break; }
    }
  }
  r.amountFinanced = money(find(t, ['Amount\\s+Financed']));
  r.financeCharge = money(find(t, ['Finance\\s+Charge']));
  r.totalOfPayments = money(find(t, ['Total\\s+of\\s+Payments']));
  r.cashPrice = money(find(t, ['Cash\\s+Price(?:\\s+of\\s+Vehicle)?', 'Vehicle\\s+Price', 'Selling\\s+Price']));
  r.cashDown = money(find(t, ['Cash\\s+Down\\s+Payment', 'Down\\s+Payment']));
  r.docFee = money(find(t, ['Documentary\\s+Fee', 'Doc(?:ument)?\\s+Fee']));
  r.salesTax = money(find(t, ['Sales\\s+Tax']));

  const num = t.match(/(?:Number\s+of\s+Payments|No\.\s+of\s+Payments)[^\d]{0,30}(\d{1,3})/i) || t.match(/\b(\d{1,3})\s+(?:weekly|bi-?weekly|semi-?monthly|monthly)\s+payments/i);
  if (num) r.term = +num[1];
  const pay = t.match(/(?:Amount\s+of\s+(?:Each\s+)?Payments?|Payment\s+Amount)[^\n$\d]{0,30}\$?\s*([\d,]+\.\d{2})/i) || t.match(/payments\s+of\s+\$?\s*([\d,]+\.\d{2})/i);
  if (pay) r.payment = money(pay[1]);

  if (/bi-?weekly|every\s+(?:two|2)\s+weeks/i.test(t)) r.frequency = 'biweekly';
  else if (/semi-?monthly|twice\s+a\s+month/i.test(t)) r.frequency = 'semimonthly';
  else if (/\bweekly\b/i.test(t)) r.frequency = 'weekly';
  else if (/\bmonthly\b/i.test(t)) r.frequency = 'monthly';

  const first = t.match(/(?:First\s+Payment(?:\s+Due)?(?:\s+Date)?|beginning|starting)[^\d]{0,25}(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/i);
  if (first) r.firstDue = toISODate(first[1]);
  const cdate = t.match(/(?:Contract\s+Date|Date\s+of\s+(?:Sale|Contract))[^\d]{0,25}(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/i);
  if (cdate) r.contractDate = toISODate(cdate[1]);

  ['apr', 'financeCharge', 'amountFinanced', 'totalOfPayments'].forEach(k => { if (r['til_' + k] != null) r[k] = r['til_' + k]; delete r['til_' + k]; });
  delete r.til_totalSalePrice;
  Object.keys(r).forEach(k => (r[k] === undefined || Number.isNaN(r[k])) && delete r[k]);
  return r;
}

// ---------------- Claude reads the contract (artifact mode) ----------------
import { askClaudeJSON, claudeImageLimit } from './platform.js';

// A deal packet can run 30+ pages (contract, credit application, buyer's order, title forms, disclosures).
// Read the text of every page, score each page for what we need, and send Claude the best ones.
const PAGE_SIGNS = [
  [/ANNUAL\s+PERCENTAGE\s+RATE/i, 10], [/Amount\s+Financed/i, 6], [/Retail\s+Installment/i, 6], [/Itemization/i, 5], [/Total\s+of\s+Payments/i, 4],
  [/Date\s+of\s+Birth|\bD\.?\s?O\.?\s?B\b|Birth\s*date/i, 9], [/Credit\s+Application|Applicant/i, 5], [/Driver'?s?\s+Licen[cs]e|\bDL\s*(#|No)/i, 7],
  [/Employer|Monthly\s+Income|Time\s+(on|at)\s+(job|address)/i, 3], [/Buyer'?s\s+Order|Bill\s+of\s+Sale|Purchase\s+Agreement/i, 4],
  [/Odometer/i, 2], [/\b[A-HJ-NPR-Z0-9]{17}\b/, 2], [/Deferred\s+Down|Pick-?up\s+Payment/i, 4], [/Insurance/i, 1],
];
function scorePage(text) {
  const t = text || '';
  let score = PAGE_SIGNS.reduce((a, [re, w]) => a + (re.test(t) ? w : 0), 0);
  if (t.replace(/\s/g, '').length < 250) score += 4;   // little text: likely a scan, ID card or photo
  return score;
}
async function renderPage(page) {
  const vp0 = page.getViewport({ scale: 1 });
  const scale = Math.min(2.2, 1600 / Math.max(vp0.width, vp0.height));
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.88));
}
async function pdfPagesAsImages(file, maxPages, onStatus = () => {}) {
  await loadScript(PDFJS);
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER;
  const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    if (p % 5 === 1) onStatus(`Scanning page ${p} of ${pdf.numPages}…`);
    const page = await pdf.getPage(p);
    let text = '';
    try { const tc = await page.getTextContent(); text = tc.items.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim(); } catch { /* scanned page */ }
    pages.push({ n: p, text, score: scorePage(text) });
  }
  // The best pages, by score, become images (kept in page order)
  const ranked = [...pages].sort((a, b) => b.score - a.score || a.n - b.n);
  const picked = ranked.slice(0, maxPages).sort((a, b) => a.n - b.n);
  const images = [];
  for (const pg of picked) { onStatus(`Preparing page ${pg.n}…`); images.push(await renderPage(await pdf.getPage(pg.n))); }
  // Text of the most useful pages, within the size Claude can take in one request
  let budget = 150000, text = '';
  for (const pg of ranked) {
    if (!pg.text || pg.score <= 0 && text) continue;
    const chunk = `--- Page ${pg.n} ---\n${pg.text}\n\n`;
    if (chunk.length > budget) continue;
    budget -= chunk.length; pg.inText = true;
  }
  text = pages.filter(pg => pg.inText).map(pg => `--- Page ${pg.n} ---\n${pg.text}`).join('\n\n');
  return { images, imagePages: picked.map(pg => pg.n), text, pages: pdf.numPages, textPages: pages.filter(pg => pg.inText).length };
}

const FIELDS = `{
  "buyer": {"firstName": "", "lastName": "", "address": "street only", "city": "", "state": "2-letter", "zip": "", "phone": "", "email": "", "dob": "YYYY-MM-DD", "dl": "driver's license number", "dlState": "2-letter", "employer": "", "employerPhone": "", "monthlyIncome": 0, "timeOnJob": "", "residenceType": "Rent|Own|Family|Other", "housingPayment": 0},
  "coBuyer": {"name": "", "phone": ""},
  "vehicle": {"vin": "17 characters", "year": "", "make": "", "model": "", "trim": "", "color": "", "mileage": 0, "newOrUsed": "new|used"},
  "contractDate": "YYYY-MM-DD",
  "firstDue": "YYYY-MM-DD (first installment due date)",
  "frequency": "weekly|biweekly|semimonthly|monthly",
  "term": 0, "payment": 0, "finalPayment": 0,
  "apr": 0, "financeCharge": 0, "amountFinanced": 0, "totalOfPayments": 0, "totalSalePrice": 0,
  "cashPrice": 0, "docFee": 0, "salesTax": 0, "titleFees": 0, "serviceContract": 0, "gap": 0, "otherFees": 0,
  "tradeAllowance": 0, "tradePayoff": 0, "cashDown": 0,
  "deferredDown": [{"date": "YYYY-MM-DD", "amount": 0}],
  "charges": [{"label": "exact wording of the line", "amount": 0, "kind": "cashPrice|salesTax|docFee|govFees|inventoryTax|serviceContract|gap|other", "page": 0}],
  "credits": [{"label": "", "amount": 0, "kind": "cashDown|tradeAllowance|rebate|other", "page": 0}],
  "interestMethod": "simple|fixed",
  "lateCharge": "the late charge terms as written",
  "seller": "dealer name on the contract",
  "references": [{"name": "", "phone": "", "relation": ""}],
  "sources": {"dob": "page number it came from", "dl": "page number", "apr": "page number"},
  "notes": ["anything unclear, hand-written, crossed out, missing, or numbers that don't add up"],
  "confidence": "high|medium|low"
}`;

/** Ask Claude to read a contract file (PDF or photo). Returns the parsed fields. */
export async function readContractWithClaude(file, onStatus = () => {}) {
  const maxImages = await claudeImageLimit();
  let images = [], text = '', pages = 1, imagePages = [], textPages = 0;
  if (file.type === 'application/pdf') {
    onStatus('Opening the document…');
    ({ images, text, pages, imagePages, textPages } = await pdfPagesAsImages(file, Math.max(0, Math.min(maxImages, 10)), onStatus));
  } else if (file.type.startsWith('image/')) {
    if (!maxImages) throw new Error('This view cannot send images to Claude — upload the PDF instead.');
    images = [file];
  } else throw new Error('Upload a PDF or a photo of the contract.');
  if (!images.length && text.replace(/\s/g, '').length < 80) throw new Error('No readable pages — try a PDF or a clearer photo.');
  onStatus(`Claude is reading ${pages > 1 ? pages + ' pages' : 'the contract'}…`);
  const prompt = `You are reading the paperwork for a car sale with in-house financing (buy here pay here), for a dealership's records. It may be just the retail installment contract, or a whole deal packet (${pages} page${pages > 1 ? 's' : ''}): contract, credit application, buyer's order, title and odometer forms, a copy of the driver's license, insurance, disclosures. Gather the fields from ALL of it — for example the date of birth and driver's license number are usually on the credit application or the license copy, not on the contract. ${images.length ? `The ${images.length} image(s) are page${images.length > 1 ? 's' : ''} ${imagePages.length ? imagePages.join(', ') : '1'} of ${pages}, in that order.` : ''}${text.trim() ? ` Below is the text layer of ${textPages && textPages < pages ? `the ${textPages} most relevant pages` : 'the pages'}, each marked with its page number; use it to confirm numbers, and trust the images for layout, checked boxes and handwriting.` : ''}

Extract the fields below. Rules:
- Use only what the contract shows. Never guess: use null for anything not on it.
- Money and rates are plain numbers (no $ , or %). Dates are YYYY-MM-DD. The VIN is exactly 17 characters with no I, O or Q — read it carefully.
- "payment" is the regular installment amount; "finalPayment" is the last one if the schedule shows a different amount; "term" is the number of payments.
- Read the Truth-in-Lending box: ANNUAL PERCENTAGE RATE, FINANCE CHARGE, Amount Financed, Total of Payments, Total Sale Price.
- From the itemization of amount financed: cash price, documentary fee, sales tax, title/license/registration fees, service contract, GAP, other charges, trade-in allowance and payoff, cash down payment, and any deferred (pickup) down payments with their dates.
- In "charges", list EVERY charge line of the itemization of amount financed / purchase agreement / buyer's order, one entry per line, however small — license, registration, title, plate transfer, inspection, emissions, state or county fees, dealer inventory tax, doc fee, sales tax, service contract, GAP, accessories, negative equity, anything else. kind "govFees" = any title, license, registration, plate, inspection or other state/county fee; "inventoryTax" = dealer's vehicle inventory tax. In "credits", list each cash down payment, trade-in allowance, rebate or other credit. Don't count the same line twice when a form repeats it.
- Before answering, add up all charges + trade payoff − all credits − deferred down payments and compare with the Amount Financed. If they don't match, look again for lines you missed or double-counted, and fix the lists. If they still don't match, say so in "notes".
- interestMethod: "simple" if it says simple interest / interest computed on the daily unpaid balance; "fixed" if it is a precomputed (add-on / Rule of 78 / precomputed) contract; null if unclear.
- Do not include Social Security numbers anywhere in the reply.
- Put anything uncertain or inconsistent in "notes", and set "confidence".

Reply with only this JSON object:
${FIELDS}
${text.trim() ? `\nPDF text layer:\n"""\n${text.slice(0, 60000)}\n"""` : ''}`;
  const data = await askClaudeJSON(prompt, images.length ? { images } : {});
  if (!data || typeof data !== 'object') throw new Error('Claude\'s answer could not be read — try again.');
  applyLines(data);
  // Second look: if the lines still don't add up to the amount financed, ask Claude to find the difference
  const gap = itemizationGap(data);
  if (gap !== null && Math.abs(gap) >= 0.01 && Math.abs(gap) < 5000) {
    onStatus('Double-checking the itemization…');
    try {
      const fix = await askClaudeJSON(`You are re-checking the itemization of a vehicle retail installment contract / deal packet. The amount financed shown is ${money2(data.amountFinanced)}. These charge lines were found:
${(data.charges || []).map(c => `- ${c.label}: ${money2(c.amount)} (${c.kind})`).join('\n') || '(none)'}
Trade payoff: ${money2(data.tradePayoff || 0)}. Credits:
${(data.credits || []).map(c => `- ${c.label}: ${money2(c.amount)} (${c.kind})`).join('\n') || '(none)'}
Deferred down payments: ${money2((data.deferredDown || []).reduce((a, x) => a + (+x.amount || 0), 0))}.
Charges + trade payoff − credits − deferred down = ${money2(+data.amountFinanced - gap)}, which is ${money2(Math.abs(gap))} ${gap > 0 ? 'LESS' : 'MORE'} than the amount financed.
Look at the pages again${images.length ? ' (images attached)' : ''} and find the line(s) that explain the ${money2(Math.abs(gap))} difference: a missed fee (inspection, plate, state or county fee, inventory tax, etc.), a line counted twice, or a misread amount.
Reply with only JSON: {"add": [{"label": "", "amount": 0, "kind": "govFees|inventoryTax|docFee|salesTax|serviceContract|gap|other", "page": 0}], "remove": ["exact label of a line that should not be counted"], "fixAmount": [{"label": "", "amount": 0}], "explanation": ""}. Use empty lists if you can't find it; never invent a line to force the total.
${text.trim() ? `\nPDF text layer:\n"""\n${text.slice(0, 60000)}\n"""` : ''}`, images.length ? { images } : {});
      if (fix && typeof fix === 'object') {
        const before = JSON.stringify(data.charges);
        data.charges = (data.charges || []).filter(c => !(fix.remove || []).includes(c.label));
        (fix.fixAmount || []).forEach(fa => { const c = data.charges.find(x => x.label === fa.label); if (c && isFinite(+fa.amount)) c.amount = +fa.amount; });
        (fix.add || []).forEach(a => { if (a && a.label && isFinite(+a.amount) && +a.amount) data.charges.push({ ...a, amount: +a.amount, secondLook: true }); });
        if (JSON.stringify(data.charges) !== before) {
          applyLines(data);
          (data.notes = Array.isArray(data.notes) ? data.notes : []).push('Second look: ' + (fix.explanation || 'adjusted the itemization lines') + ((fix.add || []).length ? ' (added: ' + fix.add.map(a => `${a.label} ${money2(a.amount)}`).join(', ') + ')' : ''));
        }
      }
    } catch (e) { console.warn('second look failed', e); }
  }
  return { data, text };
}

const money2 = (n) => '$' + (+n || 0).toFixed(2);
// Totals per box, worked out from the individual lines Claude listed
function applyLines(d) {
  const ch = Array.isArray(d.charges) ? d.charges.filter(c => c && isFinite(+c.amount) && +c.amount) : [];
  const cr = Array.isArray(d.credits) ? d.credits.filter(c => c && isFinite(+c.amount) && +c.amount) : [];
  if (!ch.length) return;
  d.charges = ch.map(c => ({ ...c, amount: +c.amount }));
  d.credits = cr.map(c => ({ ...c, amount: +c.amount }));
  const sum = (list, kinds) => Math.round(list.filter(c => kinds.includes(c.kind)).reduce((a, c) => a + c.amount, 0) * 100) / 100;
  const price = sum(d.charges, ['cashPrice']);
  if (price) d.cashPrice = price;
  d.salesTax = sum(d.charges, ['salesTax']);
  d.docFee = sum(d.charges, ['docFee']);
  d.titleFees = sum(d.charges, ['govFees']);
  d.serviceContract = sum(d.charges, ['serviceContract']);
  d.gap = sum(d.charges, ['gap']);
  d.otherFees = sum(d.charges, ['inventoryTax', 'other']);
  if (d.credits.length) {
    d.cashDown = sum(d.credits, ['cashDown']);
    d.tradeAllowance = sum(d.credits, ['tradeAllowance']);
    const rebates = sum(d.credits, ['rebate', 'other']);
    if (rebates) d.otherFees = Math.round((d.otherFees - rebates) * 100) / 100;
  }
}
// Amount financed minus what the lines add up to (null when it can't be checked)
export function itemizationGap(d) {
  if (!isFinite(+d.amountFinanced) || !+d.amountFinanced || !(+d.cashPrice)) return null;
  const n = (k) => +d[k] || 0;
  const dd = (Array.isArray(d.deferredDown) ? d.deferredDown : []).reduce((a, x) => a + (+x.amount || 0), 0);
  const total = n('cashPrice') + n('docFee') + n('salesTax') + n('titleFees') + n('serviceContract') + n('gap') + n('otherFees') - n('tradeAllowance') + n('tradePayoff') - n('cashDown') - dd;
  return Math.round((n('amountFinanced') - total) * 100) / 100;
}
