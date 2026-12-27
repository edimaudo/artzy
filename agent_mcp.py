from __future__ import annotations

import json
import asyncio
import math
import os
import re
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

BASE_DIR = Path(__file__).resolve().parent
GUIDES_PATH = BASE_DIR / "static" / "public" / "artzy-guides.json"
MCP_LATEST_PROTOCOL_VERSION = "2026-07-28"
MCP_MODERN_PROTOCOL_VERSIONS = (MCP_LATEST_PROTOCOL_VERSION,)
MCP_LEGACY_PROTOCOL_VERSIONS = ("2025-11-25", "2025-06-18")
SUPPORTED_PROTOCOL_VERSIONS = (*MCP_MODERN_PROTOCOL_VERSIONS, *MCP_LEGACY_PROTOCOL_VERSIONS)
MAX_BODY_BYTES = 64_000
MAX_RESULT_BYTES = 240_000
MAX_PER_MINUTE = 90
MAX_RATE_BUCKETS = 5000
MAX_CATALOGUE_RECORDS = 100
MAX_TOTAL_CATALOGUE_RECORDS = 100
VALID_PALETTE = {
    "blue", "green", "earth", "neutral", "red", "yellow", "pink",
    "monochrome", "multicolour", "warm", "cool",
}
VALID_GUIDE_TOPICS = {
    "mediums", "prints", "framing", "care", "lighting", "canadian_art",
    "group_seven", "inuit_art", "indigenous_art", "provenance", "buying", "rent",
}

