import json
import asyncio
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient

import agent_mcp
from main import app


ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"
PUBLIC = STATIC / "public"
client = TestClient(app)


def load_public(name):
    return json.loads((PUBLIC / name).read_text(encoding="utf-8"))


def test_root_renders_artwork_led_landing_page_and_primary_pages_have_direct_urls():
    root_response = client.get("/", follow_redirects=False)
    assert root_response.status_code == 200
    assert 'data-initial-view="landing"' in root_response.text
    assert 'id="landing-view"' in root_response.text
    assert 'id="landing-feature-image"' in root_response.text
    assert 'id="landing-art-grid"' in root_response.text
    assert 'href="/marketplace" data-view="discover"' in root_response.text
    assert 'href="/artists" data-view="artists"' in root_response.text
    assert 'href="/learn" data-view="learn"' in root_response.text

    for path, view_id, initial_view in (
        ("/marketplace", 'id="discover-view"', 'data-initial-view="discover"'),
        ("/artists", 'id="artists-view"', 'data-initial-view="artists"'),
        ("/learn", 'id="learn-view"', 'data-initial-view="learn"'),
        ("/collection", 'id="collection-view"', 'data-initial-view="collection"'),
        ("/artwork/saatchi-canadian-prairie", 'id="workspace-view"', 'data-initial-view="workspace"'),
    ):
        response = client.get(path)
        assert response.status_code == 200, path
        assert view_id in response.text
        assert initial_view in response.text
        assert 'data-view="home"' not in response.text

    marketplace_html = client.get("/marketplace").text
    assert 'href="/artists" data-view="artists"' in marketplace_html
    assert 'href="/learn" data-view="learn"' in marketplace_html
    assert 'href="/marketplace" data-view="discover"' in marketplace_html
    assert 'href="/collection" data-view="collection"' in marketplace_html
    assert 'id="art-grid"' in marketplace_html
    assert '20261230-artwork-images-v9' in marketplace_html
    main_source = (STATIC / "js" / "main.js").read_text(encoding="utf-8")
    assert "const VIEW_PATHS = {landing:'/',artists:'/artists',learn:'/learn',discover:'/marketplace',collection:'/collection'};" in main_source
    assert "window.addEventListener('popstate', restoreLocation)" in main_source
    assert "function routeFromLocation()" in main_source
    assert "setView('home')" not in main_source
    assert "manifest.actions?.module || '/site-actions.js'" in main_source
    assert "await import(actionModuleUrl.href)" in main_source
    assert "registeredActions:registeredSiteActions" in main_source
    runtime_source = (STATIC / "js" / "core" / "agent-runtime.js").read_text(encoding="utf-8")
    assert "credentials:'omit'" in runtime_source


def test_first_party_ui_bootstrap_is_independent_of_publication_fetches():
    source = (STATIC / "js" / "main.js").read_text(encoding="utf-8")
    assert "const actionManifestResponse = await fetch" not in source
    assert "const actionManifestPromise = (async () =>" in source
    assert "const actionRegistrationPromise = (async () =>" in source
    assert "for (const [name,definition] of Object.entries(ACTION_DEFINITIONS))" in source
    assert "Application controls remain available" in source
    # The local registry and event wiring are created synchronously; publication
    # fetch/import promises are intentionally not awaited at module top level.
    assert source.index("const registeredSiteActions = new Map()") < source.index("const actionRegistrationPromise")
    for marker in ("$$('.nav-link').forEach", "$('#search-form').addEventListener", "[data-theme]", "[data-scale]"):
        assert marker in source


def test_inter_is_the_single_application_typeface():
    response = client.get("/")
    assert response.status_code == 200
    assert "fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" in response.text
    styles = (STATIC / "styles.css").read_text(encoding="utf-8")
    assert "--app-font:Inter,ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif" in styles
    assert "*{box-sizing:border-box;font-family:var(--app-font)}" in styles
    assert "font:1rem/1.5 var(--app-font)" in styles
    assert "var(--serif)" not in styles
    assert "Georgia" not in styles
    assert "Times New Roman" not in styles
    assert "font-family:ui-monospace" not in styles
    assert "font:12pt/1.4 var(--app-font)" in styles


def test_navigation_uses_artists_learn_marketplace_and_collection_without_home_or_room_visualizer():
    response = client.get("/marketplace")
    assert response.status_code == 200
    html = response.text
    assert 'data-view="collection"' in html
    assert 'data-view="artists"' in html
    assert 'data-view="discover"' in html
    assert 'data-view="home"' not in html
    assert 'Home</a>' not in html and '>Home<' not in html
    assert 'id="artists-view"' in html
    assert 'id="artist-grid"' in html
    assert 'id="learn-view"' in html
    assert 'id="learn-search-form"' in html
    assert 'id="room-visualizer"' not in html
    assert 'room_stylist' not in (STATIC / "public" / "artzy.network.json").read_text(encoding="utf-8")
    assert 'stage_room_mockup' not in (STATIC / "public" / "artzy.network.json").read_text(encoding="utf-8")
    assert 'data-mode="collector"' not in html
    assert 'data-mode="designer"' not in html
    assert 'id="mode-switch"' not in html
    assert 'Client projects' not in html


def test_browser_script_has_no_missing_static_element_references():
    import re
    html = (ROOT / "templates" / "index.html").read_text(encoding="utf-8")
    script = (STATIC / "js" / "main.js").read_text(encoding="utf-8")
    html_ids = set(re.findall(r'\bid="([^"]+)"', html))
    literal_refs = set(re.findall(r"\$\(['\"]#([A-Za-z0-9_-]+)['\"]\)", script))
    assert literal_refs <= html_ids, f"Missing page elements: {sorted(literal_refs - html_ids)}"
    assert "$('#project-add')" not in script
    assert "$('#tearsheet-export')" not in script


def test_settings_exposes_backup_and_restore_with_credential_warning():
    response = client.get("/")
    assert response.status_code == 200
    assert 'id="data-export"' in response.text
    assert 'id="data-import"' in response.text
    assert 'id="data-import-file"' in response.text
    assert "Saved on this device in IndexedDB. Data does not sync across devices." in response.text
    backup_source = (STATIC / "js" / "core" / "backup.js").read_text(encoding="utf-8")
    assert "apiKey" not in backup_source[backup_source.index("export function createArtzyBackup"):backup_source.index("export function parseArtzyBackup")]
    assert "Gallery, artist and service connections" not in response.text
    assert "Artwork request API URL" not in response.text
    assert "Framing / logistics agent network URL" not in response.text
    assert "Delete saved provider credentials" not in response.text
    assert 'id="router-key"' in response.text and 'id="assistant-provider-settings"' in response.text
    assert "Save connection" in response.text



