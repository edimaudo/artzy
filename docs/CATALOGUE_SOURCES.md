# Dynamic catalogue sources

The visual Marketplace combines two classes of records.

## Source-linked sales listings

Eight curated Saatchi Art Canada listing snapshots remain as the initial sale-listing subset. They are not live marketplace inventory. The original listing is authoritative for current price and availability; artzy does not invent new sale records or scrape pages.

## Public collection discovery

The server fetches and caches public open-data feeds and paginates/searches the resulting records:

- Government of Ontario Art Collection: metadata is used for Artist search and education. Image samples are used only where a supplied image link passes the allow-list and publisher's stated image-use criteria.
- Musée d'art contemporain de Montréal: visual Marketplace records are limited to images individually marked `estDomainePublicCanada: true` by the source dataset. Source image conditions still apply.

Public collection records have `recordType: collection`, `isForSale: false`, no price and no rental eligibility. They are discovery records, not sales listings.

The feeds are refreshed every six hours per running app instance. This needs outbound HTTPS from the app server, but no visitor key or provider account. A feed failure leaves the curated eight sales listings available. Metadata-only Ontario records are kept in artist search; visual Marketplace results require an actual source-cleared image.
