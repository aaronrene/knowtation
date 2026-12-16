# Live Hub billing investigation · December 16, 2026

## What happened

The owner selected the invoice email in Google's account chooser. The production Hub returned the same account ID as the earlier sign-in and displayed Free. The production billing store contains a separate Google account ID with Plus. That record matches both the subscription ID in Stripe and the Google user ID recorded in the subscription metadata. The receipt address is shared evidence about where invoices go. It cannot establish who was signed into Hub when the April purchase was made.

The November 28 invoice was paid. Stripe shows an automatic invoice.paid event sent to a webhook endpoint. An exact event-ID comparison found it in the production Hub's processed-event ledger. The invoice customer matches the unique stored customer on the Plus account. On December 16 that record still showed September 28 as the period end. The event's presence confirms processing was recorded. The delivery response and the precise historical branch taken by the handler remain unverified. The account discrepancy and the stale date can occur independently.

These checks used the live customer-facing Hub, the existing Stripe dashboard and a read-only comparison of the two named production records. Personal identifiers, billing payloads and sign-in URLs are excluded from this record.

## Billing release

Production started at GitHub commit `40a077d7dee2`, mirrored from Muse `d47004e88f67`. The frontend and API gateway are Netlify deployments. The bridge also builds from the same GitHub branch. The billing-only candidate is based on these published sources.

- Require account choice on ordinary Google sign-in. Show the account receiving a purchase in Hub and on Stripe Checkout. Verify the account again before redirecting. Existing subscribers manage their plan through the billing portal.
- Preserve the customer already bound to a subscription across purchases. Keep a failed billing lookup distinguishable from a Free plan.
- Read both supported Stripe invoice and subscription period formats. Check the stored customer and subscription before updating dates. Keep later usage across retries and delayed events.
- When a subscriber opens Billing with an expired period, retrieve the subscription from Stripe and update that same binding. If verification fails, retain the recorded state and show that renewal needs verification.

Stripe moved the service period onto subscription items and the invoice subscription reference under its parent. The prior handler read the older fields. On a modern invoice it could record the event as processed without updating the subscriber. Different Stripe customer records created during pack purchases could also displace the customer used for renewals. The November invoice customer matched the current binding. [Stripe subscription period change](https://docs.stripe.com/changelog/basil/2025-03-31/deprecate-subscription-current-period-start-and-end) · [Stripe invoice parent change](https://docs.stripe.com/changelog/basil/2025-03-31/adds-new-parent-field-to-invoicing-objects)

The repair checks current, expired and incomplete subscriber records. Failed provider checks preserve the stored period and usage. Production dependency locks matched the published revision. The three production dependency audits returned zero high or critical findings, with eight moderate findings at the root and one each at the gateway and bridge.

## Live acceptance

1. Check the deployed Hub and gateway revision. Use the live Google chooser and confirm that Hub Billing shows the signed-in account and its recorded plan.
2. Open an unpaid checkout preview from an owner-controlled Free account. Check the receiving account in Stripe and return to Hub. A purchase is unnecessary for this check.
3. For the existing paid account, verify the period against Stripe through an authenticated subscriber session. The repair belongs only to the stored subscription owner. Historical checkout intent remains unknown unless an authoritative checkout record resolves it.
4. Continue the Hosted Vault work order with one designated Pro subscriber, its approved operating allowance and synthetic contents. The signed December 15 staging cancellation evidence remains valid. Keep general enrollment closed through the remaining release criteria.

## Production checkout result, December 16

After PR 334 deployed, the owner-controlled Free account opened Billing through the ordinary Google chooser. The account shown beside the purchase button matched the selected Hub account. Get Plus reached the production gateway. Stripe rejected its expired live server key before it opened Checkout. The attempt created no subscription or charge. The screen included part of the provider diagnostic. The gateway change replaces provider text with a customer-safe message and records a fixed diagnostic category for operators.

Replace the gateway’s live server key privately in the production Functions environment of the Netlify project knowtation-gateway, then deploy the gateway. Verify that an unpaid Checkout preview identifies the same Hub account. Verify the existing paid subscriber’s period independently. The checkout failure establishes the key’s condition at the time of this check. Its historical expiry date and its role in earlier renewals are unknown.
