"""Check a deployed artzy Agentic Web publication and its public read-only MCP API.

Usage:
    python -m tools.verify_public_deployment --base-url https://artzy.example

This verifier performs only public GETs, a CORS preflight, MCP discovery and a
read-only Art 101 guide call. It never invokes a website write or irreversible
capability and never sends credentials.
"""
from __future__ import annotations

import argparse
import json
import sys
from typing import Any
from urllib.parse import urlsplit

import httpx

PROTOCOL_VERSION = "2026-07-28"
CALLER_ORIGIN = "https://artzy-public-deployment-check.invalid"
REQUIRED_MCP_TOOLS = {"search_local_artworks", "get_art_collecting_guide"}
PUBLIC_JSON_PATHS = ("/agent-manifest.json", "/artzy.network.json", "/links.json")
PUBLIC_MODULE_PATHS = ("/runtime.js", "/site-actions.js", "/static/js/core/agent-runtime.js", "/static/js/core/mcp-client.js")


class DeploymentCheckError(RuntimeError):
    pass


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise DeploymentCheckError(message)


def _assert_public_cors(response: httpx.Response, label: str) -> None:
    _require(response.headers.get("access-control-allow-origin") == "*", f"{label} does not allow public cross-origin reads.")
    _require(response.headers.get("access-control-allow-credentials", "").lower() != "true", f"{label} must not enable credentialed wildcard CORS.")


def _post_mcp(client: httpx.Client, base: str, request_id: int, method: str, params: dict[str, Any], *, name: str | None = None) -> dict[str, Any]:
    headers = {
        "Origin": CALLER_ORIGIN,
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": method,
    }
    if name is not None:
        headers["Mcp-Name"] = name
    payload = {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}
    response = client.post(f"{base}/api/mcp", headers=headers, json=payload)
    _require(response.status_code == 200, f"MCP {method} returned HTTP {response.status_code}: {response.text[:400]}")
    _assert_public_cors(response, f"MCP {method} response")
    _require(response.headers.get("mcp-protocol-version") == PROTOCOL_VERSION, f"MCP {method} did not echo the selected protocol version.")
    try:
        message = response.json()
    except ValueError as exc:
        raise DeploymentCheckError(f"MCP {method} did not return JSON-RPC JSON.") from exc
    _require(message.get("id") == request_id and message.get("jsonrpc") == "2.0", f"MCP {method} returned a mismatched JSON-RPC response.")
    _require("error" not in message, f"MCP {method} returned an error: {message.get('error')}")
    return message.get("result", {})


