# Data and privacy

Artwork favourites, acquisition selections, preferences and non-secret settings are stored in origin-scoped IndexedDB. There is no Supabase, account system, server-side customer database or cross-device sync. JSON backup and restore provide manual portability.

Ask artzy conversation context and BYOK credentials are held in tab-scoped `sessionStorage`. Credentials are never written to IndexedDB or exported backups. The active model router receives the credential; public data sources and optional peer networks do not.

The application catalogue cache contains public source records only. It does not contain a visitor's collection or chat history.
