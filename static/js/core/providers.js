const MAX_CONNECTIONS = 20;

function safeEndpoint(value, label, { network = false } = {}) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > 1500) throw new TypeError(`${label} must be a valid URL.`);
  let url;
  try { url = new URL(value.trim()); } catch { throw new TypeError(`${label} must be a valid URL.`); }
  const localHttp = url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !localHttp) throw new TypeError(`${label} must use HTTPS (HTTP is allowed only for localhost development).`);
  if (url.username || url.password || url.hash || url.search) throw new TypeError(`${label} cannot contain credentials, query strings or fragments.`);
  if (network && !url.pathname.split('/').filter(Boolean).length) throw new TypeError(`${label} must end with the published network name.`);
  return url.href;
}

function slug(value) {
  return String(value || '').trim().toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,48);
}

export function normalizeProviderConnection(input, index = 0) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('A provider connection must be an object.');
  const name = String(input.name || '').trim().slice(0,100);
  if (!name) throw new TypeError('Enter a gallery, artist collective or service-provider name.');
  const id = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(String(input.id || '')) ? String(input.id) : `${slug(name) || 'provider'}-${index + 1}`;
  const connection = {
    id,
    name,
    enabled:input.enabled !== false,
    catalogueUrl:safeEndpoint(input.catalogueUrl,'Catalogue URL'),
    requestApiUrl:safeEndpoint(input.requestApiUrl,'Artwork request URL'),
    framingNetworkUrl:safeEndpoint(input.framingNetworkUrl,'Framing and logistics network URL',{network:true})
  };
  if (!connection.catalogueUrl && !connection.requestApiUrl && !connection.framingNetworkUrl) {
    throw new TypeError('Add at least one catalogue, gallery-request or framing/logistics connection.');
  }
  return connection;
}

/** Read current connections, migrating the former single-provider settings without losing them. */
export function getProviderConnections(settings = {}) {
  if (Array.isArray(settings.providerConnections)) {
    const output = [];
    const ids = new Set();
    for (const [index, raw] of settings.providerConnections.slice(0,MAX_CONNECTIONS).entries()) {
      try {
        const item = normalizeProviderConnection(raw,index);
        if (ids.has(item.id)) continue;
        ids.add(item.id);
        output.push(item);
      } catch { /* Invalid legacy browser settings are ignored, not contacted. */ }
    }
    return output;
  }
  const legacy = {
    id:'legacy-gallery',name:'Saved gallery connection',enabled:true,
    catalogueUrl:settings.catalogueUrl || '',requestApiUrl:settings.holdApiUrl || '',
    framingNetworkUrl:settings.peerNetworkUrl || ''
  };
  if (!legacy.catalogueUrl && !legacy.requestApiUrl && !legacy.framingNetworkUrl) return [];
  try { return [normalizeProviderConnection(legacy,0)]; } catch { return []; }
}

export function findProviderConnection(settings, providerId) {
  if (!providerId) return null;
  return getProviderConnections(settings).find((item) => item.id === providerId) || null;
}

export function getCatalogueConnections(settings = {}) {
  return getProviderConnections(settings).filter((item) => item.enabled && item.catalogueUrl);
}

export function getFramingProviders(settings = {}) {
  return getProviderConnections(settings).filter((item) => item.enabled && item.framingNetworkUrl);
}

export function getGalleryRequestEndpoint(settings = {}, artwork = null) {
  // A provider-origin artwork must never fall through to a different legacy gallery.
  if (artwork?.providerId) {
    const connection = findProviderConnection(settings,artwork.providerId);
    return connection?.enabled === true && connection.requestApiUrl ? connection.requestApiUrl : '';
  }
  const legacy = findProviderConnection(settings,'legacy-gallery');
  if (legacy) return legacy.enabled && legacy.requestApiUrl ? legacy.requestApiUrl : '';
  return settings.holdApiUrl || '';
}

export function createProviderConnectionId(name, existing = []) {
  const base = slug(name) || 'provider';
  const used = new Set(existing.map((item) => item.id));
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) candidate = `${base}-${suffix++}`;
  return candidate;
}

export const MAX_PROVIDER_CONNECTIONS = MAX_CONNECTIONS;
