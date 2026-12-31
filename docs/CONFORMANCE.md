# artzy — Worldwide Agentic Web MVP Profile 0.3 conformance notes

This document maps the current FastAPI application and browser runtime to the
[Worldwide Agentic Web MVP Profile 0.3](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md).
It distinguishes application capabilities present in this package from
interoperability evidence that still requires a real peer site or public deployment.

## Architecture boundary

FastAPI serves the Jinja2 page, CSS, browser JavaScript, public agent manifest,
network definition, peer links and the registered site-action module. It does not
run the agents or receive model credentials. The browser runtime executes the
Neuro SAN-style graph and selects the caller's active inference router. This
matches the specification's browser execution model while keeping the application
itself Python + FastAPI + Jinja2.

## User interface integration

The **Ask artzy** assistant is registered in the shared application shell and is available from every page through an accessible bottom-right launcher. Opening it reveals an upward-opening, viewport-fixed overlay; it does not change document width or reflow page content. The Art Studio presents a curator's perspective and a control that opens the same site-wide Ask artzy assistant; there is a single chat interface, not a second embedded conversation. Chat history is retained in tab-scoped session storage. Current page, selected artwork and active learning section or guide are passed separately to the browser runtime as structured `sly_data` for the current invocation. They are not appended to the visitor's ordinary request text and are not forwarded to peer networks because the published field allow-list is empty. Provider, model, API URL and BYOK configuration are available in the assistant's expandable AI provider and API key section. The interface can request catalogue and guide reads and can propose registered acquisition-selection writes. Settings manages up to 20 independent gallery/service connections; Marketplace uses enabled catalogue connections after origin-specific consent, and visitors can choose a configured framing partner for each artwork, and the choice is persisted in IndexedDB and retained in backups. Provider-specific request endpoints are never routed to another gallery. The action runtime validates schemas and presents the exact action and arguments for approval before dispatch. The provider key remains in tab-scoped session storage and is sent only to the selected LLM router, not to artzy's public manifest, MCP endpoint or a peer network.

## Capability status

| Profile requirement | Current implementation | Status |
|---|---|---|
| Portable agent representation | `artzy.network.json` publishes the `gallery_curator` and `art_historian_educator` graph using the Neuro SAN data shape. | Implemented for artzy's published graph |
| Resolved data-only network | No coded-tool class, Python path, secret or publisher-only include is placed in the public network. Common definitions are resolved by the browser validator. | Implemented for the supported data subset |
| Published graph conformance | The exported graph uses the Neuro SAN data-only constructs for network metadata, LLM hints, named agents, function/input schemas, internal delegation, MCP references and deny-by-default allow policies. The runtime and static preflight validate this graph's supported subset and reject unsupported executable forms. | Pass for the published graph; no claim of a complete generic upstream validator |
| Public manifest | `/agent-manifest.json` identifies exact network name, front agent, definition URL, router metadata, peer policy and site-action module. | Implemented |
| Public peer links | `/links.json` is served with CORS. `manifest.linking` publishes nsDeploy-compatible `nsdeploy-link/v1` imports/exports; symbolic references are declared in the manifest, while publisher-owned URL bindings live only in `links.json`. The map intentionally contains no invented provider URL. User-supplied overrides stay local to the browser. | Publication structure implemented; provider binding optional until configured |
| CORS publication | Manifest, network and links routes permit cross-origin GET requests and OPTIONS preflight. | Implemented locally |
| Browser execution | JavaScript runtime executes the front agent, delegates to internal agents, invokes site actions, handles streamed provider responses and propagates tool errors. | Implemented in the browser runtime |
| Pluggable inference / BYOK | OpenAI-compatible browser router supports OpenAI, OpenRouter, Mozilla Otari, Ollama and custom endpoints. User credentials remain in tab-scoped session storage and are attached only to model-router requests. | Implemented for OpenAI-compatible endpoints |
| Default publisher-funded model | No publisher-funded default credential or inference endpoint is configured. Visitors must configure a provider/key where required. | Not implemented |
| Local site actions | `/site-actions.js` exports the standard `registerActions(actions)` interface. Four current site actions are registered separately from the portable agent graph; the app runtime checks registration contracts before exposing them. | Implemented |
| Write / irreversible review | The browser, not the model, owns confirmation. Hold/rental/consultation requires a service receipt; ambiguous outcomes are reported as unknown and not retried. | Implemented; live gallery service pending |
| Public MCP capabilities | artzy exposes a stateless, public read-only MCP endpoint for catalogue search and Art 101 guides. The browser client negotiates modern `2026-07-28` discovery and retains `2025-11-25` / `2025-06-18` compatibility; discovery and every tool call require origin-specific consent. | Implemented locally; a real public cross-origin deployment has not been demonstrated |
| External caller composition | Artzy publishes the manifest, network and link map required by a separate-origin caller; its public read-only MCP capability can be invoked after consent. | Caller-side integration is not bundled or demonstrated; public deployment remains outstanding |
| Cross-origin writes | Artzy's acquisition and gallery actions remain first-party browser actions. They are not exposed as anonymous remote writes. | Intentionally not exposed; cross-site action transport is outside MVP 0.3 minimum |
| MCP OAuth / authenticated servers | Browser OAuth/SSO and authenticated MCP credential acquisition are not included. Authentication is outside the minimum profile's core publication and network composition requirements. | Not implemented |
| Peer network loading | After consent, exact named peer manifest, link map and network definition are fetched without credentials and run in the caller's browser with the caller's active router. | Implemented in the browser runtime; framing provider remains unconfigured |
| Peer policy | Caller and peer manifest origin policy is checked before contact; each further peer hop is separately consented. | Implemented in the browser runtime |
| Private context | `sly_data` is deny-by-default; only explicitly allowed named fields can cross a peer boundary. Credential-shaped keys are always blocked. | Implemented in the browser runtime |
| Execution bounds | Limits cover total duration, model steps, agent invocations, delegation depth, peer calls, remote/MCP calls, tool calls per response and sequential tool concurrency. | Implemented in the browser runtime |
| Redirect handling | Fetches use `redirect: "error"` and fail closed. The app does not follow a redirect and then request approval for the new destination. | Safe refusal implemented; redirect re-consent interoperability remains partial |
| Observable execution | The UI inspector receives agent, delegation, action, MCP, peer, consent and failure events without storing provider credentials in the trace. | Implemented |

