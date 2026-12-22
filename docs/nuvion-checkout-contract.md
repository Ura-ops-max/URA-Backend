# Nuvion checkout contract

Reviewed against the Nuvion documentation on 2026-12-22.

Sandbox and production use separate keys, webhook secrets and base URLs. Nuvion documents that key prefixes do not identify the environment, so each key must be sent only to the URL for its issuing dashboard. The service supports `NUVION_ENVIRONMENT`, `NUVION_SANDBOX_API_KEY` / `NUVION_PRODUCTION_API_KEY`, and matching webhook secrets. Legacy single-key variables are accepted only when `NUVION_ENVIRONMENT` is unset.

## Provider lifecycle

- Nuvion accounts belong to a verified individual or business entity. The entity must be `approved` before `POST /accounts` can succeed.
- An account detail is created for an existing account, is initially asynchronous, and is shareable only after its status is `active`. The account detail remains attached to that account and is reused.
- NGN is listed for accounts and fiat account details. This documents account and receive-coordinate support; it does not establish which customer payment rails or business categories are enabled for URA.
- Nuvion describes hosted funding sessions for Open Banking, mobile money, stablecoin and Interac. The available documentation reviewed here does not confirm an NGN funding-session corridor, so URA must not expose one until Nuvion confirms and sandbox evidence is recorded.

## Credit confirmation

- Verify Nuvion webhooks over the exact raw body using HMAC-SHA256 and the timestamp header.
- Treat `account_details.updated` as a readiness signal, then read authoritative account-detail state before showing coordinates.
- For `inflows.completed`, retrieve `GET /transfers/{data.id}` and require the authoritative record to be successful, inbound, and to match the intended entity, account, currency and exact amount.
- Nuvion's `unique_reference` identifies its transfer; it is not the URA order reference. A shared account credit must not be allocated from amount or arrival time. Narration/reference matching stays disabled until its transport is demonstrated in sandbox and a controlled pilot.

## URA safeguards in this checkout slice

- Ordinary order creation and catalog setup do not create a Nuvion account for a shopper or seller.
- Shopper payment-status refresh does not scan recent transfers or mark an order paid based on a matching amount.
- Nuvion inflow allocation requires the existing explicit reference gate and verified provider metadata; unmatched verified credits remain in the operations review path.
- Production Nuvion checkout, Flutterwave settlement and public online checkout remain controlled by their existing environment flags. A code deploy alone does not activate them.

## Required evidence before enabling a Nuvion merchant route

1. Confirm with Nuvion the required entity type and commercial-receipt eligibility for the specific seller, including sole traders.
2. Complete sandbox entity approval, account creation, NGN account-detail activation and third-party inflow tests.
3. Verify that the payer's order reference survives the Nigerian transfer rail unchanged and is present in the authoritative transfer record. If not, leave automatic allocation off and use the audited review flow.
4. Confirm the legal recipient, account permissions, fees, outgoing transfer permissions and refund/reversal responsibility.
5. Record sandbox credentials only in the deployment secret manager and run a real sandbox vertical slice before changing any production switch.
