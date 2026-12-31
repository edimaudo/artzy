# Canadian artwork catalogue provider contract

artzy can query external galleries, artist collectives and other inventory publishers when a visitor configures catalogue endpoints in **Settings → Gallery and service connections**. Those browser-side catalogue connections are stored in origin-scoped IndexedDB and are contacted only after the visitor approves the exact provider origin and filters for the search. Separately, the read-only MCP catalogue can use server-configured sources via protected environment variables. An external catalogue must expose a documented JSON API, support the artzy origin through browser CORS for visitor-configured searches, and provide source-identifiable artwork records.

The Marketplace view also includes source-linked reference listings from Saatchi Art Canada; these are not synchronized inventory. Visitor-configured catalogue connections are independent per provider and can be enabled, paused, edited or removed in Settings. Each catalogue URL must use HTTPS (HTTP is allowed only for localhost development) and permit browser CORS requests from the artzy origin. Each provider is queried independently. A failed source is reported while successful sources remain searchable; if every configured source fails, artzy displays an error and does not substitute unrelated sample records.

## Catalogue response

The endpoint may return either a JSON array or an object with an `artworks` array and optional `nextCursor`. Cursor pagination is supported for up to 10 pages of 100 records per source, with a 50-page aggregate request budget across all configured sources and a 1,000-record combined display limit. If the budget or combined limit is reached, the interface states that results were limited so visitors can narrow their filters. The API should honour `limit` and `cursor`; artzy sends `limit=100` on searches and `limit=1` for the connection probe. A repeated cursor or duplicate artwork ID fails that provider's response rather than silently returning partial results.

artzy sends these query parameters when set: `q`, `city`, `style`, `medium`, `max_price`, `max_rental_monthly_cad`, `min_width_in`, `max_width_in`, `min_height_in`, `max_height_in`, `palette`, and `rent_eligible`. Width and height filters are expressed in inches regardless of the artwork record unit.

Each record must include a unique, non-empty `id` and `title`, a named `artist`, a non-empty `medium`, an HTTPS `imageUrl` and an HTTPS `sourceUrl` pointing to the original artwork listing. These provenance and visual fields are mandatory. Incomplete records are rejected instead of being displayed as real artwork. Optional fields:

| Field | Type | Meaning |
|---|---|---|
| `artist` | string | Required artist or studio name |
| `medium` | string | Required catalogue medium, such as oil on linen |
| `style` | string | Catalogue style category |
| `city` | string | Artist location used by the Marketplace location filter |
| `dimensions` | object | `{ "width": 36, "height": 48, "unit": "in" }`; supported units: `in`, `inch`, `inches`, `cm`, `centimetre(s)`, `centimeter(s)`, `mm`, `ft`, `feet` |
| `palette` | string array | Explicit catalogue-assigned tags: `blue`, `green`, `earth`, `neutral`, `red`, `yellow`, `pink`, `monochrome`, `multicolour`, `warm`, `cool` |
| `imageUrl` | string | Required HTTPS image URL matching the original work, or a path on the artzy origin for the local application |
| `sourceUrl` | string | Required HTTPS URL for the original artwork listing |
| `priceCAD` | number | Confirmed purchase price in Canadian dollars |
| `tradePriceCAD` | number | Source-confirmed trade price in Canadian dollars; shown in the acquisition details when supplied, never shown as a general discovery price |
| `rentEligible` | boolean | Whether rental availability has been confirmed |
| `rental.monthlyCAD` | number | Confirmed monthly rental price in Canadian dollars |
| `rental.purchaseCreditCAD` | number | Confirmed purchase credit for the rental |
| `availability` | string | Catalogue-supplied availability statement |
| `provenance` | string/object | Provenance information supplied by the source provider |
| `source` | string | Optional source label shown in artwork details |

Example:

```json
{
  "artworks": [
    {
      "id": "gallery-work-1042",
      "title": "Evening Harbour",
      "artist": "Artist name from gallery record",
      "medium": "Oil on linen",
      "imageUrl": "https://images.example.org/work-1042.jpg",
      "sourceUrl": "https://gallery.example.org/artwork/work-1042",
      "style": "Landscape",
      "city": "Toronto",
      "dimensions": { "width": 36, "height": 48, "unit": "in" },
      "palette": ["blue", "cool"],
      "priceCAD": 2400,
      "tradePriceCAD": 2100,
      "rentEligible": true,
      "rental": { "monthlyCAD": 180, "purchaseCreditCAD": 540 },
      "availability": "Available",
      "provenance": "Gallery-supplied provenance statement"
    }
  ]
}
```

Provider-local artwork IDs are preserved as `providerArtworkId`. artzy namespaces duplicate IDs across different providers in the browser so that selection, collection, staging and acquisition-selection records remain unambiguous. The originating `providerId` and `providerName` are retained and used to route acquisition requests back to the correct provider.

Missing commercial or provenance details remain unknown. Purchase-price filters exclude records without a confirmed numeric purchase price. Monthly-rental filters exclude works unless eligibility and a numeric monthly rate are supplied. Invalid or non-HTTPS remote images and listing URLs are rejected. artzy never invents artist information, artwork images, prices, availability, rental credits or provenance.

## External agent catalogue configuration

The public, read-only MCP catalogue tool can query multiple sources using a server-side environment variable. Its value is a JSON array of `{ "id", "name", "url", "token_env" }` records. Example:

```bash
ARTZY_CATALOGUE_SOURCES_JSON='[
  {"id":"gallery-north","name":"Gallery North","url":"https://gallery-north.example/api/artworks","token_env":"GALLERY_NORTH_TOKEN"},
  {"id":"artist-collective","name":"Artist Collective","url":"https://artists.example/api/catalogue","token_env":"ARTISTS_API_TOKEN"}
]'
GALLERY_NORTH_TOKEN='server-side-secret'
ARTISTS_API_TOKEN='another-server-side-secret'
```

Token values belong in protected server environment variables; only the environment-variable names appear in the JSON configuration. The older `ARTZY_CATALOGUE_API_URL` and `ARTZY_CATALOGUE_API_TOKEN` variables remain supported as a single-source compatibility option. The external MCP tool returns at most 100 combined records and never exposes trade pricing or provider credentials.

Use **Test catalogue** for a source's basic response-shape probe. Reachability does not certify inventory freshness, CORS for every deployment origin, price accuracy or commercial availability. Those facts remain the source provider's responsibility.
