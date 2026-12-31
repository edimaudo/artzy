# Worldwide Agentic Web implementation

artzy publishes its own resources: `agent-manifest.json`, `artzy.network.json`, `links.json`, `runtime.js`, `site-actions.js` and `/api/mcp`.

The resolved JSON network contains `gallery_curator` as front agent and `art_historian_educator` as its learning specialist. Registered local actions are `search_local_artworks` (read), `get_art_collecting_guide` (read) and `save_acquisition_selection` (write). The browser runtime validates network schemas, routes model tool calls, applies execution limits and requires visitor approval for local writes.

BYOK uses the browser-selected inference router. The credential is tab-scoped and is not included in published artifacts, agent instructions, action arguments or peer requests. The peer-network loader is optional and obtains origin-specific user approval before fetching a peer manifest and network definition. Artzy itself does not require a peer network.

