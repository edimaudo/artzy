import { fetchCatalogue, getArtworkById, hasConfirmedRentalOffer } from '../data/catalogue.js';
import { getGuide } from '../data/guides.js';
import { sanitizeArtworkImageUrl } from '../data/catalogue.js';
import { getSettings, getProjects, saveProjects, getRoomState, saveRoomState } from './storage.js';
import { validateSchema } from './schema.js';
import { getOrCreateProposalRecord } from './projects.js';
import { getCatalogueConnections, getGalleryRequestEndpoint, findProviderConnection } from './providers.js';

export class ActionReviewCancelled extends Error {
  constructor() { super('The proposed action was declined.'); this.name = 'ActionReviewCancelled'; }
}

const objectSchema = (properties, required = []) => ({ type:'object', properties, required, additionalProperties:false });
const text = (description, minLength = 0, maxLength = 500) => ({ type:'string', description, maxLength, ...(minLength ? {minLength} : {}) });
const number = (description, minimum = 0) => ({ type:'number', description, minimum });

export const ACTION_DEFINITIONS = {
  search_local_artworks: {
    effect:'read',
    description:'Search the Canadian artwork catalogue by city, style, medium, purchase price, exact width and height ranges, catalogue colour palette and confirmed rental eligibility.',
    schema: objectSchema({
      city:text('Canadian city'), style:text('Artwork style'), medium:text('Artwork medium'),
      max_price:number('Maximum purchase price in CAD'), max_rental_monthly_cad:number('Maximum monthly rental price in CAD'), min_width_in:number('Minimum artwork width in inches'),
      max_width_in:number('Maximum artwork width in inches'), min_height_in:number('Minimum artwork height in inches'), max_height_in:number('Maximum artwork height in inches'), palette:{type:'string',enum:['blue','green','earth','neutral','red','yellow','pink','monochrome','multicolour','warm','cool'],description:'Catalogue-supplied colour palette tag.'}, rent_eligible:{type:'boolean',description:'Only include works confirmed as eligible for rental.'},
      q:text('Optional text query')
    })
  },
  get_art_collecting_guide: {
    effect:'read', description:'Retrieve general art collecting education about mediums, framing, care or rent-to-own terms.',
    schema:objectSchema({topic:{type:'string',enum:['mediums','framing','care','rent','canadian_art','indigenous_art'],description:'Guide topic'}},['topic'])
  },
  stage_room_mockup: {
    effect:'write', description:'Update the selected artwork in the room visualizer using the chosen room, wall colour and scale reference.',
    schema:objectSchema({artwork_id:text('Catalogue artwork ID',1,160),room_preset:{type:'string',enum:['living','bedroom','dining','office']},wall_hex_color:{type:'string',description:'Six-digit hexadecimal wall colour',pattern:'^#[0-9a-fA-F]{6}$'},scale_reference:{type:'string',enum:['sofa','console','none']}},['artwork_id','room_preset','wall_hex_color','scale_reference'])
  },
  add_to_proposal_or_cart: {
    effect:'write', description:'Save an artwork and its selected three-month rental or purchase option to the visitor’s private acquisition selection in this browser.',
    schema:objectSchema({artwork_id:text('Catalogue artwork ID',1),mode:{type:'string',enum:['rent_3mo','purchase']}},['artwork_id','mode'])
  },
  confirm_artwork_hold: {
    effect:'irreversible', description:'Request a 48-hour artwork hold, a confirmed three-month rental, or a virtual studio consultation from the artwork provider. Requires the buyer’s name and delivery city. This does not place an order or take payment; the request is complete only when the provider returns a verifiable receipt.',
    schema:objectSchema({artwork_id:text('Catalogue artwork ID',1,160),mode:{type:'string',enum:['hold_48h','rent_3mo','consultation']},buyer_name:text('Buyer name',1,120),delivery_city:text('Delivery city',1,100)},['artwork_id','mode','buyer_name','delivery_city'])
  }
};

function applyFilters(args, endpoint, signal) {
  const filters = {
    city:args.city || '', style:args.style || '', medium:args.medium || '',
    max_price:args.max_price ?? '', max_rental_monthly_cad:args.max_rental_monthly_cad ?? '', min_width_in:args.min_width_in ?? '',
    max_width_in:args.max_width_in ?? '', min_height_in:args.min_height_in ?? '', max_height_in:args.max_height_in ?? '', palette:args.palette || '', rent_eligible:args.rent_eligible === true,
    q:args.q || ''
  };
  return fetchCatalogue(filters, endpoint, {signal});
}

