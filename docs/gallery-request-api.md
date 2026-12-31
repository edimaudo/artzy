# Artwork provider request API contract

Each gallery, artist collective or other artwork source may expose a request API URL through its visitor-configured provider connection in **Settings → Gallery and service connections**, or through a separately deployed integration. A request is routed only to the endpoint belonging to the selected artwork's originating provider; it never falls through to a different source. Built-in Saatchi Art Canada reference listings have no artzy transaction endpoint and do not offer a hold or rental request until the source itself supplies a real transaction service. The browser sends a `POST` with `credentials: omit`, `redirect: error`, JSON content type and an `Idempotency-Key` header. The eight curated Saatchi Art snapshot listings do not provide artzy with a transaction API, so hold/rental/consultation controls are not shown for those works.

## Request body

```json
{
  "artwork_id": "gallery-artwork-123",
  "provider_id": "gallery-north",
  "provider_name": "Gallery North",
  "mode": "hold_48h",
  "buyer_name": "Visitor supplied name",
  "delivery_city": "Toronto",
  "request_id": "client-generated-uuid"
}
```

`mode` is one of `hold_48h`, `purchase_enquiry`, `rent_3mo` or `consultation`. The provider ID/name are included when the selected artwork originated from a registered source. The `artwork_id` sent is that provider's original ID, not artzy's namespaced display ID.

A purchase enquiry is not a paid order. A rental request is not a signed rental agreement. A hold becomes confirmed only when the provider returns a verifiable receipt and explicitly identifies a confirmed status. No payment is taken by this request flow.

## Required response

A successful HTTP response must be JSON containing a non-empty `receipt_id`:

```json
{
  "receipt_id": "gallery-receipt-123",
  "status": "received",
  "message": "Request received. A gallery representative will follow up."
}
```

Recognized statuses include `received`, `submitted`, `pending`, `processing`, `confirmed`, `accepted`, `booked`, `rejected`, `declined`, `unavailable`, `cancelled` and `canceled`. A receipt proves submission/receipt; artzy only labels a request confirmed when the provider explicitly returns a confirmed/accepted/booked status.

## Optional status and cancellation endpoints

To enable manual status refresh, return a same-origin `status_url`. To allow the visitor to request cancellation, return a same-origin `cancel_url`:

```json
{
  "receipt_id": "gallery-receipt-123",
  "status": "pending",
  "status_url": "/api/requests/gallery-receipt-123",
  "cancel_url": "/api/requests/gallery-receipt-123/cancel"
}
```

The status endpoint must accept `GET` and return the same `receipt_id` plus a recognized status. The cancellation endpoint must accept `DELETE` and return the same receipt ID with `status: "cancelled"` or `"canceled"` only after the provider has actually cancelled the request. Both URLs must resolve to the exact same origin as the configured request endpoint; cross-origin and insecure URLs are rejected. artzy does not automatically retry requests, poll status or assume cancellation succeeded.

## Browser data and provider responsibilities

Request history, receipt IDs, buyer name, delivery city and artwork snapshot are stored in IndexedDB on the current browser origin. They are not sent to artzy's FastAPI server and are not synchronized across devices. The source provider is responsible for inventory, request validation, authoritative hold expiry, booking, rental/purchase agreements, payments, cancellations and commercial terms. The provider should implement idempotency using the request ID and return stable receipts.
