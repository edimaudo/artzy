const MCP_LATEST_PROTOCOL_VERSION = '2026-07-28';
const MCP_LEGACY_PROTOCOL_VERSION = '2025-11-25';
const MCP_LEGACY_FALLBACK_VERSION = '2025-06-18';
const MAX_MCP_RESPONSE_BYTES = 256_000;

function parseHttpUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('The MCP server URL is invalid.'); }
  if (url.username || url.password || url.hash) throw new Error('MCP URLs cannot contain credentials or fragments.');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('MCP servers must use HTTPS, except for loopback development.');
  }
  return url;
}

function parseSsePayload(text, expectedId) {
  const parsed = [];
  for (const block of text.replace(/\r\n/g, '\n').split('\n\n')) {
    const data = block.split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data || data === '[DONE]') continue;
    try { parsed.push(JSON.parse(data)); } catch { /* ignore heartbeat/non-JSON event */ }
  }
  return parsed.find((entry) => entry?.id === expectedId && (entry.result || entry.error))
    || parsed.find((entry) => entry?.result || entry?.error)
    || null;
}

async function readJsonRpcResponse(response, expectedId) {
  const contentType = response.headers.get('content-type') || '';
  let message;
  if (!/text\/event-stream/i.test(contentType)) {
    const text = await response.text();
    if (text.length > MAX_MCP_RESPONSE_BYTES) throw new Error('The MCP response exceeded the allowed size.');
    try { message = JSON.parse(text); } catch { throw new Error('The MCP server did not return JSON-RPC data.'); }
  } else {
    if (!response.body?.getReader) throw new Error('The browser cannot read the MCP event stream.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let total = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (value) {
          total += value.byteLength;
          if (total > MAX_MCP_RESPONSE_BYTES) throw new Error('The MCP response exceeded the allowed size.');
          buffer += decoder.decode(value, { stream: !done });
        }
        message = parseSsePayload(buffer, expectedId);
        if (message) break;
        if (done) break;
      }
    } finally {
      try { await reader.cancel(); } catch { /* already closed */ }
    }
  }
  if (!message) throw new Error('The MCP response ended without a matching JSON-RPC response.');
  if (message.error) {
    const error = new Error(`MCP error ${message.error.code}: ${message.error.message}`);
    error.rpcCode = message.error.code;
    error.rpcData = message.error.data;
    error.rpcResponse = message;
    throw error;
  }
  return message.result;
}

export class McpClient {
  constructor({ url, timeoutMs = 15000, fetchImpl = fetch, onEvent = () => {}, clientInfo = null } = {}) {
    this.url = parseHttpUrl(url).href;
    this.timeoutMs = Math.min(Math.max(Number(timeoutMs) || 15000, 1000), 30000);
    this.fetchImpl = fetchImpl;
    this.onEvent = onEvent;
    this.clientInfo = clientInfo || { name: 'artzy-browser-runtime', version: '0.3.0' };
    this.sequence = 0;
    this.sessionId = null;
    this.initialized = false;
    this.initialization = null;
    this.protocolEra = null;
    this.protocolVersion = null;
    this.serverInfo = null;
  }

