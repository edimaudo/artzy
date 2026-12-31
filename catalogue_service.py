"""Dynamic art-discovery catalogue assembled from public Canadian collection data.

The application combines the Government of Ontario Art Collection open dataset
with the Montreal Museum of Contemporary Art's works whose images are marked
public domain in Canada. Neither feed is a sales inventory: those records are
for discovery and learning only. The eight source-linked Marketplace listings
remain a distinct sales-listing subset in the browser catalogue.

Feeds are cached server-side for six hours. No visitor API key or provider
account is required. If one feed is temporarily unavailable, records from the
other feed remain searchable; a previously loaded snapshot is retained in
memory until the source returns.
"""
from __future__ import annotations

import asyncio
import csv
import hashlib
import io
import json
import re
import time
from typing import Any
from urllib.parse import urlsplit

import httpx

ONTARIO_COLLECTION_CSV_URL = (
    "https://data.ontario.ca/dataset/81326603-f0a5-44e1-a475-ecabb56705d7/"
    "resource/9923d4fd-3884-45f8-a731-16df3313939f/download/"
    "ontario_art_collection_open_data_set_oct_28_2025.csv"
)
ONTARIO_COLLECTION_SOURCE_URL = "https://data.ontario.ca/dataset/government-of-ontario-art-collection"
ONTARIO_COLLECTION_INFO_URL = "https://www.archives.gov.on.ca/art-collection/"
MAC_PUBLIC_DOMAIN_JSON_URL = (
    "https://www.donneesquebec.ca/recherche/dataset/6820a235-2658-4453-8a88-2d29618a4457/"
    "resource/3060f8cc-64f9-4853-b915-1c188bb825c1/download/"
    "oeuvres-mac-domaine-public-canada.json"
)
MAC_PUBLIC_DOMAIN_SOURCE_URL = "https://open.canada.ca/data/en/dataset/6820a235-2658-4453-8a88-2d29618a4457"
MAC_COLLECTION_URL = "https://macm.org/collection/"
CATALOGUE_CACHE_TTL = 6 * 60 * 60
_CACHE: dict[str, Any] = {"expires": 0.0, "records": [], "sources": {}, "source_records": {}}
_LOCK = asyncio.Lock()
_ALLOWED_IMAGE_HOSTS = {"live.staticflickr.com", "images.ontario.ca", "macrepertoire.macm.org"}


def _normalise_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (value or "").casefold())


def _field(row: dict[str, str], *names: str) -> str:
    values = {_normalise_key(key): (value or "").strip() for key, value in row.items() if key}
    for name in names:
        value = values.get(_normalise_key(name), "")
        if value:
            return value
    return ""


def _safe_public_image_url(value: Any, *, allow_mac: bool = False) -> str:
    if not isinstance(value, str) or not value.strip():
        return ""
    candidate = re.search(r"https://[^\s\"'<>),]+", value, flags=re.IGNORECASE)
    if not candidate:
        return ""
    url = candidate.group(0).rstrip(".,;)]}")
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower()
    allowed = host in _ALLOWED_IMAGE_HOSTS or bool(re.fullmatch(r"farm\d+\.staticflickr\.com", host))
    if allow_mac and host == "macrepertoire.macm.org":
        allowed = parsed.path.startswith("/domaine-public/")
    if parsed.scheme != "https" or not allowed or parsed.username or parsed.password:
        return ""
    if host != "macrepertoire.macm.org" and not re.search(r"\.(?:jpe?g|png|webp|avif)(?:\?|$)", parsed.path + ("?" + parsed.query if parsed.query else ""), re.I):
        return ""
    return url


def _extract_image_url(row: dict[str, str]) -> str:
    candidate = _field(
        row,
        "Image URL", "Artwork Image URL", "Image Link", "Image", "Artwork Image",
        "Flickr Image", "Image Sample", "Image Sample URL", "Photograph URL", "Photo URL",
    )
    return _safe_public_image_url(candidate)


def _parse_dimensions(value: str) -> dict[str, Any] | None:
    if not value:
        return None
    match = re.search(r"([\d.,]+)\s*[x×]\s*([\d.,]+)\s*(cm|mm|in(?:ches)?|ft)?", value, re.I)
    if not match:
        return None
    try:
        height = float(match.group(1).replace(",", "."))
        width = float(match.group(2).replace(",", "."))
    except ValueError:
        return None
    unit = (match.group(3) or "cm").lower()
    unit = "in" if unit.startswith("in") else unit
    if height <= 0 or width <= 0 or height > 10000 or width > 10000:
        return None
    return {"height": height, "width": width, "unit": unit}


