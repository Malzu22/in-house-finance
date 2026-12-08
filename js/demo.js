// Sample data so every screen has something to show. Dates are relative to today.
import { db, save, uid } from './store.js';
import { deskDeal, todayISO, addDays, scheduleFor, serviceAccount } from './finance.js';

const people = [
  ['Carlos', 'Ramirez', '(210) 555-0142', 'carlos.r@example.com', 'Valero Refinery', 3400],
  ['Tasha', 'Williams', '(210) 555-0187', 'tasha.w@example.com', 'H-E-B', 2600],
  ['Ahmed', 'Hassan', '(210) 555-0123', 'ahmed.h@example.com', 'Uber / Lyft', 3000],
  ['Maria', 'Gonzalez', '(210) 555-0166', 'maria.g@example.com', 'Methodist Hospital', 3900],
  ['Derrick', 'Johnson', '(210) 555-0110', 'derrick.j@example.com', 'Amazon SAT2', 3100],
  ['Linh', 'Nguyen', '(210) 555-0199', 'linh.n@example.com', 'Nail salon owner', 4200],
  ['James', 'Carter', '(210) 555-0135', 'james.c@example.com', 'Construction', 2800],
  ['Sofia', 'Martinez', '(210) 555-0171', 'sofia.m@example.com', 'USAA call center', 3300],
];
const cars = [
  ['2016', 'Nissan', 'Altima', '1N4AL3AP0GC123451', 9800, 6200],
  ['2015', 'Toyota', 'Camry', '4T1BF1FK5FU123452', 11500, 7400],
  ['2017', 'Honda', 'Accord', '1HGCR2F33HA123453', 13900, 9100],
  ['2014', 'Chevrolet', 'Silverado', '1GCRCPEH4EZ123454', 16500, 11200],
  ['2018', 'Hyundai', 'Elantra', '5NPD84LF3JH123455', 10900, 6900],
  ['2016', 'Ford', 'Fusion', '3FA6P0H74GR123456', 9500, 5800],
  ['2013', 'Dodge', 'Charger', '2C3CDXBG1DH123457', 10500, 6600],
  ['2017', 'Kia', 'Optima', '5XXGT4L39HG123458', 11200, 7000],
  ['2019', 'Nissan', 'Sentra', '3N1AB7AP5KY123459', 12500, 8300],
  ['2015', 'Jeep', 'Grand Cherokee', '1C4RJEAG2FC123460', 15900, 10500],
];
// [monthsAgo, behavior] behavior: 'good' | 'late' | 'promise' | 'bad' | 'paidoff' | 'repo' | 'new'
const plans = [[10, 'good'], [7, 'late'], [5, 'good'], [12, 'promise'], [6, 'bad'], [14, 'paidoff'], [9, 'repo'], [1, 'new']];

