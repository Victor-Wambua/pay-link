# UX review

A written review against section 6 of the quality bar, by the builder, from the screenshots in `docs/screenshots/` and
from using the app. It is not a usability test: no seller or buyer has used it. The lead's independent pass in a real
Chrome is recorded in `docs/ACCEPTANCE.md`.

Screenshots: `docs/screenshots/<screen>-<width>-<light|dark>.png` for the nine widths (320, 360, 390, 412, 768, 1024, 1280,
1440, 1920), and `docs/screenshots/states/` for states at 390 px. `docs/screenshots/MANIFEST.txt` lists every file with its size.

## 1. Nielsen's ten heuristics

| #   | Heuristic                                              | Where it is met                                                                                                                                                                                                                                           | Where it is weak                                                                                                                     |
| --- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Visibility of system status                            | Buyer page: Sending, No answer yet, Check your phone (with a countdown from the server's clock), Confirming, Paid (`states/waiting-light.png`, `confirming-light.png`, `paid-light.png`). Seller: Waiting and Confirming marks in every list.             | The countdown is a bar plus text; there is no sound or vibration when a prompt arrives.                                              |
| 2   | Match with the real world                              | "Check your phone", "M-Pesa receipt", "Unverified seller", amounts as `KES 1,500`, times in Nairobi time. A tag with a punched hole stands for a price.                                                                                                   | "Single-use" and "multi-use" are internal words; the form explains them with one line each ("One buyer pays, then the link closes"). |
| 3   | User control and freedom                               | Try again after a cancel or failure keeps the number; Switch off a link; Not yet on the day close; Cancel in every dialog.                                                                                                                                | A buyer cannot cancel a prompt from the page (the gateway has no cancel call); the page says to cancel it on the phone.              |
| 4   | Consistency and standards                              | One button style per role (primary, secondary, quiet, danger), one table style, one status mark with a word and a shape.                                                                                                                                  | The seller's bottom bar becomes a top bar from 768 px: standard, but different.                                                      |
| 5   | Error prevention                                       | The amount and quantity fields drop non-digits; a description counter; a single-use link cannot be paid twice; the same tap twice makes one payment; closing a day needs confirmation and says it cannot be undone; the sandbox needs an acknowledgement. | The note on a decision is required but its length limit (3 to 120) is only said in the hint.                                         |
| 6   | Recognition rather than recall                         | Reuse a recent link; "Make another like this"; the verify code is typeable in any case with or without the hyphen.                                                                                                                                        | The seller must remember which chat a link was for; the optional note helps but is not required.                                     |
| 7   | Flexibility and efficiency                             | Share goes straight to WhatsApp with the message typed; Tab and Enter complete the buyer flow (`docs/evidence/keyboard-order.txt`).                                                                                                                       | No keyboard shortcuts on the seller screens, and no bulk actions.                                                                    |
| 8   | Aesthetic and minimalist design                        | The buyer page asks for one number (two on an open-amount link) and shows the tag above it.                                                                                                                                                               | The Today screen holds eight sections. On a phone it is long (`today-390-light.png`); the most important figure is first.            |
| 9   | Help users recognise, diagnose and recover from errors | Errors sit next to the field, say what to do, keep the input, and move focus to the field (`states/pay-form-error-light.png`, `link-new-errors-light.png`). Gateway trouble says "as far as we know you have not been charged" and what to do next.       | Server messages for rare codes (for example `rate_limited`) are in English only and not yet in the strings module.                   |
| 10  | Help and documentation                                 | A "Try this" path in demo mode; hints under every field; plain next steps under each needs-attention reason.                                                                                                                                              | There is no help page. A real product would need one in Kiswahili and English.                                                       |

## 2. Task success: steps counted

Steps are taps or entries after the app is open. "Hypothesis" times are guesses to be tested, not measurements.

| Flow                                    | Steps                                                                                                                                       | Hypothesis                |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Seller signs in (owner is pre-selected) | Type 6 digits, tap Sign in: **2**                                                                                                           | 10 s                      |
| Seller makes and shares a link          | From Links: New link, type what it is for, type the amount, Make the link, Share on WhatsApp: **5**; the single-use default needs no choice | Under 30 s once signed in |
| Buyer pays                              | Type the number, tap Pay, approve on the phone: **2 in the app, 1 on the phone**                                                            | Under 20 s to the prompt  |
| Buyer gets proof                        | Open your receipt: **1**                                                                                                                    | 5 s                       |
| Seller checks a receipt                 | Check a receipt, type the code, Check the code: **3**                                                                                       | 20 s                      |
| Seller closes the day                   | Today, Close the day, Yes: **3**                                                                                                            | 10 s                      |
| Owner decides a payment under review    | Open it from Needs attention, choose, write a note, Save, confirm: **5**                                                                    | 1 minute                  |

## 3. States

Every state below is designed and has a screenshot (390 px, light; the buyer states also in dark under the same name with
`-dark`).

| State                  | Screen                                                                                 | Screenshot                                                                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First use              | Links with no links; Payments empty; Today at zero; sign-in                            | `states/links-empty-light.png`, `payments-empty-light.png`, `today-empty-light.png`, `login-light.png`                                                                           |
| Loading                | A plain "Loading" line; no spinner that moves layout                                   | visible for a moment on every screen; not captured                                                                                                                               |
| Error (field)          | Buyer's number and amount, link form                                                   | `states/pay-form-error-light.png`, `link-new-errors-light.png`                                                                                                                   |
| Error (service)        | No answer yet; payment did not go through; needs review                                | `states/no-answer-light.png`, `failed-light.png`, `needs-review-light.png`                                                                                                       |
| Offline                | Notice at the bottom of the buyer page, Pay disabled with a reason                     | `states/offline-light.png`                                                                                                                                                       |
| Success                | Paid; receipt; genuine paid link                                                       | `states/paid-light.png`, `receipt-390-light.png`, `verify-390-light.png`                                                                                                         |
| Partial                | Confirming (answered but not yet verified); seller-confirmed                           | `states/confirming-light.png`                                                                                                                                                    |
| Long text              | A 40-character description; a long seller name                                         | `states/link-long-text-light.png`                                                                                                                                                |
| Very many items        | 28 links in a list                                                                     | `states/links-many-light.png`                                                                                                                                                    |
| Zero results           | Payments for a day with none                                                           | `states/payments-zero-results-light.png`                                                                                                                                         |
| Session expiry         | The lock screen                                                                        | `states/locked-light.png`                                                                                                                                                        |
| Link problems          | Claimed, paid, switched off, on hold, expired, full, not found                         | `states/link-claimed-light.png`, `link-paid-light.png`, `link-off-light.png`, `link-held-light.png`, `link-expired-light.png`, `link-full-light.png`, `link-not-found-light.png` |
| Cancelled, no response | The buyer cancelled; the prompt timed out                                              | `states/cancelled-light.png`, `timed-out-light.png`                                                                                                                              |
| Decisions              | The owner's decision form; the close-day confirmation; report a link; delete my number | `states/payment-needs-review-light.png`, `close-day-confirm-light.png`, `report-light.png`, `receipt-forget-light.png`                                                           |
| Preferences            | Forced colours, print, 200 % text, landscape, reduced motion                           | `states/pay-forced-colors-light.png`, `receipt-print-light.png`, `pay-text-200-light.png`, `pay-landscape-light.png`, `waiting-reduced-motion-light.png`                         |

Not screenshotted: the sandbox buyer page (it needs the sandbox gateway address; it is covered by `test/sandbox.test.ts` on the server
and described in the README), and the update bar (covered by `unit/sw-update.dom.test.ts`).

## 4. Content design

- Sentences are short and concrete: "Do not pay again. Show this reference to the seller, who will check their M-Pesa messages and tell you."
- No exclamation marks, no filler ("seamless", "powerful", "effortless"): `grep -n '!' web/src/strings.ts` finds no exclamation mark in the copy.
- Amounts are `KES 1,250` with tabular figures; the currency is a small label in front of large figures on money screens. Times are
  Nairobi time with the zone named wherever a time is kept (receipts, payment detail). Days are written out ("Sat, 28 Nov 2026").
- Errors say what happened and what to do, next to the field. A gateway problem never says "failed" when the outcome is unknown.
- One voice: plain, second person for buyers and sellers, no jargon. "Gateway" does not appear on the buyer's screens ("the payment service").
- All copy is in `web/src/strings.ts` and layouts tolerate text about 40 % longer (buttons wrap; the header and tables were
  checked at 320 px and at 200 % text size, `states/pay-text-200-light.png`).

## 5. Forms

| Rule                                                | Result                                                                                                                                                                                                                             |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visible labels, hints, no placeholder-as-label      | Met: every field has a visible label and a hint under it; there are no placeholders.                                                                                                                                               |
| Inline validation on blur and on submit             | Buyer's number validates on blur and submit; the link form validates on submit with the server's field-level message.                                                                                                              |
| Input preserved on error                            | Met: both forms keep what was typed; the buyer's number survives "Try again" (not in the sandbox, where the buyer types their own number every time).                                                                              |
| Focus moves to the first invalid field              | Met: buyer form and link form; `e2e/core.spec.ts` and `test/links.test.ts` check the field names.                                                                                                                                  |
| Correct `inputmode`, `autocomplete`, `enterkeyhint` | Numbers use `inputmode="numeric"` and `enterkeyhint`; the PIN is `autocomplete="current-password"`; the buyer's number is `tel-national` (and `off` in the sandbox so a browser never fills a number that will get a real prompt). |
| Never ask for data that is not used                 | The buyer gives one number (and an amount on an open link). Name, email and address are not asked for.                                                                                                                             |
| Sensible defaults                                   | Single-use, no expiry, the owner pre-selected on sign-in. Nothing is pre-ticked (the repeat-buyer box starts unticked).                                                                                                            |

## 6. Feedback and safety

- Every action acknowledges at once: buttons disable while working; Copy says "Link copied" (and announces it); a decision shows
  "Decision recorded".
- Destructive or irreversible actions say their consequence: Close the day ("You cannot reopen a day"), Delete my number ("You cannot undo
  this"), Save decision (repeats the choice and what it means).
- Double submit is impossible at three levels: the button disables, the same `checkout_key` returns the same payment, and the server refuses
  a second open payment from the same number on a link.

## 7. Information hierarchy

Buyer page: the seller and what it is for, then the price in large type, then one field and one button. Today: the collected figure first,
then counts, then what needs attention, then lists. The `KES` label is small and the figure large, so numbers lead. Secondary actions
(Report this link, Delete my number, Lock) are quiet.

## 8. Not template-made: checklist

| Check                                   | Result                                                                                                                                                                                                                                                                                    |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No centred gradient hero                | Met: no gradients anywhere.                                                                                                                                                                                                                                                               |
| No row of three identical rounded cards | Met: the only repeated block is the data table.                                                                                                                                                                                                                                           |
| No pill badges everywhere               | Met: status is a word with a small shape, in text, not in a pill.                                                                                                                                                                                                                         |
| No emoji or dingbats as decoration      | Met: the only glyphs are status shapes (check, cross, !) that are `aria-hidden` and paired with a word.                                                                                                                                                                                   |
| No soft shadow on everything            | Met: no shadows; hairline borders.                                                                                                                                                                                                                                                        |
| No stock icon rows                      | Met: one logo (a price tag) and no icon set.                                                                                                                                                                                                                                              |
| No purple-to-blue gradient              | Met.                                                                                                                                                                                                                                                                                      |
| A point of view                         | A shop counter: warm paper, a price tag with a punched hole for the buyer's page, a double rule under the figure on Today, dotted receipt edge, one display serif and one system sans, tabular figures, one accent (burnt orange), a designed dark palette (`docs/evidence/contrast.md`). |
| Real tables for data                    | Links, payments, outcomes and repeat buyers are `<table>` with captions and header scope.                                                                                                                                                                                                 |

## 9. Accessibility in this review

Automated: 84 axe audits, zero serious or critical (`docs/evidence/axe.json`). Keyboard: the buyer flow and the seller sign-in were completed
with the keyboard alone (`e2e/security.spec.ts`; Tab order in `docs/evidence/keyboard-order.txt`). Contrast is computed for every pair in both
themes (`docs/evidence/contrast.md`). Screen readers were **not** run.

## 10. Findings from this review, and what was done

| Finding                                                                                                         | Severity      | Fixed                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------- |
| At 390 px the brand wrapped to two lines and the Lock and Sign out buttons broke mid-word                       | Blocking      | Yes: the header no longer shows the signed-in name on a phone (it stays for screen readers), buttons do not wrap            |
| Table headers broke mid-word ("TIM E", "AMOU NT") at 390 px                                                     | Blocking      | Yes: headers do not wrap, first columns do not wrap on phones                                                               |
| The demo notice appeared after the page and pushed it down (layout shift 0.08 on the buyer page)                | Minor         | Yes: the buyer page brings its notices with the link, other public pages show them below the content; layout shift is now 0 |
| A `Permissions-Policy` feature that current Chrome no longer recognises printed a console warning on every page | Minor         | Yes: removed (found by the CI run, which uses a newer Chromium than the builder's)                                          |
| axe best-practice "page content should be contained by landmarks" for the demo notice                           | Minor         | Yes: notices are a labelled `aside`                                                                                         |
| Full-page screenshots showed the fixed bottom bar in the middle of the page                                     | Documentation | Yes: the script sets it static for the capture                                                                              |
| Weakness: a seller learns of a payment under review only by opening the app                                     | Open          | See "What I would change" in `docs/DECISIONS.md`                                                                            |
| Weakness: no Kiswahili                                                                                          | Open          | Copy is ready for it; no translation exists                                                                                 |
| Not examined: how a real WhatsApp or Instagram in-app browser renders the pages                                 | Open          | Checked at narrow widths and in Chromium only (README, "What is verified")                                                  |
