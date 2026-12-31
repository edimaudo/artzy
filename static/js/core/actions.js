import { fetchCatalogue, getArtworkById, hasConfirmedRentalOffer, sanitizeArtworkImageUrl } from '../data/catalogue.js';
import { getGuide } from '../data/guides.js';
import { getAcquisitionSelection, saveAcquisitionSelection } from './storage.js';
import { validateSchema } from './schema.js';

export class ActionReviewCancelled extends Error {
  constructor() { super('The proposed action was declined.'); this.name = 'ActionReviewCancelled'; }
}

const objectSchema = (properties, required = []) => ({type:'object',properties,required,additionalProperties:false});
const text = (description, minLength = 0, maxLength = 500) => ({type:'string',description,maxLength,...(minLength ? {minLength} : {})});
const number = (description, minimum = 0) => ({type:'number',description,minimum});

export const ACTION_DEFINITIONS = {
  search_local_artworks: {
    effect:'read',
    description:'Search artzy’s built-in Canadian artwork discovery catalogue and source-linked sales listings.',
    schema:objectSchema({
      q:text('Title, artist or medium query'),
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
  get_art_collecting_guide: {
    effect:'read',
    description:'Retrieve an article from artzy’s learning library.',
    schema:objectSchema({topic:{type:'string',enum:['canadian_art','group_seven','inuit_art','indigenous_art','mediums','prints','care','lighting','provenance','buying','rent'],description:'Article identifier.'}},['topic'])
  },
  save_acquisition_selection: {
    effect:'write',
    description:'Save a source-listed artwork and selected purchase or confirmed three-month rental option to this browser.',
    schema:objectSchema({artwork_id:text('Artwork ID',1),mode:{type:'string',enum:['rent_3mo','purchase']}},['artwork_id','mode'])
  }
};

export class SiteActions {
  constructor({getArtwork,reviewAction,notify}) {
    this.getArtwork = getArtwork || ((id) => getArtworkById(id));
    this.reviewAction = reviewAction;
    this.notify = notify;
    this.handlers = {
      search_local_artworks:this.searchLocalArtworks.bind(this),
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
    if (definition.effect !== 'read' && !skipReview) {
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
    const records = await fetchCatalogue(filters,'',{signal,page:1,mode:'all'});
    return {status:'succeeded',count:records.length,total:records.total ?? records.length,artworks:records};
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
