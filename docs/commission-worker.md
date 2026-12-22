# Commercial commission worker

The worker is a separate process from the API and the existing webhook/release worker. It only claims jobs with `type: commission`.

## Required configuration

Set the following server-side values in the deployment secret/config store. Keep `ENABLE_AUTOMATIC_COMMISSION=false` and `NUVION_AUTOMATED_COMMERCIAL_DEBITS_APPROVED=false` until Nuvion has approved automated merchant debits and treasury/account details have been verified in the selected environment.

```dotenv
NUVION_ENV=sandbox
URA_TREASURY_ACCOUNT_ID=
URA_TREASURY_LEGAL_NAME=
URA_TREASURY_ADDRESS_LINE1=
URA_TREASURY_CITY=
URA_TREASURY_STATE=
URA_TREASURY_POSTAL_CODE=
URA_PLATFORM_FEE_BPS=150
URA_COMMISSION_TERMS_VERSION=merchant-commission-v1
NUVION_AUTOMATED_COMMERCIAL_DEBITS_APPROVED=false
ENABLE_AUTOMATIC_COMMISSION=false
```

The treasury account must already map to an active, approved `Wallet` with purpose `treasury` in the same provider environment. The worker reads the account from Nuvion and compares its entity, NGN currency, BAN, and available balance before a debit. It does not move funds when the balance is low.

## Build and start

From the backend repository root:

```sh
npm ci
npm run build
npm run worker:commissions
```

The exact compiled-process command is:

```sh
node -r module-alias/register dist/workers/commission-worker.js
```

Run this as a supervised, single-purpose service (for example, a systemd service or a dedicated container) with the same database and environment-specific Nuvion credentials as the API. The production MongoDB deployment must support multi-document transactions for the atomic paid-order/commission/job write. Do not expose a port; the worker has no HTTP listener. Restart it automatically on process failure and monitor its stdout/stderr and held/reviewed commission counts.

## Index rollout

The payment index migration defaults to a read-only duplicate report:

```sh
npm run payments:migrate-indexes
```

Review the report and resolve duplicate commission references, order/attempt pairs, or destination mappings before applying. Then:

```sh
npm run payments:migrate-indexes -- --apply
```

## Safe enablement

Keep both commission flags false for deploy and sandbox verification. Test exact fee rounding, Nuvion child-entity recipient details, transfer status polling, insufficient balance, and a dropped POST response with provider lookup by the same immutable `unique_reference`. Enable automated collection only after Nuvion confirms the account has automated commercial debit permission and the treasury account identity/BAN are independently verified. Never requeue a commission with `providerSubmissionStartedAt`; it must be reconciled through Nuvion first. A held commission can be requeued from the admin review endpoint only with an audit note and only if no transfer submission was attempted.
