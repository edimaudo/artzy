export const ARTZY_BACKUP_FORMAT = 'artzy-browser-backup';
export const ARTZY_BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 5 * 1024 * 1024;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textValue = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0,max) : '';
const numericValue = (value, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isFinite(value) && value >= min && value <= max ? value : null;
const safeDate = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value.slice(0,40) : null;

function safeQuoteDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year,month,day] = value.split('-').map(Number);
    const parsed = new Date(Date.UTC(year,month - 1,day));
    return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day ? value : undefined;
  }
  const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
  return isoTimestamp.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function safeUrl(value, origin, allowLocalHttp = false) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value,origin);
    if (url.username || url.password || url.hash || url.search) return '';
    const local = allowLocalHttp && url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !local) return '';
    return url.href;
  } catch { return ''; }
}

function cleanArtworkSnapshot(value, origin) {
  if (!isRecord(value)) return null;
  const dimensions = isRecord(value.dimensions) ? value.dimensions : null;
  const unit = textValue(dimensions?.unit,24).toLowerCase() || 'in';
  const validUnits = new Set(['in','inch','inches','cm','centimetre','centimetres','centimeter','centimeters','mm','ft','feet']);
  const cleanDimensions = dimensions
    && numericValue(dimensions.width,0.001,10000) !== null
    && numericValue(dimensions.height,0.001,10000) !== null
    && validUnits.has(unit)
      ? {width:dimensions.width,height:dimensions.height,unit}
      : null;
  const provenance = typeof value.provenance === 'string'
    ? textValue(value.provenance,1000)
    : isRecord(value.provenance)
      ? {
          source:textValue(value.provenance.source,200),
          url:safeUrl(value.provenance.url,origin),
          statement:textValue(value.provenance.statement,1000),
          verifiedAt:safeDate(value.provenance.verifiedAt)
        }
      : null;
  return {
    title:textValue(value.title,160) || 'Artwork',
    artist:textValue(value.artist,160) || null,
    medium:textValue(value.medium,160) || null,
    dimensions:cleanDimensions,
    city:textValue(value.city,100) || null,
    source:textValue(value.source,200) || null,
    providerId:textValue(value.providerId,64) || null,
    providerName:textValue(value.providerName,100) || null,
    providerArtworkId:textValue(value.providerArtworkId,160) || null,
    imageUrl:safeUrl(value.imageUrl,origin,true),
    imageClass:['one','two','three','four','five','six'].includes(value.imageClass) ? value.imageClass : 'one',
    priceCAD:numericValue(value.priceCAD,0,1_000_000),
    tradePriceCAD:numericValue(value.tradePriceCAD,0,1_000_000),
    rentEligible:value.rentEligible === true,
    rental:isRecord(value.rental) ? {
      monthlyCAD:numericValue(value.rental.monthlyCAD,0,1_000_000),
      purchaseCreditCAD:numericValue(value.rental.purchaseCreditCAD,0,1_000_000)
    } : null,
    availability:textValue(value.availability,160) || null,
    provenance,
    artistBackground:textValue(value.artistBackground,1000) || null,
    movement:textValue(value.movement,160) || null,
    technique:textValue(value.technique,500) || null,
    style:textValue(value.style,100) || null,
    palette:Array.isArray(value.palette) ? [...new Set(value.palette.filter((tag) => typeof tag === 'string').map((tag) => tag.toLowerCase()).filter((tag) => ['blue','green','earth','neutral','red','yellow','pink','monochrome','multicolour','warm','cool'].includes(tag)))].slice(0,11) : [],
    sample:value.sample === true
  };
}

function cleanCollectionItem(value, origin) {
  if (typeof value === 'string') return textValue(value,160);
  if (!isRecord(value) || !textValue(value.id,160)) return null;
  const artwork = cleanArtworkSnapshot(value,origin);
  return {id:textValue(value.id,160),...artwork};
}

