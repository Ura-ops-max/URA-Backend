# Public checkout and payment routing staging status

The guest order API, unpaid pickup reservation flow, and Flutterwave v3 split adapter are staged behind server-side gates. They are not a live checkout rollout. Existing authenticated order routes and legacy Payluk order mappings remain in place.

Each new Flutterwave attempt stores the provider environment, merchant account ID, subaccount ID, platform charge in kobo and API version. Keep sandbox and production verification credentials available separately until all attempts in that environment have settled or been reconciled; changing the selected environment must not make an in-flight attempt unverifiable.

## Routes

- `POST /api/v1/public/stores/:slug/orders` prices product IDs and quantities from the database, prices delivery on the server, reserves stock, and returns an order-scoped credential once.
- `GET /api/v1/public/stores/:slug/checkout-capabilities` returns only available per-store routes.
- `GET /api/v1/public/orders/:id/status` requires that credential in `x-ura-order-access`. Credentials expire after seven days and are stored as SHA-256 digests.
- `POST /api/v1/public/orders/:id/payment-attempts` persists a fresh Flutterwave reference before requesting hosted checkout. Reusing an idempotency key returns the same attempt; another pending attempt blocks a new one.
- `POST /api/v1/public/orders/:id/cancel-reservation` cancels only an unpaid pickup reservation authorized by its guest credential and releases reserved stock.
- `GET /api/v1/merchant/payment-setup` returns route statuses for the signed-in user's stores. `PUT /api/v1/merchant/stores/:businessId/pickup-reservations` controls pickup availability for the store owner.
- `POST /api/v1/merchant/orders/:orderId/pickup-collection` lets the owner or active store order staff record the exact in-store payment. The record is audited separately from online payments.
- `POST /api/v1/webhooks/flutterwave` checks `verif-hash`, persists a durable queue job before acknowledging, then the worker verifies the transaction server-side.

## Production switches

Keep these values off or empty:

```env
PUBLIC_CHECKOUT_RELEASE_ENABLED=false
PUBLIC_CHECKOUT_ENABLED=false
PUBLIC_PURCHASE_REQUESTS_ENABLED=true
PUBLIC_NUVION_BANK_TRANSFER_ENABLED=false
PUBLIC_FLUTTERWAVE_ENABLED=false
FLUTTERWAVE_SETTLEMENT_APPROVED=false
FLUTTERWAVE_MERCHANT_SETUP_ENABLED=false
FLUTTERWAVE_SPLIT_TERMS_VERSION=
FLUTTERWAVE_ENVIRONMENT=sandbox
GUEST_ORDER_ACCESS_SECRET=
FLUTTERWAVE_SECRET_KEY=
FLUTTERWAVE_WEBHOOK_SECRET_HASH=
FLUTTERWAVE_ACCOUNT_ID=
FLUTTERWAVE_SANDBOX_SECRET_KEY=
FLUTTERWAVE_PRODUCTION_SECRET_KEY=
FLUTTERWAVE_SANDBOX_ACCOUNT_ID=
FLUTTERWAVE_PRODUCTION_ACCOUNT_ID=
```

Flutterwave bank setup requires `FLUTTERWAVE_MERCHANT_SETUP_ENABLED=true` and a sandbox secret in staging. The owner can resolve and submit bank details; the full account number is sent to Flutterwave and is not stored by URA. Successful subaccount creation remains `under_review`; an administrator can activate it only after the global settlement approval and terms version are configured. Checkout uses the `flat` transaction charge rule so the configured delivery and platform fee goes to URA's main account and the remainder goes to the seller subaccount. Do not change this to `flat_subaccount`, which allocates the fixed amount to the seller. Each seller's marketplace eligibility, bank-account control, settlement destination, chargebacks, fee responsibility and reconciliation must be confirmed before activation. Nuvion bank transfer remains disabled because commercial NGN inflow capability and reference fidelity have not been verified. Guest checkout does not provision Nuvion accounts. New registration creates one inactive internal wallet profile; existing provider mappings remain untouched.

When neither a payment route nor pickup reservation is available, public checkout can create a purchase request without reserving stock or taking money. The seller receives the existing URA in-app, push and email notification. The customer can contact the store through WhatsApp when the store publishes a WhatsApp number. Set `PUBLIC_PURCHASE_REQUESTS_ENABLED=false` to disable these requests. A request becomes payable only after a payment route is enabled and the customer refreshes availability.

`src/scripts/checkout-readiness-report.ts` is a read-only owner/store/legacy unsettled-order inventory. `src/scripts/backfill-wallet-profiles.ts` is resumable and dry-run by default; use `--apply` only on an authorised target after review. Neither script contacts providers.

Before enabling payment routes, run `bun run payments:migrate-indexes` as a dry run, resolve any duplicate wallet owners or provider transaction keys, then run `bun run payments:migrate-indexes --apply` against the reviewed database to create the unique indexes. The migration does not provision provider accounts or move money.

## Before a pilot

1. Run `bun run src/scripts/checkout-readiness-report.ts` against an authorised read-only database and reconcile unsettled Payluk orders, balances, refunds and disputes against authorised statements. If exports are unavailable, leave items unresolved and request records.
2. Confirm each Flutterwave legal recipient, bank-account control, marketplace eligibility, split contract, fee bearer, settlement timing, reversals, refunds and chargeback responsibility. Only then manually set a reviewed store subaccount route.
3. Validate Nuvion legal recipient eligibility for commercial NGN inflows and test reference/narration preservation in sandbox. Do not enable transfers based on amount matching.
4. Complete provider eligibility and bank ownership review. Flutterwave split subaccounts place merchant vetting responsibility on URA; account-name resolution alone does not prove ownership. Add an audited destination-change flow before allowing replacement of an active bank account.
5. Add integration coverage for duplicate attempts, chargeback/refund, excess second payments, guest isolation, merchant isolation, webhook retries, pickup expiry and rollback with in-flight payments.
6. Reconcile verified provider transactions and split settlements daily; review every unmatched or over/underpaid inflow.

## Rollback

Set `PUBLIC_CHECKOUT_ENABLED=false` and `PUBLIC_FLUTTERWAVE_ENABLED=false` to stop new guest orders and card attempts. Keep the Flutterwave webhook endpoint and worker running while any attempt is in flight so authenticated late events can still be recorded and reconciled. Do not delete guest orders or payment attempts during rollback.
