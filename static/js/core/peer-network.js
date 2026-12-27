import { validateAgentNetwork } from './agent-runtime.js';
import { manifestAllowsOrigin } from './origin-policy.js';

function ensureHttpUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a valid provider network URL.'); }
  if (url.username || url.password || url.hash || url.search) throw new Error('Provider URLs cannot contain credentials, query strings or fragments.');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) throw new Error('Provider network must use HTTPS.');
  return url;
}

export function validateStructuredFramingQuote(quote) {
  if (!quote || typeof quote !== 'object' || Array.isArray(quote)) throw new Error('The provider did not return a structured quote. No quote was added.');
  const lineItems = quote.line_items;
  const validLines = Array.isArray(lineItems) && lineItems.length > 0 && lineItems.every((line) => line && typeof line.description === 'string' && line.description.trim() && Number.isFinite(line.amount) && line.amount >= 0);
  if (quote.currency !== 'CAD' || !validLines) throw new Error('The provider did not return a structured CAD quote with valid line items. No quote was added.');
  const subtotal = lineItems.reduce((sum, line) => sum + line.amount, 0);
  const delivery = quote.delivery;
  const taxes = quote.taxes;
  const total = quote.total;
  const validAmounts = [quote.subtotal, subtotal, delivery, taxes, total].every((value) => Number.isFinite(value) && value >= 0);
  if (!validAmounts || Math.abs(subtotal - quote.subtotal) > 0.02 || Math.abs(total - subtotal - delivery - taxes) > 0.02) {
    throw new Error('The provider quote did not match artzy’s required CAD line-item totals. No quote was added.');
  }
  let validUntil = null;
  if (quote.valid_until !== undefined && quote.valid_until !== null && quote.valid_until !== '') {
    if (typeof quote.valid_until !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(quote.valid_until) || !Number.isFinite(Date.parse(quote.valid_until))) {
      throw new Error('The provider quote has an invalid validity date. No quote was added.');
    }
    validUntil = quote.valid_until;
  }
  return {
    currency:'CAD', line_items:lineItems.map((line) => ({description:line.description.trim(),amount:line.amount})),
    subtotal:quote.subtotal, delivery, taxes, total,
    estimated_delivery_days:Number.isInteger(quote.estimated_delivery_days) && quote.estimated_delivery_days >= 0 ? quote.estimated_delivery_days : null,
    valid_until:validUntil
  };
}


export const manifestAllowsPeerOrigin = manifestAllowsOrigin;

function networkLinksFor(document, networkName) {
  if (!document || document.version !== 1 || !document.networks || typeof document.networks !== 'object' || Array.isArray(document.networks)) {
    throw new Error('The peer links.json file does not match the published link-map format.');
  }
  const links = document.networks[networkName] || {};
  if (!links || typeof links !== 'object' || Array.isArray(links)) throw new Error(`The peer link map for '${networkName}' is invalid.`);
  for (const [reference,target] of Object.entries(links)) {
    if (typeof reference !== 'string' || !reference.trim() || typeof target !== 'string') throw new Error('The peer link map contains an invalid entry.');
    ensureHttpUrl(target);
  }
  return links;
}

function deriveNetworkLocation(networkUrl) {
  const url = ensureHttpUrl(networkUrl);
  const segments = url.pathname.split('/').filter(Boolean);
  if (!segments.length) throw new Error('The provider URL must end with the exact published network name.');
  const networkName = segments.at(-1);
  const basePath = segments.slice(0, -1).join('/');
  const base = `${url.origin}${basePath ? `/${basePath}` : ''}`;
  return { networkName, base, origin:url.origin };
}

async function fetchPublicJson(url, expectedOrigin, deadline = 0) {
  const remaining = deadline ? deadline - Date.now() : 15000;
  if (remaining < 1000) throw new Error('The agent execution budget expired before the peer artifact could be fetched.');
  const controller = new AbortController();
  const timeoutMs = Math.min(15000,remaining);
  const timer = setTimeout(() => controller.abort(new DOMException('Peer artifact request timed out.','TimeoutError')),timeoutMs);
  try {
    const response = await fetch(url, { method:'GET', headers:{Accept:'application/json'}, credentials:'omit', redirect:'error', cache:'no-store', signal:controller.signal });
    if (!response.ok) throw new Error(`Partner returned ${response.status} while loading a public agent file.`);
    if (response.url && new URL(response.url).origin !== expectedOrigin) throw new Error('The provider artifact resolved to an unapproved origin. artzy stopped before using it.');
    const declaredBytes = Number(response.headers.get('content-length') || 0);
    const maxBytes = 1_048_576;
    if (declaredBytes > maxBytes) throw new Error('The provider public agent artifact exceeds the 1 MB size limit.');
    let raw = '';
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      while (true) {
        const {value,done} = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          await reader.cancel();
          throw new Error('The provider public agent artifact exceeds the 1 MB size limit.');
        }
        raw += decoder.decode(value,{stream:true});
      }
      raw += decoder.decode();
    } else {
      raw = await response.text();
      if (new TextEncoder().encode(raw).byteLength > maxBytes) throw new Error('The provider public agent artifact exceeds the 1 MB size limit.');
    }
    try { return JSON.parse(raw); }
    catch { throw new Error('The provider public agent artifact is not valid JSON.'); }
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || controller.signal.reason?.name === 'TimeoutError') throw new Error('The peer artifact request timed out. No automatic retry was made.');
    if (error instanceof TypeError) throw new Error('The peer artifact could not be fetched. Check the peer origin CORS policy and availability.');
    throw error;
  } finally { clearTimeout(timer); }
}

