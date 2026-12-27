# Product implementation alignment

This document describes the artzy consumer experience and its agentic-web implementation.

| Area | Product behaviour |
|---|---|
| Artists | Artist profiles explain background, practice, influences, materials and Canadian context. |
| Marketplace | Visitors explore individual artwork records, view source-linked listing details and select a work for deeper consideration. |
| Curatorial Studio | A single selected-artwork workspace combines curator and Art 101 education, an illustrative room visualizer, acquisition information and optional framing. |
| My collection | Visitors save artworks locally in the browser and return to them later. |
| Acquisition | Visitors compare source-supplied purchase and three-month rental terms, save an acquisition option, and may request a hold, confirmed rental or consultation when the provider exposes a request service. |
| Framing | An independently hosted framing peer may return a structured quote after explicit consent to the exact origin and fields. |
| Agent network | `gallery_curator` delegates art education to `art_historian_educator` and visualizer guidance to `room_stylist`. |
| Persistence | Browser-owned data is stored in IndexedDB. No account system or server-side customer database is used. |

## Registered actions

- `search_local_artworks` — source-grounded artwork search.
- `get_art_collecting_guide` — Art 101 and collecting education.
- `stage_room_mockup` — apply visitor-approved room preview settings.
- `add_to_proposal_or_cart` — save the selected artwork and acquisition option to the visitor’s private acquisition selection.
- `confirm_artwork_hold` — request a 48-hour hold, confirmed three-month rental or virtual studio consultation after browser review and confirmation.

## Scope exclusions

There is no Designer or Consultant mode, client CRM, client brief, project workspace, proposal-alternative workflow or client-facing tear-sheet flow.

## External dependencies

Live listing feeds, artwork-provider request endpoints and the separately hosted framing peer require deployment-specific URLs and compatible provider services. A declared peer link does not mean that a provider is connected. artzy does not fabricate artwork, pricing, availability, rental credits or quote amounts when a source does not supply them.