def _extract_year(value: str) -> int | None:
    match = re.search(r"\b(1[0-9]{3}|20[0-9]{2})\b", str(value or ""))
    return int(match.group(1)) if match else None


def parse_ontario_collection_csv(body: bytes) -> list[dict[str, Any]]:
    text = body.decode("utf-8-sig", errors="replace")
    records: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in csv.DictReader(io.StringIO(text)):
        accession = _field(row, "Accession #", "Accession Number", "Accession")
        first = _field(row, "Artist First Name", "First Name")
        last = _field(row, "Artist Last Name", "Last Name", "Artist")
        artist = " ".join(part for part in (first, last) if part).strip()
        title = _field(row, "Artwork Title", "Title", "Artwork")
        medium = _field(row, "Artwork Medium", "Medium")
        if not title or not artist:
            continue
        raw_id = accession or hashlib.sha1(f"{title}|{artist}|{medium}".encode("utf-8")).hexdigest()[:16]
        record_id = "ontario-art-" + re.sub(r"[^A-Za-z0-9_-]", "-", raw_id)[:48]
        if record_id in seen:
            continue
        seen.add(record_id)
        dimensions_text = _field(row, "Artwork Dimensions", "Dimensions")
        year_raw = _field(row, "Date", "Year", "Year Created", "Date Created", "Artwork Date", "Date of Creation", "Year of Creation")
        records.append({
            "id": record_id,
            "title": title[:240],
            "artist": artist[:180],
            "medium": (medium or "Medium not supplied")[:240],
            "yearCreated": _extract_year(year_raw),
            "dimensions": _parse_dimensions(dimensions_text),
            "dimensionsText": dimensions_text[:120] or None,
            "imageUrl": _extract_image_url(row) or None,
            "source": "Government of Ontario Art Collection",
            "providerName": "Government of Ontario Art Collection",
            "sourceUrl": ONTARIO_COLLECTION_INFO_URL,
            "datasetUrl": ONTARIO_COLLECTION_SOURCE_URL,
            "accessionNumber": accession[:80] or None,
            "recordType": "collection",
            "isForSale": False,
            "priceCAD": None,
            "rentEligible": False,
            "rental": None,
            "availability": "Public collection record",
            "artworkNote": "This work is recorded in the Government of Ontario Art Collection. The record is for discovery and does not indicate that the work is offered for sale.",
            "imageRights": "Image sample included by the publisher where permission, public-domain status or Crown copyright allows it." if _extract_image_url(row) else None,
        })
    return records


