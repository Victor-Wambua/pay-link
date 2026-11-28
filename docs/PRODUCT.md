# Product definition

Pay Link lets a seller on WhatsApp or Instagram make a link or QR code for an amount, share it, and get paid by an
M-Pesa prompt on the buyer's own phone. This file is the product definition written before the code. Everything in
the "Assumptions" section is unvalidated: no real seller or buyer has been interviewed.

## Problem

A seller on WhatsApp or Instagram agrees a price in a chat, then collects money by sending a phone number, a till or
a paybill. What happens next is manual:

- The buyer types the number or the account wrong, or pays the wrong amount. The seller loses time finding out, and
  the buyer is out of pocket until it is sorted.
- The seller asks for a screenshot of the M-Pesa message and matches it by eye against the messages on their own
  phone. With forty chats open, a payment is missed or counted twice.
- Screenshots are easy to fake (an edited image, an old message re-sent). A seller who ships on a faked screenshot
  loses the goods and the money.
- The seller cannot tell "has not paid yet" from "paid and I missed it" from "will never pay" without scrolling
  through messages, and has no total for the day.

The failure is concrete: a one-person business loses a sale, or a parcel, because paying and checking are two
manual steps with a screenshot in between.

## Users and context

**Seller.** Runs a small business from a phone (clothes, shoes, food, beauty, resale). Android, often a mid-range or
older handset, mobile data that comes and goes, shared with family sometimes. Talks to buyers in English, Kiswahili
or a mix. May be the only person in the business; may have one helper. Not technical, does not read documentation,
and is wary of anything that looks like it holds their money.

**Buyer.** Has a Safaricom line and M-Pesa. Opens the link inside WhatsApp's in-app browser or Instagram's, on a
small screen, possibly with a poor connection. Wants two taps and a PIN. May distrust a link from a stranger: the
page must say who is asking, how much and for what, before asking for a number.

**Situation of use.** A chat on a phone, a printed QR on a shop counter or a parcel, a market stall. Power cuts and
patchy data are normal: a page that reloads halfway through a payment must not lose or repeat it.

## Jobs to be done

- As a seller, when I agree a price, I want to send one link so that the buyer pays the right amount to me without
  typing numbers.
- As a seller, when a buyer says they paid, I want to know for certain, without trusting a screenshot.
- As a seller, at the end of the day I want to know what came in and what needs my attention.
- As a buyer, I want to see who I am paying and how much, approve once, and keep proof that I paid.

## Core flows

### 1. Seller signs in

Happy path: pick my name, enter a six-digit PIN, land on today's figures.
Failure paths: wrong PIN (tries left shown), lockout with back-off, session idle on a shared phone (locks, PIN to
resume), no connection (message says so, nothing is lost).

### 2. Create and share a link

Happy path: amount (fixed, or buyer-chosen between a minimum and a maximum), description of at most 40 characters,
optional quantity, expiry, single-use or multi-use, an internal reference only the seller sees. Then a short URL,
a QR code, a Share on WhatsApp button and a Copy button.
Failure paths: amount not a whole number or over the seller's limit (message beside the field, input kept),
description too long (counter, input kept), offline (cannot create, says so), same form submitted twice (one link).

### 3. Buyer pays

Happy path: open the link, see seller name (marked "unverified seller" in this demo), description and amount, enter
their own number, tap Pay, approve the prompt, see "Confirming" and then "Paid" with a receipt.
Failure paths: link expired, already paid (single-use), being paid by someone else right now, link switched off or
under review, amount outside the allowed range, wrong number format, buyer cancels the prompt, no response, the
wrong PIN, not enough balance, payment service unreachable, buyer reloads halfway through (the same payment is
shown again, not a second prompt), gateway asks for review (never shown as paid; buyer told not to pay again and
given a reference).

### 4. Receipt and verification

Happy path: after payment the buyer gets a receipt page they can save, print or share. It carries a verify code and
a QR. The seller, or anyone, enters the code and sees whether it is a genuine paid link, for what amount, to which
seller, without seeing the buyer's number.
Failure paths: code mistyped (says "not found", does not say how close it was), many wrong guesses (rate limited),
code for a payment that did not succeed (never verifies).

### 5. Seller dashboard and end of day