# The service exposes public, read-only capabilities only. Browser-owned writes
# remain registered site actions on artzy's own origin.
TOOLS = [
    {
        "name": "search_local_artworks",
        "title": "Search Canadian artwork catalogue",
        "description": (
            "Search artzy's connected Canadian artwork catalogue. Only gallery-supplied "
            "artwork facts and commercial terms are returned. Trade prices and private "
            "project details are never exposed. If no live catalogue is configured, "
            "the tool returns unavailable rather than sample inventory."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "q": {"type": "string", "maxLength": 160, "description": "Title, artist, medium or style search."},
                "city": {"type": "string", "maxLength": 100},
                "style": {"type": "string", "maxLength": 100},
                "medium": {"type": "string", "maxLength": 100},
                "max_price": {"type": "number", "minimum": 0, "maximum": 10000000, "description": "Maximum purchase price in CAD."},
                "max_rental_monthly_cad": {"type": "number", "minimum": 0, "maximum": 1000000},
                "min_width_in": {"type": "number", "minimum": 0, "maximum": 10000},
                "max_width_in": {"type": "number", "minimum": 0, "maximum": 10000},
                "min_height_in": {"type": "number", "minimum": 0, "maximum": 10000},
                "max_height_in": {"type": "number", "minimum": 0, "maximum": 10000},
                "palette": {"type": "string", "enum": sorted(VALID_PALETTE)},
                "rent_eligible": {"type": "boolean"},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "get_art_collecting_guide",
        "title": "Retrieve Art Collecting 101 guide",
        "description": "Retrieve artzy's public, source-linked Art Collecting 101 learning content.",
        "inputSchema": {
            "type": "object",
            "properties": {"topic": {"type": "string", "enum": sorted(VALID_GUIDE_TOPICS)}},
            "required": ["topic"],
            "additionalProperties": False,
        },
    },
]
_TOOL_NAMES = {item["name"] for item in TOOLS}
_RATE_BUCKETS: dict[str, deque[float]] = defaultdict(deque)


def _tool_result(value: dict[str, Any], *, is_error: bool = False) -> dict[str, Any]:
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    if len(text.encode("utf-8")) > MAX_RESULT_BYTES:
        value = {"status": "failed", "message": "The capability result exceeded the response size limit."}
        text = json.dumps(value, separators=(",", ":"))
        is_error = True
    return {
        "content": [{"type": "text", "text": text}],
        "structuredContent": value,
        "isError": is_error,
    }


def _jsonrpc_error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    result = {"jsonrpc": "2.0", "error": {"code": code, "message": message}}
    if request_id is not None:
        result["id"] = request_id
    return result


def _rate_limited(client_key: str) -> bool:
    now = time.monotonic()
    bucket = _RATE_BUCKETS.get(client_key)
    if bucket is None:
        if len(_RATE_BUCKETS) >= MAX_RATE_BUCKETS:
            # Bound process memory if many distinct source IPs contact this public endpoint.
            expired = [key for key, values in _RATE_BUCKETS.items() if not values or now - values[-1] > 60]
            for key in expired[: max(1, len(expired))]:
                _RATE_BUCKETS.pop(key, None)
            if len(_RATE_BUCKETS) >= MAX_RATE_BUCKETS:
                oldest_key = min(_RATE_BUCKETS, key=lambda key: _RATE_BUCKETS[key][-1] if _RATE_BUCKETS[key] else 0)
                _RATE_BUCKETS.pop(oldest_key, None)
        bucket = _RATE_BUCKETS[client_key]
    while bucket and now - bucket[0] > 60:
        bucket.popleft()
    if len(bucket) >= MAX_PER_MINUTE:
        return True
    bucket.append(now)
    return False


def _validate_args(name: str, args: Any) -> dict[str, Any]:
    if not isinstance(args, dict):
        raise ValueError("Tool arguments must be a JSON object.")
    definitions = next((tool for tool in TOOLS if tool["name"] == name), None)
    if definitions is None:
        raise KeyError(name)
    schema = definitions["inputSchema"]
    properties = schema["properties"]
    unknown = set(args) - set(properties)
    if unknown:
        raise ValueError(f"Unsupported argument(s): {', '.join(sorted(unknown))}.")
    for required in schema.get("required", []):
        if required not in args:
            raise ValueError(f"Missing required argument: {required}.")
    result: dict[str, Any] = {}
    for key, value in args.items():
        spec = properties[key]
        if spec["type"] == "string":
            if not isinstance(value, str) or len(value) > spec.get("maxLength", 1000):
                raise ValueError(f"{key} must be a string within its length limit.")
            if "enum" in spec and value not in spec["enum"]:
                raise ValueError(f"{key} is not an allowed value.")
            result[key] = value.strip()
        elif spec["type"] == "boolean":
            if not isinstance(value, bool):
                raise ValueError(f"{key} must be a boolean.")
            result[key] = value
        elif spec["type"] == "number":
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise ValueError(f"{key} must be a finite number.")
            if value < spec.get("minimum", -math.inf) or value > spec.get("maximum", math.inf):
                raise ValueError(f"{key} is outside the supported range.")
            result[key] = value
    for low, high in (("min_width_in", "max_width_in"), ("min_height_in", "max_height_in")):
        if low in result and high in result and result[low] > result[high]:
            raise ValueError(f"{low} cannot exceed {high}.")
    return result


def _validate_catalogue_url(value: str, label: str) -> str:
    parsed = urlsplit(value)
    local_http = parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}
    try:
        parsed.port
    except ValueError as exc:
        raise ValueError(f"{label} contains an invalid port.") from exc
    if (parsed.scheme != "https" and not local_http) or not parsed.hostname or parsed.username or parsed.password or parsed.fragment or parsed.query:
        raise ValueError(f"{label} must be HTTPS and cannot contain credentials, query strings or fragments.")
    return value


