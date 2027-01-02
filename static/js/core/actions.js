import { fetchCatalogue, getArtworkById, hasConfirmedRentalOffer, sanitizeArtworkImageUrl } from '../data/catalogue.js';
import { findCuratedArtists, fetchArtistDirectoryPage, mergeArtistRecords, artistAssistantRecord, filterDirectoryArtists, findNamedArtistRecords } from '../data/artists.js?v=20270102-recovery-v22';
import { getGuide, GUIDE_GROUPS } from '../data/guides.js';
import { getCollection, getAcquisitionSelection, saveAcquisitionSelection } from './storage.js';
import { validateSchema } from './schema.js';

export class ActionReviewCancelled extends Error {
  constructor() { super('The proposed action was declined.'); this.name = 'ActionReviewCancelled'; }
}

const objectSchema = (properties, required = []) => ({type:'object',properties,required,additionalProperties:false});
const text = (description, minLength = 0, maxLength = 500) => ({type:'string',description,maxLength,...(minLength ? {minLength} : {})});
export const APP_HELP = {
  home:'Home (/) introduces artzy and selected works; use the top navigation to access the other sections.',
  artists:'Artists (/artists) searches names, places, materials and artistic practice. Profiles include available background, featured work and source links. Load more artists retrieves further directory results.',
  marketplace:'Marketplace (/marketplace) searches by artist, title or medium. Explore selects All artwork, Sales listings or Public collection works. Filters include artist location, style, medium, maximum CAD price, width and height in inches, dominant colour and rental availability. Load more artworks retrieves additional records. Heart saves a work; Explore artwork opens Art Studio. Public collection records are not for sale.',
  studio:'Art Studio (/artwork/{id}) displays artwork details, source link, curator perspective and available acquisition information. Ask artzy about this artwork opens the chat with its selected context. Save to collection uses the heart. For a sales listing, choose Purchase or a confirmed 3-month rental and Save acquisition option. This saves an option locally, not a purchase, reservation, payment or rental contract.',
  learn:'Learn about art (/learn) offers searchable articles about history, materials and techniques, display and care, and collecting and buying. Open a guide to read its article and source references.',
  collection:'My collection (/collection) lists saved artworks and saved acquisition options. Use the heart again to remove a saved artwork, Review artwork to reopen a saved option, and Remove option to remove it. Backup and restore is in My collection: Export artzy backup downloads a JSON file; Restore from backup imports a previously exported file.',
  assistant:'Ask artzy opens from its launcher on every page. It can answer questions about the app, catalogue, artists, learning guides and acquisition options; an approved local save may save an acquisition option. Settings is inside the chat header: select Mozilla Otari, OpenRouter, OpenAI, Local Ollama or a custom OpenAI-compatible endpoint; set model, base URL and key as required, then Test connection and Save settings. Clear API key removes the key. Never ask the visitor to paste a key in chat.',
  preferences:'The main header offers Light/Dark theme and Small/Medium/Large text controls.',
  learningTopics:GUIDE_GROUPS.map(group=>({section:group.title,topics:group.topics.map(({id,label})=>({id,label}))}))
};

function assistantArtworkRecord(artwork) {
  if (!artwork) return null;
  const fields = ['id','title','artist','medium','yearCreated','dimensions','dimensionsText','city','technique','movement','availability','providerName','source','sourceUrl','artistProfileUrl','artistBackground','artworkNote','recordType','isForSale','priceCAD','rental','rentEligible'];
  return {...Object.fromEntries(fields.filter(key=>artwork[key] != null).map(key=>[key,artwork[key]])),confirmedRental:hasConfirmedRentalOffer(artwork)};
}

const number = (description, minimum = 0) => ({type:'number',description,minimum});