Happy path: today's collected total, number paid, success rate, links with status (active, paid, expired), recent
payments, outcome breakdown, repeat buyers (only those who opted in), a needs-attention list, CSV export with masked
numbers, and Close the day, which freezes that day's figures.
Failure paths: payments still waiting when closing (refused, with a count), a payment that arrives after the close
(shown as "after close", the frozen figures do not change), needs-review payments (plain next steps, never counted as
collected).

## Scope

In scope: PIN sign-in for a seller (owner) and one kind of helper (assistant); payment links with the options above;
QR rendered locally; WhatsApp share link; public buyer page; receipts and verification; link reporting; dashboard,
CSV and day close; an append-only audit log; an installable app shell for the seller.

## Non-goals, with reasons

- **Holding or moving money.** Pay Link never holds funds. The gateway talks to M-Pesa and the money goes to the
  seller's own till or paybill. Holding money is a regulated activity.
- **Refunds.** No refund exists in the gateway contract. If a payment must be returned, the seller does it
  themselves in M-Pesa (reverse the transaction in the M-Pesa app or Safaricom's reversal process). The needs-attention
  list names the payments where that may be needed (a second payment on a single-use link, for example).
- **Split payments** between several sellers or instalments.
- **Real seller identity verification.** The seller's display name is set by the deployment owner and shown as
  "unverified seller". A real service would need business registration checks.
- **Real SMS or email.** Nothing is sent to the buyer or seller outside the app.
- **Tax receipts.** A Pay Link receipt proves an M-Pesa payment happened. It is not a tax invoice.

## Assumptions and risks (all unvalidated)

| #   | Assumption or risk                                                                                   | How to validate with real users                                                          |
| --- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| A1  | Sellers will prefer a link to sending a till number.                                                 | Interview eight sellers; watch them collect five real payments each way.                 |
| A2  | Buyers will open an unfamiliar link and trust a page that shows seller name, amount and description. | Moderated test with ten buyers; ask when they would stop and why.                        |
| A3  | WhatsApp's in-app browser runs the app and the page is usable one-handed.                            | Test on three real handsets and both WhatsApp and Instagram in-app browsers.             |
| A4  | A six-digit PIN is acceptable to sellers on a shared phone.                                          | Watch how sellers store and share the PIN; ask what they use today.                      |
| A5  | The verify code is understood as "proof", more than a screenshot.                                    | Ask sellers to verify five real and five edited receipts and see which they believe.     |
| A6  | Sellers will check "needs attention" daily.                                                          | Measure how long items sit before action in a pilot.                                     |
| R1  | A stranger could create a lookalike link or QR and pass it as the seller's.                          | Test with buyers whether they check the seller name; see THREATS.md.                     |
| R2  | Seller PINs are guessable (six digits).                                                              | Rate limits and lockout reduce online guessing; a stronger credential is on the roadmap. |

## Success measures (hypotheses, nothing measured yet)

- Time for a seller to create and share a link: under 30 seconds once signed in (target).
- Time for a buyer to go from opening the link to the prompt: under 20 seconds (target).
- Screenshots requested per sale: zero.
- Payments the seller cannot explain at the end of the day: zero.
- Needs-attention items older than one day: zero.

## Regulatory and ethical notes

This is not legal advice; confirm with a professional.

- **Data Protection Act, 2019 (Kenya).** Collect the minimum: the buyer's number is needed to send the prompt. It is
  kept as a keyed hash and a masked copy; the full number is held encrypted for at most two hours, only while a
  payment may need re-sending, and deleted when the payment settles. The hash is cleared after 24 hours unless the
  buyer ticked the opt-in to be recognised as a repeat buyer. A buyer can delete their number from the receipt page.
  Every trace of a number is cleared after 13 months (an assumption, to match typical business record-keeping; confirm with a
  professional). The payment record itself, which holds no number, is kept as a money record.
- **Consent.** Repeat-buyer recognition is off unless the buyer ticks a plain-language box for that payment.
- **Fair treatment.** The buyer page says clearly who is asking, how much and what for. It never uses countdown
  pressure, never hides a cancel path and never pre-ticks consent.
- **No claim of production readiness.** A real shop needs its own till or paybill and Safaricom's Daraja Go Live.
  The demo uses a mock gateway; no real money moves. See the README for what is real and what is simulated.
