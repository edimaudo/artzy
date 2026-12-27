# UI startup repair — 18 December 2026

## Failure cause

The first-party browser entry module used a top-level `await` to fetch
`/agent-manifest.json` before registering any page event handlers. On a managed
HTTPS deployment without `ARTZY_PUBLIC_BASE_URL`, the publication routes
returned HTTP 503 because `_public_origin()` rejected non-loopback request
hosts. The failed fetch aborted evaluation of `main.js`, so navigation, search,
theme, text-size, project and other controls never received their handlers.

## Application changes

- Seed the first-party registered-action map synchronously from the local
  `ACTION_DEFINITIONS` so the app does not rely on a publication request to
  initialize its own controls.
- Fetch the public manifest and import the published site-action module in
  non-blocking asynchronous tasks. A publication or import failure retains the
  built-in same-origin action handlers and does not abort UI initialization.
- Resolve public absolute URLs from a forwarded HTTPS request host on managed
  platforms when `ARTZY_PUBLIC_BASE_URL` is not set. An explicit configured
  HTTPS origin remains the preferred override. Insecure non-loopback origins
  are still rejected.
- Apply theme and text-size changes to the current page before attempting to
  persist them, so unavailable browser storage cannot make those controls inert.
- Add a versioned main-module URL to avoid reusing a cached pre-repair script.

## Result

The page UI no longer depends on public agent publication being available at
module evaluation time. Agent execution still needs the published graph and
manifest; a failure there is reported when the visitor invokes the curator and
does not disable the rest of the application.