function cleanProjectItem(value, origin) {
  if (!isRecord(value)) return null;
  const artworkId = textValue(value.artworkId,160);
  if (!artworkId) return null;
  const snapshot = cleanArtworkSnapshot(value.artworkSnapshot,origin);
  const item = {
    artworkId,
    artworkTitle:textValue(value.artworkTitle || snapshot?.title,160) || 'Artwork',
    mode:value.mode === 'rent_3mo' ? 'rent_3mo' : 'purchase',
    addedAt:safeDate(value.addedAt),
    artworkSnapshot:snapshot
  };
  if (isRecord(value.framingQuote) && isRecord(value.framingQuote.quote)) {
    const raw = value.framingQuote;
    const quote = raw.quote;
    const lineItems = Array.isArray(quote.line_items) ? quote.line_items.slice(0,30).map((line) => ({description:textValue(line?.description,160),amount:numericValue(line?.amount,0,1_000_000)})).filter((line) => line.description && line.amount !== null) : [];
    const subtotal = numericValue(quote.subtotal,0,1_000_000);
    const delivery = numericValue(quote.delivery,0,1_000_000);
    const taxes = numericValue(quote.taxes,0,1_000_000);
    const total = numericValue(quote.total,0,1_000_000);
    const validUntil = safeQuoteDate(quote.valid_until);
    const lineTotal = lineItems.reduce((sum,line) => sum + line.amount,0);
    if (subtotal !== null && delivery !== null && taxes !== null && total !== null && validUntil !== undefined
      && Math.abs(lineTotal-subtotal) <= .02 && Math.abs(subtotal+delivery+taxes-total) <= .02) {
      item.framingQuote = {
        peer:textValue(raw.peer,120),provider:textValue(raw.provider,100) || null,providerId:textValue(raw.providerId,64) || null,origin:safeUrl(raw.origin,origin),
        quote:{line_items:lineItems,subtotal,delivery,taxes,total,valid_until:validUntil}
      };
    }
  }
  return item;
}

function cleanProject(value, origin) {
  if (!isRecord(value)) return null;
  const id = textValue(value.id,160), name = textValue(value.name,120);
  if (!id || !name) return null;
  const alternatives = Array.isArray(value.alternatives) ? value.alternatives.slice(0,20).map((proposal) => {
    if (!isRecord(proposal) || !textValue(proposal.id,160) || !textValue(proposal.name,100)) return null;
    return {id:textValue(proposal.id,160),name:textValue(proposal.name,100),items:(Array.isArray(proposal.items) ? proposal.items : []).slice(0,25).map((item) => cleanProjectItem(item,origin)).filter(Boolean)};
  }).filter(Boolean) : [];
  let activeAlternativeId = textValue(value.activeAlternativeId,160);
  if (alternatives.length && !alternatives.some((proposal) => proposal.id === activeAlternativeId)) activeAlternativeId = alternatives[0].id;
  const activeProposal = alternatives.find((proposal) => proposal.id === activeAlternativeId);
  const legacyItems = Array.isArray(value.items) ? value.items.slice(0,25).map((item) => cleanProjectItem(item,origin)).filter(Boolean) : [];
  const project = {
    id,name,client:textValue(value.client,120),budgetCAD:numericValue(value.budgetCAD,0,10_000_000),
    brief:textValue(value.brief,1200),createdAt:safeDate(value.createdAt),updatedAt:safeDate(value.updatedAt),
    items:activeProposal ? activeProposal.items : legacyItems
  };
  if (alternatives.length) {
    project.alternatives = alternatives;
    project.activeAlternativeId = activeAlternativeId;
  }
  project.roomLayouts = Array.isArray(value.roomLayouts) ? value.roomLayouts.slice(0,10).filter((layout) => isRecord(layout) && textValue(layout.id,160) && textValue(layout.name,60) && isRecord(layout.room)).map((layout) => ({
    id:textValue(layout.id,160),name:textValue(layout.name,60),savedAt:safeDate(layout.savedAt),
    room:cleanRoom(layout.room,origin),
    artworkSnapshots:isRecord(layout.artworkSnapshots) ? Object.fromEntries(Object.entries(layout.artworkSnapshots).slice(0,5).map(([key,item]) => [textValue(key,160),cleanArtworkSnapshot(item,origin)]).filter(([key,item]) => key && item)) : {}
  })) : [];
  return project;
}