def parse_mac_public_domain_json(body: bytes) -> list[dict[str, Any]]:
    try:
        payload = json.loads(body.decode("utf-8-sig", errors="replace"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return []
    if not isinstance(payload, list):
        return []
    records: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in payload:
        if not isinstance(row, dict):
            continue
        images = row.get("images") if isinstance(row.get("images"), list) else []
        # Only show images the source explicitly marks public domain in Canada.
        permitted = [
            item for item in images
            if isinstance(item, dict) and item.get("estDomainePublicCanada") is True
            and _safe_public_image_url(item.get("url"), allow_mac=True)
        ]
        if not permitted:
            continue
        raw_id = str(row.get("id") or row.get("numero") or "").strip()
        title = str(row.get("titre") or "").strip()
        artist = str(row.get("libelleNomsArtistes") or "").strip()
        if not raw_id or not title or not artist:
            continue
        record_id = "mac-art-" + re.sub(r"[^A-Za-z0-9_-]", "-", raw_id)[:64]
        if record_id in seen:
            continue
        seen.add(record_id)
        image = permitted[0]
        artists = row.get("artistes") if isinstance(row.get("artistes"), list) else []
        bio = next((str(person.get("biographieCourte") or "").strip() for person in artists if isinstance(person, dict) and person.get("biographieCourte")), "")
        dimensions_text = str(row.get("dimensions") or "").strip()
        credits = str(image.get("mentionCredits") or image.get("droits") or "").strip()
        records.append({
            "id": record_id,
            "title": title[:240],
            "artist": artist[:180],
            "medium": str(row.get("materiaux") or row.get("categorie") or "Medium not supplied")[:240],
            "yearCreated": _extract_year(row.get("dateProduction", "")),
            "dimensions": _parse_dimensions(dimensions_text),
            "dimensionsText": dimensions_text[:120] or None,
            "imageUrl": _safe_public_image_url(image.get("url"), allow_mac=True),
            "imageCredit": credits[:240] or None,
            "imageRights": "Public domain in Canada, as identified in the museum's dataset. Use remains subject to the image-specific conditions published by the museum.",
            "artistBiography": bio[:1200] or None,
            "origin": str(row.get("lieuProduction") or "").strip()[:180] or None,
            "provenance": str(row.get("provenance") or "").strip()[:240] or None,
            "accessionNumber": str(row.get("numero") or "").strip()[:80] or None,
            "source": "Musée d'art contemporain de Montréal — public-domain-in-Canada works",
            "providerName": "Musée d'art contemporain de Montréal",
            "sourceUrl": MAC_COLLECTION_URL,
            "datasetUrl": MAC_PUBLIC_DOMAIN_SOURCE_URL,
            "recordType": "collection",
            "isForSale": False,
            "priceCAD": None,
            "rentEligible": False,
            "rental": None,
            "availability": "Museum collection record",
            "artworkNote": "This work is part of the museum collection. It is shown for art discovery and is not a sales listing.",
        })
    return records


async def _download(client: httpx.AsyncClient, url: str, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    async with client.stream(
        "GET", url,
        headers={"User-Agent": "artzy/1.0 (Canadian art discovery)", "Accept": "application/json,text/csv,*/*"},
    ) as response:
        response.raise_for_status()
        length = response.headers.get("content-length", "")
        if length.isdigit() and int(length) > max_bytes:
            raise ValueError("A public artwork dataset exceeded the download size limit.")
        async for chunk in response.aiter_bytes():
            total += len(chunk)
            if total > max_bytes:
                raise ValueError("A public artwork dataset exceeded the download size limit.")
            chunks.append(chunk)
    return b"".join(chunks)


async def load_catalogue_records(force_refresh: bool = False) -> list[dict[str, Any]]:
    if not force_refresh and _CACHE["expires"] > time.monotonic() and _CACHE["records"]:
        return _CACHE["records"]
    async with _LOCK:
        if not force_refresh and _CACHE["expires"] > time.monotonic() and _CACHE["records"]:
            return _CACHE["records"]
        sources: dict[str, list[dict[str, Any]]] = {}
        failures: list[str] = []
        async with httpx.AsyncClient(timeout=httpx.Timeout(45.0, connect=10.0), follow_redirects=True) as client:
            tasks = {
                "ontario": (ONTARIO_COLLECTION_CSV_URL, 8 * 1024 * 1024, parse_ontario_collection_csv),
                "mac": (MAC_PUBLIC_DOMAIN_JSON_URL, 64 * 1024 * 1024, parse_mac_public_domain_json),
            }
            async def fetch_source(name: str, spec: tuple[str, int, Any]) -> tuple[str, list[dict[str, Any]] | None]:
                url, limit, parser = spec
                try:
                    body = await _download(client, url, limit)
                    records = parser(body)
                    if not records:
                        raise ValueError("No usable records were returned.")
                    return name, records
                except (httpx.HTTPError, OSError, ValueError, UnicodeError, json.JSONDecodeError):
                    return name, None
            for name, records in await asyncio.gather(*(fetch_source(name, spec) for name, spec in tasks.items())):
                if records is None:
                    failures.append(name)
                else:
                    sources[name] = records
        # Retain the last good per-source snapshot when only one upstream feed
        # is unavailable. A partial refresh must not make an entire collection
        # disappear from the user's search results.
        source_records = dict(_CACHE.get("source_records", {}))
        source_records.update(sources)
        records = source_records.get("ontario", []) + source_records.get("mac", [])
        if not records:
            raise ValueError("The public Canadian artwork collections are temporarily unavailable.")
        unique: dict[str, dict[str, Any]] = {}
        for item in records:
            unique[item["id"]] = item
        merged = list(unique.values())
        _CACHE["records"] = merged
        _CACHE["source_records"] = source_records
        _CACHE["sources"] = {name: len(items) for name, items in source_records.items()}
        _CACHE["failures"] = failures
        _CACHE["expires"] = time.monotonic() + CATALOGUE_CACHE_TTL
        return merged


async def load_ontario_records() -> list[dict[str, Any]]:
    """Compatibility alias used by the artist route; returns the combined catalogue."""
    return await load_catalogue_records()


def search_catalogue_records(records: list[dict[str, Any]], query: str = "") -> list[dict[str, Any]]:
    terms = [term for term in query.casefold().split() if term]
    if not terms:
        return records
    searchable = ("title", "artist", "medium", "yearCreated", "dimensionsText", "accessionNumber", "origin", "provenance", "source")
    return [
        item for item in records
        if all(term in " ".join(str(item.get(key) or "") for key in searchable).casefold() for term in terms)
    ]


async def search_art_collection(query: str = "", page: int = 1, page_size: int = 24) -> dict[str, Any]:
    records = await load_catalogue_records()
    matches = search_catalogue_records(records, query)
    # Marketplace is a visual discovery surface. Include actual, source-cleared
    # artwork images only; metadata-only records remain searchable in Artists.
    visual_matches = [item for item in matches if item.get("imageUrl")]
    page = max(1, min(5000, int(page)))
    page_size = max(1, min(48, int(page_size)))
    start = (page - 1) * page_size
    sources = _CACHE.get("sources", {})
    return {
        "sourceAvailable": True,
        "source": "Government of Ontario and Musée d'art contemporain de Montréal public collections",
        "sourceStatus": {"refreshedAt": int(time.time()), "cacheSeconds": CATALOGUE_CACHE_TTL, "available": sorted(_CACHE.get("sources", {}).keys()), "temporarilyUnavailable": list(_CACHE.get("failures", []))},
        "sourceUrl": ONTARIO_COLLECTION_SOURCE_URL,
        "artworks": visual_matches[start:start + page_size],
        "page": page,
        "pageSize": page_size,
        "total": len(visual_matches),
        "collectionRecordTotal": len(records),
        "sourceCounts": sources,
        "hasMore": start + page_size < len(visual_matches),
    }


async def get_catalogue_artwork(artwork_id: str) -> dict[str, Any] | None:
    records = await load_catalogue_records()
    return next((item for item in records if item.get("id") == artwork_id), None)


def search_catalogue_artists(records: list[dict[str, Any]], query: str = "", page: int = 1, page_size: int = 24) -> dict[str, Any]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for work in records:
        name = str(work.get("artist") or "").strip()
        if name:
            grouped.setdefault(name.casefold(), []).append(work)
    terms = [term for term in query.casefold().split() if term]
    artists: list[dict[str, Any]] = []
    for works in grouped.values():
        first = works[0]
        name = first["artist"]
        biography = next((str(item.get("artistBiography") or "").strip() for item in works if item.get("artistBiography")), "")
        haystack = " ".join([name, biography, *[str(item.get("medium") or "") for item in works[:12]], *[str(item.get("title") or "") for item in works[:12]]]).casefold()
        if terms and not all(term in haystack for term in terms):
            continue
        image_work = next((item for item in works if item.get("imageUrl")), first)
        artists.append({
            "id": "artzy-artist-" + hashlib.sha1(name.casefold().encode("utf-8")).hexdigest()[:16],
            "name": name,
            "location": "Canadian public collection" if any("ontario" in str(item.get("source", "")).casefold() or "montreal" in str(item.get("source", "")).casefold() for item in works) else "Collection artist",
            "practice": ", ".join(dict.fromkeys(str(item.get("medium") or "") for item in works if item.get("medium")))[:240],
            "introduction": biography or "Artist biographical information is not supplied in the collection record. Explore the recorded artworks and materials below.",
            "featuredArtworkId": image_work["id"],
            "featuredArtworkTitle": image_work.get("title"),
            "featuredArtworkMedium": image_work.get("medium"),
            "featuredArtworkYear": image_work.get("yearCreated"),
            "imageUrl": image_work.get("imageUrl"),
            "source": image_work.get("source"),
            "sourceUrl": image_work.get("sourceUrl"),
            "artworkCount": len(works),
            "profileType": "collection-record",
        })
    artists.sort(key=lambda item: item["name"].casefold())
    page = max(1, min(5000, int(page)))
    page_size = max(1, min(48, int(page_size)))
    start = (page - 1) * page_size
    return {"sourceAvailable": True, "source": "Canadian public collections", "artists": artists[start:start + page_size], "page": page, "pageSize": page_size, "total": len(artists), "hasMore": start + page_size < len(artists)}


# Existing route names retained as narrow compatibility aliases for the app's
# browser catalogue and MCP adapter. Both now search the full live source set.
async def search_ontario_collection(query: str = "", page: int = 1, page_size: int = 24) -> dict[str, Any]:
    return await search_art_collection(query, page, page_size)


def search_ontario_artists(records: list[dict[str, Any]], query: str = "", page: int = 1, page_size: int = 24) -> dict[str, Any]:
    return search_catalogue_artists(records, query, page, page_size)