export const ACTION_DEFINITIONS = {
  search_local_artworks: {
    effect:'read',
    description:'Search the same dynamic Marketplace catalogue, including source-linked sales listings and public collection records.',
    schema:objectSchema({
      q:text('Title, artist or medium query'),
      mode:{type:'string',enum:['all','listings','collection'],description:'Marketplace Explore mode'},
      city:text('Artist city when supplied by a sale listing'),
      style:text('Artwork style when supplied by a sale listing'),
      medium:text('Artwork medium'),
      max_price:number('Maximum sale-listing price in CAD'),
      min_width_in:number('Minimum width in inches'),
      max_width_in:number('Maximum width in inches'),
      min_height_in:number('Minimum height in inches'),
      max_height_in:number('Maximum height in inches'),
      palette:{type:'string',enum:['blue','green','earth','neutral','red','yellow','pink','monochrome','multicolour','warm','cool']},
      rent_eligible:{type:'boolean',description:'Only include sales listings with confirmed rental terms.'}
    })
  },
  search_local_artists: {
    effect:'read',
    description:'Search the actual artzy Artists directory for artist names, locations, practices, biographies, source links and featured works, including curated profiles and public collection artists. Use this for questions about an artist.',
    schema:objectSchema({q:text('Artist name, surname, or location / practice query',1,160)},['q'])
  },
  get_artwork_details: {
    effect:'read',
    description:'Look up an artwork by ID in the current app, including a work already selected in Art Studio. Retrieve factual details, source, pricing and confirmed rental information.',
    schema:objectSchema({artwork_id:text('Artwork ID from the current page or catalogue results',1)},['artwork_id'])
  },
  get_my_collection: {
    effect:'read',
    description:'Read saved artworks and acquisition options in this browser. Use ONLY when the visitor explicitly asks about their own saved items; never for generic app help. Requires visitor approval before sharing with the selected AI provider.',
    schema:objectSchema({section:{type:'string',enum:['all','artworks','acquisition'],description:'Saved items requested'},page:{type:'integer',minimum:1,description:'Page of up to 20 records; defaults to 1'}})
  },
  get_art_collecting_guide: {
    effect:'read',
    description:'Retrieve an article from artzy’s learning library.',
    schema:objectSchema({topic:{type:'string',enum:GUIDE_GROUPS.flatMap(group=>group.topics.map(topic=>topic.id)),description:'Article identifier.'}},['topic'])
  },
  save_acquisition_selection: {
    effect:'write',
    description:'Save a source-listed artwork and selected purchase or confirmed three-month rental option to this browser.',
    schema:objectSchema({artwork_id:text('Artwork ID',1),mode:{type:'string',enum:['rent_3mo','purchase']}},['artwork_id','mode'])
  }
};

export class SiteActions {
  constructor({getArtwork,getDirectoryArtists = () => [],reviewAction,notify}) {
    this.getArtwork = getArtwork || ((id) => getArtworkById(id));
    this.getDirectoryArtists = getDirectoryArtists;
    this.reviewAction = reviewAction;
    this.notify = notify;
    this.handlers = {
      search_local_artworks:this.searchLocalArtworks.bind(this),
      search_local_artists:this.searchLocalArtists.bind(this),
      get_artwork_details:this.getArtworkDetails.bind(this),
      get_my_collection:this.getMyCollection.bind(this),
      get_art_collecting_guide:this.getArtCollectingGuide.bind(this),
      save_acquisition_selection:this.saveAcquisitionSelection.bind(this)
    };
  }

  list() { return Object.entries(ACTION_DEFINITIONS).map(([name,definition]) => ({name,...definition})); }