  async rpc(method, params = {}, { notification = false, era = this.protocolEra, protocolVersion = this.protocolVersion } = {}) {
    const id = notification ? undefined : ++this.sequence;
    const bodyParams = { ...params };
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (era === 'modern') {
      protocolVersion = MCP_LATEST_PROTOCOL_VERSION;
      bodyParams._meta = {
        'io.modelcontextprotocol/protocolVersion': protocolVersion,
        'io.modelcontextprotocol/clientInfo': this.clientInfo,
        'io.modelcontextprotocol/clientCapabilities': {},
      };
      headers['MCP-Protocol-Version'] = protocolVersion;
      headers['Mcp-Method'] = method;
      if (method === 'tools/call') headers['Mcp-Name'] = String(bodyParams.name || '');
    } else {
      protocolVersion = protocolVersion || MCP_LEGACY_PROTOCOL_VERSION;
      headers['MCP-Protocol-Version'] = protocolVersion;
      if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    }
    const body = { jsonrpc: '2.0', method, params: bodyParams };
    if (id !== undefined) body.id = id;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException('MCP request timed out.', 'TimeoutError')), this.timeoutMs);
    try {
      const response = await this.fetchImpl(this.url, {
        method: 'POST', headers, body: JSON.stringify(body),
        credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
      });
      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        throw new Error('The MCP server redirected the request. artzy stopped rather than contact an unapproved destination.');
      }
      if (notification) {
        if (response.status !== 202 && response.status !== 204) throw new Error(`MCP notification returned HTTP ${response.status}.`);
        return null;
      }
      let result;
      try {
        result = await readJsonRpcResponse(response, id);
      } catch (error) {
        if (!response.ok) error.httpStatus = response.status;
        throw error;
      }
      if (!response.ok) {
        const error = new Error(`MCP server returned HTTP ${response.status}.`);
        error.httpStatus = response.status;
        error.rpcResponse = result;
        throw error;
      }
      const sessionId = response.headers.get('Mcp-Session-Id');
      if (sessionId) this.sessionId = sessionId;
      return result;
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw new Error('The MCP request timed out. No automatic retry was made.');
      if (error instanceof TypeError) throw new Error('The MCP server could not be reached. Check its CORS policy and availability.');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async initialize() {
    if (this.initialized) return;
    if (this.initialization) return this.initialization;
    this.initialization = (async () => {
      try {
        const discovery = await this.rpc('server/discover', {}, { era: 'modern' });
        const supported = Array.isArray(discovery?.supportedVersions) ? discovery.supportedVersions : [];
        this.serverInfo = discovery?._meta?.['io.modelcontextprotocol/serverInfo'] || null;
        if (supported.includes(MCP_LATEST_PROTOCOL_VERSION)) {
          this.protocolEra = 'modern';
          this.protocolVersion = MCP_LATEST_PROTOCOL_VERSION;
        } else {
          const legacy = supported.find((version) => [MCP_LEGACY_PROTOCOL_VERSION, MCP_LEGACY_FALLBACK_VERSION].includes(version));
          if (!legacy) {
            const error = new Error('The MCP server does not advertise a supported protocol version.');
            error.rpcCode = -32022;
            error.rpcData = { supported, requested: MCP_LATEST_PROTOCOL_VERSION };
            throw error;
          }
          const error = new Error('The MCP server advertises legacy protocol versions only.');
          error.rpcCode = -32022;
          error.rpcData = { supported, requested: MCP_LATEST_PROTOCOL_VERSION };
          throw error;
        }
      } catch (error) {
        const supported = error?.rpcData?.supported ?? error?.rpcData?.supportedVersions;
        const legacyAdvertised = Array.isArray(supported) && supported.some((version) => [MCP_LEGACY_PROTOCOL_VERSION, MCP_LEGACY_FALLBACK_VERSION].includes(version));
        const safeLegacyFallback = error?.rpcCode === -32601 || error?.httpStatus === 404 || legacyAdvertised;
        if (!safeLegacyFallback) throw error;
        const requested = legacyAdvertised && supported.includes(MCP_LEGACY_PROTOCOL_VERSION)
          ? MCP_LEGACY_PROTOCOL_VERSION
          : MCP_LEGACY_FALLBACK_VERSION;
        const initialized = await this.rpc('initialize', {
          protocolVersion: requested,
          capabilities: {},
          clientInfo: this.clientInfo,
        }, { era: 'legacy', protocolVersion: requested });
        this.protocolEra = 'legacy';
        this.protocolVersion = initialized?.protocolVersion || requested;
        if (![MCP_LEGACY_PROTOCOL_VERSION, MCP_LEGACY_FALLBACK_VERSION].includes(this.protocolVersion)) {
          throw new Error('The MCP server negotiated an unsupported legacy protocol version.');
        }
        await this.rpc('notifications/initialized', {}, { notification: true, era: 'legacy', protocolVersion: this.protocolVersion });
        this.serverInfo = initialized?.serverInfo || null;
      }
      this.initialized = true;
      this.onEvent({ type: 'mcp', server: new URL(this.url).origin, status: 'initialized', protocolVersion: this.protocolVersion, protocolEra: this.protocolEra });
    })();
    try { await this.initialization; }
    catch (error) { this.initialization = null; throw error; }
  }

  async listTools() {
    await this.initialize();
    const payload = await this.rpc('tools/list');
    if (!Array.isArray(payload?.tools)) throw new Error('The MCP server returned an invalid tools/list response.');
    return payload.tools;
  }

  async callTool(name, args) {
    await this.initialize();
    const payload = await this.rpc('tools/call', { name, arguments: args });
    const content = (payload?.content || []).map((part) => part.type === 'text' ? part.text : JSON.stringify(part)).join('\n');
    if (payload?.isError) throw new Error(`MCP tool '${name}' failed: ${content.slice(0, 500)}`);
    return { status: 'succeeded', tool: name, content, structuredContent: payload?.structuredContent ?? null };
  }
}

export const MCP_PROTOCOL = MCP_LATEST_PROTOCOL_VERSION;
