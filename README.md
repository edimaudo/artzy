# artzy

artzy is a Canadian art discovery and learning application for art-curious people. It is built with FastAPI, Jinja2, HTML, CSS and browser JavaScript. There is no React, Node/npm requirement, Supabase dependency, login system or server-side customer database.

## Product

- **Landing page (`/`)** — artwork-led introduction with a featured work and pathways into the main sections.
- **Artists (`/artists`)** — artist profiles and a dynamically searched directory built from Canadian collection records.
- **Learn about art (`/learn`)** — four editorial sections: History; Materials and techniques; Display and care; Collecting and buying. Search matches article titles, headings and body text.
- **Marketplace (`/marketplace`)** — searchable, paginated artwork discovery. It combines eight source-linked sales-listing snapshots with image-bearing public collection works from Canadian sources. Sales listings and public collection works are identified separately; museum/public collection works are not offered for sale by artzy.
- **Art Studio (`/artwork/{id}`)** — selected artwork, grounded curator interpretation and locally saved acquisition choices where applicable. 
- **My collection (`/collection`)** — browser-local favourites and saved acquisition selections.
- **Ask artzy** — site-wide bottom-right chat panel, persistent across page navigation for the active tab, with a dedicated Settings button in the chat header for BYOK or local Ollama configuration.

There is no separate Home navigation item. The artzy brand links to the landing page.

## Dynamic catalogue

The Marketplace is not restricted to the eight curated sales listings. It fetches and caches two public Canadian collection datasets on the application server:

1. **Government of Ontario Art Collection** — records are used for artist discovery and learning. Some records may not contain a cleared image, so metadata-only records appear in Artists search rather than the visual Marketplace.
2. **Musée d'art contemporain de Montréal (MAC)** — the public-domain-in-Canada dataset is used for visual artwork discovery. artzy only displays image assets whose individual dataset record explicitly marks `estDomainePublicCanada: true`; the source's image-specific conditions remain applicable.

Public feeds are refreshed every six hours per running application instance. No visitor API key, third-party provider setup or catalogue account is required. The app server needs outbound HTTPS access to the two open-data sources to refresh dynamic records. If those sources are unavailable, the eight curated sales-listing snapshots remain available. The Marketplace offers pagination and search over the dynamic feed. Public collection records are for discovery, not commerce; no price, sale availability or rental status is inferred.

The eight source-linked sales listings are static reference snapshots, not live inventory. Their original listing URL is the authority for current price and availability. Artzy does not scrape marketplace pages or invent additional sale listings.

## Local acquisition and collection

Visitors can favourite any artwork into My collection. A source-linked sales listing can also be saved as a local acquisition selection. This does not buy, reserve, rent or contact a gallery. Rental is described only where the source provides explicit terms. Public collection records cannot be saved as purchase or rental selections, but can be favourited for reference.

Artwork favourites, acquisition selections, preferences and non-secret app settings are stored in origin-scoped IndexedDB. JSON backup and restore provide manual portability. There is no cross-device sync.

## Ask artzy and the browser agent network

Ask artzy is available across pages through a bottom-right launcher. Its panel opens upward without changing page width or shifting content. Conversation context persists in `sessionStorage` for the active tab and includes only non-secret current-page, selected-artwork and learning references.

AI chat uses the browser-run agent network and an OpenAI-compatible inference router. BYOK profiles are tab-scoped and are never written to IndexedDB, backups, action arguments or peer requests. Supported choices include OpenAI, OpenRouter, Mozilla Otari, local Ollama and a custom compatible endpoint. Browsing, catalogue search, artist learning, guides, favourites and local acquisition saves do not require AI configuration.

First-party Ask artzy receives its network configuration with the app HTML, so it does not require a separate fetch of public agent resources. The public Agentic Web resources remain served by artzy itself: `/agent-manifest.json`, `/artzy.network.json`, `/links.json`, `/runtime.js`, `/site-actions.js` and `/api/mcp`. The published portable network contains `gallery_curator` and `art_historian_educator`. Local site actions support catalogue search, guide retrieval and saving an acquisition selection. Optional peer-network composition remains a generic runtime capability and is not required by artzy.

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

Deploy the FastAPI application to a Python-compatible ASGI host. Set `ARTZY_PUBLIC_BASE_URL` only when the host cannot supply a trustworthy forwarded HTTPS origin. Public agent artifacts must be served over HTTPS in production.

## Main paths

```text
main.py                         FastAPI routes and public Agentic Web resources
catalogue_service.py            Public Canadian catalogue ingestion, parsing and search
agent_mcp.py                    Public read-only MCP catalogue and learning tools
templates/                      Jinja2 pages
static/styles.css               Inter design system and responsive UI
static/js/main.js               Navigation and customer workflows
static/js/core/                 Browser agent runtime, router, actions, peer loader, IndexedDB
static/js/data/                 Curated sales listings, artists and learning guides
static/public/                  Manifest, resolved network, peer link map and guides
```