def verify_public_deployment(base_url: str, *, client: httpx.Client | None = None) -> list[str]:
    parsed = urlsplit(base_url)
    local_http = parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}
    _require((parsed.scheme == "https" or local_http) and bool(parsed.hostname), "Base URL must be HTTPS (HTTP is allowed only for loopback tests).")
    _require(not parsed.username and not parsed.password and parsed.path in {"", "/"} and not parsed.query and not parsed.fragment, "Base URL must be an origin only, without credentials, path, query or fragment.")
    base = f"{parsed.scheme}://{parsed.netloc}"
    owned_client = client is None
    http = client or httpx.Client(timeout=httpx.Timeout(10.0), follow_redirects=False, headers={"Origin": CALLER_ORIGIN})
    checks: list[str] = []
    try:
        artifacts: dict[str, dict[str, Any]] = {}
        for path in PUBLIC_JSON_PATHS:
            response = http.get(f"{base}{path}", headers={"Origin": CALLER_ORIGIN, "Accept": "application/json"})
            _require(response.status_code == 200, f"{path} returned HTTP {response.status_code}.")
            _assert_public_cors(response, path)
            _require("application/json" in response.headers.get("content-type", "").lower(), f"{path} is not served as application/json.")
            try:
                artifacts[path] = response.json()
            except ValueError as exc:
                raise DeploymentCheckError(f"{path} is not valid JSON.") from exc
        manifest = artifacts["/agent-manifest.json"]
        network = artifacts["/artzy.network.json"]
        links = artifacts["/links.json"]
        manifest_text = json.dumps(manifest, ensure_ascii=False)
        network_text = json.dumps(network, ensure_ascii=False)
        _require(".invalid" not in manifest_text and ".invalid" not in network_text, "Public artifacts contain unresolved .invalid placeholders.")
        _require(manifest.get("agentic_web_profile") == "0.3", "Manifest does not identify Worldwide Agentic Web MVP Profile 0.3.")
        entry = next((item for item in manifest.get("networks", []) if item.get("name") == "artzy"), None)
        _require(entry is not None and entry.get("front_man") == "gallery_curator" and entry.get("hocon") == "/artzy.network.json", "Manifest does not publish the exact artzy network and front agent.")
        export = next((item for item in manifest.get("linking", {}).get("exports", []) if item.get("network") == "artzy"), None)
        _require(export is not None and export.get("url") == f"{base}/artzy", "Manifest network export URL is not canonical for this deployment.")
        agent_names = {agent.get("name") for agent in network.get("tools", [])}
        _require(network.get("metadata", {}).get("name") == "artzy" and network.get("metadata", {}).get("front_man") == "gallery_curator", "Network metadata does not identify artzy and its front agent.")
        _require("gallery_curator" in agent_names and "art_historian_educator" in agent_names and "room_stylist" in agent_names, "Published network is missing an expected agent.")
        for agent in network["tools"]:
            for reference in agent.get("tools", []):
                if isinstance(reference, dict) and reference.get("url", "").endswith("/api/mcp"):
                    _require(reference["url"] == f"{base}/api/mcp", f"Agent {agent['name']} contains an incorrect MCP endpoint.")
        link_map = links.get("networks", {}).get("artzy") if isinstance(links.get("networks"), dict) else None
        _require(links.get("version") == 1 and isinstance(link_map, dict), "links.json does not publish a version 1 artzy link map.")
        imports = manifest.get("linking", {}).get("imports", [])
        _require(isinstance(imports, list), "Manifest linking.imports must be an array.")
        for item in imports:
            reference = item.get("reference") if isinstance(item, dict) else None
            _require(isinstance(reference, str), "Manifest contains an invalid peer import.")
            if item.get("status") == "pending":
                _require(reference not in link_map and "target" not in item, f"Pending peer import {reference} must not publish a target.")
            elif item.get("status") == "linked":
                _require(item.get("target") == link_map.get(reference), f"Linked peer import {reference} does not match links.json.")
            else:
                raise DeploymentCheckError(f"Peer import {reference} has an invalid link status.")
        mcp_manifest = manifest.get("mcp", {}).get("servers", [])
        _require(any(server.get("name") == "artzy-public-capabilities" and server.get("url") == f"{base}/api/mcp" and server.get("protocol_version") == PROTOCOL_VERSION for server in mcp_manifest if isinstance(server, dict)), "Manifest does not publish the canonical public MCP endpoint.")
        checks.append("PASS  public manifest, resolved network JSON and peer links are accessible, CORS-readable and correctly resolved")

        for path in ("/static/public/agent-manifest.json", "/static/public/artzy.network.json", "/static/public/links.json"):
            response = http.get(f"{base}{path}", headers={"Origin": CALLER_ORIGIN}, follow_redirects=False)
            _require(response.status_code == 404, f"Backing file {path} bypasses canonical publication routes.")
        checks.append("PASS  unresolved backing copies are not publicly exposed")

        for path in PUBLIC_MODULE_PATHS:
            response = http.get(f"{base}{path}", headers={"Origin": CALLER_ORIGIN, "Accept": "text/javascript"})
            _require(response.status_code == 200, f"Public runtime resource {path} returned HTTP {response.status_code}.")
            _assert_public_cors(response, path)
            _require("javascript" in response.headers.get("content-type", "").lower() or "text/plain" in response.headers.get("content-type", "").lower(), f"{path} is not served as a JavaScript resource.")
        checks.append("PASS  browser runtime, action module and core dependencies are available to external module consumers")

        preflight = http.options(f"{base}/api/mcp", headers={
            "Origin": CALLER_ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,mcp-protocol-version,mcp-method,mcp-name",
        })
        _require(preflight.status_code == 200, f"MCP CORS preflight returned HTTP {preflight.status_code}.")
        _assert_public_cors(preflight, "MCP preflight")
        allowed_headers = preflight.headers.get("access-control-allow-headers", "").lower()
        _require("mcp-protocol-version" in allowed_headers and "mcp-method" in allowed_headers and "mcp-name" in allowed_headers, "MCP CORS preflight omits a required protocol header.")
        checks.append("PASS  external browser callers can complete the MCP Streamable HTTP CORS preflight")

        metadata = {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
        }
        discovery = _post_mcp(http, base, 1, "server/discover", {"_meta": metadata})
        _require(discovery.get("resultType") == "complete", "MCP modern discovery is missing resultType=complete.")
        supported = discovery.get("supportedVersions", [])
        _require(PROTOCOL_VERSION in supported and "2025-11-25" in supported, "MCP discovery does not advertise modern and legacy protocol support.")
        def assert_server_info(result: dict[str, Any], label: str) -> None:
            server_info = result.get("_meta", {}).get("io.modelcontextprotocol/serverInfo", {})
            _require(server_info.get("name") == "artzy-public-capabilities" and server_info.get("version"), f"MCP {label} result is missing serverInfo metadata.")

        assert_server_info(discovery, "discovery")
        tools = _post_mcp(http, base, 2, "tools/list", {"_meta": metadata})
        assert_server_info(tools, "tools/list")
        tool_names = {item.get("name") for item in tools.get("tools", [])}
        _require(REQUIRED_MCP_TOOLS.issubset(tool_names), "MCP tools/list is missing one of the published read-only capabilities.")
        _require(not tool_names.intersection({"stage_room_mockup", "add_to_proposal_or_cart", "confirm_artwork_hold"}), "MCP exposes a first-party write or irreversible action.")
        checks.append("PASS  modern MCP discovery advertises compatible protocol versions and only the intended read-only capabilities")

        guide = _post_mcp(http, base, 3, "tools/call", {
            "name": "get_art_collecting_guide", "arguments": {"topic": "canadian_art"}, "_meta": metadata,
        }, name="get_art_collecting_guide")
        assert_server_info(guide, "tools/call")
        structured = guide.get("structuredContent", {})
        guide_data = structured.get("guide", {}) if isinstance(structured, dict) else {}
        guide_sources = guide_data.get("sources", []) if isinstance(guide_data, dict) else []
        _require(guide_data.get("title") and guide_sources, "Public MCP guide call did not return source-linked Art 101 content.")
        checks.append("PASS  cross-origin MCP tool call returns the source-linked Canadian art guide")
        return checks
    finally:
        if owned_client:
            http.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="", help="Public HTTPS origin; defaults to ARTZY_PUBLIC_BASE_URL.")
    args = parser.parse_args()
    import os
    base_url = args.base_url.strip() or os.getenv("ARTZY_PUBLIC_BASE_URL", "").strip()
    if not base_url:
        parser.error("Set --base-url or ARTZY_PUBLIC_BASE_URL.")
    try:
        checks = verify_public_deployment(base_url)
    except (DeploymentCheckError, httpx.HTTPError) as exc:
        print(f"FAIL  {exc}", file=sys.stderr)
        return 1
    for check in checks:
        print(check)
    print(f"PASS  public deployment is ready for external Agentic Web callers: {base_url}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