export function loadDemo() {
  const state = db();
  const s = state.settings;
  if (s.dealerName === 'My Dealership') { s.dealerName = 'Demo Motors LLC'; s.dealerPhone = '(210) 555-0100'; s.dealerAddress = '1234 Military Dr W, San Antonio, TX'; }
  const today = todayISO();
  const vehicles = cars.map((c, i) => ({
    id: uid('v'), stock: 'A' + (101 + i), year: c[0], make: c[1], model: c[2], vin: c[3], price: c[4], cost: c[5],
    reconCost: 450, mileage: 90000 + i * 7311, color: ['Black', 'White', 'Silver', 'Gray', 'Blue'][i % 5],
    status: 'available', purchasedDate: addDays(today, -400 + i * 20), createdAt: new Date().toISOString(), demo: true,
  }));
  state.vehicles.push(...vehicles);

  people.forEach((p, i) => {
    const cust = {
      id: uid('c'), firstName: p[0], lastName: p[1], phone: p[2], email: p[3], employer: p[4], income: p[5],
      address: `${1200 + i * 37} ${['Culebra Rd', 'Bandera Rd', 'Marbach Rd', 'Potranco Rd'][i % 4]}`, city: 'San Antonio', state: 'TX', zip: '78251',
      timeOnJob: `${1 + i % 4} yrs`, residenceType: i % 2 ? 'Rent' : 'Own', prefersText: true,
      references: [{ name: 'Reference ' + (i + 1), phone: '(210) 555-01' + (50 + i), relation: 'Friend' }],
      createdAt: new Date().toISOString(), demo: true, language: i === 3 ? 'es' : 'en',
    };
    state.customers.push(cust);
    const v = vehicles[i];
    v.status = 'sold';
    const [monthsAgo, behavior] = plans[i];
    const contractDate = addDays(today, -Math.round(monthsAgo * 30.4));
    const frequency = i % 3 === 0 ? 'monthly' : i % 3 === 1 ? 'biweekly' : 'weekly';
    const term = frequency === 'monthly' ? 24 : frequency === 'biweekly' ? 52 : 104;
    const firstDue = addDays(contractDate, frequency === 'monthly' ? 30 : frequency === 'biweekly' ? 14 : 7);
    const input = { cashPrice: v.price, docFee: s.docFee, titleFees: s.titleFees, taxRate: s.taxRate, cashDown: 1500 + (i % 3) * 500, deferredDown: 0, apr: [18, 21, 24, 18, 24, 15, 21, 19.9][i], term, frequency };
    const calc = deskDeal(input);
    const deal = {
      id: uid('d'), number: ++state.counters.deal, customerId: cust.id, vehicleId: v.id, contractDate, firstDue, frequency, term,
      apr: input.apr, payment: calc.payment, amountFinanced: calc.amountFinanced, cashPrice: v.price, docFee: s.docFee, titleFees: s.titleFees,
      salesTax: calc.salesTax, cashDown: input.cashDown, serviceContract: 0, gap: 0, otherFees: 0, tradeAllowance: 0, tradePayoff: 0,
      totalOfPayments: calc.totalOfPayments, financeCharge: calc.financeCharge, status: 'active', interestMethod: i % 3 === 2 ? 'fixed' : 'simple', payments: [], adjustments: [], waivedFees: [],
      notes: [], promises: [], deferred: [], docIds: [], demo: true,
      gps: { device: i % 2 ? 'GPS-' + (7000 + i) : '', provider: i % 2 ? 'PassTime' : '', starterInterrupt: i % 2 === 1 },
      insurance: { carrier: ['Progressive', 'GEICO', 'State Farm', 'Allstate'][i % 4], policy: 'POL' + (88000 + i), expires: addDays(today, [120, 9, 200, -5, 60, 300, 40, 170][i]), lienholderListed: i !== 4 },
      createdAt: new Date().toISOString(),
    };
    const sched = scheduleFor(deal);
    const methods = ['Cash', 'Card', 'Cash', 'ACH', 'Money order'];
    let skipFrom = Infinity, lateBy = 0, stopAfter = Infinity;
    if (behavior === 'late') { skipFrom = sched.findIndex(x => x.due > addDays(today, -40)); }
    if (behavior === 'promise') { skipFrom = sched.findIndex(x => x.due > addDays(today, -20)); }
    if (behavior === 'bad') { skipFrom = sched.findIndex(x => x.due > addDays(today, -95)); }
    if (behavior === 'repo') { stopAfter = sched.findIndex(x => x.due > addDays(today, -120)); }
    if (behavior === 'good') lateBy = 0;
    sched.forEach((x, k) => {
      if (x.due > today || k >= skipFrom || k >= stopAfter) return;
      const pd = addDays(x.due, behavior === 'late' && k % 4 === 0 ? 3 : 0);
      if (pd > today) return;
      deal.payments.push({ id: uid('p'), date: pd, amount: x.payment, method: methods[k % methods.length], receipt: ++state.counters.receipt, ref: '' });
    });
    if (behavior === 'paidoff') {
      const pDate = addDays(today, -12);
      deal.payments = deal.payments.filter(p => p.date < pDate);
      const q = serviceAccount(deal, s, pDate);
      deal.payments.push({ id: uid('p'), date: pDate, amount: q.payoff, method: 'Cashier check', receipt: ++state.counters.receipt, ref: 'Payoff' });
      deal.status = 'paid';
    }
    if (behavior === 'repo') { deal.status = 'repo'; v.status = 'repo'; deal.notes.push({ id: uid('n'), date: addDays(today, -20) + 'T10:00:00', type: 'note', text: 'Vehicle recovered by repo agent. Customer notified.' }); }
    if (behavior === 'promise') deal.promises.push({ id: uid('pr'), date: addDays(today, 2), amount: deal.payment * 2, createdAt: addDays(today, -1) + 'T15:00:00' });
    if (behavior === 'bad') {
      deal.notes.push({ id: uid('n'), date: addDays(today, -6) + 'T11:20:00', type: 'call', text: 'Left voicemail. No answer at work number.' });
      deal.promises.push({ id: uid('pr'), date: addDays(today, -4), amount: deal.payment, createdAt: addDays(today, -9) + 'T12:00:00' });
      deal.followUp = today;
    }
    if (behavior === 'late') { deal.notes.push({ id: uid('n'), date: addDays(today, -3) + 'T09:40:00', type: 'text', text: 'Customer said he gets paid Friday.' }); deal.followUp = addDays(today, 1); }
    if (behavior === 'new') deal.deferred.push({ id: uid('df'), date: addDays(today, 5), amount: 500, paidDate: null });
    state.deals.push(deal);
  });
  // remaining inventory stays available
  save();
}

// Removes only the sample records (flagged demo, or the original sample customers / VINs)
const DEMO_VINS = new Set(cars.map(c => c[3]));
export function removeDemo() {
  const st = db();
  const isDemoCust = (c) => c.demo || /@example\.com$/.test(c.email || '');
  const custIds = new Set(st.customers.filter(isDemoCust).map(c => c.id));
  st.deals = st.deals.filter(d => !(d.demo || custIds.has(d.customerId)));
  st.customers = st.customers.filter(c => !custIds.has(c.id));
  st.vehicles = st.vehicles.filter(v => !(v.demo || DEMO_VINS.has(v.vin)) || st.deals.some(d => d.vehicleId === v.id));
  if (st.settings.dealerName === 'Demo Motors LLC') st.settings.dealerName = 'My Dealership';
  save();
}
