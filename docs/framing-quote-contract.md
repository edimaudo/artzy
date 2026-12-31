# Framing and art-logistics provider contract

A framing or logistics provider can be configured in **Settings → Gallery and service connections** by entering its published HTTPS network URL, which must end in `/framing_advisor`. A deployment may also supply `ARTZY_FRAMING_NETWORK_URL`. The provider name and network URL are stored with the provider connection. When an artwork comes from a configured catalogue provider, artzy uses only the framing network associated with that same provider; it does not send a quote request to another gallery's framer. Saving the URL does not contact the peer. Before the first contact, artzy shows the provider name, exact origin, purpose and exact request fields and waits for approval. Each additional origin requires its own consent. The public manifest, links and exact network definition must be CORS-readable by artzy's browser runtime.

## Request context shared after consent

Only these values are sent to the locally running peer agent:

- `artwork_title`
- `artwork_dimensions`
- `requested_frame`
- `requested_glazing`
- `delivery_city`

The request excludes the visitor's model-provider key, conversation history, saved collection, acquisition selections and private `sly_data` context. The peer's manifest and network must be served over HTTPS with browser CORS headers. The manifest must publish the exact network name matching the configured URL. Any additional origin requires its own consent.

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
