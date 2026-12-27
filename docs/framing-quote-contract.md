# Framing and art-logistics provider contract

A framing or logistics provider can be registered in **Settings → Provider connections** with its published agent-network URL. artzy supports multiple providers and does not require or preselect a particular vendor. It does not contact a provider origin until the visitor approves a consent dialog naming the provider, origin, purpose and exact fields to be shared.

## Request context shared after consent

Only these values are sent to the locally running peer agent:

- `artwork_title`
- `artwork_dimensions`
- `requested_frame`
- `requested_glazing`
- `delivery_city`

The request excludes the visitor's model-provider key, conversation history, collections, other acquisition items and private `sly_data` context. The peer's manifest and network must be served over HTTPS with browser CORS headers. The manifest must publish the exact network name matching the configured URL. Any additional origin requires its own consent.

## Required peer response

The peer agent must return one JSON object, not prose:

```json
{
  "currency": "CAD",
  "line_items": [
    { "description": "Walnut float frame", "amount": 320 },
    { "description": "UV acrylic", "amount": 80 }
  ],
  "subtotal": 400,
  "delivery": 40,
  "taxes": 57.2,
  "total": 497.2,
  "estimated_delivery_days": 7,
  "valid_until": "2026-12-22"
}
```

`currency`, at least one non-empty line item, line-item amounts, subtotal, delivery, taxes and total are required. All amounts must be non-negative CAD numbers. Subtotal must equal the line-item sum and total must equal subtotal + delivery + taxes (tolerance CAD 0.02 for rounding). `estimated_delivery_days` and `valid_until` are optional.

artzy displays the provider-reported estimate only after validating this structure and its arithmetic. It does not independently certify the provider's price list or commercial authority. Confirm final pricing and availability with the vendor. Missing fields, malformed JSON, unsupported currency or inconsistent totals fail closed; no quote is stored.

## Quote expiry

`valid_until` is optional. When present, it must be an ISO 8601 date (`YYYY-MM-DD`) or a timezone-qualified timestamp. A date-only value remains valid through the named calendar day; a timestamp expires at the specified instant. Expired quotes remain visible in saved quote history but are excluded from current framing/acquisition summaries and marked expired in acquisition details. Request a refreshed quote before relying on an expired amount.