## Execution limits

The current browser runtime enforces these application-level ceilings:

- 90 seconds for one top-level composition.
- 12 total agent invocations.
- 24 total model steps, with a maximum of 8 per agent.
- 4 peer-network calls and 6 total remote/MCP calls.
- 4 delegation levels.
- 8 model tool calls in one response.
- Sequential tool dispatch (`maxConcurrency = 1`) to avoid concurrent writes.
- 1 MB maximum for each fetched peer public JSON artifact; 1 MB model response cap and 256 KB MCP response cap.

The public network also declares `max_execution_seconds`, `max_steps` and
`request_timeout_seconds`. Runtime-level ceilings cannot be increased by a peer.

## External dependencies and conformance blockers

These are not fabricated in the package and cannot be marked complete without
real external resources:

1. **Public HTTPS deployment:** The package serves canonical artifacts through FastAPI locally. A public site URL and independent caller demonstration have not been deployed from this environment. A production deployment should set `ARTZY_PUBLIC_BASE_URL` when a stable canonical origin is needed; otherwise managed HTTPS request headers are used to resolve the public URLs. The JSON artifacts are served by the application routes.
2. **Actual framing/logistics network:** The generic framing/logistics peer import is declared. A real provider network URL is configured per provider in the browser and contacted only after consent. No named commercial provider is hardcoded.
3. **Canonical upstream schema validator:** The network is constrained to the data-only Neuro SAN fields supported by this runtime and checked against the published Neuro SAN data-model shape. The static preflight is not the complete upstream HOCON schema/validator toolchain.
4. **Redirect re-consent:** The peer loader refuses redirects rather than silently following a redirect to an unapproved origin. It fails closed; full redirect-destination re-consent is not implemented.
5. **Connected commercial data and operations:** The browser can configure multiple catalogue/request sources. External MCP search can query multiple server-configured sources using `ARTZY_CATALOGUE_SOURCES_JSON`. Real holds, purchase enquiries, rentals and consultations require each source to supply its own transaction service and authoritative commercial terms. These do not prevent public guide retrieval or external execution of the portable graph.
6. **Full visual browser E2E:** A full browser click-through was not performed as part of this package build. The Python test suite and static publication preflight are not substitutes for a visual browser session.

## Reproducible checks

From the project root:

```bash
python -m pytest -q
python -m tools.artzy_sitecheck
```

The application itself is served by FastAPI and starts with Uvicorn as documented
in the root README. It has no JavaScript package manager or build step.

The current product centres on artist learning, source-linked artwork discovery, a selected-artwork Art Studio with curator interpretation, a browser-local acquisition selection, Art Collecting 101 guides and IndexedDB persistence. The public graph contains the gallery curator and art historian educator agents. Live public deployment, live artwork catalogue APIs, artwork-provider request services and the independently hosted framing/logistics peer remain external dependencies. No Designer/Consultant mode, client-management workflow or proposal-alternative workspace is part of the product scope.
