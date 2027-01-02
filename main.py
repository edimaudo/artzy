from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import time
from pathlib import Path
from typing import Any, Final
from urllib.parse import urljoin, urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
import httpx
from fastapi.exception_handlers import http_exception_handler
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from catalogue_service import ONTARIO_COLLECTION_SOURCE_URL, load_catalogue_records, get_catalogue_artwork, search_art_collection, search_catalogue_artists

from agent_public_data import BUNDLED_AGENT_RESOURCES

from agent_mcp import (
    MCP_LATEST_PROTOCOL_VERSION, MCP_LEGACY_PROTOCOL_VERSIONS, SUPPORTED_PROTOCOL_VERSIONS, MAX_BODY_BYTES,
    handle_mcp, mcp_error_response, validate_modern_headers, validate_origin_header,
)

BASE_DIR: Final[Path] = Path(__file__).resolve().parent
STATIC_DIR: Final[Path] = BASE_DIR / "static"
PUBLIC_DIR: Final[Path] = STATIC_DIR / "public"
TEMPLATES_DIR: Final[Path] = BASE_DIR / "templates"

# Keep the artwork-led landing image server-rendered so it appears before the
# browser module finishes initializing. The image is the same source-linked
# Rapids listing used by the client catalogue.
LANDING_FEATURED_ARTWORK: Final[dict[str, str]] = {
    "id": "saatchi-rapids",
    "title": "Rapids",
    "artist": "Alexandra Romano",
    "meta": "Alexandra Romano · Acrylic on canvas · 2016",
    "image_url": "/artwork-image/saatchi-rapids",
    "fallback_image_url": "https://alexandraromanoart.com/cdn/shop/files/rn-image_picker_lib_temp_0a7bd489-31e2-4e4f-b270-99e70d6dcd41.jpg?v=1765208350&width=1946",
}

# Curated source-image allow-list. The route accepts artwork IDs, never arbitrary
# URLs, preventing it from becoming an open proxy or SSRF surface.
ARTWORK_IMAGE_SOURCES: Final[dict[str, tuple[tuple[str, str], ...]]] = {
    "saatchi-2023-21": (("https://images.saatchiart.com/saatchi/80086/art/10376959/9439575-TQKXGZHY-7.jpg", "https://www.saatchiart.com/en-ca/art/Painting-2023-21/80086/10376959/view"),),
    "saatchi-canada-place-vancouver": (("https://images.saatchiart.com/saatchi/1030170/art/7358699/6427905-KJYHHDFM-7.jpg", "https://www.saatchiart.com/en-ca/art/Painting-Canada-Place-Vancouver/1030170/7358699/view"),),
    "saatchi-morning-stillness": (("https://images.saatchiart.com/saatchi/2131447/art/10005639/9068557-UIMHUMCH-7.jpg", "https://www.saatchiart.com/en-ca/art/Painting-Morning-Stillness/2131447/10005639/view"),),
    "saatchi-rapids": (
        ("https://images.saatchiart.com/saatchi/809133/art/3204914/2274801-BRAUXYLC-7.jpg", "https://www.saatchiart.com/en-ca/art/Painting-Rapids/809133/3014174/view"),
        ("https://alexandraromanoart.com/cdn/shop/files/rn-image_picker_lib_temp_0a7bd489-31e2-4e4f-b270-99e70d6dcd41.jpg?v=1765208350&width=1946", "https://alexandraromanoart.com/"),
    ),
    "saatchi-canadian-prairie": (("https://images.saatchiart.com/saatchi/18349/art/10688635/9751121-LERROBRS-7.jpg", "https://www.saatchiart.com/en-ca/art/Painting-Canadian-Prairie/18349/10688635/view"),),
    "saatchi-in-langley": (("https://images.saatchiart.com/saatchi/507877/art/4757453/3827285-HSC00001-7.jpg", "https://www.saatchiart.com/en-ca/art/Painting-in-Langley/507877/4296204/view"),),
    "saatchi-distance-seascape-sunset": (("https://images.saatchiart.com/saatchi/1868016/art/8802248/7865651-XJHDKFSH-7.jpg", "https://www.saatchiart.com/en-ca/art/Painting-Distance-Seascape-Sunset/1868016/8802248/view"),),
    "saatchi-untitled-steve-byrnes": (("https://images.saatchiart.com/saatchi/828057/art/12769605/11831783-RRRIPZIT-7.jpg", "https://www.saatchiart.com/en-ca/art/Painting-Untitled/828057/12769605/view"),),
}
ARTWORK_IMAGE_MAX_BYTES: Final[int] = 12 * 1024 * 1024
ARTWORK_IMAGE_CACHE_TTL: Final[int] = 6 * 60 * 60
_ARTWORK_IMAGE_CACHE: dict[str, tuple[float, bytes, str, str]] = {}
_ARTWORK_IMAGE_LOCKS: dict[str, asyncio.Lock] = {}
_ARTWORK_IMAGE_HOSTS: Final[set[str]] = {"images.saatchiart.com", "alexandraromanoart.com", "www.alexandraromanoart.com", "cdn.shopify.com"}