export class PeerNetworkClient {
  constructor({ consent, onEvent = () => {} }) { this.consent = consent; this.onEvent = onEvent; }

  async obtainApproval({ url, networkName, partner, purpose, fields }) {
    const origin = new URL(url).origin;
    const approved = await this.consent({
      origin, partner, purpose, fields,
      excluded:['AI provider credentials','private context (sly_data), except explicitly permitted named fields','collection and Proposal data','unrelated conversation history']
    });
    this.onEvent({type:'consent',origin,status:approved ? 'approved' : 'declined',peer:networkName});
    return approved;
  }

  async loadAndRunNetwork({ networkUrl, request, partner = 'Peer agent network', purpose = 'Load and run the requested peer agent network in the artzy browser.', fields = [], runNetwork, slyData = {}, budget = null, deadline = 0, sourceManifest = null, peerPath = [] }) {
    let location;
    try { location = deriveNetworkLocation(networkUrl); }
    catch (error) { return {status:'failed',message:error.message}; }
    const {networkName,base,origin} = location;
    if (typeof runNetwork !== 'function') return {status:'unavailable',message:'No browser-side peer-network runner is configured.'};
    const peerIdentity = `${base.replace(/\/$/,'')}/${networkName}`;
    if (peerPath.includes(peerIdentity)) return {status:'failed',message:`Peer composition cycle detected at ${peerIdentity}. The peer was not contacted.`};
    if (!manifestAllowsPeerOrigin(`${origin}/agent-manifest.json`,sourceManifest)) {
      return {status:'failed',message:`The calling network's peer policy does not permit contact with ${origin}.`};
    }

    const manifestApproved = await this.obtainApproval({url:`${base}/agent-manifest.json`,networkName,partner,purpose,fields:[
      {name:'Requested network',value:networkName},
      {name:'Request',value:request},
      ...fields
    ]});
    if (!manifestApproved) return {status:'declined',message:'Provider not contacted. The request was not sent.'};

    const manifestUrl = `${base}/agent-manifest.json`;
    let manifest;
    try { manifest = await fetchPublicJson(manifestUrl,origin,deadline); }
    catch (error) { this.onEvent({type:'peer',origin,status:'failed',message:error.message}); return {status:'failed',message:`Could not load the provider manifest. ${error.message}`}; }
    const entries = Array.isArray(manifest.networks) ? manifest.networks : Object.entries(manifest.networks || {}).map(([name,value]) => ({name,...value}));
    const entry = entries.find((item) => item.name === networkName);
    if (!entry?.hocon || !entry.front_man) return {status:'failed',message:`The provider manifest does not publish the exact network '${networkName}' with a front agent.`};

    let linksDocument;
    try { linksDocument = await fetchPublicJson(`${base}/links.json`,origin,deadline); }
    catch (error) { this.onEvent({type:'peer',origin,status:'failed',message:error.message}); return {status:'failed',message:`Could not load the peer link map. ${error.message}`}; }
    let networkLinks;
    try { networkLinks = networkLinksFor(linksDocument,networkName); }
    catch (error) { return {status:'failed',message:error.message}; }

    const networkDefinitionUrl = new URL(entry.hocon,`${base}/`).href;
    let networkOrigin;
    try {
      const definitionUrl = ensureHttpUrl(networkDefinitionUrl);
      networkOrigin = definitionUrl.origin;
    } catch (error) { return {status:'failed',message:`The provider manifest contains an invalid network-definition URL. ${error.message}`}; }
    if (networkOrigin !== origin) {
      if (!manifestAllowsPeerOrigin(networkDefinitionUrl,manifest)) return {status:'failed',message:`The peer manifest's own peer policy does not permit its network definition origin ${networkOrigin}.`};
      const definitionApproved = await this.obtainApproval({url:networkDefinitionUrl,networkName,partner:`${partner} network definition`,purpose:'Fetch the published agent-network definition from this additional origin.',fields:[{name:'Network definition URL',value:networkDefinitionUrl}]});
      if (!definitionApproved) return {status:'declined',message:'The network definition was not fetched because its additional origin was not approved.'};
    }
    let network;
    try { network = await fetchPublicJson(networkDefinitionUrl,networkOrigin,deadline); }
    catch (error) { this.onEvent({type:'peer',origin:networkOrigin,status:'failed',message:error.message}); return {status:'failed',message:`Could not load the peer network. ${error.message}`}; }
    const allImports = manifest.linking?.imports ?? [];
    if (!Array.isArray(allImports) || allImports.length > 100) return {status:'failed',message:'The peer manifest declares an invalid or excessive network-import list.'};
    const linkDeclarations = allImports.filter((item) => item?.network === networkName);
    const declaredRefs = new Set();
    for (const item of linkDeclarations) {
      if (typeof item.reference !== 'string' || !/^[A-Za-z0-9_-]+$/.test(item.reference)
          || !Array.isArray(item.callers) || item.callers.length === 0 || item.callers.some((name)=>typeof name !== 'string')
          || !['pending','linked'].includes(item.status) || declaredRefs.has(item.reference)) return {status:'failed',message:'The peer manifest contains an invalid or duplicate linking import.'};
      declaredRefs.add(item.reference);
    }
    for (const reference of Object.keys(networkLinks)) if (!declaredRefs.has(reference)) return {status:'failed',message:`The peer links.json file contains undeclared reference '${reference}'.`};
    for (const item of linkDeclarations) {
      if (item.status === 'linked' && (typeof item.target !== 'string' || networkLinks[item.reference] !== item.target)) return {status:'failed',message:`The peer manifest and links.json disagree for '${item.reference}'.`};
      if (item.status === 'pending' && item.target !== undefined) return {status:'failed',message:`The pending peer link '${item.reference}' must not publish a target.`};
    }
    try { network = validateAgentNetwork(network,entry.front_man,{linkNames:[...declaredRefs] }).network; }
    catch (error) { this.onEvent({type:'peer',origin,status:'failed',message:error.message}); return {status:'failed',message:`The peer network did not pass validation: ${error.message}`}; }

    this.onEvent({type:'peer',origin,status:'loaded',network:networkName});
    try {
      const result = await runNetwork(network,entry.front_man,request,slyData,budget,{manifest,networkLinks,linkDeclarations,peerPath:[...peerPath,peerIdentity]});
      this.onEvent({type:'peer',origin,status:'completed',network:networkName});
      return {status:'succeeded',peer:networkName,origin,text:result.text,model:result.model,trace:result.trace};
    } catch (error) {
      this.onEvent({type:'peer',origin,status:'failed',network:networkName,message:error.message});
      return {status:'failed',message:`The peer network could not complete the request. ${error.message}`};
    }
  }

