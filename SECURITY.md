# Security

## Reporting a problem

Open a **private security advisory** on GitHub (Security tab, "Report a vulnerability") or email the address on the
maintainer's GitHub profile. Please do not open a public issue for a vulnerability. Include what you did, what you saw and
what you expected. Do not include real phone numbers, real receipts or anything that identifies a person.

You can expect an acknowledgement within a week. This is a portfolio project maintained by one person: there is no bounty,
no service-level promise and no guarantee of a fix timeline.

## Scope

In scope: the Worker (`worker/`), the app (`web/`), the migrations and the CI configuration in this repository.

Out of scope: the payment gateway (`mpesa-gateway`) and Safaricom, Cloudflare's platform, denial-of-service by volume, and
anything that needs a real shop's till or paybill (this project has none).

## What this project does and does not claim

- It runs against a **mock** payment service by default. No real money moves. A separate sandbox deployment can send a real
  prompt to a real phone for a KES 1 test charge; it is opt-in and behind an acknowledgement that is never remembered.
- It has not been through a professional security review or a penetration test. `docs/THREATS.md` lists what was considered,
  what is proven by a test, and the residual risks.
- It is **not** ready to take real payments. A real shop needs its own till or paybill and Safaricom's Daraja Go Live.