def test_customer_settings_only_exposes_optional_ai_and_backup_controls():
    response = client.get("/")
    assert response.status_code == 200
    settings = response.text.split('id="settings-dialog"', 1)[1].split('</dialog>', 1)[0]
    for unwanted in ("Gallery, artist and service connections", "Gallery API URL", "Artist API URL", "Artwork request API URL", "Framing / logistics agent network URL", "Delete saved provider credentials"):
        assert unwanted not in settings
    assert 'id="router-provider"' in response.text
    assert 'id="router-test"' in response.text
    assert 'id="data-export"' in settings and 'id="data-import"' in settings
    assert "Your key stays in this browser tab" in response.text

def test_browser_assets_are_served():
    assert client.get("/static/styles.css").status_code == 200
    # Publication sources are available only through canonical routes so no
    # unresolved build-time endpoint placeholders can leak through static files.
    assert client.get("/static/public/agent-manifest.json").status_code == 404
    assert client.get("/static/public/artzy.network.json").status_code == 404
    assert client.get("/static/js/main.js").status_code == 200
    assert client.get("/static/js/core/actions.js").status_code == 200
    assert client.get("/static/js/core/agent-runtime.js").status_code == 200
    assert client.get("/static/js/core/mcp-client.js").status_code == 200
    assert client.get("/static/js/core/origin-policy.js").status_code == 200
    assert client.get("/static/js/core/projects.js").status_code == 200
    assert client.get("/static/js/core/backup.js").status_code == 200
    assert client.get("/static/js/core/gallery-requests.js").status_code == 200
    assert client.get("/static/js/core/providers.js").status_code == 200
    assert client.get("/static/js/data/guides.js").status_code == 200
    assert client.get("/static/js/core/peer-network.js").status_code == 200



def test_project_keeps_a_single_application_tree_without_split_packages():
    assert (ROOT / "main.py").is_file()
    assert (ROOT / "templates" / "index.html").is_file()
    assert (STATIC / "styles.css").is_file()
    assert (STATIC / "js" / "main.js").is_file()
    assert not (STATIC / "src").exists()
    for removed_split in ("app", "backend", "frontend"):
        assert not (ROOT / removed_split).exists(), f"Unexpected split directory: {removed_split}"

def test_manifest_declares_network_router_policy_actions_and_runtime():
    response = client.get("/agent-manifest.json")
    assert response.status_code == 200
    manifest = response.json()
    network = next(item for item in manifest["networks"] if item["name"] == "artzy")
    assert network["front_man"] == "gallery_curator"
    assert network["hocon"] == "/artzy.network.json"
    assert manifest["llm_router"]["requires_visitor_key"] is True
    assert manifest["llm_router"]["publisher_funded"] is False
    assert manifest["llm_router"]["base_url"] == "https://api.otari.ai/api/v1"
    assert manifest["llm_router"]["model"] == "alibaba/qwen3.8-flash"
    assert manifest["peer_policy"]["mode"] == "open"
    assert manifest["actions"] == {"version": 1, "module": "/site-actions.js", "callerOrigins": []}
    assert manifest["runtime_module"] == "/runtime.js"
    assert manifest["mcp"]["servers"][0]["url"].endswith("/api/mcp")
    assert manifest["mcp"]["servers"][0]["transport"] == "streamable-http"
    assert manifest["mcp"]["servers"][0]["tools"] == ["search_local_artworks", "get_art_collecting_guide"]
    assert manifest["mcp"]["servers"][0]["protocol_version"] == "2026-07-28"
    assert "2025-11-25" in manifest["mcp"]["servers"][0]["supported_protocol_versions"]
    assert manifest["linking"]["protocol"] == "nsdeploy-link/v1"
    assert manifest["linking"]["imports"] == [{"network":"artzy","reference":"framing_logistics_network","callers":["gallery_curator"],"status":"pending"}]
    assert manifest["linking"]["exports"][0]["url"].endswith("/artzy")
    assert manifest["agentic_web_profile"] == "0.3"
    assert response.headers["access-control-allow-origin"] == "*"


def test_network_is_portable_and_does_not_encode_site_actions_as_agents():
    network = load_public("artzy.network.json")
    agents = {agent["name"]: agent for agent in network["tools"]}
    assert list(agents)[0] == "gallery_curator"
    assert set(agents) == {"gallery_curator", "art_historian_educator"}
    assert network["llm_config"]["model_name"] == "alibaba/qwen3.8-flash"
    curator_tools = agents["gallery_curator"]["tools"]
    assert {item for item in curator_tools if isinstance(item, str)} == {"art_historian_educator", "framing_logistics_network"}
    curator_mcp = next(item for item in curator_tools if isinstance(item, dict))
    assert curator_mcp["url"] == "https://artzy-agent-mcp.invalid/api/mcp"
    assert curator_mcp["tools"] == ["search_local_artworks"]
    educator_mcp = next(item for item in agents["art_historian_educator"]["tools"] if isinstance(item, dict))
    assert educator_mcp["tools"] == ["get_art_collecting_guide"]
    assert network["metadata"]["name"] == "artzy"
    assert network["metadata"]["front_man"] == "gallery_curator"
    assert "link_slots" not in network
    manifest = load_public("agent-manifest.json")
    assert any(item["reference"] == "framing_logistics_network" for item in manifest["linking"]["imports"])
    assert all(not str(ref).startswith("website_") for agent in agents.values() for ref in agent["tools"])
    assert network["max_execution_seconds"] == 90
    assert network["max_steps"] == 8
    for agent in agents.values():
        assert agent["function"]["description"]
        assert agent["function"]["parameters"]["type"] == "object"
        assert agent["instructions"]


def test_public_agent_files_are_served_with_cors():
    for path in ("/artzy.network.json", "/links.json"):
        response = client.get(path)
        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == "*"
        assert response.headers["content-type"].startswith("application/json")


