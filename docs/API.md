# API

JSON over HTTPS, same origin as the app. Amounts are whole **KES integers**, times are **ISO-8601 UTC** (the app shows
them in Nairobi time). Every response is either `{ "data": ... }` or
`{ "error": { "code", "message", "field"? } }`. `field` is present only when one input is to blame.

The examples below were run against a local Worker with the gateway stub (`npm run e2e:stub` and `npm run e2e:server`)
on 2026-11-28, with synthetic data. Ids differ from run to run.

## Two kinds of caller

| Caller                      | Authentication                                                                                                                             | Routes                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| Buyer or anyone             | None. The unguessable id in the URL is the capability. Cross-origin `Origin` headers are refused.                                          | `/api/pub/*`, `/api/app`, `/api/health` |
| Seller (owner or assistant) | `pl_session` cookie (HttpOnly, Secure, SameSite=Strict) plus `X-CSRF-Token` on every non-GET. 3 minutes idle locks the session (HTTP 423). | everything else                         |

Status polls may send `X-Background: 1`, which keeps them from counting as activity for the inactivity lock.

## Routes

| Method and path                                    | Who              | What                                                                                                                                                                                                                               |
| -------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`                                  | anyone           | Database and configuration check.                                                                                                                                                                                                  |
| `GET /api/app`                                     | anyone           | Demo flag, gateway kind (`mock`, `sandbox`, `unknown`), demo scenarios.                                                                                                                                                            |
| `GET /api/session`                                 | anyone           | Settings, the sign-in list, the current session.                                                                                                                                                                                   |
| `POST /api/auth/login`, `unlock`, `lock`, `logout` | seller           | PIN sign-in with lockout and back-off.                                                                                                                                                                                             |
| `GET /api/pub/links/:id`                           | anyone           | What a buyer is shown. Never the internal reference.                                                                                                                                                                               |
| `POST /api/pub/links/:id/pay`                      | anyone           | Start a payment. Body: `checkout_key` (16 to 64 letters, digits, dashes), `phone`, `amount` (open links), `opt_in`, `sandbox_ack` (sandbox only), `scenario` (demo only). 201 for a new payment, 200 for a replay of the same key. |
| `GET /api/pub/payments/:id`                        | anyone           | The payment's state. Polls the gateway at most once a second per payment.                                                                                                                                                          |
| `POST /api/pub/payments/:id/resend`                | anyone           | "Retry now" for a create the gateway has not clearly answered. Same request, same key.                                                                                                                                             |
| `POST /api/pub/links/:id/report`                   | anyone           | Report a link.                                                                                                                                                                                                                     |
| `GET /api/pub/receipts/:id`                        | anyone           | The receipt.                                                                                                                                                                                                                       |
| `POST /api/pub/receipts/:id/forget`                | anyone           | Delete the buyer's number from the payment behind the receipt.                                                                                                                                                                     |
| `GET /api/pub/verify/:code`                        | anyone           | Is this a genuine paid link? No buyer data. Rate limited.                                                                                                                                                                          |
| `POST /api/links`                                  | seller           | Make a link (idempotent on `client_key`).                                                                                                                                                                                          |
| `GET /api/links`, `GET /api/links/:id`             | seller           | List, or one with its payments.                                                                                                                                                                                                    |
| `POST /api/links/:id/disable`, `enable`            | seller           | Switch a link off or on.                                                                                                                                                                                                           |
| `POST /api/links/:id/reinstate`                    | owner            | Put a held link back in use.                                                                                                                                                                                                       |
| `GET /api/payments?day=&status=`                   | seller           | Payments created on a Nairobi day.                                                                                                                                                                                                 |
| `GET /api/payments/:id`, `GET /api/attention`      | seller           | One payment; everything that needs a person.                                                                                                                                                                                       |
| `POST /api/payments/:id/resolve`                   | owner            | Decide a payment under review or a second success. Body: `resolution`, `note`.                                                                                                                                                     |
| `GET /api/dashboard?day=`                          | owner            | Today's figures.                                                                                                                                                                                                                   |
| `POST /api/day/close`                              | owner            | Freeze a day. Body: `day`.                                                                                                                                                                                                         |
| `GET /api/export.csv?day=`                         | owner            | CSV with masked numbers.                                                                                                                                                                                                           |
| `GET /api/reports`                                 | owner            | Link reports.                                                                                                                                                                                                                      |
| `POST /api/demo/sample-links`                      | owner, demo only | Three example links.                                                                                                                                                                                                               |

## Error codes

| HTTP | `code`                                                                                                                                                                                            | When                                                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 400  | `invalid_json`, `validation_error`                                                                                                                                                                | Body is not a JSON object; bad query value.                        |
| 401  | `unauthenticated`, `wrong_pin`                                                                                                                                                                    | No session; wrong PIN (with tries left).                           |
| 403  | `csrf`, `bad_origin`, `forbidden`                                                                                                                                                                 | Missing token; cross-site request; owner-only action.              |
| 404  | `not_found`                                                                                                                                                                                       | Unknown id (the same answer for a forged id and a missing one).    |
| 409  | `link_expired`, `link_paid`, `link_claimed`, `link_disabled`, `link_held`, `link_limit_reached`, `payment_open`, `idempotency_conflict`, `payments_waiting`, `already_resolved`, `not_resolvable` | The link or payment is not in a state that allows this.            |
| 413  | `too_large`                                                                                                                                                                                       | Body over 8,192 characters.                                        |
| 422  | `validation_error`, `ack_required`                                                                                                                                                                | A field is invalid (see `field`); sandbox acknowledgement missing. |
| 423  | `locked_session`                                                                                                                                                                                  | The session is locked after inactivity.                            |
| 429  | `rate_limited`, `locked`                                                                                                                                                                          | Too many requests (see `Retry-After`); too many wrong PINs.        |
| 500  | `internal_error`                                                                                                                                                                                  | Unexpected. Nothing internal is returned.                          |
| 503  | `not_configured`                                                                                                                                                                                  | A required setting is missing on this deployment.                  |

## Payment stages (`stage` on the buyer's view)

`requesting`, `no_answer`, `pending`, `confirming`, `paid`, `failed`, `cancelled`, `timed_out`, `needs_review`,
`paid_twice`, `seller_confirmed`. `paid` and a receipt exist only when the gateway reported `succeeded` for a payment
whose amount and reference match what was asked. `confirming` is the window in which the gateway holds a success it has
not yet verified. See `docs/DECISIONS.md` for why each exists.

## Examples

### Sign in

`POST /api/auth/login`

Body: `{"user_id":"usr_owner","pin":"246810"}` (the published demo PIN)

HTTP 200

```json
{
  "data": {
    "user": {
      "id": "usr_owner",
      "name": "Wanjiru",
      "role": "owner"
    },
    "seller": {
      "id": "seller_demo",
      "display_name": "Zuri Leather (demo)",
      "max_link_kes": 50000
    },
    "csrf": "<token>"
  }
}
```

### Create a link

`POST /api/links`

Body: `{"client_key":"doc-example-0000000001","description":"Black leather sandals","amount_mode":"fixed","unit_amount":1500,"use_mode":"single","internal_ref":"Instagram DM"}`

HTTP 201

```json
{
  "data": {
    "id": "8nc21sb1r1bx4z1f36cy",
    "description": "Black leather sandals",
    "internal_ref": "Instagram DM",
    "amount_mode": "fixed",
    "unit_amount": 1500,
    "quantity": 1,
    "total": 1500,
    "min_amount": null,
    "max_amount": null,
    "use_mode": "single",
    "max_uses": null,
    "expires_at": null,
    "status": "active",
    "state": "ok",
    "settled": false,
    "paid_count": 0,
    "collected_kes": null,
    "open_count": null,
    "attempt_count": null,
    "created_at": "2026-11-28T18:11:52.849Z"
  }
}
```

### The same request again (idempotent)

`POST /api/links`

Body: `{"client_key":"doc-example-0000000001","description":"Black leather sandals","amount_mode":"fixed","unit_amount":1500,"use_mode":"single","internal_ref":"Instagram DM"}`

HTTP 200

```json
{
  "data": {
    "id": "8nc21sb1r1bx4z1f36cy",
    "description": "Black leather sandals",
    "internal_ref": "Instagram DM",
    "amount_mode": "fixed",
    "unit_amount": 1500,
    "quantity": 1,
    "total": 1500,
    "min_amount": null,
    "max_amount": null,
    "use_mode": "single",
    "max_uses": null,
    "expires_at": null,
    "status": "active",
    "state": "ok",
    "settled": false,
    "paid_count": 0,
    "collected_kes": null,
    "open_count": null,
    "attempt_count": null,
    "created_at": "2026-11-28T18:11:52.849Z"
  }
}
```

### A refused link (field-level error)

`POST /api/links`

Body: `{"client_key":"doc-example-0000000002","description":"Pay at www.shop.co.ke","amount_mode":"fixed","unit_amount":1500,"use_mode":"single"}`

HTTP 422

```json
{
  "error": {
    "code": "validation_error",
    "message": "Leave web addresses out of the description.",
    "field": "description"
  }
}
```

### What a buyer sees of a link

`GET /api/pub/links/8nc21sb1r1bx4z1f36cy`

HTTP 200

```json
{
  "data": {
    "id": "8nc21sb1r1bx4z1f36cy",
    "seller_name": "Zuri Leather (demo)",
    "seller_verified": false,
    "description": "Black leather sandals",
    "amount_mode": "fixed",
    "unit_amount": 1500,
    "quantity": 1,
    "total": 1500,
    "min_amount": null,
    "max_amount": null,
    "use_mode": "single",
    "expires_at": null,
    "availability": "ok",
    "retry_after": null,
    "sandbox": false,
    "charge_note": null,
    "app": {
      "demo": true,
      "gateway_kind": "mock",
      "idle_lock_seconds": 180,
      "scenarios": [
        "success",
        "insufficient_funds",
        "wrong_pin",
        "cancelled_by_user",
        "timeout_no_callback",
        "duplicate_callback",
        "late_success",
        "callback_then_query_disagree",
        "success_slow_confirm",
        "push_failed",
        "push_unknown"
      ]
    },
    "server_now": "2026-11-28T18:11:52.872Z"
  }
}
```

### A buyer starts a payment

`POST /api/pub/links/8nc21sb1r1bx4z1f36cy/pay`

Body: `{"checkout_key":"doc-checkout-0000000001","phone":"0712000111","scenario":"success"}`

HTTP 201

```json
{
  "data": {
    "id": "pay_7d77c27e14d981dc746df9b2",
    "link_id": "8nc21sb1r1bx4z1f36cy",
    "stage": "pending",
    "seller_name": "Zuri Leather (demo)",
    "description": "Black leather sandals",
    "amount": 1500,
    "list_amount": 1500,
    "stand_in": false,
    "phone_masked": "07** *** 111",
    "reference": "PLW38BQW8CKF",
    "result_desc": null,
    "reason": null,
    "receipt_id": null,
    "mpesa_receipt": null,
    "can_retry": false,
    "expires_at": "2026-11-28T18:12:00.883Z",
    "delivery": null,
    "created_at": "2026-11-28T18:11:52.878Z",
    "server_now": "2026-11-28T18:11:52.887Z"
  }
}
```

### The same checkout key again (no second prompt)

`POST /api/pub/links/8nc21sb1r1bx4z1f36cy/pay`

Body: `{"checkout_key":"doc-checkout-0000000001","phone":"0712000111","scenario":"success"}`

HTTP 200

```json
{
  "data": {
    "id": "pay_7d77c27e14d981dc746df9b2",
    "link_id": "8nc21sb1r1bx4z1f36cy",
    "stage": "pending",
    "seller_name": "Zuri Leather (demo)",
    "description": "Black leather sandals",
    "amount": 1500,
    "list_amount": 1500,
    "stand_in": false,
    "phone_masked": "07** *** 111",
    "reference": "PLW38BQW8CKF",
    "result_desc": null,
    "reason": null,
    "receipt_id": null,
    "mpesa_receipt": null,
    "can_retry": false,
    "expires_at": "2026-11-28T18:12:00.883Z",
    "delivery": null,
    "created_at": "2026-11-28T18:11:52.878Z",
    "server_now": "2026-11-28T18:11:52.893Z"
  }
}
```

### A second buyer on the same single-use link

`POST /api/pub/links/8nc21sb1r1bx4z1f36cy/pay`

Body: `{"checkout_key":"doc-checkout-0000000002","phone":"0722000222","scenario":"success"}`

HTTP 409

```json
{
  "error": {
    "code": "link_claimed",
    "message": "Someone else is paying this link right now. Try again in a few minutes."
  }
}
```

### Polling while the gateway verifies (confirming)

`GET /api/pub/payments/pay_7d77c27e14d981dc746df9b2`

HTTP 200

```json
{
  "data": {
    "id": "pay_7d77c27e14d981dc746df9b2",
    "link_id": "8nc21sb1r1bx4z1f36cy",
    "stage": "confirming",
    "seller_name": "Zuri Leather (demo)",
    "description": "Black leather sandals",
    "amount": 1500,
    "list_amount": 1500,
    "stand_in": false,
    "phone_masked": "07** *** 111",
    "reference": "PLW38BQW8CKF",
    "result_desc": null,
    "reason": null,
    "receipt_id": null,
    "mpesa_receipt": null,
    "can_retry": false,
    "expires_at": "2026-11-28T18:12:00.883Z",
    "delivery": null,
    "created_at": "2026-11-28T18:11:52.878Z",
    "server_now": "2026-11-28T18:11:56.407Z"
  }
}
```

### Polling after the gateway says succeeded

`GET /api/pub/payments/pay_7d77c27e14d981dc746df9b2`

HTTP 200

```json
{
  "data": {
    "id": "pay_7d77c27e14d981dc746df9b2",
    "link_id": "8nc21sb1r1bx4z1f36cy",
    "stage": "paid",
    "seller_name": "Zuri Leather (demo)",
    "description": "Black leather sandals",
    "amount": 1500,
    "list_amount": 1500,
    "stand_in": false,
    "phone_masked": "07** *** 111",
    "reference": "PLW38BQW8CKF",
    "result_desc": "The service request is processed successfully.",
    "reason": null,
    "receipt_id": "z6w86jts41aeh4k7f6c5",
    "mpesa_receipt": "MOCK07C977",
    "can_retry": false,
    "expires_at": "2026-11-28T18:12:00.883Z",
    "delivery": null,
    "created_at": "2026-11-28T18:11:52.878Z",
    "server_now": "2026-11-28T18:11:59.417Z"
  }
}
```

### The receipt

`GET /api/pub/receipts/z6w86jts41aeh4k7f6c5`

HTTP 200

```json
{
  "data": {
    "id": "z6w86jts41aeh4k7f6c5",
    "code": "T0AF4-78CRE",
    "seller_name": "Zuri Leather (demo)",
    "description": "Black leather sandals",
    "amount": 1500,
    "mpesa_receipt": "MOCK07C977",
    "paid_at": "2026-11-28T18:11:59.414Z",
    "phone_masked": "07** *** 111",
    "link_id": "8nc21sb1r1bx4z1f36cy"
  }
}
```

### Verify a code

`GET /api/pub/verify/T0AF4-78CRE`

HTTP 200

```json
{
  "data": {
    "genuine": true,
    "code": "T0AF4-78CRE",
    "seller_name": "Zuri Leather (demo)",
    "description": "Black leather sandals",
    "amount": 1500,
    "mpesa_receipt": "MOCK07C977",
    "paid_at": "2026-11-28T18:11:59.414Z"
  }
}
```

### Verify a wrong code

`GET /api/pub/verify/AAAAA-AAAAA`

HTTP 404

```json
{
  "error": {
    "code": "not_found",
    "message": "No paid link has that code. Check it and try again."
  }
}
```