function cleanRoom(value, origin, depth = 0) {
  const room = isRecord(value) ? value : {};
  const positions = isRecord(room.positions) ? Object.fromEntries(Object.entries(room.positions).slice(0,5).filter(([,pos]) => isRecord(pos) && Number.isFinite(pos.x) && Number.isFinite(pos.y)).map(([key,pos]) => [textValue(key,160),{x:Math.max(0,Math.min(100,pos.x)),y:Math.max(0,Math.min(100,pos.y))}])) : {};
  const snapshots = isRecord(room.artworkSnapshots) ? Object.fromEntries(Object.entries(room.artworkSnapshots).slice(0,5).map(([key,item]) => [textValue(key,160),cleanArtworkSnapshot(item,origin)]).filter(([key,item]) => key && item)) : {};
  return {
    preset:['living','bedroom','dining','office'].includes(room.preset) ? room.preset : 'living',
    wall:/^#[0-9a-fA-F]{6}$/.test(room.wall || '') ? room.wall : '#ded2c3',
    scaleReference:['sofa','console','none'].includes(room.scaleReference) ? room.scaleReference : 'sofa',
    artworkIds:Array.isArray(room.artworkIds) ? [...new Set(room.artworkIds.filter((id) => typeof id === 'string').map((id) => id.slice(0,160)))].slice(0,5) : [],
    wallWidthFt:numericValue(room.wallWidthFt,3,40) ?? 12,
    wallHeightFt:numericValue(room.wallHeightFt,2,20) ?? 8,
    positions,savedLayouts:depth < 2 && Array.isArray(room.savedLayouts) ? room.savedLayouts.slice(0,10).filter((item) => isRecord(item) && textValue(item.id,160) && textValue(item.name,60) && isRecord(item.room)).map((item) => ({id:textValue(item.id,160),name:textValue(item.name,60),savedAt:safeDate(item.savedAt),room:cleanRoom(item.room,origin,depth + 1)})) : [],
    artworkSnapshots:snapshots
  };
}

function cleanGalleryRequest(value, origin) {
  if (!isRecord(value)) return null;
  const id = textValue(value.id,160);
  if (!id) return null;
  const states = ['submitted','confirmed','rejected','cancelled','outcome_unknown','failed'];
  const artwork = cleanArtworkSnapshot(value.artworkSnapshot,origin);
  return {
    id,requestId:textValue(value.requestId,160),receiptId:textValue(value.receiptId,160),
    artworkSnapshot:artwork,mode:['hold_48h','purchase_enquiry','rent_3mo','consultation'].includes(value.mode) ? value.mode : 'purchase_enquiry',
    buyerName:textValue(value.buyerName,120),deliveryCity:textValue(value.deliveryCity,100),
    providerId:textValue(value.providerId,64) || null,providerName:textValue(value.providerName,100) || null,
    projectId:textValue(value.projectId,160),projectName:textValue(value.projectName,120),proposalName:textValue(value.proposalName,100),
    status:states.includes(value.status) ? value.status : 'outcome_unknown',
    message:textValue(value.message,500),createdAt:safeDate(value.createdAt),updatedAt:safeDate(value.updatedAt),
    // Provider action URLs are deliberately not restored from an imported backup.
    statusUrl:'',cancelUrl:''
  };
}

function cleanSettings(value, origin) {
  const settings = isRecord(value) ? value : {};
  const provider = ['mozilla_otari','openrouter','openai','ollama','custom'].includes(settings.provider) ? settings.provider : 'mozilla_otari';
  const defaults = {
    mozilla_otari:{baseUrl:'https://api.otari.ai/api/v1',model:'alibaba/qwen3.8-flash'},
    openrouter:{baseUrl:'https://openrouter.ai/api/v1',model:'openai/gpt-4o-mini'},
    openai:{baseUrl:'https://api.openai.com/v1',model:'gpt-4.1-mini'},
    ollama:{baseUrl:'http://localhost:11434/v1',model:'qwen2.5:7b'},
    custom:{baseUrl:'',model:''}
  }[provider];
  const configuredBase = typeof settings.baseUrl === 'string' && settings.baseUrl.trim() ? safeUrl(settings.baseUrl,origin,true) : '';
  const rawConnections = Array.isArray(settings.providerConnections) ? settings.providerConnections.slice(0,20) : (() => {
    const legacy = {
      id:'legacy-gallery',name:'Saved gallery connection',enabled:true,
      catalogueUrl:settings.catalogueUrl || '',requestApiUrl:settings.holdApiUrl || '',
      framingNetworkUrl:settings.peerNetworkUrl || ''
    };
    return legacy.catalogueUrl || legacy.requestApiUrl || legacy.framingNetworkUrl ? [legacy] : [];
  })();
  const providerConnections = rawConnections.map((item,index) => {
    if (!isRecord(item)) return null;
    const name = textValue(item.name,100);
    const catalogueUrl = safeUrl(item.catalogueUrl,origin,true);
    const requestApiUrl = safeUrl(item.requestApiUrl,origin,true);
    const framingNetworkUrl = safeUrl(item.framingNetworkUrl,origin,true);
    if (!name || (!catalogueUrl && !requestApiUrl && !framingNetworkUrl)) return null;
    const id = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(String(item.id || '')) ? item.id : `provider-${index + 1}`;
    return {id,name,enabled:item.enabled !== false,catalogueUrl,requestApiUrl,framingNetworkUrl};
  }).filter(Boolean);
  return {
    provider,model:textValue(settings.model,160) || defaults.model,
    baseUrl:configuredBase || defaults.baseUrl,
    providerConnections
  };
}

