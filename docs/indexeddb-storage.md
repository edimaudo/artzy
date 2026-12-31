# artzy browser data storage

## Storage model

The gallery application uses the browser's native IndexedDB API. The database is named `artzy-browser-data`, currently uses schema version `1`, and stores application records in the `records` object store. Records are keyed by stable names: `collection`, `acquisition-selection`, `gallery-requests`, `preferences` and `settings`. Older `projects` and `room` records are no longer part of the current product. Legacy project artwork items are consolidated into `acquisition-selection` at startup so saved artwork options are retained without recreating project or proposal workflows.

The FastAPI server does not store customer collections, acquisition selections, request history or preference records. No Supabase client, Supabase credentials, remote user database or account service is part of the application.

## Origin boundary

IndexedDB is scoped to an origin. The gallery's data is available only to the browser origin serving artzy. An independent framing and courier partner on another origin has a separate database and cannot read artzy's IndexedDB records. The peer workflow sends only the fields the user approved for the framing request and receives a validated structured quote. It does not synchronize or share local databases.

## Credentials

The optional AI provider key is kept in tab-scoped `sessionStorage`. It is not written to IndexedDB, included in the JSON backup, sent to a framing peer, or copied into execution logs.

## Upgrade migration

At startup, artzy opens IndexedDB and hydrates its in-memory read cache before the interface initializes. If records from the previous `localStorage` build exist and the corresponding IndexedDB keys are absent, artzy copies those records into IndexedDB. Any legacy provider key embedded in old settings is removed during migration. After the migration commits, the old artzy keys are removed from `localStorage`. IndexedDB remains the only persistent application data store.

## Data portability

Users can export and restore supported local records as JSON through Settings. This is manual portability, not cloud backup or cross-device synchronization. Restored provider credentials are not included; the user must enter them again.
