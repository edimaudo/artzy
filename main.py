from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Final
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.exception_handlers import http_exception_handler
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from agent_mcp import (
    MCP_LATEST_PROTOCOL_VERSION, MCP_LEGACY_PROTOCOL_VERSIONS, SUPPORTED_PROTOCOL_VERSIONS, MAX_BODY_BYTES,
    handle_mcp, mcp_error_response, validate_modern_headers, validate_origin_header,
)
from tear_sheets import TearSheetRequest, build_tear_sheet_pdf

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
    "image_url": "https://images.saatchiart.com/saatchi/809133/art/3204914/2274801-BRAUXYLC-7.jpg",
    "fallback_image_url": "https://alexandraromanoart.com/cdn/shop/files/Rapids_by_Alexandra_Romano_Unique_Abstracts_for_Sale.jpg?v=1765309722&width=1946",
}

app = FastAPI(
    title="artzy",
    description="Canadian art discovery, art education, artist profiles and artwork acquisition studio.",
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
    if request.url.path.startswith(("/api/", "/static/")) or request.url.path.endswith(".json"):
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
            "framing_network_url": _framing_network_url(request),
            "initial_view": view,
            "initial_artwork_id": artwork_id,
            "landing_feature": LANDING_FEATURED_ARTWORK,
        },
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


@app.get("/artwork/{artwork_id}", include_in_schema=False)
async def artwork(request: Request, artwork_id: str):
    return _render_app(request, "workspace", artwork_id)


def _framing_network_url(request: Request) -> str:
    """Expose only a validated, independently hosted framing peer network URL."""
    raw = os.getenv("ARTZY_FRAMING_NETWORK_URL", "").strip()
    if not raw or len(raw) > 1500:
        return ""
    try:
        parsed = urlsplit(raw)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
            return ""
        if parsed.path.rstrip("/").split("/")[-1] != "framing_advisor":
            return ""
        current_host = request.headers.get("x-forwarded-host", request.headers.get("host", "")).split(",", 1)[0].strip().lower()
        if current_host and parsed.netloc.lower() == current_host:
            return ""
        return raw.rstrip("/")
    except (ValueError, TypeError):
        return ""


@app.get("/health", tags=["operations"])
async def health():
    return {"status": "ok", "application": "artzy"}


@app.post("/api/tear-sheets/pdf", tags=["exports"])
async def export_tear_sheet(payload: TearSheetRequest):
    """Return a downloadable PDF without persisting client/project data."""
    pdf_bytes = build_tear_sheet_pdf(payload)
    safe_name = "-".join("".join(ch.lower() if (ch.isascii() and ch.isalnum()) else "-" for ch in payload.project_name).strip("-").split())
    filename = (safe_name or "artzy-project")[:72] + "-tear-sheet.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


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


def _public_json(filename: str, request: Request) -> JSONResponse:
    path = PUBLIC_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Public agent resource not found.")
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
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
