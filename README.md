# artzy

artzy is a Canadian art discovery, education, room-visualization and acquisition application for art-curious consumers. It uses FastAPI, Jinja2 and plain browser JavaScript; it does not use React, Node/npm or Supabase.

## Customer journey

- **Artists** introduces artists working in Canada through source-grounded profiles, practice, influences, materials and featured works.
- **Marketplace** is for visual discovery of individual, identifiable artworks. Cards include the artwork image, title, artist, medium, dimensions, year where supplied, a visual reading and a direct source listing.
- **Curatorial Studio** opens from a selected artwork. Its curator and Art 101 learning panel, room-wall visualizer, and acquisition/framing panel all work around that artwork.
- **Art 101** provides material, framing, care, Canadian art history, provenance and collecting guidance.
- **My collection** saves artworks for personal reference. It is distinct from an acquisition selection and has no item-count badge.

There is no separate Designer or Consultant mode, client-management area, client brief, project workspace, proposal-alternative workflow or client tear-sheet flow.

## Curatorial Studio

The left panel combines the gallery curator with topic-level Art 101 learning and artwork-specific source details. The centre panel stages the selected artwork in a room preset with wall colour, scale reference and proportional wall controls. The room image is illustrative and is not a measured installation plan.

The right panel compares purchase with a three-month rental only when the listing supplies confirmed commercial terms. Rental equity credit is displayed only when the source supplies a value; otherwise the field remains “Not supplied”. The visitor can save the work to My collection or add it to a single acquisition selection.

A framing quote can be requested from a separately hosted peer network when `ARTZY_FRAMING_NETWORK_URL` is configured to that peer's HTTPS `framing_advisor` network URL. The interface identifies Queen West Custom Framing & Courier and shows the exact peer origin and fields before requesting permission. No peer is contacted until the visitor approves. A returned quote is shown only when it passes the structured CAD quote contract; no provider price is estimated by artzy.

A 48-hour hold, rental request or virtual studio consultation can be submitted only to a configured artwork-provider request service. The browser presents the exact action for confirmation, and artzy records success only when the provider returns a verifiable receipt. No request API is implied by a source listing alone.

## Artwork source boundary

The current Marketplace seed contains eight individually identifiable Saatchi Art Canada listing snapshots. Each record includes its original listing URL and matching source image. This is a curated reference snapshot, not live inventory. Prices and availability must be checked at the original listing. External provider records are rejected unless they include an artist, medium, HTTPS image and HTTPS original-listing URL.

See `docs/ARTISTS_AND_ARTWORKS.md` for the source register and provenance boundaries.

## Browser storage and privacy

Artwork collection, acquisition selection, room arrangements, request history, preferences and non-secret settings are stored in origin-scoped IndexedDB. There is no Supabase database, user account system or automatic cross-device sync. JSON backup and restore provide manual portability. AI credentials are stored only in tab-scoped `sessionStorage`; they are excluded from IndexedDB and backups. The app has no server-side customer database.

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

Optional `ARTZY_PUBLIC_BASE_URL` configures the canonical HTTPS origin for public Agentic Web resources. Catalogue APIs, where supported and authorized, are configured at deployment through `ARTZY_CATALOGUE_SOURCES_JSON` or the documented legacy variables. The website does not treat ordinary public web pages as APIs.

## Project layout

```text
main.py                  FastAPI application and public agent routes
templates/index.html     Application shell and Curatorial Studio
static/styles.css        Responsive application styles
static/js/main.js        Consumer navigation and workflows
static/js/core/          Agent runtime, actions, peer, IndexedDB and backup modules
static/js/data/          Source-linked artist, artwork and Art 101 content
content/                 Author-managed content area
static/public/           Agent manifest, network graph and link map
agent_mcp.py             Read-only public MCP capabilities
```
