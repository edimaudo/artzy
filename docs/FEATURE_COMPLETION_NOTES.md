# Feature completion notes

This package completes the remaining first-party wiring for artzy's consumer workflow. It does not supply third-party commercial systems or production credentials.

## Artwork presentation

- Curated artwork IDs are served through a same-origin, allow-listed image relay with source-specific Referer headers, redirect host validation, image MIME/signature validation, byte limits and last-known-good cache behavior.
- If the relay fails, the browser tries artwork-specific direct source URLs. The Rapids listing additionally has an artist-hosted fallback for the same artwork.
- No stock, generated or unrelated substitute artwork is introduced. Image errors do not add a user-facing “unavailable at source” message.

## Gallery and service provider registry

- Settings stores up to 20 validated provider connections in IndexedDB. Each connection can declare an artwork catalogue API, a gallery request API and/or a framing agent network.
- Marketplace searches use enabled catalogue providers after request-specific origin consent; built-in source-linked Canadian artwork records remain available alongside connected provider results.
- The catalogue test performs a one-record read only. It never creates an artwork request or transaction.
- Framing peer URLs must be on a separate HTTPS origin and end in `/framing_advisor`. The visitor can select a configured framing provider for each artwork in Art Studio; a matching artwork-provider connection or a single configured framing provider can be selected by default. The choice is kept in IndexedDB and included in backups, without credentials.

## Acquisition and requests

- Acquisition selections and gallery request history are saved in IndexedDB and only reported as saved after the storage write succeeds.
- Hold, rental and consultation request writes retain a request identifier and buyer fields in the local request history for submitted, failed or unknown outcomes when a request ID exists. A positive result requires the external service to return a unique receipt ID.
- Status refresh and cancellation ask for origin-specific consent and disclose only the request and receipt identifiers. Cancellation is reported as confirmed only after the service returns a cancellation state.

## Still dependent on external configuration

- A live gallery catalogue API, hold/rental/consultation API and framing peer network must be supplied by their respective providers.
- The provider endpoints must be reachable by the browser and permit the required CORS requests.
- A selected AI router/model and API key are required for live chat when no publisher-funded inference endpoint is configured.
- A public HTTPS deployment is required for independent Agentic Web interoperability. The packaged application includes the public manifest, network, links, runtime and site-action files, but this package does not prove that a deployed peer will accept connections.

The next full acceptance and browser compatibility pass is intentionally left to the project owner.
