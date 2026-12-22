# Duplex Rehearsal

[Open the private pilot](https://duplex-rehearsal.vercel.app/) · [Original Duplex Studio experiments](https://github.com/zwangab91/duplex-studio)

Practice a difficult agency-client conversation with an expressive AI client. The public page has a sample brief and example opening. Entering the room requires a private, single-use invitation. There is no public signup or customer API-key form.

This is an independent project. Duplex Studio explored whether an expressive face adds value to a live voice assistant. This pilot narrows that question to a specific outcome. Can an account lead handle pushback more clearly in the next client meeting?

## What the pilot does

1. Pick a fictional brief about lead quality, a budget cut or a launch delay. Read the facts, including what is still unknown.
2. Practice solo with a local two-minute timer, or explicitly confirm one live credit. Solo practice works with live calls switched off.
3. Say hello. GPT-Live-1.2 plays the client. Anam renders Liv with speech-driven expression, distinct listening and speaking behavior, and lightweight cues from the AI transcript. You can mute your mic or end early.
4. Review the temporary captions against a scenario-specific checklist. The checklist is self-assessment. It makes no claim to infer emotions or score an employee.

This version intentionally uses microphone input only. Browser permissions policy blocks camera and desktop capture. The client portrait is an Anam preview, loaded from its official host. No customer recordings or transcripts go into our database. Use fictional details only. Provider processing and retention policies still apply.

## Live architecture

| Component | Responsibility |
| --- | --- |
| `app/client.js` | Redeems the invite, displays credit status, collects consent, handles the timer and review |
| `app/pcm.js` and `app/media.js` | Low-pass filter and resample mic audio to 16 kHz mono signed PCM16. Send 40 ms frames. Deliver the model voice to Anam and play its synchronized WebRTC return |
| `api/live.js` and `lib/live.js` | Vercel Node WebSocket. Validate origin, cookie, case, current entitlement and spend before starting either vendor. Control timing and allow only mic frames and the ready/end signals |
| `api/studio.js` and `lib/service.js` | Same-origin session and billing operations. Read the raw body for Stripe signature verification |
| `lib/db.js` and `lib/schema.sql` | PostgreSQL members, expiring grants, monthly budgets, run reservations and webhook receipts |
| `lib/billing.js` | Stripe Checkout, billing portal, signed webhook reconciliation and paid-period checks |
| `lib/actor.js` and `lib/scenarios.js` | Server-owned instructions and fictional briefs |

The browser opens `/api/live?case=quality` after microphone permission. Once the reservation commits, the server calls `POST https://api.anam.ai/v1/auth/session-token` for an ephemeral Cara 4.1 Express persona with audio passthrough. It requests a 120-second token lifetime and a 150-second session limit. The browser receives the short-lived Anam token. The long-lived provider secrets stay on the server.

After avatar readiness, the server connects to `wss://api.openai.com/v1/live/sessions`, sends `session.start` with `gpt-live-1.2` and Marin, and waits for `session.started`. Only the server can send model commands. It forwards `session.input_audio.append`, relays decoded `session.output_audio.delta` and filters captions. No tools, delegated reasoning backend, arbitrary model selection or file uploads are configured. The browser turns quiet gaps into Anam audio sequence boundaries. A single playback path avoids doubled audio.

## Spending controls

The pilot proposal is **$149 per month for one seat and 60 starts of up to two minutes each**. This is a pricing experiment. A start consumes a credit even if the participant disconnects early. A failed start after reservation also holds that credit. Hosts can issue a replacement credit after checking the failure. Stripe test purchases never activate paid live usage.

The initial app budget is **$50 across all customers per UTC calendar month**. The server enforces a hard ceiling on reservations. It does not control external provider invoices. The effective limit is the smaller of the deployment ceiling and the enabled month in Postgres. Every new month starts closed until an operator funds it explicitly. Entering 5000 means 5,000 US cents.

- Reserve 60 cents before issuing either provider session. The estimate allows 150 seconds at $0.16/minute for Anam plus $0.07/minute for GPT, rounded up. The GPT allowance includes headroom over the published audio-only rate. Check rates before activating.
- At $50, up to 83 starts fit. One full 60-start plan reserves $36. The other 23 starts provide pilot and failure headroom. Only the configured `PAID_MEMBER_ID` can start a real subscription. Avoid issuing more pilot credits than the remaining capacity. Access pauses at the cap, even for subscribers. Review renewal capacity before every billing cycle.
- A transaction locks the member, then the month, checks the grant, concurrency and both limits, and commits the debit and run together. The budget never refunds on a client report. A missing or disabled month, a database error or a five-minute UTC rollover window blocks new admissions.
- One active slot per member, two across the pilot. Slots expire after 180 seconds even after an early hangup. Setup has a 25-second timeout. The voice relay closes after 120 seconds of conversation or 150 seconds total. The Vercel function has a 240-second outer timeout.
- Fixed subscriptions, payment processing, hosting, tax, changes to provider pricing, token abuse and unrelated usage on the same account are outside the ledger. Use isolated accounts and restricted keys. Set a separate Anam overage limit and restrict upstream funding. Verify provider enforcement and reconciliation before enabling calls. Do not treat a dashboard alert as a hard provider cap.

## Local development

Use Node.js 24, npm and a private PostgreSQL database. Run commands from the project root.

```sh
npm ci
npm test
npm run build
cp .env.example .env
npm run dev
```

The landing page works without secrets. To enable local invitations, set `DATABASE_URL` in `.env`, then run the following commands. A loopback browser must support Secure cookies on localhost. Use a trusted HTTPS development origin if it rejects them.

```sh
node --env-file=.env scripts/migrate.mjs
node --env-file=.env scripts/invite.mjs
node --env-file=.env scripts/ops.mjs pilot MEMBER_UUID 3 7
```

The second command prints a member UUID and a private, one-use URL. The third grants that member three live starts for seven days. Re-running the pilot command adds another block. No grant alone can turn on spending.

## Vercel deployment and administration

Deploy this repository as a separate Vercel project with Node functions, static output in `dist` and a production-only Postgres integration. The committed `vercel.json` specifies the build and function budgets. Enable system environment variables or pin `APP_ORIGIN` to the canonical HTTPS origin without a trailing slash. If using a different domain, update the WebSocket allowlist in `vercel.json`. Keep deployment previews without production credentials. Do not automatically deploy unreviewed contributions with secrets.

Set variables in the Vercel **Production** environment and redeploy after changes. No provider or payment key belongs in browser JavaScript, a GitHub issue, a build log or a public environment variable.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Private PostgreSQL connection, pooled for Vercel. Run the migration once with a trusted operator connection |
| `APP_ORIGIN` | Canonical origin for cookies, checkout returns and request validation |
| `MAX_MONTH_CENTS` | Global app ceiling. Missing, zero, fractional and invalid amounts keep calls closed |
| `OPENAI_API_KEY`, `ANAM_API_KEY` | Dedicated server secrets with access to the chosen models and avatar |
| `PROVIDER_LIMITS_VERIFIED` | Operator acknowledgement after checking provider restrictions, rates and spending controls |
| `LIVE_CALLS_ENABLED` | Explicitly set to `true` only when ready to run billable calls |
| `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` | All from the same sandbox or live account. Use a USD monthly licensed price of 14900 cents |
| `PAYMENTS_ENABLED`, `PAID_MEMBER_ID` | Live payment opt-in and the single allowed buyer UUID. Leave disabled and blank for testing |

### Private operator commands

Use an environment with `APP_ORIGIN` and `DATABASE_URL` securely set. These commands operate directly on Postgres. There is no public admin API. Keep the resulting invitation URLs private.

```sh
npm run migrate
npm run invite
npm run invite -- MEMBER_UUID
node scripts/ops.mjs status
node scripts/ops.mjs budget YYYY-MM 5000
node scripts/ops.mjs budget YYYY-MM 0
node scripts/ops.mjs pilot MEMBER_UUID 1 7
node scripts/ops.mjs revoke MEMBER_UUID
```

The commands illustrate separate actions. Use the current UTC month in place of `YYYY-MM`. Zero pauses the month without erasing prior reservations. To stop new spending immediately, pause the database month. Existing calls have bounded lifetimes. Revoke prevents future access. Cancel any active Stripe renewal separately. Avoid sharing a membership across people.

An invite expires after 48 hours. Its 256-bit code is in the URL fragment, removed on page load, and consumed by an atomic update. Postgres stores only the digest. A Secure, HttpOnly, same-site cookie persists for 30 days. Reissue to the **same member UUID** to invalidate an old session and preserve that person's credits and subscription. Verify the recipient before reissuing.

### Stripe test and launch checklist

1. Use a Stripe sandbox, a fixed monthly recurring price and a billing portal with end-of-period cancellation. Register `https://YOUR-DOMAIN/api/studio?op=webhook` for `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed` and `customer.subscription.created`, `customer.subscription.updated` and `customer.subscription.deleted`.
2. Enter with a private invite, then open **Account → Test checkout**. Use only Stripe test information. Verify the portal, failed-payment behavior and cancellation. The return URL grants nothing. Webhooks verify signatures, deduplicate event IDs and fetch current Stripe state. Paid calls recheck the active subscription, price, quantity, billing period and paid invoice. Repeated events preserve consumed credits.
3. Validate a short, consented microphone call with restricted accounts. Confirm a single provider session per reservation, the duration limits, audio sync, disconnection and invoice reconciliation before expanding the pilot.
4. Before taking real payments, use plans permitting commercial service, review privacy and refund disclosures, arrange support and ensure next month's capacity. Use a paid host plan where required. Configure fresh live Stripe secrets, portal, product, webhook and a designated subscriber. Keep real payments off until that review is complete.

## Verification

`npm test` runs embedded PostgreSQL, HTTP and local WebSocket tests with simulated provider responses and signed Stripe fixtures. It requires no cloud credentials. It covers invite expiry and replay, session revocation, origin checks, concurrent reservations, session limits, controlled PCM bridging, webhook redelivery, cancellation and test-mode isolation. These tests cannot verify paying-provider availability, avatar quality or end-to-end latency.

## References

- [OpenAI GPT-Live model and pricing](https://developers.openai.com/api/docs/models/gpt-live-1.2) and [Live WebSocket guide](https://developers.openai.com/api/docs/guides/voice-websockets)
- [Anam JavaScript SDK](https://anam.ai/docs/javascript-sdk/quickstart), [session limits](https://anam.ai/changelog/session-length-limits) and [pricing](https://anam.ai/pricing)
- [Vercel WebSockets](https://vercel.com/docs/functions/websockets) and [plan guidelines](https://vercel.com/docs/limits/fair-use-guidelines)
- [Stripe subscription webhooks](https://docs.stripe.com/billing/subscriptions/webhooks) and [test mode](https://docs.stripe.com/testing)
