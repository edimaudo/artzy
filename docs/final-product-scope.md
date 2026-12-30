# artzy product scope

artzy is a Canadian art discovery and collecting experience for art-curious consumers. Its primary journey is to learn about artists, explore individual artworks, understand selected works, and review acquisition and framing information.

## Main destinations

- **Artists:** artist backgrounds, locations, practices, influences, materials and available profiles.
- **Marketplace:** visual discovery of individual source-linked artworks with artist, medium, dimensions, year and available acquisition information.
- **Learn about art:** a dedicated learning library organized into Art history; Materials and techniques; Display and care; and Collecting and buying. Search looks across titles, section headings, article text and sources, then presents the matching guide.
- **Art Studio:** the selected-artwork experience with artwork details, a grounded curator's perspective, purchase or three-month rental information, acquisition selection and optional framing/logistics quotes.
- **My collection:** artwork saved by the visitor with the favourite control.
- **Ask artzy:** a shared assistant available on every page. The bottom-right launcher opens a wide viewport overlay without changing page width. Conversation history persists for the tab session; current page, selected artwork and learning guide are passed separately as private structured context to the caller's agent invocation, never appended to the visitor's message or forwarded to peers by default.

## Agent network

The public browser-run network uses `gallery_curator` as its front agent and delegates learning questions to `art_historian_educator`. Registered local actions provide catalogue search, learning-guide retrieval, acquisition selection and provider requests. Framing/logistics is a separate peer network and is contacted only after the visitor approves the exact origin and requested fields.

The network publishes a resolved JSON definition and manifest, peer-link metadata, browser runtime and registered site-action catalog. BYOK supports Mozilla Otari, OpenRouter, OpenAI, local Ollama and custom OpenAI-compatible endpoints. The active caller router owns inference; peer networks do not receive visitor credentials.

## Architecture and boundaries

The application uses FastAPI, Jinja2 and plain HTML, CSS and JavaScript. Artist, artwork, guide and public network content is served by the site. User collections, preferences, acquisition selections and request history are stored in origin-isolated IndexedDB. There is no login, Supabase, server-side customer database, Designer/Consultant mode, client CRM, client brief, project workspace or proposal-alternative workflow. AI provider credentials remain in tab-scoped `sessionStorage` and are not included in IndexedDB backups or sent to peer networks.
