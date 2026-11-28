# Contributing

Thanks for looking. This is a portfolio project, so changes are small, tested and explained.

## Set up

```bash
npm ci
npm run dev        # builds the app, applies migrations and the seed to a local D1, starts the Worker on :8790
npm run stub       # in a second terminal: a local stand-in for the payment gateway on :8788
```

`npm run dev` copies `.dev.vars.example` to `.dev.vars` (fake values only) the first time. Open `http://localhost:8790`.
The demo PINs are shown on the sign-in screen in demo mode.

## Before you open a pull request

```bash
npm run check      # lint, format check, typecheck, unit tests, integration tests
npm run build      # builds the app and dry-runs the Worker bundle
npm run test:e2e   # the browser flows (needs a Chromium: npx playwright install chromium)
```

If you set `PW_CHROMIUM` (or `CHROME_PATH`) to a Chrome or Chromium binary, Playwright uses it.

## Rules that are not negotiable

- **No real money, no real people.** Tests and fixtures use synthetic data and the gateway stub. CI never calls a live
  gateway. Do not submit a payment to the Safaricom sandbox from a test.
- **No secrets** in the repository, ever. Variable names and fake values only. The CI job `secrets` scans the history.
- **Money is whole shillings** held as integers. A change to a payment rule needs a test that fails without it. The
  single-use race tests in `test/single-use.test.ts` are the model.
- **No third-party requests at runtime.** No CDNs, fonts, analytics or embeds.
- **All copy lives in `web/src/strings.ts`**, so Kiswahili can be added. Plain sentences, no exclamation marks.
- **Accessibility is part of done.** `e2e/a11y.spec.ts` must stay at zero serious or critical violations.
- Commit messages are short and imperative ("Add expiry to the link form"). One idea per commit.

## Where things are

- `worker/domain/`: pure logic (state machine, link rules, ids, figures). 90 % line and branch coverage is enforced.
- `worker/services/`: the money paths, against D1. `worker/routes/`: HTTP.
- `migrations/`: numbered, append-only. Never edit a migration that has been released; add the next one.
- `docs/`: product, threats, decisions, acceptance. Keep them true when behaviour changes.