def _catalogue_sources() -> list[dict[str, str]]:
    """Read up to 20 server-side catalogue sources without storing provider secrets in JSON."""
    raw_sources = os.getenv("ARTZY_CATALOGUE_SOURCES_JSON", "").strip()
    if raw_sources:
        try:
            parsed_sources = json.loads(raw_sources)
        except json.JSONDecodeError as exc:
            raise ValueError("ARTZY_CATALOGUE_SOURCES_JSON must be valid JSON.") from exc
        if not isinstance(parsed_sources, list) or not 1 <= len(parsed_sources) <= 20:
            raise ValueError("ARTZY_CATALOGUE_SOURCES_JSON must contain between 1 and 20 provider records.")
        output: list[dict[str, str]] = []
        seen_ids: set[str] = set()
        for index, source in enumerate(parsed_sources):
            if not isinstance(source, dict):
                raise ValueError(f"Catalogue source {index + 1} must be an object.")
            source_id = str(source.get("id") or f"provider-{index + 1}").strip()[:64]
            name = str(source.get("name") or "").strip()[:100]
            url = source.get("url")
            token_env = str(source.get("token_env") or "ARTZY_CATALOGUE_API_TOKEN").strip()
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", source_id) or source_id in seen_ids:
                raise ValueError(f"Catalogue source {index + 1} has an invalid or duplicate id.")
            if not name or not isinstance(url, str) or not url.strip():
                raise ValueError(f"Catalogue source {index + 1} requires a name and URL.")
            if not re.fullmatch(r"[A-Z][A-Z0-9_]{2,100}", token_env):
                raise ValueError(f"Catalogue source {index + 1} has an invalid token_env name.")
            output.append({"id": source_id, "name": name, "url": _validate_catalogue_url(url.strip(), f"Catalogue source {source_id} URL"), "token_env": token_env})
            seen_ids.add(source_id)
        return output

    legacy_url = os.getenv("ARTZY_CATALOGUE_API_URL", "").strip()
    if not legacy_url:
        return []
    return [{
        "id": "legacy-gallery", "name": "Gallery catalogue",
        "url": _validate_catalogue_url(legacy_url, "ARTZY_CATALOGUE_API_URL"),
        "token_env": "ARTZY_CATALOGUE_API_TOKEN",
    }]


def _catalogue_url() -> str | None:
    """Backward-compatible accessor retained for existing integrations."""
    sources = _catalogue_sources()
    return sources[0]["url"] if sources else None


