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
