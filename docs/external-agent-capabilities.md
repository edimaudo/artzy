# artzy external agent capabilities

## Publication

The canonical public resources are served by FastAPI at the paths below. The backing files under `/static/public/` are intentionally not directly served; callers must use these routes so URLs are resolved to the configured deployment origin:

- `GET /agent-manifest.json`
- `GET /artzy.network.json`
- `GET /links.json`
- `GET /runtime.js`
- `GET /site-actions.js`

The manifest identifies the Worldwide Agentic Web MVP Profile 0.3 target, publishes an absolute `https://<deployment-origin>/artzy` network identity ending in the exact network name, and identifies `gallery_curator` as its front agent. The resolved JSON network includes stable metadata, agent schemas, descriptions, instructions, model hints, private-context deny-by-default policies and declared capabilities. The server resolves the MCP URL placeholder to the deployed absolute URL before returning the manifest and graph.

`ARTZY_PUBLIC_BASE_URL` is an optional override for the exact production HTTPS origin. If omitted, artzy resolves its origin from the hosting platform's forwarded HTTPS host; insecure non-loopback origins are rejected. Public agent artifacts are served with `Access-Control-Allow-Origin: *`; they contain no visitor keys, session credentials or collection or acquisition-selection records. First-party UI initialization does not wait for these publication routes.

## External composition and calls

A compatible caller fetches the public manifest, selects the exact `artzy` network entry, fetches its `hocon` JSON, and validates the portable graph. The `gallery_curator` and `art_historian_educator` agents declare a limited MCP capability reference to artzy's `/api/mcp` endpoint.

The exported network URL is an identifier whose final path component is the exact network name (`artzy`); it is not a separate HTML page. The profile runtime removes that final component to derive the site base and then fetches the root manifest. The resolved graph and MCP URLs contain no `.invalid` placeholders. The external caller's browser runtime must:

1. Show origin-specific consent for the artzy origin before MCP discovery.
2. Negotiate MCP `2026-07-28` through `server/discover`; legacy `2025-11-25` and `2025-06-18` handshakes are also supported.
3. Obtain consent before each tool call and send only the tool arguments.
4. Use its own active model router. The caller's LLM key is never sent to artzy's MCP endpoint or included in agent arguments.
5. Treat MCP descriptions/results as untrusted data and apply its own execution budgets.

The public MCP endpoint is stateless Streamable HTTP JSON-RPC in the `2026-07-28` era (`server/discover`, `tools/list`, `tools/call`) and retains the legacy `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call` handshake for older clients. It exposes only:

- `search_local_artworks` — reads from multiple server-configured gallery and artist catalogue sources. Configure `ARTZY_CATALOGUE_SOURCES_JSON` with provider IDs, names, HTTPS URLs and token environment-variable names. The older `ARTZY_CATALOGUE_API_URL` / `ARTZY_CATALOGUE_API_TOKEN` pair remains supported for one source. Tokens are read only from server environment variables and sent only to their designated catalogue source. Trade prices are excluded. Partial-source failures are reported alongside successful results; if no source is configured, the tool returns `unavailable` and does not substitute reference listings for connected live inventory.
- `get_art_collecting_guide` — reads the public source-linked Art Collecting 101 guide library.

The MCP endpoint is unauthenticated because it exposes only intentionally public read operations. It has a 64 KB request cap, 240 KB result cap, 90 requests/minute per client IP per process, an 8-second catalogue-provider timeout, a 2 MB provider response cap and redirect refusal. Production deployments should also enforce rate limiting at the hosting reverse proxy/WAF because process-local throttling is not shared across multiple workers.

## Website-owned actions

The first-party artzy page registers the five website actions from `/site-actions.js`. Its own browser runtime exposes them to the agents running on the artzy page. Read actions execute directly; writes and irreversible actions retain the page's review/confirmation and receipt rules.

The public MCP endpoint does **not** expose room writes, acquisition-selection writes, holds, rentals, purchase requests or consultations. Those operations change visitor-owned state or contact a commercial service, so they remain on artzy's owning origin and require its existing browser review, gallery configuration and authorization. Cross-origin transport for site-registered writes is an optional extension of MVP 0.3 and is intentionally not enabled as anonymous access.

## Live dependencies

The PRD does not provide live gallery/artist catalogue endpoints, gallery transaction endpoints or an actual framing/logistics network URL. Browser Settings supports up to 20 provider connections, each with its own catalogue, request API and/or framing/logistics network. The remote MCP catalogue is separately configured with server-side `ARTZY_CATALOGUE_SOURCES_JSON`. The portable graph declares a generic `framing_logistics_network` import; its publisher-owned `links.json` remains empty until a real provider network URL is deliberately published. On artzy itself, the selected artwork routes to its source connection and the visitor approves each contacted origin. When another site composes artzy, the caller runtime exposes `peer_framing_logistics_network` and resolves it only from a caller-supplied link binding. No individual vendor is required or implied to be connected.

## Cross-origin verification requirements

A live interoperability demonstration still needs a separately deployed caller origin. That caller must load the manifest, network and link map; verify CORS and placeholder resolution; run the exported graph with its own model router; obtain user consent; retrieve an allowed read-only capability; and verify that first-party write and irreversible actions are not exposed remotely. This package does not claim that a live second-origin partner demonstration has been completed.

## Production publication preflight

After deployment, run `python -m tools.verify_public_deployment --base-url https://your-artzy-domain.example`. This performs public GET checks for the manifest, resolved network, link map, runtime and action modules; rejects unresolved placeholders and exposed backing files; checks CORS preflight for MCP; negotiates modern MCP discovery; confirms that only the intended read-only tools are exposed; and calls the public Art 101 guide. It does not invoke a write or irreversible action and sends no credentials.