def _valid_image_payload(content_type: str, body: bytes) -> bool:
    mime = content_type.split(";", 1)[0].strip().lower()
    if mime not in {"image/jpeg", "image/png", "image/webp", "image/avif"}:
        return False
    return (
        body.startswith(b"\xff\xd8\xff")
        or body.startswith(b"\x89PNG\r\n\x1a\n")
        or (len(body) >= 12 and body[:4] == b"RIFF" and body[8:12] == b"WEBP")
        or (len(body) >= 12 and b"ftypavif" in body[:16])
    )


async def _fetch_curated_artwork_image(artwork_id: str) -> tuple[bytes, str, str]:
    cached = _ARTWORK_IMAGE_CACHE.get(artwork_id)
    if cached and cached[0] > time.monotonic():
        return cached[1], cached[2], cached[3]
    stale = cached
    lock = _ARTWORK_IMAGE_LOCKS.setdefault(artwork_id, asyncio.Lock())
    async with lock:
        cached = _ARTWORK_IMAGE_CACHE.get(artwork_id)
        if cached and cached[0] > time.monotonic():
            return cached[1], cached[2], cached[3]
        if cached:
            stale = cached
        sources = ARTWORK_IMAGE_SOURCES.get(artwork_id, ())
        async with httpx.AsyncClient(timeout=httpx.Timeout(12.0, connect=5.0), follow_redirects=False) as client:
            for source_url, referer in sources:
                try:
                    request_url = source_url
                    upstream = None
                    for _ in range(4):
                        async with client.stream("GET", request_url, headers={
                            "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
                            "User-Agent": "Mozilla/5.0 (compatible; artzy/1.0; +https://artzy.ca)",
                            "Referer": referer,
                        }) as response:
                            final_host = (response.url.host or "").lower()
                            if final_host not in _ARTWORK_IMAGE_HOSTS:
                                break
                            if response.status_code in {301,302,303,307,308}:
                                location = response.headers.get("location")
                                if not location:
                                    break
                                redirected = urlsplit(urljoin(str(response.url), location))
                                if redirected.scheme != "https" or (redirected.hostname or "").lower() not in _ARTWORK_IMAGE_HOSTS:
                                    break
                                request_url = urljoin(str(response.url), location)
                                continue
                            if response.status_code != 200:
                                break
                            content_type = response.headers.get("content-type", "").split(";", 1)[0].lower()
                            declared_size = response.headers.get("content-length")
                            if declared_size and declared_size.isdigit() and int(declared_size) > ARTWORK_IMAGE_MAX_BYTES:
                                break
                            chunks: list[bytes] = []
                            total = 0
                            async for chunk in response.aiter_bytes():
                                total += len(chunk)
                                if total > ARTWORK_IMAGE_MAX_BYTES:
                                    chunks.clear()
                                    break
                                chunks.append(chunk)
                            body = b"".join(chunks)
                            if not body or len(body) > ARTWORK_IMAGE_MAX_BYTES or not _valid_image_payload(content_type, body):
                                break
                            digest = hashlib.sha256(body).hexdigest()
                            _ARTWORK_IMAGE_CACHE[artwork_id] = (time.monotonic() + ARTWORK_IMAGE_CACHE_TTL, body, content_type, digest)
                            return body, content_type, digest
                    # Move to the next verified artwork-specific source on refusal or invalid payload.
                except (httpx.HTTPError, OSError, ValueError):
                    continue
        if stale:
            # Prefer a slightly older verified image to an empty artwork frame.
            return stale[1], stale[2], stale[3]
    raise HTTPException(status_code=503, detail="Image relay temporarily unavailable.")

app = FastAPI(
    title="artzy",
    description="Canadian art discovery, artist profiles, art education and personal collecting.",
    version="0.1.0",
)

