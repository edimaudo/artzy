# Browser data backup

artzy stores the visitor’s saved artworks, acquisition selection, room state and named room arrangements, artwork-provider request history, display preferences and non-secret connection settings in IndexedDB on the current browser origin. The JSON backup is a manual portability file; it does not create an account or sync data between devices.

## Export

Open Settings and choose **Export artzy backup**. The export includes: saved artworks; the current acquisition selection and its artwork snapshots; room visualizer state and saved arrangements; provider request history and receipts; display preferences; and non-secret provider connection settings. AI provider credentials are excluded.

## Restore

Open Settings, choose **Restore from backup**, and select an artzy JSON file. artzy validates the supported format, record counts, fields, dimensions, image URLs, quote arithmetic and provider endpoints before replacing the current browser data. Restore replaces the current collection, acquisition selection, room arrangements, request history, preferences and provider connections in this browser. AI provider credentials are cleared and must be entered again.

## Data boundaries

The backup is stored wherever the visitor chooses to save it. It may contain buyer names, delivery cities and provider receipts from requests the visitor initiated. Keep the file private. It does not contain passwords or AI provider credentials.

IndexedDB remains isolated to the current browser origin and device. A separately hosted framing peer cannot read the gallery database; only fields the visitor approves for a quote request and the structured quote returned by the peer cross the origin boundary.