  async execute(name,args,{skipReview = false,source = 'user',signal:parentSignal,timeoutMs:timeoutOverride} = {}) {
    const definition = ACTION_DEFINITIONS[name];
    const handler = this.handlers[name];
    if (!definition || !handler) throw new Error(`Unknown site action: ${name}`);
    validateSchema(args,definition.schema,name);
    if ((definition.effect !== 'read' || name === 'get_my_collection') && !skipReview) {
      const approved = await this.reviewAction({name,effect:definition.effect,args,source});
      if (!approved) return {status:'declined',message:'The action was not applied.'};
    }
    const timeoutMs = Number.isFinite(timeoutOverride) ? Math.max(1,Math.min(15000,timeoutOverride)) : 12000;
    const controller = new AbortController();
    const abortFromParent = () => controller.abort(parentSignal?.reason || new DOMException('Action cancelled.','AbortError'));
    parentSignal?.addEventListener('abort',abortFromParent,{once:true});
    if (parentSignal?.aborted) abortFromParent();
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => handler(args,{signal:controller.signal})),
        new Promise((_,reject) => {timer = setTimeout(() => {controller.abort(new DOMException('Action timed out.','TimeoutError')); reject(new Error('The action timed out.'));},timeoutMs);})
      ]);
      return {status:result.status || 'succeeded',...result};
    } catch (error) {
      if (controller.signal.reason?.name === 'TimeoutError') return {status:definition.effect === 'read' ? 'failed' : 'unknown',message:definition.effect === 'read' ? 'The search timed out. Try a more specific query.' : 'The local save did not return a result. Check the collection before trying again.'};
      throw error;
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort',abortFromParent);
    }
  }

  async searchLocalArtworks(args,{signal} = {}) {
    const filters = {
      q:args.q || '',city:args.city || '',style:args.style || '',medium:args.medium || '',
      max_price:args.max_price ?? '',min_width_in:args.min_width_in ?? '',max_width_in:args.max_width_in ?? '',
      min_height_in:args.min_height_in ?? '',max_height_in:args.max_height_in ?? '',palette:args.palette || '',
      rent_eligible:args.rent_eligible === true
    };
    const records = await fetchCatalogue(filters,'',{signal,page:1,mode:args.mode || 'all'});
    return {status:'succeeded',count:records.length,total:records.total ?? records.length,artworks:records};
  }

  async searchLocalArtists({q},{signal} = {}) {
    const curated = findCuratedArtists(q);
    const cached = filterDirectoryArtists(this.getDirectoryArtists(),q);
    const exactProfiles = findNamedArtistRecords(q,this.getDirectoryArtists());
    if (exactProfiles.length) return {status:'succeeded',count:exactProfiles.length,artists:exactProfiles,hasMore:false,scope:'matched directory profiles'};
    let remote = [], sourceAvailable = false, hasMore = false;
    // A named curated or already-loaded profile is usable even when the public
    // collection feed is temporarily unavailable.
    try {
      const page = await fetchArtistDirectoryPage(q,{pageSize:12,signal});
      remote = Array.isArray(page.artists) ? page.artists : [];
      sourceAvailable = page.sourceAvailable !== false;
      hasMore = page.hasMore === true;
    } catch (error) {
      if (signal?.aborted && !curated.length && !cached.length) throw error;
    }
    const artists = mergeArtistRecords([...curated,...cached,...remote]).slice(0,12).map(artistAssistantRecord);
    return {status:'succeeded',count:artists.length,artists,sourceAvailable,hasMore,
      ...(sourceAvailable ? {} : {note:'Public collection lookup unavailable; matching locally available artist profiles are included.'})};
  }

  async getArtworkDetails({artwork_id}) {
    const artwork = assistantArtworkRecord(this.getArtwork(artwork_id));
    return artwork ? {status:'succeeded',artwork} : {status:'failed',message:'This artwork is not in the loaded catalogue or saved records. Search the marketplace by title or artist.'};
  }

  async getMyCollection({section = 'all',page = 1}) {
    const allArtworks = section === 'acquisition' ? [] : getCollection().map(item=>typeof item === 'string' ? this.getArtwork(item) : item).filter(Boolean);
    const allOptions = section === 'artworks' ? [] : getAcquisitionSelection();
    const start = (page-1)*20, end = start+20;
    return {status:'succeeded',page,artworkCount:allArtworks.length,acquisitionCount:allOptions.length,
      hasMore:Math.max(allArtworks.length,allOptions.length)>end,
      savedArtworks:allArtworks.slice(start,end).map(assistantArtworkRecord),
      savedAcquisitionOptions:allOptions.slice(start,end).map(item=>({mode:item.mode,artwork:assistantArtworkRecord(item.artworkSnapshot ? {id:item.artworkId,...item.artworkSnapshot} : this.getArtwork(item.artworkId)),title:item.artworkTitle})),
      note:'Saved records are local snapshots, not proof of current availability or completed transactions.'};
  }

  async getArtCollectingGuide({topic}) {
    const guide = getGuide(topic);
    return guide ? {status:'succeeded',guide} : {status:'failed',message:'That article is not available.'};
  }

  async saveAcquisitionSelection({artwork_id,mode}) {
    const artwork = this.getArtwork(artwork_id);
    if (!artwork) return {status:'failed',message:'The artwork is not in the current catalogue.'};
    if (artwork.isForSale === false || artwork.recordType === 'collection') return {status:'failed',message:'This is a public collection record, not a sales listing. It can be saved to My collection instead.'};
    if (mode === 'rent_3mo' && !hasConfirmedRentalOffer(artwork)) return {status:'failed',message:'The listing does not supply confirmed three-month rental terms.'};
    const selection = getAcquisitionSelection();
    const existing = selection.find((item) => item.artworkId === artwork.id);
    const snapshot = {
      title:artwork.title,artist:artwork.artist || null,medium:artwork.medium || null,
      yearCreated:artwork.yearCreated || null,dimensions:artwork.dimensions || null,
      dimensionsText:artwork.dimensionsText || null,city:artwork.city || null,
      priceCAD:artwork.priceCAD ?? null,imageUrl:sanitizeArtworkImageUrl(artwork.imageUrl),
      sourceUrl:artwork.sourceUrl || null,source:artwork.source || null,
      recordType:artwork.recordType || 'listing',isForSale:artwork.isForSale !== false,
      rental:artwork.rental || null,rentEligible:artwork.rentEligible === true,
      artworkNote:artwork.artworkNote || null
    };
    if (existing) Object.assign(existing,{mode,artworkTitle:artwork.title,artworkSnapshot:snapshot,updatedAt:new Date().toISOString()});
    else selection.push({artworkId:artwork.id,mode,addedAt:new Date().toISOString(),artworkTitle:artwork.title,artworkSnapshot:snapshot});
    const saved = await saveAcquisitionSelection(selection);
    return saved
      ? {status:'succeeded',message:`${artwork.title} saved to your acquisition options.`,mode}
      : {status:'failed',message:'The acquisition option could not be saved in this browser.'};
  }
}