def _safe_public_image(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    parsed = urlsplit(value.strip())
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        return None
    return value.strip()[:1200]


def _public_artwork(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not raw["id"].strip() or not isinstance(raw.get("title"), str) or not raw["title"].strip():
        return None
    item: dict[str, Any] = {"id": raw["id"][:160], "title": raw["title"][:300]}
    for field, limit in (("artist", 160), ("medium", 160), ("style", 120), ("city", 100), ("availability", 200), ("source", 200)):
        if isinstance(raw.get(field), str) and raw[field].strip():
            item[field] = raw[field].strip()[:limit]
    dimensions = raw.get("dimensions")
    if isinstance(dimensions, dict):
        width, height, unit = dimensions.get("width"), dimensions.get("height"), dimensions.get("unit", "in")
        if isinstance(width, (int, float)) and not isinstance(width, bool) and math.isfinite(width) and width > 0 and isinstance(height, (int, float)) and not isinstance(height, bool) and math.isfinite(height) and height > 0 and isinstance(unit, str) and unit.lower() in {"in", "inch", "inches", "cm", "centimetre", "centimetres", "centimeter", "centimeters", "mm", "ft", "feet"}:
            item["dimensions"] = {"width": width, "height": height, "unit": unit.lower()}
    palette = raw.get("palette")
    if isinstance(palette, list):
        item["palette"] = sorted({tag.strip().lower() for tag in palette if isinstance(tag, str) and tag.strip().lower() in VALID_PALETTE})
    for field in ("priceCAD",):
        value = raw.get(field)
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value >= 0:
            item[field] = value
    # Trade pricing is intentionally excluded from the public MCP catalogue.
    if isinstance(raw.get("rentEligible"), bool):
        item["rentEligible"] = raw["rentEligible"]
    rental = raw.get("rental")
    if isinstance(rental, dict):
        monthly, credit = rental.get("monthlyCAD"), rental.get("purchaseCreditCAD")
        safe_rental: dict[str, Any] = {}
        if isinstance(monthly, (int, float)) and not isinstance(monthly, bool) and math.isfinite(monthly) and monthly >= 0:
            safe_rental["monthlyCAD"] = monthly
        if isinstance(credit, (int, float)) and not isinstance(credit, bool) and math.isfinite(credit) and credit >= 0:
            safe_rental["purchaseCreditCAD"] = credit
        if safe_rental:
            item["rental"] = safe_rental
    image = _safe_public_image(raw.get("imageUrl"))
    listing = raw.get("sourceUrl")
    safe_listing = None
    if isinstance(listing, str) and listing.strip():
        parsed_listing = urlsplit(listing.strip())
        if parsed_listing.scheme == "https" and parsed_listing.hostname and not parsed_listing.username and not parsed_listing.password:
            safe_listing = listing.strip()[:1200]
    # Public artwork discovery is visual and source-grounded. Reject incomplete
    # provider objects instead of emitting records that cannot be identified or
    # checked against an original listing.
    if not item.get("artist") or not item.get("medium") or not image or not safe_listing:
        return None
    item["imageUrl"] = image
    item["sourceUrl"] = safe_listing
    provenance = raw.get("provenance")
    if isinstance(provenance, str) and provenance.strip():
        item["provenance"] = provenance.strip()[:1500]
    return item


async def _search_catalogue(args: dict[str, Any]) -> dict[str, Any]:
    try:
        sources = _catalogue_sources()
    except ValueError as exc:
        return {"status": "unavailable", "message": str(exc), "count": 0, "artworks": []}
    if not sources:
        return {
            "status": "unavailable",
            "message": (
                "Live catalogue search is not configured for remote agent access. "
                "Configure ARTZY_CATALOGUE_SOURCES_JSON (or the legacy ARTZY_CATALOGUE_API_URL). "
                "No sample artworks are presented as live inventory."
            ),
            "count": 0,
            "artworks": [],
        }

    params = {key: value for key, value in args.items() if key in {
        "q", "city", "style", "medium", "max_price", "max_rental_monthly_cad",
        "min_width_in", "max_width_in", "min_height_in", "max_height_in", "palette", "rent_eligible",
    }}
    params["limit"] = MAX_CATALOGUE_RECORDS

    def inches(value: Any, unit: Any) -> float | None:
        factors = {"in": 1.0, "inch": 1.0, "inches": 1.0, "cm": 1 / 2.54,
                   "centimetre": 1 / 2.54, "centimetres": 1 / 2.54,
                   "centimeter": 1 / 2.54, "centimeters": 1 / 2.54,
                   "mm": 1 / 25.4, "ft": 12.0, "feet": 12.0}
        if not isinstance(value, (int, float)) or isinstance(value, bool) or not isinstance(unit, str):
            return None
        factor = factors.get(unit.lower())
        return float(value) * factor if factor is not None else None

    def matches(item: dict[str, Any]) -> bool:
        if args.get("rent_eligible") is True and item.get("rentEligible") is not True:
            return False
        if "q" in args:
            haystack = " ".join(str(item.get(field, "")) for field in ("title", "artist", "medium", "style")).casefold()
            if args["q"].casefold() not in haystack:
                return False
        if any(field in args and str(item.get(field, "")).casefold() != args[field].casefold() for field in ("city", "style", "medium")):
            return False
        if "max_price" in args and item.get("priceCAD", math.inf) > args["max_price"]:
            return False
        if "max_rental_monthly_cad" in args and (item.get("rentEligible") is not True or item.get("rental", {}).get("monthlyCAD", math.inf) > args["max_rental_monthly_cad"]):
            return False
        if "palette" in args and args["palette"] not in item.get("palette", []):
            return False
        dimensions = item.get("dimensions") or {}
        width = inches(dimensions.get("width"), dimensions.get("unit"))
        height = inches(dimensions.get("height"), dimensions.get("unit"))
        if "min_width_in" in args and (width is None or width < args["min_width_in"]):
            return False
        if "max_width_in" in args and (width is None or width > args["max_width_in"]):
            return False
        if "min_height_in" in args and (height is None or height < args["min_height_in"]):
            return False
        if "max_height_in" in args and (height is None or height > args["max_height_in"]):
            return False
        return True

    async def fetch_source(session: httpx.AsyncClient, source: dict[str, str], semaphore: asyncio.Semaphore) -> tuple[dict[str, str], list[dict[str, Any]], str | None]:
        async with semaphore:
            headers = {"Accept": "application/json"}
            token = os.getenv(source["token_env"], "").strip()
            if token:
                headers["Authorization"] = f"Bearer {token}"
            try:
                response = await session.get(source["url"], params=params, headers=headers)
                if 300 <= response.status_code < 400:
                    return source, [], "The provider redirected the request; artzy refused to follow it."
                response.raise_for_status()
                if len(response.content) > 2_000_000:
                    return source, [], "The provider response exceeded 2 MB."
                payload = response.json()
                records = payload if isinstance(payload, list) else payload.get("artworks") if isinstance(payload, dict) else None
                if not isinstance(records, list):
                    return source, [], "The response must contain an artworks array."
                if len(records) > MAX_CATALOGUE_RECORDS:
                    return source, [], "The provider returned more than 100 records. Narrow the search."
                output: list[dict[str, Any]] = []
                seen: set[str] = set()
                for raw in records:
                    item = _public_artwork(raw)
                    if item is None:
                        continue
                    original_id = item["id"]
                    if original_id in seen:
                        return source, [], "The provider returned a duplicate artwork ID."
                    seen.add(original_id)
                    item["providerId"] = source["id"]
                    item["providerName"] = source["name"]
                    item["providerArtworkId"] = original_id
                    item["source"] = item.get("source") or source["name"]
                    if matches(item):
                        output.append(item)
                return source, output, None
            except (httpx.HTTPError, json.JSONDecodeError) as exc:
                return source, [], f"The provider could not be queried ({type(exc).__name__})."

    semaphore = asyncio.Semaphore(5)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(8.0), follow_redirects=False, limits=httpx.Limits(max_connections=8, max_keepalive_connections=4)) as session:
            results = await asyncio.gather(*(fetch_source(session, source, semaphore) for source in sources))
    except httpx.HTTPError as exc:
        return {"status": "failed", "message": f"The catalogue sources could not be queried ({type(exc).__name__}).", "count": 0, "artworks": []}

    source_errors: list[dict[str, str]] = []
    successful_records: list[dict[str, Any]] = []
    for source, items, error in results:
        if error:
            source_errors.append({"providerId": source["id"], "providerName": source["name"], "message": error})
        else:
            successful_records.extend(items)
    truncated = len(successful_records) > MAX_TOTAL_CATALOGUE_RECORDS
    artworks = successful_records[:MAX_TOTAL_CATALOGUE_RECORDS]

    if not artworks and source_errors:
        return {"status": "failed", "message": "No configured catalogue source could be reached. " + " ".join(f"{item['providerName']}: {item['message']}" for item in source_errors), "count": 0, "artworks": [], "sourceErrors": source_errors}

    # Provider-local IDs are namespaced only on collision; original IDs remain available for routing requests.
    id_counts: dict[str, int] = {}
    for item in artworks:
        id_counts[item["id"]] = id_counts.get(item["id"], 0) + 1
    for item in artworks:
        if id_counts[item["id"]] > 1:
            item["id"] = f"{item['providerId']}::{item['id']}"
    return {
        "status": "live", "count": len(artworks), "artworks": artworks,
        "sourcesQueried": len(sources), "sourceErrors": source_errors,
        "truncated": truncated,
        "source": "connected gallery and artist catalogues"
    }


def _get_guide(args: dict[str, Any]) -> dict[str, Any]:
    try:
        payload = json.loads(GUIDES_PATH.read_text(encoding="utf-8"))
        guide = payload.get("guides", {}).get(args["topic"])
    except (OSError, json.JSONDecodeError):
        return {"status": "failed", "message": "The Art Collecting 101 content library is unavailable."}
    if not isinstance(guide, dict):
        return {"status": "unavailable", "message": "That Art Collecting 101 topic is not available."}
    return {"status": "succeeded", "topic": args["topic"], "guide": guide}


def validate_origin_header(origin: str | None, request: Any) -> bool:
    """Validate browser Origin to reject opaque, malformed and insecure origins.

    Public HTTPS origins are accepted because the tools are intentionally public
    and read-only. Plain HTTP is accepted only for loopback development.
    Requests without an Origin are allowed for non-browser MCP clients.
    """
    if origin is None:
        return True
    if not isinstance(origin, str) or not origin.strip() or origin.strip() == "null":
        return False
    parsed = urlsplit(origin.strip())
    if not parsed.hostname or parsed.username or parsed.password or parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
        return False
    try:
        parsed.port
    except ValueError:
        return False
    if parsed.scheme == "https":
        return True
    if parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}:
        request_host = getattr(getattr(request, "url", None), "hostname", None)
        return request_host in {"localhost", "127.0.0.1", "::1"}
    return False


