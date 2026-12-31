from __future__ import annotations

import json
import math
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from catalogue_service import search_art_collection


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
MAX_CATALOGUE_RECORDS = 24
VALID_GUIDE_TOPICS = {
    "mediums", "prints", "care", "lighting", "canadian_art",
    "group_seven", "inuit_art", "indigenous_art", "provenance", "buying", "rent",
}

# The service exposes public, read-only capabilities only. Browser-owned writes
# remain registered site actions on artzy's own origin.
TOOLS = [
    {
        "name": "search_local_artworks",
        "title": "Search Canadian artwork collection",
        "description": (
            "Search artzy's built-in dynamic discovery catalogue of Canadian public collection records. "
            "Results are public collection records for art discovery, not sales listings; they do not imply price, "
            "availability, rental eligibility or purchase options."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "q": {"type": "string", "maxLength": 160, "description": "Artwork title, artist, medium or accession number."},
                "medium": {"type": "string", "maxLength": 100, "description": "Artwork medium or material."},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "get_art_collecting_guide",
        "title": "Retrieve art learning guide",
        "description": "Retrieve an article from artzy's learning library.",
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


async def _search_catalogue(args: dict[str, Any]) -> dict[str, Any]:
    """Search artzy's built-in public art collection source; no gallery API keys are needed."""
    query = " ".join(value for value in (args.get("q", ""), args.get("medium", "")) if value).strip()[:160]
    try:
        result = await search_art_collection(query=query, page=1, page_size=MAX_CATALOGUE_RECORDS)
    except Exception as exc:  # fail closed without exposing upstream response details
        return {
            "status": "unavailable",
            "message": f"The public artwork catalogue could not be refreshed ({type(exc).__name__}).",
            "count": 0,
            "total": 0,
            "artworks": [],
        }
    return {
        "status": "succeeded",
        "source": result.get("source"),
        "sourceUrl": result.get("sourceUrl"),
        "count": len(result.get("artworks", [])),
        "total": result.get("total", 0),
        "hasMore": result.get("hasMore", False),
        "artworks": result.get("artworks", []),
        "note": "Public collection records support discovery and education. They are not sales listings. The eight source-linked sales records are kept separately in artzy Marketplace.",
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
