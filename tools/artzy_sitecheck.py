"""Static conformance preflight for artzy's published Agentic Web bundle.

This checker intentionally validates a safe, supported Neuro SAN subset. It is
not a replacement for the upstream Neuro SAN schema/validator or a runtime
interoperability test against a second origin.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "static" / "public"
AGENT_NAME = re.compile(r"^[A-Za-z0-9_-]+$")
SECRET_KEY = re.compile(r"(api[_-]?key|password|secret|authorization|credential)", re.I)


class CheckFailure(Exception):
    pass


def load_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise CheckFailure(f"Could not load valid JSON from {path.relative_to(ROOT)}: {exc}") from exc


def safe_public_path(value: str, label: str) -> Path:
    if not isinstance(value, str) or not value.startswith("/") or ".." in Path(value).parts:
        raise CheckFailure(f"{label} must be an absolute site path without traversal.")
    target = (ROOT / "static" / value.lstrip("/")).resolve()
    static_root = (ROOT / "static").resolve()
    if static_root not in target.parents and target != static_root:
        raise CheckFailure(f"{label} resolves outside the static directory.")
    if not target.is_file():
        raise CheckFailure(f"{label} does not exist: {value}")
    return target


def check_schema(schema: dict, label: str):
    if not isinstance(schema, dict) or schema.get("type") != "object" or not isinstance(schema.get("properties"), dict):
        raise CheckFailure(f"{label} must be a Neuro SAN object schema with properties.")
    required = schema.get("required", [])
    if not isinstance(required, list) or any(not isinstance(item, str) or item not in schema["properties"] for item in required):
        raise CheckFailure(f"{label}.required contains an unknown property.")
    allowed_types = {"int", "integer", "float", "number", "string", "bool", "boolean", "array", "object"}
    for name, field in schema["properties"].items():
        if name in {"__proto__", "prototype", "constructor"} or not isinstance(field, dict):
            raise CheckFailure(f"{label} has an unsafe or malformed field: {name}")
        if field.get("type") is not None and field["type"] not in allowed_types:
            raise CheckFailure(f"{label}.{name} uses an unsupported type.")
        if field.get("type") == "array" and not isinstance(field.get("items"), dict):
            raise CheckFailure(f"{label}.{name} requires an items schema.")
        if field.get("enum") is not None and not isinstance(field["enum"], list):
            raise CheckFailure(f"{label}.{name}.enum must be an array.")


def check_agent_graph(network: dict, front_name: str, link_names: set[str]):
    if not isinstance(network, dict) or not isinstance(network.get("tools"), list) or len(network["tools"]) < 2:
        raise CheckFailure("The network must publish at least two agent definitions in tools[].")
    if "link_slots" in network or "links" in network or "link_labels" in network:
        raise CheckFailure("Publisher link metadata belongs in agent-manifest.json and links.json, not in the portable network definition.")
    slots = link_names

    agents = {}
    allowed_agent_fields = {"name", "function", "instructions", "tools", "allow", "llm_config", "max_steps", "max_execution_seconds", "max_attempts", "structure_formats", "metadata", "display_as"}
    for agent in network["tools"]:
        if not isinstance(agent, dict):
            raise CheckFailure("Each tools[] entry must be an agent object.")
        name = agent.get("name")
        if not isinstance(name, str) or not AGENT_NAME.fullmatch(name) or name in agents:
            raise CheckFailure("Agent names must be unique and use the Neuro SAN name format.")
        unsupported = set(agent) - allowed_agent_fields
        if unsupported:
            raise CheckFailure(f"Agent {name} uses unsupported or executable fields: {', '.join(sorted(unsupported))}")
        fn = agent.get("function")
        if not isinstance(fn, dict) or not isinstance(fn.get("description"), str) or not fn["description"].strip():
            raise CheckFailure(f"Agent {name} must have function.description.")
        check_schema(fn.get("parameters"), f"{name}.function.parameters")
        if not isinstance(agent.get("instructions"), str) or not agent["instructions"].strip():
            raise CheckFailure(f"Agent {name} must have instructions.")
        if not isinstance(agent.get("tools"), list):
            raise CheckFailure(f"Agent {name}.tools must be an array.")
        if "allow" in agent:
            allow = agent["allow"]
            if not isinstance(allow, dict):
                raise CheckFailure(f"Agent {name}.allow must be an object.")
            for direction in ("to_downstream", "from_downstream"):
                policy = allow.get(direction, {}).get("sly_data") if isinstance(allow.get(direction, {}), dict) else None
                if policy is not None and not (isinstance(policy, bool) or isinstance(policy, list) and all(isinstance(k, str) for k in policy) or isinstance(policy, dict) and all(isinstance(v, (bool, str)) for v in policy.values())):
                    raise CheckFailure(f"Agent {name} has an invalid {direction}.sly_data policy.")
        agents[name] = agent

    if front_name not in agents or network["tools"][0]["name"] != front_name:
        raise CheckFailure("The manifest front_man must exist and be the first agent in tools[].")
    metadata = network.get("metadata", {})
    if metadata.get("name") != "artzy" or metadata.get("front_man") != front_name:
        raise CheckFailure("The public network metadata must declare the stable name 'artzy' and its front agent.")

    for agent in agents.values():
        for ref in agent["tools"]:
            if isinstance(ref, str):
                if ref in agents or ref in slots:
                    continue
                if ref.startswith(("https://", "http://")):
                    parsed = urlparse(ref)
                    if parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}):
                        raise CheckFailure(f"Peer reference in {agent['name']} must use HTTPS.")
                    if not parsed.path.strip("/") or not AGENT_NAME.fullmatch(parsed.path.rstrip("/").split("/")[-1]):
                        raise CheckFailure(f"Peer reference in {agent['name']} must end with the exact network name.")
                    continue
                raise CheckFailure(f"Agent {agent['name']} references an unknown tool: {ref}")
            if isinstance(ref, dict) and isinstance(ref.get("url"), str):
                parsed = urlparse(ref["url"])
                if parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}):
                    raise CheckFailure(f"MCP reference in {agent['name']} must use HTTPS.")
                if set(ref) - {"url", "tools"}:
                    raise CheckFailure(f"MCP reference in {agent['name']} contains unsupported fields.")
                if "tools" in ref and (not isinstance(ref["tools"], list) or not all(isinstance(item, str) for item in ref["tools"])):
                    raise CheckFailure(f"MCP reference in {agent['name']} has an invalid tools allowlist.")
                continue
            raise CheckFailure(f"Agent {agent['name']} has an invalid tool reference.")

    if not isinstance(network.get("max_execution_seconds"), int) or not 1 <= network["max_execution_seconds"] <= 180:
        raise CheckFailure("max_execution_seconds must be between 1 and 180.")
    if not isinstance(network.get("max_steps"), int) or not 1 <= network["max_steps"] <= 24:
        raise CheckFailure("max_steps must be between 1 and 24.")


def walk_for_secrets(value, path="manifest"):
    if isinstance(value, dict):
        for key, item in value.items():
            if SECRET_KEY.search(key):
                raise CheckFailure(f"Public artifact contains a credential-like field at {path}.{key}.")
            walk_for_secrets(item, f"{path}.{key}")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            walk_for_secrets(item, f"{path}[{index}]")
    elif isinstance(value, str):
        if re.search(r"\bsk-(?:proj-|live-|svcacct-)?[A-Za-z0-9_-]{16,}\b", value):
            raise CheckFailure(f"Public artifact contains a token-like value at {path}.")


def run():
    manifest = load_json(PUBLIC / "agent-manifest.json")
    network = load_json(PUBLIC / "artzy.network.json")
    links = load_json(PUBLIC / "links.json")
    network_entries = manifest.get("networks")
    if not isinstance(network_entries, list) or not network_entries:
        raise CheckFailure("The manifest must contain a non-empty networks array.")
    entry = next((item for item in network_entries if item.get("name") == "artzy"), None)
    if not entry:
        raise CheckFailure("The manifest does not publish an exact 'artzy' network entry.")
    if entry.get("hocon") != "/artzy.network.json" or entry.get("front_man") != "gallery_curator":
        raise CheckFailure("The manifest's artzy network path or front_man is incorrect.")
    linking = manifest.get("linking", {})
    if linking.get("protocol") != "nsdeploy-link/v1":
        raise CheckFailure("The manifest must publish nsdeploy-link/v1 linking metadata.")
    imports = linking.get("imports")
    if not isinstance(imports, list):
        raise CheckFailure("manifest.linking.imports must be a list of symbolic peer references.")
    link_names = set()
    for item in imports:
        if not isinstance(item, dict) or item.get("network") != "artzy" or not AGENT_NAME.fullmatch(str(item.get("reference", ""))):
            raise CheckFailure("The manifest contains an invalid linking import.")
        if item["reference"] in link_names:
            raise CheckFailure("The manifest contains a duplicate linking import.")
        if item.get("status") not in {"pending", "linked"}:
            raise CheckFailure("A linking import must be pending or linked.")
        if not isinstance(item.get("callers"), list) or not item["callers"] or any(caller not in {agent.get("name") for agent in network.get("tools", [])} for caller in item["callers"]):
            raise CheckFailure("A linking import lists an unknown calling agent.")
        if item["status"] == "pending" and "target" in item:
            raise CheckFailure("A pending linking import must not include a target URL.")
        if item["status"] == "linked" and not isinstance(item.get("target"), str):
            raise CheckFailure("A linked import must include its publisher target URL.")
        link_names.add(item["reference"])
    exports = linking.get("exports")
    if not isinstance(exports, list) or not any(
        item.get("network") == "artzy" and item.get("front_man") == entry["front_man"]
        and isinstance(item.get("url"), str) and urlparse(item["url"]).scheme == "https"
        and urlparse(item["url"]).path.rstrip("/").split("/")[-1] == "artzy"
        and {"artzy", entry["front_man"]}.issubset(set(item.get("aliases", [])))
        for item in exports if isinstance(item, dict)
    ):
        raise CheckFailure("The manifest must publish an absolute HTTPS artzy network URL ending in the exact network name.")
    if manifest.get("agentic_web_profile") != "0.3":
        raise CheckFailure("The manifest must identify the Worldwide Agentic Web MVP Profile 0.3 target.")
    check_agent_graph(network, entry["front_man"], link_names)
    agent_by_name = {agent["name"]: agent for agent in network["tools"]}
    expected_mcp = {
        "gallery_curator": {"search_local_artworks"},
        "art_historian_educator": {"get_art_collecting_guide"},
    }
    for agent_name, required_tools in expected_mcp.items():
        references = [ref for ref in agent_by_name[agent_name]["tools"] if isinstance(ref, dict) and ref.get("url", "").endswith("/api/mcp")]
        exposed = {tool for reference in references for tool in reference.get("tools", [])}
        if not required_tools.issubset(exposed):
            raise CheckFailure(f"Agent {agent_name} does not publish the required artzy MCP capability references.")
    mcp_servers = manifest.get("mcp", {}).get("servers", [])
    if not any(
        server.get("name") == "artzy-public-capabilities"
        and server.get("url", "").endswith("/api/mcp")
        and server.get("protocol_version") == "2026-07-28"
        and server.get("supported_protocol_versions") == ["2026-07-28", "2025-11-25", "2025-06-18"]
        and server.get("legacy_protocol_versions") == ["2025-11-25", "2025-06-18"]
        and set(server.get("tools", [])) == {"search_local_artworks", "get_art_collecting_guide"}
        for server in mcp_servers if isinstance(server, dict)
    ):
        raise CheckFailure("The manifest must advertise the public read-only artzy MCP endpoint, supported protocol eras and tool catalogue.")
    for item in imports:
        declared_callers = set(item["callers"])
        actual_callers = {agent["name"] for agent in network["tools"] if item["reference"] in agent.get("tools", [])}
        if actual_callers != declared_callers:
            raise CheckFailure(f"Linking import {item['reference']} callers do not match the network graph.")

    actions = manifest.get("actions", {})
    if actions.get("version") != 1 or actions.get("module") != "/site-actions.js":
        raise CheckFailure("The manifest must publish a version 1 site-action module.")
    if actions.get("callerOrigins") != []:
        raise CheckFailure("The local-only site-action module must default to denying remote callers.")
    action_module = safe_public_path(actions["module"], "actions.module").read_text(encoding="utf-8")
    if "export function registerActions(actions)" not in action_module:
        raise CheckFailure("The site-action module must export registerActions(actions).")
    if "availability:'local-only'" not in action_module and 'availability: "local-only"' not in action_module:
        raise CheckFailure("artzy site actions must be registered as local-only.")

    runtime_path = manifest.get("runtime_module")
    if runtime_path != "/runtime.js":
        raise CheckFailure("The manifest must declare the public browser runtime module.")
    safe_public_path(runtime_path, "runtime_module")
    for field in ("llm_router", "peer_policy"):
        if not isinstance(manifest.get(field), dict):
            raise CheckFailure(f"The manifest is missing {field} metadata.")
    if manifest["llm_router"].get("publisher_funded") is not False:
        raise CheckFailure("The manifest must not claim publisher-funded inference without a configured service.")
    if manifest["llm_router"].get("requires_visitor_key") is not True:
        raise CheckFailure("The manifest must declare its BYOK key requirement.")
    if manifest["peer_policy"].get("mode") != "open":
        raise CheckFailure("The manifest must declare a peer policy. The runtime still requires explicit per-origin consent.")
    if links.get("version") != 1 or not isinstance(links.get("networks"), dict) or "artzy" not in links["networks"]:
        raise CheckFailure("links.json must contain version 1 and an artzy network map.")
    if not isinstance(links["networks"]["artzy"], dict):
        raise CheckFailure("links.json artzy network entry must be an object.")
    imports_by_ref = {item["reference"]: item for item in imports}
    for ref, target in links["networks"]["artzy"].items():
        if ref not in link_names:
            raise CheckFailure(f"links.json maps undeclared reference: {ref}")
        parsed = urlparse(target)
        if parsed.scheme != "https" or not parsed.path.strip("/") or not AGENT_NAME.fullmatch(parsed.path.rstrip("/").split("/")[-1]):
            raise CheckFailure(f"links.json target for {ref} must be an HTTPS agent-network URL ending in a network name.")
        if imports_by_ref[ref]["status"] != "linked" or imports_by_ref[ref].get("target") != target:
            raise CheckFailure(f"manifest.linking and links.json disagree for reference {ref}.")
    for ref, item in imports_by_ref.items():
        if item["status"] == "pending" and ref in links["networks"]["artzy"]:
            raise CheckFailure(f"Pending reference {ref} must not be bound in links.json.")

    for artifact in (manifest, network, links):
        walk_for_secrets(artifact)

    if any("website_" in str(ref) for agent in network["tools"] for ref in agent.get("tools", [])):
        raise CheckFailure("App-specific site actions must not be encoded as non-portable Neuro SAN agent tool references.")

    print("PASS  manifest publishes an absolute network URL and exact front agent")
    print("PASS  manifest identifies Worldwide Agentic Web MVP Profile 0.3")
    print("PASS  agent graph uses the supported Neuro SAN data-only subset")
    print("PASS  portable graph declares catalogue and Art Collecting 101 MCP capabilities")
    print("PASS  manifest advertises the public read-only MCP endpoint")
    print("PASS  agent references resolve to internal agents or manifest-declared symbolic peer imports")
    print("PASS  local site actions are declared in a separate registered module")
    print("PASS  BYOK and peer-policy metadata are present without public credentials")
    print("PASS  runtime, network and site-action resources exist")
    print("PASS  manifest linking imports/exports and links.json use the nsdeploy-link/v1 publication shape")
    print("PASS  each symbolic peer reference matches its exact graph caller and published link state")
    print("INFO  framing provider URL is intentionally not populated; configure the real peer network before federation testing")
    print("INFO  This static preflight is not a substitute for live second-origin interoperability tests")


if __name__ == "__main__":
    try:
        run()
    except CheckFailure as exc:
        print(f"FAIL  {exc}", file=sys.stderr)
        raise SystemExit(1)