def validate_modern_headers(payload: Any, headers: Any) -> str | None:
    """Validate the mandatory 2026 MCP request metadata and mirrored headers."""
    if (not isinstance(payload, dict) or payload.get("jsonrpc") != "2.0"
            or not isinstance(payload.get("method"), str) or "id" not in payload
            or isinstance(payload.get("id"), bool) or not isinstance(payload.get("id"), (str, int))):
        return "The request must be a JSON-RPC 2.0 request with a string or integer id."
    method = payload["method"]
    if not method.isascii() or not method:
        return "The JSON-RPC method must be a non-empty ASCII value."
    params = payload.get("params")
    if not isinstance(params, dict):
        return "Modern MCP request params must be an object."
    meta = params.get("_meta")
    if not isinstance(meta, dict):
        return "Modern MCP requests must include params._meta."
    if meta.get("io.modelcontextprotocol/protocolVersion") != MCP_LATEST_PROTOCOL_VERSION:
        return "MCP-Protocol-Version does not match params._meta protocolVersion."
    # clientInfo is SHOULD-level metadata in the modern era; validate it when
    # present, but do not reject a conforming client that omits it.
    client_info = meta.get("io.modelcontextprotocol/clientInfo")
    if client_info is not None and (not isinstance(client_info, dict)
            or not isinstance(client_info.get("name"), str) or not client_info["name"].strip()
            or not isinstance(client_info.get("version"), str) or not client_info["version"].strip()):
        return "Optional clientInfo metadata must contain non-empty name and version strings."
    if not isinstance(meta.get("io.modelcontextprotocol/clientCapabilities"), dict):
        return "Modern MCP requests must include clientCapabilities metadata."
    if headers.get("mcp-method") != method:
        return "Mcp-Method header does not match the JSON-RPC method."
    if method in {"tools/call", "resources/read", "prompts/get"}:
        name_key = "uri" if method == "resources/read" else "name"
        name = params.get(name_key)
        header_name = headers.get("mcp-name")
        if (not isinstance(name, str) or not name.isascii() or not name
                or not isinstance(header_name, str) or not header_name.isascii() or header_name != name):
            return f"Mcp-Name header does not match params.{name_key}."
    if method == "server/discover" and set(params) != {"_meta"}:
        return "server/discover accepts only the standard _meta parameter."
    return None