# Public manifest/network files are intentionally readable cross-origin so other
# Agentic Web sites can discover artzy. No credentials or private user data live here.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Accept", "Content-Type", "MCP-Protocol-Version", "Mcp-Method", "Mcp-Name", "Mcp-Session-Id"],
    expose_headers=["MCP-Protocol-Version"],
)

_templates = Jinja2Templates(directory=str(TEMPLATES_DIR))
class ArtzyStaticFiles(StaticFiles):
    """Serve application assets, but keep publication sources behind canonical routes.

    `/static/public/*` would expose unresolved build-time placeholders and stale
    copies. Agent consumers must use the root publication endpoints instead.
    """
    async def get_response(self, path: str, scope):
        normalized = path.lstrip("/")
        if normalized == "public" or normalized.startswith("public/"):
            raise HTTPException(status_code=404, detail="Use the canonical public agent-resource routes.")
        return await super().get_response(path, scope)


app.mount("/static", ArtzyStaticFiles(directory=str(STATIC_DIR), check_dir=True), name="static")


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    # Validate Origin before CORS middleware handles an MCP preflight. This keeps
    # OPTIONS and POST under the same DNS-rebinding policy.
    if request.url.path == "/api/mcp" and not validate_origin_header(request.headers.get("origin"), request):
        return JSONResponse({"detail": "The MCP Origin header is invalid or disallowed."}, status_code=403)
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    forwarded_proto = request.headers.get("x-forwarded-proto", "").split(",", 1)[0].strip().lower()
    if request.url.scheme == "https" or forwarded_proto == "https":
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    response.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "connect-src 'self' https: http://localhost:* http://127.0.0.1:*; "
        "img-src 'self' https: data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    )
    return response


@app.exception_handler(404)
async def render_not_found(request: Request, exc: HTTPException):
    # API, agent resources and static assets retain machine-readable 404 responses.
    if request.url.path.startswith(("/api/", "/static/", "/artwork-image/", "/collection-image/")) or request.url.path.endswith(".json"):
        return await http_exception_handler(request, exc)
    return _templates.TemplateResponse(
        request=request,
        name="404.html",
        context={"request": request},
        status_code=404,
    )


def _render_app(request: Request, view: str, artwork_id: str = ""):
    return _templates.TemplateResponse(
        request=request,
        name="index.html",
        context={
            "request": request,
            "initial_view": view,
            "initial_artwork_id": artwork_id,
            "landing_feature": LANDING_FEATURED_ARTWORK,
            "local_agent_resources": {
                "network": _read_public_agent_resource("artzy.network.json"),
                "manifest": _read_public_agent_resource("agent-manifest.json"),
                "links": _read_public_agent_resource("links.json"),
            },
        },
        headers={"Cache-Control": "no-cache"},
    )


@app.get("/", include_in_schema=False)
async def root(request: Request):
    return _render_app(request, "landing")


@app.get("/marketplace", include_in_schema=False)
async def marketplace(request: Request):
    return _render_app(request, "discover")


@app.get("/artists", include_in_schema=False)
async def artists(request: Request):
    return _render_app(request, "artists")


@app.get("/learn", include_in_schema=False)
async def learn(request: Request):
    return _render_app(request, "learn")


@app.get("/collection", include_in_schema=False)
async def collection(request: Request):
    return _render_app(request, "collection")


@app.get("/artwork-image/{artwork_id}", include_in_schema=False)
async def artwork_image(artwork_id: str):
    """Serve only the curated artwork files through a same-origin cached image route."""
    if artwork_id not in ARTWORK_IMAGE_SOURCES:
        raise HTTPException(status_code=404, detail="Artwork image not found.")
    body, content_type, digest = await _fetch_curated_artwork_image(artwork_id)
    return Response(
        content=body,
        media_type=content_type,
        headers={
            "Cache-Control": "public, max-age=21600, s-maxage=86400, stale-while-revalidate=604800",
            "ETag": f'"{digest}"',
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": "inline",
        },
    )


@app.get("/artwork/{artwork_id}", include_in_schema=False)
async def artwork(request: Request, artwork_id: str):
    return _render_app(request, "workspace", artwork_id)



@app.get("/health", tags=["operations"])
async def health():
    return {"status": "ok", "application": "artzy"}