def test_public_options_preflight():
    response = client.options(
        "/artzy.network.json",
        headers={"Origin": "https://peer.example", "Access-Control-Request-Method": "GET"},
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "*"


def test_canonical_public_manifest_resolves_network_and_mcp_urls(monkeypatch):
    monkeypatch.setenv("ARTZY_PUBLIC_BASE_URL", "https://artzy.example")
    response = client.get("/agent-manifest.json")
    assert response.status_code == 200
    manifest = response.json()
    exported = next(item for item in manifest["linking"]["exports"] if item["network"] == "artzy")
    assert exported["url"] == "https://artzy.example/artzy"
    server = manifest["mcp"]["servers"][0]
    assert server["url"] == "https://artzy.example/api/mcp"
    assert server["supported_protocol_versions"] == ["2026-07-28", "2025-11-25", "2025-06-18"]
    assert server["legacy_protocol_versions"] == ["2025-11-25", "2025-06-18"]
    assert ".invalid" not in response.text

    network = client.get("/artzy.network.json")
    assert network.status_code == 200
    assert network.headers["access-control-allow-origin"] == "*"
    assert network.headers["cache-control"].startswith("public, max-age=")
    assert ".invalid" not in network.text
    for agent in network.json()["tools"]:
        for reference in agent.get("tools", []):
            if isinstance(reference, dict):
                assert reference["url"] == "https://artzy.example/api/mcp"


def test_mcp_origin_validation_covers_preflight_and_post():
    allowed = client.options("/api/mcp", headers={
        "Origin": "https://external-agent.example",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,mcp-protocol-version,mcp-method,mcp-name",
    })
    assert allowed.status_code == 200
    assert allowed.headers["access-control-allow-origin"] == "*"

    denied = client.options("/api/mcp", headers={
        "Origin": "http://untrusted.example",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,mcp-protocol-version,mcp-method",
    })
    assert denied.status_code == 403


def test_standard_site_action_module_is_served_and_registers_local_only_actions():
    response = client.get("/site-actions.js")
    assert response.status_code == 200
    assert "export function registerActions(actions)" in response.text
    assert "availability:'local-only'" in response.text
    assert "actions.register({" in response.text
    assert "timeoutMs:context.timeoutMs" in response.text
    for action in (
        "search_local_artworks", "get_art_collecting_guide",
        "add_to_proposal_or_cart", "confirm_artwork_hold"
    ):
        assert action in (STATIC / "js" / "core" / "actions.js").read_text(encoding="utf-8")


def test_runtime_entry_is_served_and_uses_static_module_paths():
    response = client.get("/runtime.js")
    assert response.status_code == 200
    assert "ArtzyAgentRuntime" in response.text
    assert "./static/js/core/agent-runtime.js" in response.text
    assert client.get("/static/js/core/mcp-client.js").status_code == 200
    assert client.get("/static/js/core/origin-policy.js").status_code == 200


def test_peer_link_map_is_valid_and_does_not_invent_a_partner_url():
    links = load_public("links.json")
    assert links["version"] == 1
    assert links["networks"]["artzy"] == {}


def test_static_sitecheck_passes():
    result = subprocess.run(
        [sys.executable, "-m", "tools.artzy_sitecheck"],
        cwd=ROOT,
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "PASS  agent graph uses the supported Neuro SAN data-only subset" in result.stdout


def test_https_deployment_response_adds_hsts():
    response = client.get("/health", headers={"x-forwarded-proto": "https"})
    assert response.status_code == 200
    assert response.headers["strict-transport-security"].startswith("max-age=31536000")


def test_health_endpoint():
    assert client.get("/health").json() == {"status": "ok", "application": "artzy"}


def test_downloadable_tear_sheet_pdf_is_generated_without_persisting_request_data():
    payload = {
        "project_name": "North York Living Room",
        "client_name": "Client A",
        "items": [{
            "title": "Harbour Study", "artist": "Artist supplied by gallery",
            "medium": "Oil on linen", "dimensions": "36 × 48 in",
            "acquisition": "purchase", "purchase_price_cad": 2200,
            "trade_price_cad": 1900, "availability": "Available per connected catalogue",
            "framing_quote": {
                "peer": "Framing Partner", "origin": "https://framer.example",
                "line_items": [{"description": "Oak frame", "amount": 200}],
                "subtotal": 200, "delivery": 30, "taxes": 29.9, "total": 259.9
            }
        }]
    }
    response = client.post("/api/tear-sheets/pdf", json=payload)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/pdf"
    assert "attachment; filename=" in response.headers["content-disposition"]
    assert response.content.startswith(b"%PDF-")
    assert len(response.content) > 500
    assert response.headers["cache-control"] == "no-store"
    from pypdf import PdfReader
    from io import BytesIO
    page = PdfReader(BytesIO(response.content)).pages[0]
    assert float(page.mediabox.width) > float(page.mediabox.height)
    extracted = page.extract_text()
    assert "Trade" not in extracted
    assert "Trade total" not in extracted
    assert "north-york-living-room-tear-sheet.pdf" in response.headers["content-disposition"]



def test_sample_artwork_is_marked_illustrative_and_commercial_values_are_removed_from_pdf():
    from io import BytesIO
    from pypdf import PdfReader

    response = client.post("/api/tear-sheets/pdf", json={
        "project_name": "Sample Preview",
        "include_trade_pricing": True,
        "items": [{
            "title": "Demonstration Artwork", "sample": True,
            "acquisition": "purchase", "purchase_price_cad": 2500,
            "trade_price_cad": 1900, "monthly_rental_cad": 100,
            "purchase_credit_cad": 300, "rent_eligible": True
        }]
    })
    assert response.status_code == 200
    text = PdfReader(BytesIO(response.content)).pages[0].extract_text()
    assert "SAMPLE LISTING" in text
    assert "ILLUSTRATIVE" in text
    assert "ONLY" in text
    assert "CA$2,500.00" not in text
    assert "CA$1,900.00" not in text


def test_sample_artwork_cannot_be_exported_as_rental_or_with_provider_quote():
    base = {
        "project_name": "Sample Preview",
        "items": [{"title": "Demonstration Artwork", "sample": True, "acquisition": "rent_3mo", "rent_eligible": True, "monthly_rental_cad": 100}]
    }
    assert client.post("/api/tear-sheets/pdf", json=base).status_code == 422
    base["items"][0].update({"acquisition": "purchase", "framing_quote": {
        "peer": "Provider", "origin": "https://provider.example",
        "line_items": [{"description": "Frame", "amount": 100}],
        "subtotal": 100, "delivery": 0, "taxes": 0, "total": 100
    }})
    assert client.post("/api/tear-sheets/pdf", json=base).status_code == 422


def test_designer_pdf_includes_gallery_supplied_trade_prices_only_when_requested():
    from io import BytesIO
    from pypdf import PdfReader

    payload = {
        "project_name": "Designer Pricing",
        "include_trade_pricing": True,
        "items": [{"title": "Gallery-listed Artwork", "acquisition": "purchase", "purchase_price_cad": 1500, "trade_price_cad": 1200}]
    }
    response = client.post("/api/tear-sheets/pdf", json=payload)
    assert response.status_code == 200
    extracted = PdfReader(BytesIO(response.content)).pages[0].extract_text()
    assert "Trade" in extracted
    assert "CA$1,200.00" in extracted
    assert "Trade total (purchase items)" in extracted



def test_downloadable_tear_sheet_embeds_valid_artwork_image_data():
    import base64
    import struct
    import zlib
    from io import BytesIO
    from pypdf import PdfReader

    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00"))
        + chunk(b"IEND", b"")
    )
    payload = {
        "project_name": "Image Tear Sheet",
        "items": [{"title": "Harbour", "image_data": "data:image/png;base64," + base64.b64encode(png).decode("ascii")}],
    }
    response = client.post("/api/tear-sheets/pdf", json=payload)
    assert response.status_code == 200
    page = PdfReader(BytesIO(response.content)).pages[0]
    xobjects = page.get("/Resources").get("/XObject")
    assert xobjects is not None and len(xobjects) >= 1


def test_tear_sheet_rejects_unsafe_or_malformed_embedded_image_data():
    payload = {"project_name": "Unsafe Image", "items": [{"title": "Harbour", "image_data": "data:image/svg+xml;base64,PHN2Zy8+"}]}
    assert client.post("/api/tear-sheets/pdf", json=payload).status_code == 422
    oversized = {"project_name": "Oversized Image", "items": [{"title": "Harbour", "image_data": "data:image/png;base64," + "A" * 700_001}]}
    assert client.post("/api/tear-sheets/pdf", json=oversized).status_code == 422


def test_tear_sheet_rejects_rental_without_gallery_confirmed_eligibility_and_monthly_price():
    payload = {
        "project_name": "Unconfirmed rental",
        "items": [{"title": "Artwork", "acquisition": "rent_3mo", "monthly_rental_cad": 100}],
    }
    assert client.post("/api/tear-sheets/pdf", json=payload).status_code == 422

def test_tear_sheet_pdf_rejects_invalid_or_unbounded_project_payloads():
    assert client.post("/api/tear-sheets/pdf", json={"project_name": "Empty", "items": []}).status_code == 422
    overlong = {"project_name": "x" * 121, "items": [{"title": "Artwork"}]}
    assert client.post("/api/tear-sheets/pdf", json=overlong).status_code == 422
    invalid_quote = {
        "project_name": "Invalid Quote",
        "items": [{"title": "Artwork", "framing_quote": {
            "peer": "Partner", "origin": "https://framer.example",
            "line_items": [{"description": "Frame", "amount": 100}],
            "subtotal": 100, "delivery": 0, "taxes": 0, "total": 110
        }}]
    }
    assert client.post("/api/tear-sheets/pdf", json=invalid_quote).status_code == 422


def test_downloadable_tear_sheet_uses_selected_mixed_acquisition_modes():
    from io import BytesIO
    from pypdf import PdfReader

    payload = {
        "project_name": "Mixed Acquisition Plan",
        "include_trade_pricing": True,
        "items": [
            {"title": "Purchase work", "acquisition": "purchase", "purchase_price_cad": 1200, "trade_price_cad": 1000},
            {"title": "Rental work", "acquisition": "rent_3mo", "purchase_price_cad": 800, "monthly_rental_cad": 100, "purchase_credit_cad": 300, "rent_eligible": True},
        ],
    }
    response = client.post("/api/tear-sheets/pdf", json=payload)
    assert response.status_code == 200
    text = "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(response.content)).pages)
    assert "Selected project totals" in text
    assert "Purchase total (purchase items)" in text
    assert "Trade total (purchase items)" in text
    assert "Three-month rental total" in text
    assert "rental\nitems" in text or "rental items" in text
    assert "Rental purchase credit" in text
    assert "CA$1,200.00" in text
    assert "CA$1,000.00" in text
    assert "CA$300.00" in text
    assert "Optional rent-to-own projection" in text
    assert "CA$800.00" in text
    assert "purchase credit once after three months of rental" in " ".join(text.split())


def test_pdf_rent_to_own_projection_caps_credit_at_purchase_price():
    from io import BytesIO
    from pypdf import PdfReader

    payload = {
        "project_name": "Capped Rent to Own",
        "items": [{
            "title": "Rental work", "acquisition": "rent_3mo", "rent_eligible": True,
            "purchase_price_cad": 500, "monthly_rental_cad": 50, "purchase_credit_cad": 800,
        }],
    }
    response = client.post("/api/tear-sheets/pdf", json=payload)
    assert response.status_code == 200
    text = "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(response.content)).pages)
    assert "Optional rent-to-own projection" in text
    assert "CA$150.00" in text


def test_pdf_rent_to_own_projection_is_not_fabricated_when_credit_is_missing():
    from io import BytesIO
    from pypdf import PdfReader

    payload = {
        "project_name": "Incomplete Rent to Own",
        "items": [{
            "title": "Rental work", "acquisition": "rent_3mo", "rent_eligible": True,
            "purchase_price_cad": 800, "monthly_rental_cad": 100,
        }],
    }
    response = client.post("/api/tear-sheets/pdf", json=payload)
    assert response.status_code == 200
    text = "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(response.content)).pages)
    assert "Optional rent-to-own projection" in text
    assert "Not supplied" in text


def test_pdf_includes_confirmed_framing_in_complete_project_estimate_and_budget_position():
    from io import BytesIO
    from pypdf import PdfReader

    payload = {
        "project_name": "Complete Quote",
        "budget_cad": 2000,
        "items": [{
            "title": "Harbour",
            "acquisition": "purchase",
            "purchase_price_cad": 1800,
            "framing_quote": {
                "peer": "Partner", "origin": "https://framer.example",
                "line_items": [{"description": "Frame", "amount": 180}],
                "subtotal": 180, "delivery": 20, "taxes": 20, "total": 220,
            },
        }],
    }
    response = client.post("/api/tear-sheets/pdf", json=payload)
    assert response.status_code == 200
    text = "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(response.content)).pages)
    assert "Complete quoted project estimate" in text
    assert "CA$2,020.00" in text
    assert "Over full budget by CA$20.00" in text


def test_tear_sheet_excludes_expired_framing_quotes_from_current_project_total():
    from datetime import date, timedelta
    from io import BytesIO
    from pypdf import PdfReader

    expired = (date.today() - timedelta(days=1)).isoformat()
    payload = {
        "project_name": "Expired Quote",
        "items": [{
            "title": "Harbour", "acquisition": "purchase", "purchase_price_cad": 1500,
            "framing_quote": {
                "peer": "Partner", "origin": "https://framer.example",
                "line_items": [{"description": "Frame", "amount": 100}],
                "subtotal": 100, "delivery": 0, "taxes": 0, "total": 100,
                "valid_until": expired,
            },
        }],
    }
    response = client.post("/api/tear-sheets/pdf", json=payload)
    assert response.status_code == 200
    text = "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(response.content)).pages)
    assert "Expired partner quotes excluded from current" in text
    assert "EXPIRED" in text
    assert "Complete quoted project estimate" not in text
    assert "Current partner framing" not in text


def test_tear_sheet_rejects_invalid_partner_quote_validity_date():
    payload = {"project_name": "Invalid Quote Date", "items": [{
        "title": "Harbour", "framing_quote": {
            "peer": "Partner", "origin": "https://framer.example",
            "line_items": [{"description": "Frame", "amount": 100}],
            "subtotal": 100, "delivery": 0, "taxes": 0, "total": 100,
            "valid_until": "next Tuesday",
        }
    }]}
    assert client.post("/api/tear-sheets/pdf", json=payload).status_code == 422


def test_designer_pdf_includes_project_brief_selected_alternative_and_budget_position():
    from io import BytesIO
    from pypdf import PdfReader

    payload = {
        "project_name": "Yorkville Condo",
        "client_name": "Client B",
        "proposal_name": "Warm neutral selection",
        "project_brief": "Warm neutrals, one large work above the sofa.",
        "budget_cad": 2500,
        "include_trade_pricing": True,
        "items": [{
            "title": "Coastline", "acquisition": "purchase",
            "purchase_price_cad": 1800, "trade_price_cad": 1500,
        }],
    }
    response = client.post("/api/tear-sheets/pdf", json=payload)
    assert response.status_code == 200
    text = "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(response.content)).pages)
    assert "Warm neutral selection" in text
    assert "Warm neutrals" in text
    assert "Client budget" in text
    assert "CA$2,500.00" in text
    assert "Within acquisition budget by CA$700.00" in text
    assert "CA$1,500.00" in text


def test_collector_pdf_does_not_render_trade_price_even_when_payload_contains_it():
    from io import BytesIO
    from pypdf import PdfReader

    response = client.post("/api/tear-sheets/pdf", json={
        "project_name": "Collector selection",
        "include_trade_pricing": False,
        "items": [{"title": "Coastline", "purchase_price_cad": 1800, "trade_price_cad": 1500}],
    })
    assert response.status_code == 200
    text = "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(response.content)).pages)
    assert "Trade" not in text
    assert "CA$1,500.00" not in text


def test_gallery_request_register_and_documented_provider_contract_are_present():
    response = client.get("/")
    assert 'id="provider-requests-list"' in response.text
    assert 'id="proposal-view"' not in response.text
    assert 'id="collection-view"' in response.text
    assert 'Artwork requests' not in response.text
    assert 'id="learn-topic-groups"' in response.text
    learn_source = (STATIC / "js" / "data" / "guides.js").read_text(encoding="utf-8")
    assert "group_seven" in learn_source
    assert "provenance" in learn_source
    assert "data-learn-guide" in (STATIC / "js" / "main.js").read_text(encoding="utf-8")
    contract = (ROOT / "docs" / "gallery-request-api.md").read_text(encoding="utf-8")
    assert "Idempotency-Key" in contract
    assert "status_url" in contract
    assert "cancel_url" in contract
    assert "same origin" in contract


def _mcp_request(method, params=None, request_id=1):
    payload = {"jsonrpc": "2.0", "method": method}
    if request_id is not None:
        payload["id"] = request_id
    if params is not None:
        payload["params"] = params
    return client.post(
        "/api/mcp",
        headers={
            "Origin": "https://peer.example",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": "2025-06-18",
        },
        json=payload,
    )


def test_mcp_endpoint_supports_initialize_tools_list_and_initialization_notification():
    initialized = _mcp_request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test-caller", "version": "1"}})
    assert initialized.status_code == 200
    assert initialized.json()["result"]["protocolVersion"] == "2025-06-18"
    assert initialized.headers["access-control-allow-origin"] == "*"

    notification = _mcp_request("notifications/initialized", {}, request_id=None)
    assert notification.status_code == 202

    tools = _mcp_request("tools/list")
    published = {tool["name"]: tool for tool in tools.json()["result"]["tools"]}
    assert set(published) == {"search_local_artworks", "get_art_collecting_guide"}
    assert published["search_local_artworks"]["inputSchema"]["additionalProperties"] is False
    assert published["get_art_collecting_guide"]["inputSchema"]["properties"]["topic"]["enum"]


def test_mcp_guide_tool_returns_grounded_public_art_collecting_content():
    response = _mcp_request("tools/call", {"name": "get_art_collecting_guide", "arguments": {"topic": "canadian_art"}})
    assert response.status_code == 200
    result = response.json()["result"]
    assert result["structuredContent"]["status"] == "succeeded"
    guide = result["structuredContent"]["guide"]
    assert guide["title"]
    assert guide["sections"]
    assert guide["sources"]
    assert result["isError"] is False


def test_mcp_catalogue_tool_does_not_misrepresent_fixtures_as_live_inventory(monkeypatch):
    monkeypatch.delenv("ARTZY_CATALOGUE_API_URL", raising=False)
    monkeypatch.delenv("ARTZY_CATALOGUE_SOURCES_JSON", raising=False)
    response = _mcp_request("tools/call", {"name": "search_local_artworks", "arguments": {"q": "landscape"}})
    result = response.json()["result"]["structuredContent"]
    assert result["status"] == "unavailable"
    assert result["artworks"] == []
    assert "No sample artworks are presented as live inventory" in result["message"]


def test_mcp_rejects_unknown_tools_invalid_arguments_and_unsupported_methods():
    unknown = _mcp_request("tools/call", {"name": "confirm_artwork_hold", "arguments": {}})
    assert unknown.json()["error"]["code"] == -32602
    invalid = _mcp_request("tools/call", {"name": "get_art_collecting_guide", "arguments": {"topic": "made_up", "extra": True}})
    assert invalid.json()["error"]["code"] == -32602
    method = _mcp_request("admin/delete", {})
    assert method.json()["error"]["code"] == -32601


def test_mcp_preflight_allows_cross_origin_streamable_http_headers():
    response = client.options(
        "/api/mcp",
        headers={
            "Origin": "https://peer.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,mcp-protocol-version,mcp-method,mcp-name",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "*"
    assert "POST" in response.headers["access-control-allow-methods"]
    allowed = response.headers["access-control-allow-headers"].lower()
    assert "mcp-protocol-version" in allowed
    assert "mcp-method" in allowed
    assert "mcp-name" in allowed


def test_network_publication_resolves_absolute_mcp_url_to_public_origin():
    manifest = client.get("/agent-manifest.json").json()
    network = client.get("/artzy.network.json").json()
    assert manifest["mcp"]["servers"][0]["url"] == "http://localhost/api/mcp"
    curator_mcp = next(item for item in network["tools"][0]["tools"] if isinstance(item, dict))
    assert curator_mcp["url"] == "http://localhost/api/mcp"


def test_publication_uses_forwarded_https_host_without_optional_base_url(monkeypatch):
    monkeypatch.delenv("ARTZY_PUBLIC_BASE_URL", raising=False)
    headers = {
        "host": "artzy.vercel.app",
        "x-forwarded-host": "artzy.vercel.app",
        "x-forwarded-proto": "https",
    }
    manifest = client.get("/agent-manifest.json", headers=headers)
    assert manifest.status_code == 200
    assert manifest.json()["mcp"]["servers"][0]["url"] == "https://artzy.vercel.app/api/mcp"

    network = client.get("/artzy.network.json", headers=headers)
    assert network.status_code == 200
    assert "https://artzy.vercel.app/api/mcp" in network.text

    links = client.get("/links.json", headers=headers)
    assert links.status_code == 200


def test_publication_does_not_publish_insecure_non_loopback_request_origins(monkeypatch):
    monkeypatch.delenv("ARTZY_PUBLIC_BASE_URL", raising=False)
    response = client.get("/agent-manifest.json", headers={
        "host": "artzy.vercel.app", "x-forwarded-host": "artzy.vercel.app", "x-forwarded-proto": "http"
    })
    assert response.status_code == 503


def test_publication_requires_https_base_url_for_non_loopback_origin(monkeypatch):
    monkeypatch.setenv("ARTZY_PUBLIC_BASE_URL", "http://artzy.example")
    response = client.get("/agent-manifest.json")
    assert response.status_code == 500
    monkeypatch.setenv("ARTZY_PUBLIC_BASE_URL", "https://artzy.example")
    response = client.get("/agent-manifest.json")
    assert response.status_code == 200
    assert response.json()["mcp"]["servers"][0]["url"] == "https://artzy.example/api/mcp"


LATEST_MCP_PROTOCOL = "2026-07-28"


def _modern_mcp_request(method, params=None, request_id=1, *, origin="https://peer.example", header_method=None, header_name=None, version=LATEST_MCP_PROTOCOL, meta_version=None, client_info=True):
    params = dict(params or {})
    params["_meta"] = {
        "io.modelcontextprotocol/protocolVersion": meta_version or version,
        "io.modelcontextprotocol/clientCapabilities": {},
    }
    if client_info:
        params["_meta"]["io.modelcontextprotocol/clientInfo"] = {"name": "external-agent-test", "version": "1.0.0"}
    payload = {"jsonrpc": "2.0", "method": method, "params": params}
    if request_id is not None:
        payload["id"] = request_id
    headers = {
        "Origin": origin,
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "MCP-Protocol-Version": version,
        "Mcp-Method": method if header_method is None else header_method,
    }
    if method == "tools/call":
        headers["Mcp-Name"] = params.get("name", "") if header_name is None else header_name
    return client.post("/api/mcp", headers=headers, json=payload)


def test_latest_mcp_protocol_discovery_and_external_tool_calls():
    discovery = _modern_mcp_request("server/discover", {})
    assert discovery.status_code == 200
    discovered = discovery.json()["result"]
    assert discovered["resultType"] == "complete"
    assert discovered["supportedVersions"] == [LATEST_MCP_PROTOCOL, "2025-11-25", "2025-06-18"]
    assert discovered["capabilities"]["tools"] == {}
    assert discovered["_meta"]["io.modelcontextprotocol/serverInfo"]["name"] == "artzy-public-capabilities"

    listed = _modern_mcp_request("tools/list", {})
    result = listed.json()["result"]
    assert result["resultType"] == "complete"
    assert {tool["name"] for tool in result["tools"]} == {"search_local_artworks", "get_art_collecting_guide"}
    assert result["_meta"]["io.modelcontextprotocol/serverInfo"]["name"] == "artzy-public-capabilities"

    called = _modern_mcp_request("tools/call", {"name": "get_art_collecting_guide", "arguments": {"topic": "canadian_art"}})
    tool_result = called.json()["result"]
    assert tool_result["resultType"] == "complete"
    assert tool_result["structuredContent"]["status"] == "succeeded"
    assert tool_result["structuredContent"]["guide"]["sources"]
    assert tool_result["_meta"]["io.modelcontextprotocol/serverInfo"]["version"] == "1.2.0"


def test_modern_mcp_requires_matching_metadata_and_routing_headers():
    wrong_method = _modern_mcp_request("tools/list", {}, header_method="tools/call")
    assert wrong_method.status_code == 400
    assert wrong_method.json()["error"]["code"] == -32020

    wrong_name = _modern_mcp_request("tools/call", {"name": "get_art_collecting_guide", "arguments": {"topic": "care"}}, header_name="search_local_artworks")
    assert wrong_name.status_code == 400
    assert wrong_name.json()["error"]["code"] == -32020

    wrong_version = _modern_mcp_request("tools/list", {}, version=LATEST_MCP_PROTOCOL, meta_version="2025-11-25")
    assert wrong_version.status_code == 400
    assert wrong_version.json()["error"]["code"] == -32020

    # clientInfo is recommended metadata, not a required field in this protocol era.
    without_client_info = _modern_mcp_request("tools/list", {}, client_info=False)
    assert without_client_info.status_code == 200
    assert "tools" in without_client_info.json()["result"]


def test_modern_mcp_rejects_invalid_or_insecure_origin_headers():
    insecure = _modern_mcp_request("server/discover", {}, origin="http://untrusted.example")
    assert insecure.status_code == 403
    opaque = _modern_mcp_request("server/discover", {}, origin="null")
    assert opaque.status_code == 403
    malformed = _modern_mcp_request("server/discover", {}, origin="https://peer.example/path")
    assert malformed.status_code == 403


def test_modern_mcp_requires_both_supported_response_media_types():
    request = _modern_mcp_request("server/discover", {})
    request = client.post("/api/mcp", headers={
        "Origin": "https://peer.example", "Content-Type": "application/json",
        "Accept": "application/json", "MCP-Protocol-Version": LATEST_MCP_PROTOCOL,
        "Mcp-Method": "server/discover",
    }, json={"jsonrpc": "2.0", "id": 1, "method": "server/discover", "params": {
        "_meta": {
            "io.modelcontextprotocol/protocolVersion": LATEST_MCP_PROTOCOL,
            "io.modelcontextprotocol/clientInfo": {"name": "test", "version": "1"},
            "io.modelcontextprotocol/clientCapabilities": {},
        }
    }})
    assert request.status_code == 406


def test_public_deployment_preflight_checks_manifest_runtime_cors_and_mcp(monkeypatch):
    from tools.verify_public_deployment import verify_public_deployment

    monkeypatch.setenv("ARTZY_PUBLIC_BASE_URL", "https://artzy.example")
    checks = verify_public_deployment("https://artzy.example", client=client)
    assert len(checks) == 6
    assert any("MCP Streamable HTTP CORS preflight" in item for item in checks)
    assert any("source-linked Canadian art guide" in item for item in checks)


def test_catalogue_source_registry_accepts_multiple_providers_and_rejects_ambiguous_ids(monkeypatch):
    monkeypatch.setenv("ARTZY_CATALOGUE_SOURCES_JSON", json.dumps([
        {"id": "gallery-a", "name": "Gallery A", "url": "https://gallery-a.example/api/artworks", "token_env": "GALLERY_A_TOKEN"},
        {"id": "artist-b", "name": "Artist B", "url": "https://artist-b.example/api/artworks", "token_env": "ARTIST_B_TOKEN"},
    ]))
    sources = agent_mcp._catalogue_sources()
    assert [source["id"] for source in sources] == ["gallery-a", "artist-b"]
    assert sources[0]["token_env"] == "GALLERY_A_TOKEN"
    monkeypatch.setenv("ARTZY_CATALOGUE_SOURCES_JSON", json.dumps([
        {"id": "same", "name": "A", "url": "https://a.example/api"},
        {"id": "same", "name": "B", "url": "https://b.example/api"},
    ]))
    try:
        agent_mcp._catalogue_sources()
    except ValueError as exc:
        assert "duplicate id" in str(exc)
    else:
        raise AssertionError("Duplicate provider IDs must be rejected.")
    monkeypatch.setenv("ARTZY_CATALOGUE_SOURCES_JSON", json.dumps([
        {"id": "unsafe", "name": "Unsafe", "url": "https://gallery.example/api?token=secret"},
    ]))
    try:
        agent_mcp._catalogue_sources()
    except ValueError as exc:
        assert "query strings" in str(exc)
    else:
        raise AssertionError("Provider catalogue URLs must not contain query-string credentials.")


def test_external_mcp_catalogue_rejects_unverifiable_artwork_records():
    assert agent_mcp._public_artwork({"id": "1", "title": "Untitled", "artist": "Artist", "medium": "Oil"}) is None
    assert agent_mcp._public_artwork({"id": "2", "title": "Untitled", "artist": "Artist", "medium": "Oil", "imageUrl": "https://images.example/work.jpg"}) is None
    assert agent_mcp._public_artwork({"id": "3", "title": "Untitled", "artist": "Artist", "medium": "Oil", "imageUrl": "https://images.example/work.jpg", "sourceUrl": "http://gallery.example/work"}) is None
    accepted = agent_mcp._public_artwork({"id": "4", "title": "Original", "artist": "Artist", "medium": "Oil", "imageUrl": "https://images.example/work.jpg", "sourceUrl": "https://gallery.example/work"})
    assert accepted is not None
    assert accepted["sourceUrl"] == "https://gallery.example/work"


def test_external_mcp_catalogue_merges_multiple_sources_and_keeps_origin_ids(monkeypatch):
    monkeypatch.setenv("ARTZY_CATALOGUE_SOURCES_JSON", json.dumps([
        {"id": "gallery-a", "name": "Gallery A", "url": "https://gallery-a.example/api/artworks", "token_env": "GALLERY_A_TOKEN"},
        {"id": "artist-b", "name": "Artist B", "url": "https://artist-b.example/api/artworks", "token_env": "ARTIST_B_TOKEN"},
    ]))
    monkeypatch.setenv("GALLERY_A_TOKEN", "secret-a")
    monkeypatch.setenv("ARTIST_B_TOKEN", "secret-b")
    calls = []

    class FakeResponse:
        status_code = 200
        content = b'{"artworks":[]}'
        def __init__(self, name): self.name = name
        def raise_for_status(self): return None
        def json(self): return {"artworks": [{"id": "shared", "title": self.name, "artist": "Named artist", "medium": "Oil on canvas", "imageUrl": "https://images.example/work.jpg", "sourceUrl": "https://gallery.example/art/shared", "dimensions": {"width": 24, "height": 36, "unit": "in"}, "priceCAD": 1000}]}

    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *args): return False
        async def get(self, url, *, params, headers):
            calls.append((url, dict(headers)))
            return FakeResponse("Gallery artwork" if "gallery-a" in url else "Artist artwork")

    monkeypatch.setattr(agent_mcp.httpx, "AsyncClient", lambda **kwargs: FakeClient())
    result = asyncio.run(agent_mcp._search_catalogue({}))
    assert result["status"] == "live"
    assert result["count"] == 2
    assert {item["id"] for item in result["artworks"]} == {"gallery-a::shared", "artist-b::shared"}
    assert {item["providerArtworkId"] for item in result["artworks"]} == {"shared"}
    assert result["sourcesQueried"] == 2
    assert {headers["Authorization"] for _, headers in calls} == {"Bearer secret-a", "Bearer secret-b"}
    assert "tradePriceCAD" not in result["artworks"][0]


def test_external_mcp_catalogue_reports_partial_source_errors_without_discarding_live_records(monkeypatch):
    monkeypatch.setenv("ARTZY_CATALOGUE_SOURCES_JSON", json.dumps([
        {"id": "good", "name": "Good Gallery", "url": "https://good.example/api/artworks"},
        {"id": "bad", "name": "Offline Gallery", "url": "https://bad.example/api/artworks"},
    ]))

    class FakeResponse:
        status_code = 200
        content = b'{"artworks":[]}'
        def raise_for_status(self): return None
        def json(self): return {"artworks": [{"id": "work-1", "title": "Available work", "artist": "Named artist", "medium": "Oil on canvas", "imageUrl": "https://images.example/work.jpg", "sourceUrl": "https://good.example/art/work-1"}]}

    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *args): return False
        async def get(self, url, *, params, headers):
            if "bad.example" in url:
                raise agent_mcp.httpx.ConnectError("offline")
            return FakeResponse()

    monkeypatch.setattr(agent_mcp.httpx, "AsyncClient", lambda **kwargs: FakeClient())
    result = asyncio.run(agent_mcp._search_catalogue({}))
    assert result["status"] == "live"
    assert result["count"] == 1
    assert result["artworks"][0]["providerId"] == "good"
    assert result["sourceErrors"][0]["providerId"] == "bad"


def test_source_linked_artists_marketplace_learn_and_art_studio_scope():
    template = (ROOT / "templates" / "index.html").read_text(encoding="utf-8")
    catalogue = (STATIC / "js" / "data" / "catalogue.js").read_text(encoding="utf-8")
    main_source = (STATIC / "js" / "main.js").read_text(encoding="utf-8")
    network = load_public("artzy.network.json")

    assert "Saatchi Art Canada" in catalogue
    assert catalogue.count("https://www.saatchiart.com/en-ca/art/") >= 8
    assert "sample:false" in catalogue
    assert "externalReference:true" in catalogue
    assert 'href="/artists" data-view="artists"' in template
    assert 'href="/learn" data-view="learn"' in template
    assert 'href="/marketplace" data-view="discover"' in template
    assert 'href="/collection" data-view="collection"' in template
    assert 'data-view="home"' not in template
    assert 'id="workspace-heading"' in template
    assert 'id="workspace-source-link"' in template
    assert 'id="global-conversation"' in template
    assert 'id="learn-search-form"' in template
    assert 'id="learn-topic-groups"' in template
    assert 'id="assistant-provider-settings"' in template
    assert 'id="room-visualizer"' not in template
    assert 'room_stylist' not in json.dumps(network)
    assert 'stage_room_mockup' not in json.dumps(network)
    assert 'data-mode="designer"' not in template
    assert 'Client projects' not in template
    assert 'What to notice' not in main_source
    assert "setView(\'home\')" not in main_source
    assert 'function routeFromLocation()' in main_source
    assert 'function setViewFromControl(event)' in main_source
    assert "window.addEventListener(\'popstate\', restoreLocation)" in main_source
    assert 'href="/artwork/${encodeURIComponent(artwork.id)}"' in main_source
    assert 'artist-image-label' in main_source
    assert 'data-view="projects"' not in template


def test_browser_persistence_uses_origin_scoped_indexeddb_not_a_server_database():
    storage = (STATIC / "js" / "core" / "storage.js").read_text(encoding="utf-8")
    main_script = (STATIC / "js" / "main.js").read_text(encoding="utf-8")
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert "indexedDB.open(DB_NAME, DB_VERSION)" in storage
    assert "const DB_NAME = 'artzy-browser-data'" in storage
    assert "createObjectStore(STORE_NAME, {keyPath:'key'})" in storage
    assert "const initialStorageStatus = await initializeStorage()" in main_script
    assert "await flushStorageWrites()" in main_script
    assert "origin-scoped IndexedDB" in readme
    assert "Supabase" in readme and "does not use React, Node/npm or Supabase" in readme
    # localStorage is referenced only for a one-time migration from the previous build.
    assert "readLegacyRecords" in storage
    assert "localStorage" not in main_script


def test_application_does_not_include_supabase_runtime_or_configuration():
    runtime_files = [
        ROOT / "main.py",
        ROOT / "agent_mcp.py",
        ROOT / "tear_sheets.py",
        ROOT / "requirements.txt",
        *list((ROOT / "static" / "js").rglob("*.js")),
    ]
    matches = [str(path.relative_to(ROOT)) for path in runtime_files if "supabase" in path.read_text(encoding="utf-8", errors="ignore").lower()]
    assert not matches, f"Unexpected Supabase runtime references: {matches}"


def test_landing_and_artwork_cards_retain_real_artwork_image_urls():
    response = client.get("/")
    assert response.status_code == 200
    # Featured artwork is present in the initial HTML before JavaScript executes.
    assert 'src="https://images.saatchiart.com/saatchi/809133/art/3204914/2274801-BRAUXYLC-7.jpg"' in response.text
    assert 'data-fallback-src="https://alexandraromanoart.com/cdn/shop/files/Rapids_by_Alexandra_Romano_Unique_Abstracts_for_Sale.jpg' in response.text
    # Do not suppress the referrer on Saatchi's image CDN; its public listing is the source of record.
    assert 'referrerpolicy="no-referrer"' not in response.text
    catalogue = (STATIC / "js" / "data" / "catalogue.js").read_text(encoding="utf-8")
    assert "imageUrl:'https://images.saatchiart.com/saatchi/809133/art/3204914/2274801-BRAUXYLC-7.jpg'" in catalogue
    assert "imageFallbackUrl:'https://alexandraromanoart.com/cdn/shop/files/Rapids_by_Alexandra_Romano_Unique_Abstracts_for_Sale.jpg" in catalogue
    script = (STATIC / "js" / "main.js").read_text(encoding="utf-8")
    assert "image.referrerPolicy = 'no-referrer'" not in script
    assert "const fallback = sanitizeArtworkImageUrl(image.dataset.fallbackSrc || '')" in script
    assert "image.dataset.fallbackTried = 'true'" in script
    assert "data-fallback-src=\"${escapeHTML(fallbackUrl)}\"" in script
    assert 'fetchpriority="high"' in response.text