def mcp_error_response(
    payload: Any, code: int, message: str, *,
    supported: tuple[str, ...] | None = None, requested: str | None = None,
) -> dict[str, Any]:
    request_id = payload.get("id") if isinstance(payload, dict) else None
    error: dict[str, Any] = {"code": code, "message": message}
    if supported is not None:
        error["data"] = {"supported": list(supported), "requested": requested or ""}
    response: dict[str, Any] = {"jsonrpc": "2.0", "error": error}
    if request_id is not None:
        response["id"] = request_id
    return response


def _complete_result(value: dict[str, Any], modern: bool) -> dict[str, Any]:
    if not modern:
        return value
    return {
        "resultType": "complete",
        **value,
        "_meta": {
            "io.modelcontextprotocol/serverInfo": {
                "name": "artzy-public-capabilities",
                "version": "1.2.0",
            }
        },
    }


async def handle_mcp(
    payload: Any,
    client_key: str,
    *,
    protocol_era: str = "legacy",
    protocol_version: str = "2025-06-18",
) -> tuple[int, dict[str, Any] | None]:
    if _rate_limited(client_key):
        return 429, None
    if not isinstance(payload, dict) or payload.get("jsonrpc") != "2.0" or not isinstance(payload.get("method"), str):
        return 200, mcp_error_response(payload, -32600, "Invalid JSON-RPC request.")
    request_id = payload.get("id")
    method = payload["method"]
    params = payload.get("params") or {}
    if not isinstance(params, dict):
        return 200, mcp_error_response(payload, -32602, "Request params must be an object.")
    modern = protocol_era == "modern"

    if modern and method == "server/discover":
        discovery = _complete_result({
            "supportedVersions": list(SUPPORTED_PROTOCOL_VERSIONS),
            "capabilities": {"tools": {}},
            "instructions": "Public read-only catalogue and Art Collecting 101 tools. Writes remain on artzy's own website and require its browser review controls.",
            "ttlMs": 3_600_000,
            "cacheScope": "public",
        }, modern=True)
        return 200, {"jsonrpc": "2.0", "id": request_id, "result": discovery}

    if not modern and method == "initialize":
        requested_version = params.get("protocolVersion", protocol_version)
        if requested_version not in MCP_LEGACY_PROTOCOL_VERSIONS or requested_version != protocol_version:
            return 200, mcp_error_response(payload, -32602, f"Unsupported protocol version. Use {', '.join(MCP_LEGACY_PROTOCOL_VERSIONS)}.")
        return 200, {
            "jsonrpc": "2.0", "id": request_id,
            "result": {
                "protocolVersion": protocol_version,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "artzy-public-capabilities", "title": "artzy public read-only capabilities", "version": "1.1.0"},
                "instructions": "Public read-only catalogue and Art Collecting 101 tools. Writes remain on artzy's own website and require its browser review controls.",
            },
        }

    if not modern and method == "notifications/initialized":
        return 202, None
    if method == "ping" and not modern:
        return 200, {"jsonrpc": "2.0", "id": request_id, "result": {}}
    if method == "tools/list":
        return 200, {
            "jsonrpc": "2.0", "id": request_id,
            "result": _complete_result({"tools": TOOLS}, modern),
        }
    if method == "tools/call":
        name = params.get("name")
        if name not in _TOOL_NAMES:
            return 200, mcp_error_response(payload, -32602, "Unknown tool name.")
        try:
            args = _validate_args(name, params.get("arguments", {}))
        except (ValueError, KeyError) as exc:
            return 200, mcp_error_response(payload, -32602, str(exc))
        try:
            result = await _search_catalogue(args) if name == "search_local_artworks" else _get_guide(args)
            tool_result = _tool_result(result, is_error=result.get("status") == "failed")
            return 200, {
                "jsonrpc": "2.0", "id": request_id,
                "result": _complete_result(tool_result, modern),
            }
        except Exception as exc:  # Fail closed; do not expose exception internals.
            tool_result = _tool_result({"status": "failed", "message": f"The capability failed ({type(exc).__name__})."}, is_error=True)
            return 200, {"jsonrpc": "2.0", "id": request_id, "result": _complete_result(tool_result, modern)}

    # In the modern era, unknown methods must use HTTP 404 with a JSON-RPC error.
    return (404 if modern else 200), mcp_error_response(payload, -32601, "Method not found.")