@app.get("/api/catalogue/search", tags=["catalogue"])
async def search_public_artworks(q: str = "", page: int = 1, page_size: int = 24, mode: str = "all"):
    """Search dynamic public Canadian collection records for visual discovery."""
    if len(q) > 160:
        raise HTTPException(status_code=422, detail="Search text is too long.")
    if mode not in {"all", "collection"}:
        raise HTTPException(status_code=422, detail="Unsupported catalogue mode.")
    try:
        payload = await search_art_collection(q, page, page_size)
        return JSONResponse(payload, headers={"Cache-Control": "public, max-age=900, stale-while-revalidate=3600"})
    except (httpx.HTTPError, OSError, ValueError, UnicodeError):
        return JSONResponse({"sourceAvailable": False, "source": "Canadian public collections", "artworks": [], "page": max(1, page), "pageSize": max(1, min(48, page_size)), "total": 0, "hasMore": False}, headers={"Cache-Control": "public, max-age=60"})

@app.get("/api/artists/search", tags=["catalogue"])
async def search_public_artists(q: str = "", page: int = 1, page_size: int = 24):
    if len(q) > 160:
        raise HTTPException(status_code=422, detail="Search text is too long.")
    try:
        records = await load_catalogue_records()
        payload = search_catalogue_artists(records, q, page, page_size)
        return JSONResponse(payload, headers={"Cache-Control": "public, max-age=900, stale-while-revalidate=3600"})
    except (httpx.HTTPError, OSError, ValueError, UnicodeError):
        return JSONResponse({"sourceAvailable": False, "source": "Canadian public collections", "artists": [], "page": max(1, page), "pageSize": max(1, min(48, page_size)), "total": 0, "hasMore": False}, headers={"Cache-Control": "public, max-age=60"})

@app.get("/api/catalogue/artwork/{artwork_id}", tags=["catalogue"])
async def get_public_artwork(artwork_id: str):
    if not artwork_id.startswith(("ontario-art-", "mac-art-")):
        raise HTTPException(status_code=404, detail="Artwork not found.")
    try:
        artwork_record = await get_catalogue_artwork(artwork_id)
    except (httpx.HTTPError, OSError, ValueError, UnicodeError):
        raise HTTPException(status_code=503, detail="The public collection catalogue is temporarily unavailable.")
    if not artwork_record:
        raise HTTPException(status_code=404, detail="Artwork not found.")
    return artwork_record

_COLLECTION_IMAGE_CACHE: dict[str, tuple[float, bytes, str, str]] = {}
_COLLECTION_IMAGE_LOCKS: dict[str, asyncio.Lock] = {}
_COLLECTION_IMAGE_HOSTS: Final[set[str]] = {"macrepertoire.macm.org", "images.ontario.ca", "live.staticflickr.com"}

@app.get("/collection-image/{artwork_id}", include_in_schema=False)
async def collection_artwork_image(artwork_id: str):
    """Same-origin cached image relay for source-cleared collection artwork images."""
    cached = _COLLECTION_IMAGE_CACHE.get(artwork_id)
    if cached and cached[0] > time.monotonic():
        body, content_type, digest = cached[1], cached[2], cached[3]
    else:
        lock = _COLLECTION_IMAGE_LOCKS.setdefault(artwork_id, asyncio.Lock())
        async with lock:
            cached = _COLLECTION_IMAGE_CACHE.get(artwork_id)
            if cached and cached[0] > time.monotonic():
                body, content_type, digest = cached[1], cached[2], cached[3]
            else:
                record = await get_catalogue_artwork(artwork_id)
                image_url = str((record or {}).get("imageUrl") or "")
                parsed = urlsplit(image_url)
                host = (parsed.hostname or "").lower()
                allowed = host in _COLLECTION_IMAGE_HOSTS or bool(re.fullmatch(r"farm\d+\.staticflickr\.com", host))
                if parsed.scheme != "https" or not allowed or parsed.username or parsed.password:
                    raise HTTPException(status_code=404, detail="Image record not found.")
                if host == "macrepertoire.macm.org" and not parsed.path.startswith("/domaine-public/"):
                    raise HTTPException(status_code=404, detail="Image record not found.")
                async with httpx.AsyncClient(timeout=httpx.Timeout(18.0, connect=6.0), follow_redirects=True) as client:
                    upstream = await client.get(image_url, headers={"Accept":"image/avif,image/webp,image/apng,image/*,*/*;q=0.8","User-Agent":"artzy/1.0 (Canadian artwork discovery)","Referer":str((record or {}).get("sourceUrl") or "https://macm.org/")})
                if upstream.status_code != 200 or (upstream.url.host or "").lower() not in _COLLECTION_IMAGE_HOSTS or ((upstream.url.host or "").lower() == "macrepertoire.macm.org" and not upstream.url.path.startswith("/domaine-public/")):
                    raise HTTPException(status_code=502, detail="The image source did not return an artwork image.")
                body = upstream.content
                content_type = upstream.headers.get("content-type", "").split(";",1)[0].lower()
                if len(body) > ARTWORK_IMAGE_MAX_BYTES or not _valid_image_payload(content_type, body):
                    raise HTTPException(status_code=502, detail="The image source did not return a supported image format.")
                digest = hashlib.sha256(body).hexdigest()
                _COLLECTION_IMAGE_CACHE[artwork_id] = (time.monotonic() + ARTWORK_IMAGE_CACHE_TTL, body, content_type, digest)
    return Response(body, media_type=content_type, headers={"Cache-Control":"public, max-age=21600, s-maxage=86400, stale-while-revalidate=604800","ETag":f'"{digest}"',"X-Content-Type-Options":"nosniff","Content-Disposition":"inline"})

