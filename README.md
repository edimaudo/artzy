# artzy

artzy is a Canadian art discovery and collecting application for art-curious consumers. It uses FastAPI, Jinja2, plain HTML/CSS/JavaScript and origin-scoped IndexedDB. It does not use React, Node/npm or Supabase.

## Main destinations

- **Home** introduces the product and provides direct paths into Artists, Learn about art and Marketplace.
- **Artists** presents source-grounded profiles with consistent artwork cards, artist background, practice, materials and links to the artist's catalogue. Search covers artist names, locations, practice, materials and featured works.
- **Learn about art** is a separate learning library organized into Art history, Materials and techniques, Display and care, and Collecting and buying. Search ranks and filters the guides by their titles, section headings and guide content.
- **Marketplace** is for visual discovery of individual, identifiable artworks. Search and filters work against catalogue records. Cards show the work, artist, medium, dimensions, year when supplied and purchase-price information when supplied.
- **Art Studio** opens from a selected artwork. The Artwork tab presents the work at a useful scale, its catalogue facts and a richer curator's perspective grounded in the artist and source notes. The Room visualizer tab connects room staging with acquisition options and framing.
- **My collection** is built by favouriting works with the heart control on Marketplace cards or in Art Studio. Favourites are saved in IndexedDB and can be removed from either location.

The application has no separate Designer or Consultant mode, client-management area or client-project workflow. The landing page is the Home destination; unmatched HTML routes render the custom 404 page.

## Art Studio and acquisition

The room visualizer supports room presets, wall colour, scale references, wall dimensions and saved arrangements. Its preview is illustrative and is not a measured installation plan.

The acquisition panel compares purchase and a three-month rental only when the artwork listing supplies confirmed commercial terms. Rental equity credit is shown only when the source supplies a value; otherwise the field remains “Not supplied”.

A framing quote can be requested from a separately hosted peer network when `ARTZY_FRAMING_NETWORK_URL` is configured to that peer's HTTPS `framing_advisor` network URL. The interface identifies Queen West Custom Framing & Courier and shows the exact peer origin and fields before requesting permission. No peer is contacted until the visitor approves. A returned quote is shown only when it passes the structured CAD quote contract.

A 48-hour hold, rental request or virtual studio consultation can be submitted only to a configured artwork-provider request service. The browser presents the action for confirmation, and artzy records success only when the provider returns a verifiable receipt.

## Artwork source boundary

The Marketplace seed contains individually identifiable source-linked artwork records. This is a curated reference snapshot, not live inventory. Prices and availability must be checked against the original listing. External provider records are rejected unless they include an artist, medium, HTTPS image and HTTPS original-listing URL.

See `docs/ARTISTS_AND_ARTWORKS.md` for the source register and provenance boundaries.

## Browser storage and privacy

Artwork favourites, acquisition selections, room arrangements, request history, preferences and non-secret settings are stored in origin-scoped IndexedDB. There is no Supabase database, user account system or automatic cross-device sync. JSON backup and restore provide manual portability. AI credentials are stored only in tab-scoped `sessionStorage`; they are excluded from IndexedDB and backups. The app has no server-side customer database.

The framing peer is a separate origin with its own storage. It receives only the exact quote request fields approved in the browser and returns a structured quote. It does not receive AI credentials, the visitor's collection, unrelated conversation history or private context.

## Run locally

Python 3.10 or newer:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
uvicorn main:app --reload
```

Open `http://127.0.0.1:8000`.

## Deployment

Deploy the FastAPI application to the configured Python-compatible Vercel runtime. Set `ARTZY_FRAMING_NETWORK_URL` only when the independently hosted Queen West Custom Framing & Courier peer is deployed and publishes its `framing_advisor` network. Leave it unset until the peer is live; the framing controls then explain that no service is connected.

Optional `ARTZY_PUBLIC_BASE_URL` configures the canonical HTTPS origin for public Agentic Web resources. Catalogue APIs, where supported and authorized, are configured at deployment through `ARTZY_CATALOGUE_SOURCES_JSON` or documented legacy variables. The website does not treat ordinary public web pages as APIs.

## Project layout

```text
main.py                  FastAPI application, landing page and 404 handling
 templates/               Jinja2 application shell and 404 page
static/styles.css        Responsive Inter typography and application styles
static/js/main.js        Navigation, search and consumer workflows
static/js/core/          Agent runtime, actions, peer, IndexedDB and backup modules
static/js/data/          Source-linked artist, artwork and learning content
content/                 Author-managed content area
static/public/           Agent manifest, network graph and link map
agent_mcp.py             Read-only public MCP capabilities
```

## Site-wide agent chat

Ask artzy is available on every page through a bottom-right launcher. Its panel opens upward as a fixed overlay without widening or reflowing the application. The Art Studio curator and global assistant share the same browser-run `gallery_curator` network, conversation history and compact session context across page navigation. Expand **AI settings and API key** in the assistant to choose a provider, model and API base URL, enter a BYOK key, test the connection or clear the key. The assistant can search the published artwork catalogue and learning guides, and propose registered room and acquisition actions. The browser validates action arguments and requests user approval for writes; a model response alone is not treated as a completed provider transaction. Chat history and the active artwork selection are retained in tab-scoped session storage; the API key remains tab-scoped and is not written to IndexedDB.
