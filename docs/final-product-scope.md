# artzy — product scope

artzy is a Canadian art discovery and collecting experience for art-curious consumers. Its primary journey is to learn about artists, explore individual artworks, understand a selected work, preview it in a room, and review acquisition and framing information.

## Product areas

- **Artists:** artist backgrounds, artistic practice, influences, education, locations and mediums.
- **Marketplace:** visually led exploration of individual artworks with source-linked artwork details and acquisition information. Artwork records and availability claims must be grounded in their listed source.
- **Curatorial Studio:** a single selected-artwork experience that combines curator and Art 101 education, an illustrative room visualizer, purchase-versus-rental information, and optional framing/logistics quotes.
- **My collection:** browser-local saved artworks.

## Curatorial Studio behaviour

The left panel provides curator conversation and relevant Art 101 learning. The centre panel previews the selected work against room presets, wall colours and optional scale references. The right panel presents the supplied purchase/rental terms, the visitor's saved acquisition selection, optional framing quotes, and provider requests for a 48-hour hold, confirmed three-month rental or virtual studio consultation.

The room preview is illustrative, not a measured installation plan. Rental equity credit is displayed only when the provider supplies its calculation. Missing prices, dimensions, availability, quote amounts or rental terms are shown as not supplied; they are not estimated. A provider request is not complete without a verifiable provider receipt.

## Agents and actions

- `gallery_curator`: front agent for discovery, aesthetic preferences and acquisition intent.
- `art_historian_educator`: artist background, materials, technique, conservation, framing and Canadian art context.
- `room_stylist`: room visualizer and saved acquisition selection.

Registered actions are `search_local_artworks`, `get_art_collecting_guide`, `stage_room_mockup`, `add_to_proposal_or_cart` and `confirm_artwork_hold`. The last action requires browser review and confirmation before an external provider request.

## Framing federation

The Queen West Custom Framing & Courier peer is independently hosted. It is contacted only when an HTTPS `ARTZY_FRAMING_NETWORK_URL` is configured for the deployment and the visitor approves the exact origin and fields before the peer manifest is fetched. If no peer URL is configured, the framing feature clearly reports that it is unavailable; artzy does not imply a live provider connection.

## Data and architecture

The app uses FastAPI, Jinja2 and plain HTML, CSS and JavaScript. Browser-owned collections, room state, saved arrangements, acquisition selections and request history are stored in origin-isolated IndexedDB. There is no login, Supabase, server-side customer database, Designer/Consultant mode, client CRM, client brief, project workspace or proposal-alternative workflow. AI provider credentials remain tab-scoped in `sessionStorage` and are not sent to peer networks.
