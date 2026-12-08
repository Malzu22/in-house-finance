# In-House Finance

A buy here pay here (BHPH) loan-servicing web app for independent car dealerships. It covers the full in-house financing cycle: desking the deal, opening the account, taking payments, chasing late accounts, sending reminders, and reporting on the portfolio.

Built after reviewing the leading BHPH systems (DealerCenter, Frazer, Wayne Reaves, AutoStar/ProMax, DealerSocket IDMS, AutoManager, Verifacto) and bringing their core features into one fast, no-install web app.

## Features

**Deal desk**
- Cash price, doc fee, sales tax (Texas 6.25% default), title/license, service contract, GAP, trade allowance and payoff
- Weekly, bi-weekly, semi-monthly or monthly terms; or set a fixed payment and the number of payments is worked out
- Pickup (deferred down) payments
- Truth-in-Lending box (APR, finance charge, amount financed, total of payments, total sale price)
- Payment-to-income check, front-end gross, advance vs. cost
- Prints a TIL summary and full payment schedule

**Upload a signed contract**
- Drop a retail installment contract PDF, a scanned PDF or a phone photo (scans are read with OCR); buyer, co-buyer, phone, email, address, VIN, year/make/model, APR, amount financed, payment, number of payments, frequency and dates are read from it
- Review, then the customer file and account are created and the PDF is attached

**Loan servicing**
- Daily simple-interest accrual; payments cover the installments due first (interest → principal), then late fees
- Past due amount, days late, next due, payoff by any date with per diem
- Automatic late fees (grace days, % of installment, min/max), fee waivers
- Payment reversal / NSF with fee, manual fees and principal adjustments
- Printable receipts, account statements and payoff letters
- Status: active, paid off (automatic), repossessed, charged off, bankruptcy

**Collections**
- Queue sorted by days late with aging buckets (current, 1–30, 31–60, 61–90, 90+)
- Promises to pay (kept/broken tracking), contact log, follow-up dates
- GPS / starter-interrupt info per account, one-tap call and text

**Automatic reminders**
- Before the due date, on the due date, and at chosen days late; insurance expiration notices
- Editable message templates with placeholders
- Send by text or email with one tap, or fully automatic through a webhook (Zapier, Make or n8n → Twilio SMS / Gmail)

**Servicing tools**
- Deferments / extensions (Texas: up to 3 months per deferment) with printable agreement; due-date changes to match paydays
- Repossession tracking (agent, fees, notice of sale, personal property), collateral sale with deficiency/surplus, charge-off and recoveries, reinstatement
- Correct contract terms (logged), payment coupons, bill of sale, paid-in-full / lien release letter, pickup-payment receipts
- Fixed-payment (precomputed) or simple-interest contracts; deal approval score on the desk

**Compliance built in**
- Texas late charge: only after 15 days past due, max 5%, once per installment (Fin. Code §348.107)
- Payments cover installments before late fees, so late fees never pyramid (16 CFR 444.4)

**Staff & security** — optional PIN lock with auto-lock, staff sign-in, audit log of every payment, reversal and change

**Insurance tracking** — carrier, policy, expiration, lienholder listed; lapsed/expiring alerts

**Customers & inventory** — full credit-app fields with references; inventory with cost, recon, price, days in stock; repos return to inventory

**Reports** — portfolio summary, aging, payments received and printable daily close, 8-week cash forecast, inventory, deal log, repos & charge-offs, credit-reporting export (Metro 2 status codes), audit log; CSV export

**Reminders in English or Spanish**, per customer; reminders catch up if the app wasn't opened on the exact day

**Documents** — attach contracts, IDs, proof of income, insurance cards, photos to each account

## Running it

No build step. Open it from GitHub Pages, or locally:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

## Data

Data is stored in the browser (localStorage + IndexedDB for documents) on the device you use. Use **Settings → Export backup** regularly; import the backup to move to another computer. Moving to a shared cloud database (e.g. Firebase) is the natural next step for multi-user, multi-device use.

## Setting up automatic texts/emails

1. In Zapier (or Make/n8n) create a **Catch Hook** trigger and copy its URL.
2. Add actions: Twilio **Send SMS** to `phone` with `message`, and/or Gmail **Send Email** to `email` with `subject` and `message`.
3. Paste the URL in **Settings → Automatic sending**, press **Send a test**, then turn on **Send reminders automatically**.

## Compliance

Defaults (tax rate, late fees, grace period) are starting points. Confirm them against your state's rules (Texas Finance Code ch. 348 for Texas motor vehicle installment sales) and your contract forms.

## Cloud sync (Firebase)

With Firebase set up, every computer, phone and staff login sees the same accounts, and changes appear live.

1. In the Firebase console: create a project, enable **Authentication → Email/Password**, add each person under **Users**, add your site under **Authentication → Settings → Authorized domains**, and create a **Firestore Database** (production mode).
2. Put your web app's `firebaseConfig` in `js/firebase-config.js`.
3. Put the staff emails in `firestore.rules` and publish them in **Firestore → Rules**.

The first time a browser that already has data signs in, it asks before uploading that data. Uploaded document files stay on the computer they were added on.