export class SiteActions {
  constructor({ getCurrentArtworkId, getSelectedMode, getArtwork, reviewAction, applyRoomUpdate, notify }) {
    this.getCurrentArtworkId = getCurrentArtworkId;
    this.getSelectedMode = getSelectedMode;
    this.getArtwork = getArtwork || ((id) => getArtworkById(id));
    this.reviewAction = reviewAction;
    this.applyRoomUpdate = applyRoomUpdate;
    this.notify = notify;
    this.handlers = {
      search_local_artworks: this.searchLocalArtworks.bind(this),
      get_art_collecting_guide: this.getArtCollectingGuide.bind(this),
      stage_room_mockup: this.stageRoomMockup.bind(this),
      add_to_proposal_or_cart: this.addToAcquisition.bind(this),
      confirm_artwork_hold: this.confirmArtworkHold.bind(this)
    };
  }

  list() {
    return Object.entries(ACTION_DEFINITIONS).map(([name, definition]) => ({ name, ...definition }));
  }

  async execute(name, args, { skipReview = false, source = 'user', signal:parentSignal, timeoutMs:timeoutOverride } = {}) {
    const definition = ACTION_DEFINITIONS[name];
    const handler = this.handlers[name];
    if (!definition || !handler) throw new Error(`Unknown site action: ${name}`);
    validateSchema(args, definition.schema, name);
    if (definition.effect !== 'read' && !skipReview) {
      const approved = await this.reviewAction({ name, effect:definition.effect, args, source });
      if (!approved) return { status:'declined', message:'The action was not applied.' };
    }
    const defaultTimeoutMs = definition.timeoutMs || (definition.effect === 'irreversible' ? 20000 : 12000);
    const timeoutMs = Number.isFinite(timeoutOverride)
      ? Math.max(1, Math.min(defaultTimeoutMs, timeoutOverride))
      : defaultTimeoutMs;
    const controller = new AbortController();
    const abortFromParent = () => controller.abort(parentSignal?.reason || new DOMException('Action cancelled.','AbortError'));
    parentSignal?.addEventListener('abort',abortFromParent,{once:true});
    if (parentSignal?.aborted) abortFromParent();
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => handler(args,{signal:controller.signal})),
        new Promise((_,reject) => { timer = setTimeout(() => { controller.abort(new DOMException('Action timed out.','TimeoutError')); const error = new Error('The action timed out.'); error.code = 'ACTION_TIMEOUT'; reject(error); },timeoutMs); })
      ]);
      return { status: result.status || 'succeeded', ...result };
    } catch (error) {
      if (error.code === 'ACTION_TIMEOUT' || controller.signal.reason?.name === 'TimeoutError') {
        const uncertain = definition.effect !== 'read';
        return {status:uncertain ? 'unknown' : 'failed',...(args.request_id ? {requestId:args.request_id} : {}),message:uncertain ? 'The action timed out after it began. Its outcome is unknown. Check the destination before trying again.' : 'The read request timed out. No automatic retry was made.'};
      }
      throw error;
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort',abortFromParent);
    }
  }

  async searchLocalArtworks(args, {signal} = {}) {
    const settings = getSettings();
    const records = await applyFilters(args, getCatalogueConnections(settings), signal);
    return { status:'succeeded', count:records.length, artworks:records };
  }

  async getArtCollectingGuide({ topic }) {
    const guide = getGuide(topic);
    if (!guide) return { status:'failed', message:'That guide topic is not available.' };
    return { status:'succeeded', guide };
  }

  async stageRoomMockup(args) {
    const artwork = this.getArtwork(args.artwork_id);
    if (!artwork) return { status:'failed', message:'The artwork ID is not in the current catalogue.' };
    if (!/^#[0-9a-fA-F]{6}$/.test(args.wall_hex_color)) return { status:'failed', message:'Wall colour must be a six-digit hexadecimal value.' };
    const currentRoom = getRoomState();
    const artworkIds = Array.isArray(currentRoom.artworkIds) ? [...new Set(currentRoom.artworkIds)] : [];
    if (!artworkIds.includes(artwork.id) && artworkIds.length >= 5) {
      return {status:'failed',message:'The room preview already contains five artworks. Remove one before adding another.'};
    }
    if (!artworkIds.includes(artwork.id)) artworkIds.push(artwork.id);
    const snapshot = {
      title:artwork.title,artist:artwork.artist || null,medium:artwork.medium || null,
      dimensions:artwork.dimensions || null,city:artwork.city || null,source:artwork.source || null,
      imageUrl:sanitizeArtworkImageUrl(artwork.imageUrl),imageClass:artwork.imageUrl ? null : 'image-unavailable',
      priceCAD:artwork.priceCAD ?? null,tradePriceCAD:artwork.tradePriceCAD ?? null,
      rentEligible:artwork.rentEligible === true,rental:artwork.rental || null,
      availability:artwork.availability || null,provenance:artwork.provenance || null,
      sourceUrl:artwork.sourceUrl || null,externalReference:artwork.externalReference === true,priceCheckedAt:artwork.priceCheckedAt || null,artistCountry:artwork.artistCountry || null,
      providerId:artwork.providerId || null,providerName:artwork.providerName || null,providerArtworkId:artwork.providerArtworkId || artwork.id,
      artistBackground:artwork.artistBackground || null,movement:artwork.movement || null,
      technique:artwork.technique || null,palette:artwork.palette || [],sample:artwork.sample === true
    };
    const room = {
      ...currentRoom,
      preset:args.room_preset,
      wall:args.wall_hex_color,
      scaleReference:args.scale_reference,
      artworkIds:artworkIds.slice(0,5),
      artworkSnapshots:{...(currentRoom.artworkSnapshots || {}),[artwork.id]:snapshot}
    };
    const saved = await saveRoomState(room);
    if (!saved) return {status:'failed',message:'The room preview could not be saved in this browser. Check IndexedDB availability and try again.'};
    this.applyRoomUpdate(room);
    return { status:'succeeded', message:`Room preview updated for ${artwork.title}.`, room };
  }

  async addToAcquisition({ artwork_id, mode }) {
    const artwork = this.getArtwork(artwork_id);
    if (!artwork) return { status:'failed', message:'The artwork ID is not in the current catalogue.' };
    if (mode === 'rent_3mo' && !hasConfirmedRentalOffer(artwork)) return {status:'failed',message:'This artwork does not have confirmed rental eligibility and a monthly rental rate. Choose purchase or contact the artwork provider.'};
    const projects = getProjects();
    const {proposal,changed} = getOrCreateProposalRecord(projects);
    if (!proposal) return {status:'failed',message:'The acquisition selection could not be created.'};
    const identity = `${artwork.providerId || ''}:${artwork.id}`;
    const existing = proposal.items.find((item) => `${item.providerId || item.artworkSnapshot?.providerId || ''}:${item.artworkId}` === identity);
    const snapshot = {
      title:artwork.title,artist:artwork.artist || null,artistCountry:artwork.artistCountry || null,
      medium:artwork.medium || null,dimensions:artwork.dimensions || null,city:artwork.city || null,
      priceCAD:artwork.priceCAD ?? null,tradePriceCAD:artwork.tradePriceCAD ?? null,
      imageUrl:sanitizeArtworkImageUrl(artwork.imageUrl),sourceUrl:artwork.sourceUrl || null,
      externalReference:artwork.externalReference === true,priceCheckedAt:artwork.priceCheckedAt || null,
      rental:artwork.rental || null,rentEligible:artwork.rentEligible === true,availability:artwork.availability || null,
      provenance:artwork.provenance || null,artistBackground:artwork.artistBackground || null,
      movement:artwork.movement || null,technique:artwork.technique || null,source:artwork.source || null,
      providerId:artwork.providerId || null,providerName:artwork.providerName || null,
      providerArtworkId:artwork.providerArtworkId || artwork.id,sample:artwork.sample === true
    };
    if (existing) { existing.mode = mode; existing.artworkSnapshot = snapshot; }
    else proposal.items.push({artworkId:artwork.id,providerId:artwork.providerId || null,mode,addedAt:new Date().toISOString(),artworkTitle:artwork.title,artworkSnapshot:snapshot});
    const saved = await saveProjects(projects);
    if (!saved) return {status:'failed',message:'The acquisition selection could not be saved in this browser. Check IndexedDB availability and try again.'};
    return {status:'succeeded',message:`${artwork.title} added to your acquisition selection.`,selectionId:proposal.id,selectionName:'Acquisition selection',mode, migratedLegacyRecords:changed};
  }

  async confirmArtworkHold(args, {signal} = {}) {
    const settings = getSettings();
    const artwork = this.getArtwork(args.artwork_id);
    if (!artwork) return { status:'failed', message:'The artwork ID is not in the current catalogue.' };
    if (artwork.sample === true || artwork.externalReference === true) return {status:'unavailable',message:'Open the source listing to request this artwork. It is not connected to a request service in artzy.'};
    if (args.mode === 'rent_3mo' && !hasConfirmedRentalOffer(artwork)) return {status:'failed',message:'This artwork does not have confirmed rental eligibility and a monthly rental rate. No rental request was sent.'};
    const provider = findProviderConnection(settings,artwork.providerId);
    const serviceUrl = getGalleryRequestEndpoint(settings,artwork);
    if (!serviceUrl) {
      return { status:'unavailable', message:`${provider?.name || artwork.providerName || 'The artwork source'} has no artwork request service configured. No hold, rental, purchase enquiry or consultation was created.` };
    }
    let target;
    try { target = new URL(serviceUrl); } catch { return { status:'failed', message:'The configured artwork request URL is invalid.' }; }
    if (target.username || target.password || target.hash || target.search) return {status:'failed',message:'The provider request URL cannot contain credentials, query strings or fragments.'};
    const localHttp = target.protocol === 'http:' && ['localhost','127.0.0.1'].includes(target.hostname);
    if (target.protocol !== 'https:' && !localHttp) return {status:'failed',message:'The provider request service must use HTTPS, except for localhost development.'};
    const requestId = crypto.randomUUID();
    let response;
    try {
      response = await fetch(target, {
        method:'POST', credentials:'omit', redirect:'error', signal, headers:{'Content-Type':'application/json','Accept':'application/json','Idempotency-Key':requestId},
        body:JSON.stringify({...args, artwork_id:artwork.providerArtworkId || artwork.id, ...(artwork.providerId ? {provider_id:artwork.providerId} : {}), ...(provider?.name ? {provider_name:provider.name} : {}), request_id:requestId})
      });
    } catch {
      return { status:'unknown', requestId, message:'The connection ended after the request was sent. The outcome is unknown. Check with the provider before trying again.' };
    }
    if (!response.ok) return response.status >= 500
      ? {status:'unknown',requestId,message:`The provider service returned ${response.status} after the request was sent. The outcome is unknown; it may have processed the request. Check the destination before trying again.`}
      : { status:'failed', requestId, message:`The provider service returned ${response.status}. No success receipt was received.` };
    let receipt;
    try { receipt = await response.json(); } catch { return { status:'unknown', requestId, message:'The provider responded, but no readable confirmation receipt was returned. Check with the provider before trying again.' }; }
    if (!receipt || typeof receipt.receipt_id !== 'string' || !receipt.receipt_id.trim()) return { status:'unknown', requestId, message:'The service responded without a verifiable receipt. Check with the provider before trying again.' };
    const knownStatus = ['received','submitted','pending','confirmed','accepted','booked','rejected','declined','unavailable','cancelled','canceled'].includes(String(receipt.status || '').toLowerCase());
    return { status:'succeeded', requestId, providerId:artwork.providerId || null, providerName:provider?.name || artwork.providerName || 'Artwork provider', serviceUrl, message:`${provider?.name || artwork.providerName || 'the artwork provider'} received the request. Receipt: ${receipt.receipt_id}`, receipt:{
      receipt_id:receipt.receipt_id,
      ...(knownStatus ? {status:String(receipt.status).toLowerCase()} : {}),
      ...(typeof receipt.status_url === 'string' ? {status_url:receipt.status_url} : {}),
      ...(typeof receipt.cancel_url === 'string' ? {cancel_url:receipt.cancel_url} : {}),
      ...(typeof receipt.message === 'string' ? {message:receipt.message.slice(0,500)} : {})
    } };
  }
}