  async requestFramingQuote({ networkUrl, partner = 'Framing and logistics provider', artwork, frame, glazing, deliveryCity, runNetwork, slyData = {}, budget = null, deadline = 0, sourceManifest = null, peerPath = [] }) {
    if (!artwork?.id || !artwork?.title || !Number.isFinite(artwork.dimensions?.width) || !Number.isFinite(artwork.dimensions?.height)) return {status:'failed',message:'The artwork needs a catalogue ID and confirmed width and height before framing can be quoted.'};
    if (![frame,glazing,deliveryCity].every((value) => typeof value === 'string' && value.trim())) return {status:'failed',message:'Select a frame, glazing and delivery city before requesting a quote.'};
    const sharedFields = {
      artwork_title:artwork.title,
      artwork_dimensions:artwork.dimensions,
      requested_frame:frame,
      requested_glazing:glazing,
      delivery_city:deliveryCity
    };
    const request = `Prepare a framing and delivery quote for the following request. Use only your own verified pricing and availability. If you cannot provide a price, delivery estimate, or a required detail, state that clearly and do not invent quote line items. Return only a JSON object with this structure: {"currency":"CAD","line_items":[{"description":"...","amount":0}],"subtotal":0,"delivery":0,"taxes":0,"total":0}. Amounts must be non-negative CAD numbers; subtotal must equal the line-item sum and total must equal subtotal plus delivery and taxes.\n${JSON.stringify(sharedFields)}`;
    const result = await this.loadAndRunNetwork({
      networkUrl, request, partner,
      purpose:'Run the selected framing and logistics provider agent to prepare a structured quote.',
      fields:Object.entries(sharedFields).map(([name,value]) => ({name,value})),
      runNetwork, slyData, budget, deadline, sourceManifest, peerPath
    });
    if (result.status !== 'succeeded') return result;
    const raw = String(result.text || '').trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
    let quote;
    try { quote = JSON.parse(raw); } catch { return {status:'failed',message:'The provider did not return a structured quote. No quote was added.'}; }
    try {
      return {...result,partner,quote:validateStructuredFramingQuote(quote),artworkId:artwork.id,sharedFields};
    } catch (error) { return {status:'failed',message:error.message}; }
  }
}