MCP_URL_PLACEHOLDER = "https://artzy-agent-mcp.invalid/api/mcp"
NETWORK_URL_PLACEHOLDER = "https://artzy-agent.invalid/artzy"


def _public_origin(request: Request) -> str:
    """Resolve artzy's public origin without making the UI depend on a setting.

    ARTZY_PUBLIC_BASE_URL remains the preferred canonical override. On managed
    HTTPS platforms such as Vercel, the forwarded HTTPS host is sufficient for
    portable manifest/MCP URLs when that optional override is not configured.
    Plain-HTTP non-loopback hosts are never published as trusted destinations.
    """
    configured = os.getenv("ARTZY_PUBLIC_BASE_URL", "").strip()
    if configured:
        parsed = urlsplit(configured)
        local_http = parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}
        try:
            parsed.port
        except ValueError as exc:
            raise HTTPException(status_code=500, detail="ARTZY_PUBLIC_BASE_URL contains an invalid port.") from exc
        if (parsed.scheme != "https" and not local_http) or not parsed.hostname or parsed.username or parsed.password or parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
            raise HTTPException(status_code=500, detail="ARTZY_PUBLIC_BASE_URL must be an HTTPS origin without a path, query, or credentials.")
        return f"{parsed.scheme}://{parsed.netloc}"

    forwarded_proto = request.headers.get("x-forwarded-proto", "").split(",", 1)[0].strip().lower()
    forwarded_host = request.headers.get("x-forwarded-host", "").split(",", 1)[0].strip()
    host = forwarded_host or request.headers.get("host", "")
    if host == "testserver":
        return "http://localhost"

    scheme = forwarded_proto or request.url.scheme
    if not host or any(character.isspace() for character in host) or any(character in host for character in "\\/@?#,"):
        raise HTTPException(status_code=503, detail="Public agent resources could not resolve a safe request origin.")
    try:
        parsed_host = urlsplit(f"//{host}")
        parsed_host.port  # Force invalid-port parsing before trusting the host.
    except ValueError as exc:
        raise HTTPException(status_code=503, detail="Public agent resources could not resolve a safe request origin.") from exc
    if not parsed_host.hostname or parsed_host.username or parsed_host.password or parsed_host.path or parsed_host.query or parsed_host.fragment:
        raise HTTPException(status_code=503, detail="Public agent resources could not resolve a safe request origin.")

    is_loopback = parsed_host.hostname.lower() in {"localhost", "127.0.0.1", "::1"}
    if scheme == "https":
        return f"https://{parsed_host.netloc}"
    if is_loopback and scheme == "http":
        return f"http://{parsed_host.netloc}"
    raise HTTPException(status_code=503, detail="Public agent resources require an HTTPS request origin.")


def _replace_public_placeholders(value: Any, base_url: str) -> Any:
    if isinstance(value, dict):
        return {key: _replace_public_placeholders(item, base_url) for key, item in value.items()}
    if isinstance(value, list):
        return [_replace_public_placeholders(item, base_url) for item in value]
    if isinstance(value, str):
        return value.replace(MCP_URL_PLACEHOLDER, f"{base_url}/api/mcp").replace(NETWORK_URL_PLACEHOLDER, f"{base_url}/artzy")
    return value


def _read_public_agent_resource(filename: str) -> Any:
    # Use the authored resource when packaged; the imported fallback also works
    # if a serverless deployment omits static/public from its Python bundle.
    path = PUBLIC_DIR / filename
    if path.is_file():
        return json.loads(path.read_text(encoding="utf-8"))
    if filename in BUNDLED_AGENT_RESOURCES:
        return BUNDLED_AGENT_RESOURCES[filename]
    raise HTTPException(status_code=404, detail="Public agent resource not found.")


