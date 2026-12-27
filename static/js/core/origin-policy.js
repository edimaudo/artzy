/** Browser trust policy for public peer-network and MCP contacts. */
export function manifestAllowsOrigin(targetUrl, manifest) {
  let target;
  try { target = new URL(targetUrl); } catch { return false; }
  if (!['https:','http:'].includes(target.protocol)) return false;
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(target.hostname);
  if (target.protocol === 'http:' && !loopback) return false;
  const origin = target.origin;
  const policy = manifest?.peer_policy || manifest?.web_policy;
  if (policy?.mode === 'open') {
    const denied = (policy.deny_origins || policy.denied_origins || []).map((value) => {
      try { return new URL(value).origin; } catch { return ''; }
    });
    return !denied.includes(origin);
  }
  const allowed = Array.isArray(manifest?.allowed_peers) ? manifest.allowed_peers : [];
  return allowed.some((value) => {
    try { return new URL(value).origin === origin; } catch { return false; }
  });
}