export function createArtzyBackup(data, exportedAt = new Date().toISOString()) {
  if (!isRecord(data)) throw new TypeError('Backup data must be an object.');
  const origin = data.origin || 'https://artzy.invalid';
  const collection = Array.isArray(data.collection) ? data.collection.slice(0,1000).map((item) => cleanCollectionItem(item,origin)).filter((item) => item !== null) : [];
  const projects = Array.isArray(data.projects) ? data.projects.slice(0,100).map((item) => cleanProject(item,origin)).filter(Boolean) : [];
  const galleryRequests = Array.isArray(data.galleryRequests) ? data.galleryRequests.slice(0,100).map((item) => cleanGalleryRequest(item,origin)).filter(Boolean) : [];
  const backup = {
    format:ARTZY_BACKUP_FORMAT,
    version:ARTZY_BACKUP_VERSION,
    exportedAt:safeDate(exportedAt) || new Date().toISOString(),
    data:{
      collection,
      projects,
      galleryRequests,
      room:cleanRoom(data.room,origin),
      preferences:isRecord(data.preferences) ? {
        theme:['light','dark'].includes(data.preferences.theme) ? data.preferences.theme : 'light',
        scale:['small','medium','large'].includes(data.preferences.scale) ? data.preferences.scale : 'medium'
      } : {theme:'light',scale:'medium'},
      settings:cleanSettings(data.settings,origin)
    }
  };
  if ((data.collection?.length || 0) > 1000 || (data.projects?.length || 0) > 100 || (data.galleryRequests?.length || 0) > 100) {
    throw new RangeError('The browser data exceeds artzy backup record limits.');
  }
  if (new TextEncoder().encode(JSON.stringify(backup)).byteLength > MAX_BACKUP_BYTES) {
    throw new RangeError('The backup would exceed the 5 MB import/export limit. Remove older records or artwork details before exporting.');
  }
  return backup;
}

export function parseArtzyBackup(text, origin = 'https://artzy.invalid') {
  if (typeof text !== 'string' || new TextEncoder().encode(text).byteLength > MAX_BACKUP_BYTES) throw new RangeError('Backup file must be no larger than 5 MB.');
  let raw;
  try { raw = JSON.parse(text); } catch { throw new TypeError('This file is not valid JSON.'); }
  if (!isRecord(raw) || raw.format !== ARTZY_BACKUP_FORMAT || raw.version !== ARTZY_BACKUP_VERSION || !isRecord(raw.data)) {
    throw new TypeError('This is not a supported artzy backup file.');
  }
  const data = raw.data;
  if (!Array.isArray(data.collection) || !Array.isArray(data.projects) || !Array.isArray(data.galleryRequests) || !isRecord(data.room)) {
    throw new TypeError('The backup is missing required artzy data sections.');
  }
  if (data.collection.length > 1000 || data.projects.length > 100 || data.galleryRequests.length > 100) throw new RangeError('The backup contains more records than artzy supports.');
  const collection = data.collection.map((item) => cleanCollectionItem(item,origin)).filter((item) => item !== null);
  const projects = data.projects.map((item) => cleanProject(item,origin)).filter(Boolean);
  const galleryRequests = data.galleryRequests.map((item) => cleanGalleryRequest(item,origin)).filter(Boolean);
  const preferences = isRecord(data.preferences) ? {
    theme:['light','dark'].includes(data.preferences.theme) ? data.preferences.theme : 'light',
    scale:['small','medium','large'].includes(data.preferences.scale) ? data.preferences.scale : 'medium'
  } : {theme:'light',scale:'medium'};
  return {collection,projects,galleryRequests,room:cleanRoom(data.room,origin),preferences,settings:cleanSettings(data.settings,origin)};
}