def _public_json(filename: str, request: Request) -> JSONResponse:
    try:
        payload = _read_public_agent_resource(filename)
        base_url = _public_origin(request)
        payload = _replace_public_placeholders(payload, base_url)
        if filename == "agent-manifest.json":
            payload["mcp"] = {
                "servers": [{
                    "name": "artzy-public-capabilities",
                    "url": f"{base_url}/api/mcp",
                    "transport": "streamable-http",
                    "authentication": "none; public read-only tools",
                    "protocol_version": MCP_LATEST_PROTOCOL_VERSION,
                    "supported_protocol_versions": list(SUPPORTED_PROTOCOL_VERSIONS),
                    "legacy_protocol_versions": list(MCP_LEGACY_PROTOCOL_VERSIONS),
                    "tools": ["search_local_artworks", "get_art_collecting_guide"],
                }]
            }
    except HTTPException:
        raise
    except (OSError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=500, detail="Public agent resource is invalid.") from exc
    return JSONResponse(
        payload,
        headers={
            "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Vary": "Origin",
        },
    )


@app.get("/agent-manifest.json", tags=["agent network"])
async def agent_manifest(request: Request):
    return _public_json("agent-manifest.json", request)


@app.get("/artzy.network.json", tags=["agent network"])
async def agent_network(request: Request):
    return _public_json("artzy.network.json", request)


@app.get("/links.json", tags=["agent network"])
async def peer_links(request: Request):
    return _public_json("links.json", request)


@app.post("/api/mcp", tags=["agent interoperability"], include_in_schema=True)
async def public_mcp(request: Request):
    """Stateless MCP Streamable HTTP endpoint with modern and legacy support."""
    origin = request.headers.get("origin")
    if not validate_origin_header(origin, request):
        raise HTTPException(status_code=403, detail="The MCP Origin header is invalid or disallowed.")

    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/json":
        raise HTTPException(status_code=415, detail="MCP requests must use application/json.")
    accept = {item.split(";", 1)[0].strip().lower() for item in request.headers.get("accept", "").split(",") if item.strip()}
    if not {"application/json", "text/event-stream"}.issubset(accept):
        raise HTTPException(status_code=406, detail="MCP clients must accept application/json and text/event-stream.")

    body = await request.body()
    if len(body) > MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="MCP request exceeded the 64 KB limit.")
    try:
        payload = json.loads(body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return JSONResponse({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error."}}, status_code=200)

    protocol_header = request.headers.get("mcp-protocol-version", "").strip()
    if protocol_header == MCP_LATEST_PROTOCOL_VERSION:
        validation_error = validate_modern_headers(payload, request.headers)
        if validation_error:
            return JSONResponse(
                mcp_error_response(payload, -32020, validation_error),
                status_code=400,
                headers={"Cache-Control": "no-store"},
            )
        protocol_era = "modern"
    elif protocol_header in MCP_LEGACY_PROTOCOL_VERSIONS:
        protocol_era = "legacy"
    else:
        return JSONResponse(
            mcp_error_response(
                payload, -32022, "Unsupported protocol version.",
                supported=SUPPORTED_PROTOCOL_VERSIONS, requested=protocol_header,
            ),
            status_code=400,
            headers={"Cache-Control": "no-store"},
        )

    client_key = request.client.host if request.client else "unknown"
    status_code, response_payload = await handle_mcp(payload, client_key, protocol_era=protocol_era, protocol_version=protocol_header)
    if status_code == 429:
        return Response(status_code=429, headers={"Retry-After": "60", "Cache-Control": "no-store"})
    if response_payload is None:
        return Response(status_code=status_code, headers={"Cache-Control": "no-store"})
    return JSONResponse(
        response_payload,
        status_code=status_code,
        headers={"Cache-Control": "no-store", "MCP-Protocol-Version": protocol_header},
    )


@app.get("/site-actions.js", include_in_schema=False)
async def site_actions_module():
    path = STATIC_DIR / "site-actions.js"
    return FileResponse(path, media_type="text/javascript", headers={"Cache-Control": "no-cache"})


@app.get("/runtime.js", include_in_schema=False)
async def browser_runtime_entry():
    path = STATIC_DIR / "runtime.js"
    return FileResponse(path, media_type="text/javascript", headers={"Cache-Control": "no-cache"})
