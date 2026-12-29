import { REFERENCE_ARTWORKS, fetchCatalogue, getArtworkById, dimensionsLabel, sanitizeArtworkImageUrl, hasConfirmedRentalOffer } from './data/catalogue.js';
import { ARTIST_PROFILES } from './data/artists.js';
import { getGuide, GUIDE_GROUPS } from './data/guides.js';
import { SiteActions, ACTION_DEFINITIONS } from './core/actions.js';
import { ArtzyAgentRuntime } from './core/agent-runtime.js';
import { PeerNetworkClient } from './core/peer-network.js';
import { ensureProjectAlternatives, syncActiveProposal, getOrCreateProposalRecord } from './core/projects.js';
import { calculateRoomLayout, moveRoomArtwork, detectRoomLayoutCollisions } from './core/room-layout.js';
import { buildGalleryRequestRecord, refreshGalleryRequest, cancelGalleryRequest } from './core/gallery-requests.js';
import { createArtzyBackup, parseArtzyBackup } from './core/backup.js';
import { getProviderDefaults, getActiveProvider, isProviderReady, chatCompletion } from './core/router.js';
import { initializeStorage, flushStorageWrites, getStorageStatus, getPreferences, savePreferences, getSettings, saveSettings, clearProviderCredentials, getCollection, saveCollection, getProjects, saveProjects, getGalleryRequests, saveGalleryRequests, getRoomState, saveRoomState } from './core/storage.js';

// Hydrate the origin-local IndexedDB before any synchronous UI reads occur.
const initialStorageStatus = await initializeStorage();
import { getProviderConnections, getFramingProviders, getGalleryRequestEndpoint } from './core/providers.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

let currentCatalogue = [...REFERENCE_ARTWORKS];
let currentArtwork = null;
let acquisitionMode = 'rent_3mo';
let activeView = 'artists';
const SESSION_CHAT_KEY = 'artzy.v1.session-chat';
const SESSION_ARTWORK_KEY = 'artzy.v1.session-artwork';
function readSessionChatHistory() {
  try {
    const value = JSON.parse(globalThis.sessionStorage?.getItem(SESSION_CHAT_KEY) || '[]');
    if (!Array.isArray(value)) return [];
    return value.filter((item) => item && ['user','assistant'].includes(item.role) && typeof item.content === 'string')
      .slice(-20).map((item) => ({role:item.role,content:item.content.slice(0,6000)}));
  } catch { return []; }
}
function persistSessionChatHistory() {
  try { globalThis.sessionStorage?.setItem(SESSION_CHAT_KEY, JSON.stringify(chatHistory.slice(-20))); }
  catch { /* Conversation remains available in memory when tab storage is unavailable. */ }
}
function readSessionArtworkId() {
  try { return globalThis.sessionStorage?.getItem(SESSION_ARTWORK_KEY) || ''; }
  catch { return ''; }
}
let chatHistory = readSessionChatHistory();
let executionEvents = [];
let pendingReview = null;
let reviewResolve = null;
let toastTimer = null;
let currentFilters = {};

function getCurrentAcquisitionSelection(create = false) {
  const projects = getProjects();
  const {proposal,changed} = getOrCreateProposalRecord(projects,{create});
  if (!proposal) return null;
  if (changed) saveProjects(projects);
  return proposal;
}

const artActions = new SiteActions({
  getCurrentArtworkId:() => currentArtwork?.id || null,
  getSelectedMode:() => acquisitionMode,
  getArtwork:(id) => findArtwork(id),
  reviewAction:showActionReview,
  applyRoomUpdate:applyRoomState,
  notify:showToast
});

window.__artzySiteActions = artActions;

// First-party UI initialization must never depend on publication endpoints.
// A public manifest can be unavailable during deployment or configuration; that
// must not prevent navigation, search, settings or other local interactions.
// Seed the runtime with the same local action definitions synchronously, then
// replace them with the published registerActions module if it loads correctly.
let actionManifest = { peer_policy:{mode:'open',deny_origins:[]}, networks:[{name:'artzy',front_man:'gallery_curator'}], linking:{protocol:'nsdeploy-link/v1',imports:[{network:'artzy',reference:'framing_logistics_network',callers:['gallery_curator'],status:'pending'}]} };
const actionManifestPromise = (async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(),4000);
  try {
    const response = await fetch('/agent-manifest.json',{credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal,headers:{Accept:'application/json'}});
    if (!response.ok) throw new Error(`Public agent manifest returned ${response.status}.`);
    const manifest = await response.json();
    if (manifest.actions?.version !== 1 || typeof manifest.actions.module !== 'string' || !Array.isArray(manifest.actions.callerOrigins) || manifest.actions.callerOrigins.length !== 0) {
      throw new Error('The public manifest does not declare a supported local-only site-action module.');
    }
    actionManifest = manifest;
    return manifest;
  } catch (error) {
    console.warn('[artzy] Public agent manifest is unavailable. First-party application controls remain available.',error);
    return actionManifest;
  } finally {
    clearTimeout(timer);
  }
})();

const registeredSiteActions = new Map();
for (const [name,definition] of Object.entries(ACTION_DEFINITIONS)) {
  registeredSiteActions.set(name,{
    name,description:definition.description,inputSchema:definition.schema,effect:definition.effect,
    availability:'local-only',callerOrigins:[],timeoutMs:definition.timeoutMs || (definition.effect === 'irreversible' ? 20000 : 12000),
    execute:(args,context = {}) => artActions.execute(name,args,{skipReview:true,source:'registered site action',signal:context.signal,timeoutMs:context.timeoutMs})
  });
}

// Importing the publication module is also non-blocking. The in-memory action
// registry above remains usable if the route or module cannot be retrieved.
const actionRegistrationPromise = (async () => {
  try {
    const manifest = await actionManifestPromise;
    const actionModuleUrl = new URL(manifest.actions?.module || '/site-actions.js',window.location.origin);
    if (actionModuleUrl.origin !== window.location.origin || actionModuleUrl.username || actionModuleUrl.password || actionModuleUrl.hash) {
      throw new Error('The registered site-action module must be hosted on artzy’s own origin.');
    }
    const siteActionModule = await import(actionModuleUrl.href);
    const publishedActions = new Map();
    await siteActionModule.registerActions({
      register(definition) {
        if (!definition || typeof definition.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(definition.name)) throw new Error('The site-action module registered an invalid action name.');
        if (publishedActions.has(definition.name)) throw new Error(`Duplicate registered site action: ${definition.name}`);
        if (!['read','write','irreversible'].includes(definition.effect)) throw new Error(`Registered site action ${definition.name} has an invalid effect classification.`);
        if (definition.availability !== 'local-only' || !Array.isArray(definition.callerOrigins) || definition.callerOrigins.length !== 0) throw new Error(`Registered action ${definition.name} must remain local-only for this MVP.`);
        if (typeof definition.execute !== 'function' || !definition.inputSchema || typeof definition.inputSchema !== 'object') throw new Error(`Registered action ${definition.name} has no executable handler or schema.`);
        publishedActions.set(definition.name,definition);
      }
    });
    const expected = Object.keys(ACTION_DEFINITIONS).sort();
    if (JSON.stringify([...publishedActions.keys()].sort()) !== JSON.stringify(expected)) throw new Error('The published site-action module did not register the complete local capability set.');
    registeredSiteActions.clear();
    for (const [name,definition] of publishedActions) registeredSiteActions.set(name,definition);
  } catch (error) {
    console.warn('[artzy] Using the built-in local action registry. Application controls remain available.',error);
  }
})();

const runtime = new ArtzyAgentRuntime({
  actions:artActions,
  registeredActions:registeredSiteActions,
  requestConsent:showPeerConsent,
  getPeerUrl:(reference) => {
    if (reference !== 'framing_logistics_network') return '';
    const providers = getFramingProviders(getSettings());
    const configuredPeer = document.documentElement.dataset.framingNetworkUrl || '';
    if (configuredPeer) return configuredPeer;
    const sourceProvider = providers.find((item) => item.id === currentArtwork?.providerId);
    const selected = sourceProvider || (providers.length === 1 ? providers[0] : null);
    return document.documentElement.dataset.framingNetworkUrl || selected?.framingNetworkUrl || '';
  },
  onToolEvent:(event) => {
    executionEvents.unshift({ ...event, at:event.at || new Date().toISOString() });
    executionEvents = executionEvents.slice(0, 40);
  },
  onToolResult:(result, metadata = {}) => {
    if (Array.isArray(result?.artworks)) {
      currentCatalogue = result.artworks;
      appendSearchCards(result.artworks);
    }
    if (metadata.peerNetwork === 'framing_logistics_network' && result?.status === 'succeeded') {
      const artworkId = result.sharedFields?.artwork_id || result.artworkId;
      const artwork = findArtwork(artworkId) || currentArtwork;
      if (artwork) { storeFramingQuoteInAcquisition(result, artwork); showToast('Framing quote received.'); }
    }
  }
});

const peerClient = new PeerNetworkClient({
  consent:showPeerConsent,
  onEvent:(event) => {
    executionEvents.unshift({ ...event, at:new Date().toISOString() });
    executionEvents = executionEvents.slice(0, 40);
  }
});

runtime.setPeerNetworkRunner(async (args, context = {}) => {
  const settings = getSettings();
  const artwork = findArtwork(args.artwork_id);
  if (!artwork) return {status:'failed',message:'The selected artwork is not in the current catalogue.'};
  if (artwork.sample === true) return {status:'unavailable',message:'Preview-only artwork cannot receive a framing quote.'};
  const framingProviders = getFramingProviders(settings);
  const configuredPeer = document.documentElement.dataset.framingNetworkUrl || '';
  const sourceProvider = framingProviders.find((item) => item.id === artwork.providerId);
  const provider = sourceProvider || (framingProviders.length === 1 ? framingProviders[0] : null);
  const networkUrl = context.networkUrl || configuredPeer || provider?.framingNetworkUrl || '';
  if (!networkUrl) return {status:'unavailable',message:'No framing or logistics service is connected; no external site was contacted.'};
  return peerClient.requestFramingQuote({
    networkUrl,
    partner:configuredPeer ? 'Queen West Custom Framing & Courier' : (provider?.name || 'Framing and logistics provider'),
    artwork,
    frame:args.frame,
    glazing:args.glazing,
    deliveryCity:args.delivery_city,
    slyData:context.slyData || {},
    budget:context.budget || null,
    deadline:context.deadline || context.budget?.deadline || 0,
    sourceManifest:context.sourceManifest || null,
    peerPath:context.peerPath || [],
    runNetwork:(network,front,prompt,slyData = {},budget = null,peerContext = {}) => runtime.runExternalNetwork(network,front,prompt,{slyData,budget,manifest:peerContext.manifest,networkLinks:peerContext.networkLinks,linkDeclarations:peerContext.linkDeclarations,peerPath:peerContext.peerPath})
  });
});
runtime.setRemoteNetworkRunner(async ({networkUrl,request,slyData = {},budget = null,deadline = 0,sourceManifest = null,peerPath = []}) => peerClient.loadAndRunNetwork({
  networkUrl,
  request,
  partner:'Linked peer agent network',
  purpose:'Load and run the linked network locally in the artzy browser.',
  fields:[],
  slyData,
  budget,
  deadline:deadline || budget?.deadline || 0,
  sourceManifest,
  peerPath,
  runNetwork:(network,front,prompt,privateContext = {},sharedBudget = null,peerContext = {}) => runtime.runExternalNetwork(network,front,prompt,{slyData:privateContext,budget:sharedBudget,manifest:peerContext.manifest,networkLinks:peerContext.networkLinks,linkDeclarations:peerContext.linkDeclarations,peerPath:peerContext.peerPath})
}));

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 3200);
}

function setDialogOpen(id, open) {
  const dialog = document.getElementById(id);
  if (!dialog) return;
  if (open && !dialog.open) dialog.showModal();
  if (!open && dialog.open) dialog.close();
}

function setPreferences(preferences = getPreferences()) {
  document.documentElement.dataset.theme = preferences.theme;
  document.documentElement.dataset.scale = preferences.scale;
  $$('.pref-group button[data-theme]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.theme === preferences.theme)));
  $$('.text-size button[data-scale]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.scale === preferences.scale)));
}

function renderLandingArtwork() {
  const target = $('#landing-artwork');
  const artwork = REFERENCE_ARTWORKS.find((item) => item.id === 'saatchi-canadian-prairie') || REFERENCE_ARTWORKS[0];
  const imageUrl = sanitizeArtworkImageUrl(artwork?.imageUrl || '');
  if (!target || !artwork || !imageUrl) return;
  target.innerHTML = `<img src="${escapeHTML(imageUrl)}" alt="${escapeHTML(artwork.title)} by ${escapeHTML(artwork.artist)}" loading="eager" referrerpolicy="no-referrer"><figcaption><strong>${escapeHTML(artwork.title)}</strong><span>${escapeHTML(artwork.artist)} · ${escapeHTML(artwork.medium || '')}</span></figcaption>`;
}

function setView(view) {
  activeView = view;
  $('#home-view').hidden = view !== 'home';
  $('#artists-view').hidden = view !== 'artists';
  $('#discover-view').hidden = view !== 'discover';
  $('#workspace-view').hidden = view !== 'workspace';
  $('#collection-view').hidden = view !== 'collection';
  $('#learn-view').hidden = view !== 'learn';
  const navView = view === 'workspace' ? 'discover' : view;
  $$('.nav-link').forEach((button) => {
    const current = button.dataset.view === navView;
    button.classList.toggle('is-active', current);
    if (current) button.setAttribute('aria-current','page'); else button.removeAttribute('aria-current');
  });
  if (view === 'artists') renderArtists($('#artist-search-input')?.value || '');
  if (view === 'collection') renderCollection();
  if (view === 'learn') renderLearnPage();
  updateAssistantContextLabel();
  window.scrollTo({ top:0, behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function isArtworkFavourite(id) {
  return getCollection().some((item) => (typeof item === 'string' ? item : item?.id) === id);
}

function favouriteButtonHtml(artwork, context = 'card') {
  const saved = isArtworkFavourite(artwork.id);
  const label = saved ? 'Remove from my collection' : 'Save to my collection';
  return `<button type="button" class="favourite-toggle${context === 'card' ? ' favourite-toggle-card' : ''}" data-favourite="${escapeHTML(artwork.id)}" aria-pressed="${saved ? 'true' : 'false'}" aria-label="${label}: ${escapeHTML(artwork.title || 'artwork')}" title="${label}">${saved ? '♥' : '♡'}${context === 'studio' ? `<span>${saved ? 'Saved to collection' : 'Save to collection'}</span>` : ''}</button>`;
}

function getCardHtml(artwork, actionLabel = 'Explore this artwork') {
  const imageUrl = sanitizeArtworkImageUrl(artwork.imageUrl);
  const artist = artwork.artist || 'Artist not listed';
  const dims = dimensionsLabel(artwork);
  const year = Number.isInteger(artwork.yearCreated) ? String(artwork.yearCreated) : '';
  const metadata = [artwork.medium, year, dims].filter(Boolean).join(' · ');
  const price = Number.isFinite(artwork.priceCAD)
    ? `<span class="card-price">CA$${artwork.priceCAD.toLocaleString('en-CA')}</span>`
    : '<span class="card-price">Price on listing</span>';
  return `<article class="art-card">
    <button type="button" class="art-card-main" data-artwork="${escapeHTML(artwork.id)}" aria-label="${escapeHTML(actionLabel)}: ${escapeHTML(artwork.title)} by ${escapeHTML(artist)}">
      <span class="art-image ${imageUrl ? 'has-image' : 'image-unavailable'}">${imageUrl ? `<img src="${escapeHTML(imageUrl)}" alt="${escapeHTML(artwork.title)} by ${escapeHTML(artist)}" loading="lazy" referrerpolicy="no-referrer">` : ''}</span>
      <span class="art-card-copy"><strong class="art-title">${escapeHTML(artwork.title)}</strong><span class="art-artist">${escapeHTML(artist)}</span>${metadata ? `<span class="card-meta">${escapeHTML(metadata)}</span>` : ''}<span class="art-card-bottom">${price}<span class="card-open-label">Explore artwork →</span></span></span>
    </button>
    ${favouriteButtonHtml(artwork)}
  </article>`;
}

function renderArtists(query = '') {
  const grid = $('#artist-grid');
  if (!grid) return;
  const needle = String(query || '').trim().toLocaleLowerCase();
  const terms = needle.split(/\s+/).filter(Boolean);
  const results = ARTIST_PROFILES.filter((artist) => {
    if (!terms.length) return true;
    const artwork = REFERENCE_ARTWORKS.find((item) => item.id === artist.featuredArtworkId);
    const haystack = [artist.name, artist.location, artist.practice, artist.introduction, artist.learning, artist.lookFor,
      artwork?.title, artwork?.medium, artwork?.movement, artwork?.technique].filter(Boolean).join(' ').toLocaleLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  grid.innerHTML = results.map((artist) => {
    const artwork = REFERENCE_ARTWORKS.find((item) => item.id === artist.featuredArtworkId);
    const imageUrl = sanitizeArtworkImageUrl(artwork?.imageUrl || '');
    const image = imageUrl ? `<img src="${escapeHTML(imageUrl)}" alt="${escapeHTML(artwork.title)} by ${escapeHTML(artist.name)}" loading="lazy" referrerpolicy="no-referrer">` : '';
    const caption = artwork ? `<span class="artist-image-label"><strong>${escapeHTML(artwork.title)}</strong><span>${escapeHTML([artwork.medium, artwork.yearCreated].filter(Boolean).join(' · '))}</span></span>` : '';
    const introduction = artist.introduction || 'A background statement has not been supplied for this artist.';
    const materials = artist.learning || 'Material and process details have not been supplied for this artist.';
    return `<article class="artist-card">
      <div class="artist-feature-image${imageUrl ? ' has-image' : ' image-unavailable'}">${image}${caption}</div>
      <div class="artist-card-body">
        <p class="artist-location">${escapeHTML(artist.location || 'Location not supplied')}</p>
        <h2>${escapeHTML(artist.name)}</h2>
        <p class="artist-practice">${escapeHTML(artist.practice || 'Practice details not supplied')}</p>
        <section class="artist-info-block"><h3>Background and practice</h3><p class="artist-introduction">${escapeHTML(introduction)}</p></section>
        <section class="artist-info-block artist-materials-block"><h3>Materials and approach</h3><p>${escapeHTML(materials)}</p></section>
        <div class="artist-card-actions"><a href="${escapeHTML(artist.profileUrl)}" target="_blank" rel="noopener noreferrer">Artist profile ↗</a><button type="button" class="button secondary small" data-artist-marketplace="${escapeHTML(artist.name)}">Explore artworks</button></div>
      </div>
    </article>`;
  }).join('');
  $('#artist-empty').hidden = results.length > 0;
  $('#artist-search-status').textContent = needle ? `${results.length} artist${results.length === 1 ? '' : 's'} found` : '';
}

async function loadCatalogue(filters = currentFilters) {
  $('#catalogue-empty').hidden = true;
  $('#art-grid').innerHTML = '<p class="settings-help">Loading artwork…</p>';
  try {
    const results = await fetchCatalogue(filters, []);
    currentCatalogue = results;
    renderCatalogue(results, false);
  } catch (error) {
    currentCatalogue = [];
    $('#art-grid').innerHTML = '';
    $('#catalogue-empty').hidden = false;
    $('#catalogue-empty').textContent = error.message;
    $('#catalogue-note').textContent = 'The artwork catalogue could not be loaded. Check your connection and try again.';
  }
}

function updateCatalogueFacet(selector, label, values) {
  const select = $(selector);
  if (!select) return;
  const selected = select.value;
  const unique = [...new Set(values.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()))]
    .sort((a,b) => a.localeCompare(b));
  select.innerHTML = `<option value="">Any ${escapeHTML(label)}</option>` + unique.map((value) => `<option value="${escapeHTML(value)}">${escapeHTML(value)}</option>`).join('');
  if (unique.includes(selected)) select.value = selected;
}

function renderCatalogue(records, live = false) {
  updateCatalogueFacet('#filter-city','city',records.map((item) => item.city));
  updateCatalogueFacet('#filter-style','style',records.map((item) => item.style));
  updateCatalogueFacet('#filter-medium','medium',records.map((item) => item.medium));
  $('#art-grid').innerHTML = records.map((artwork) => getCardHtml(artwork)).join('');
  $('#catalogue-empty').hidden = records.length > 0;
  const sourceErrors = records.sourceErrors || [];
  $('#catalogue-note').textContent = sourceErrors.length ? `${sourceErrors.length} connected source${sourceErrors.length === 1 ? '' : 's'} unavailable` : '';
}

function filtersFromForm() {
  return {
    q:$('#search-input').value.trim(),
    city:$('#filter-city').value,
    style:$('#filter-style').value,
    medium:$('#filter-medium').value,
    max_price:$('#filter-price').value ? Number($('#filter-price').value) : '',
    max_rental_monthly_cad:$('#filter-rent-price').value ? Number($('#filter-rent-price').value) : '',
    min_width_in:$('#filter-width').value ? Number($('#filter-width').value) : '',
    max_width_in:$('#filter-max-width').value ? Number($('#filter-max-width').value) : '',
    min_height_in:$('#filter-min-height').value ? Number($('#filter-min-height').value) : '',
    max_height_in:$('#filter-max-height').value ? Number($('#filter-max-height').value) : '',
    palette:$('#filter-palette').value,
    rent_eligible:$('#filter-rent').checked
  };
}

function artworkImageClass() { return 'image-unavailable'; }

function findArtwork(id) {
  const catalogueRecord = currentCatalogue.find((item) => item.id === id);
  if (catalogueRecord) return catalogueRecord;
  const saved = getCollection().find((item) => typeof item === 'object' && item.id === id);
  if (saved) return saved;
  const selectionSnapshot = getProjects().flatMap((selection) => Array.isArray(selection.items) ? selection.items : []).find((item) => item.artworkId === id && item.artworkSnapshot && typeof item.artworkSnapshot === 'object');
  if (selectionSnapshot) return {id:selectionSnapshot.artworkId,...selectionSnapshot.artworkSnapshot};
  const stagedSnapshot = getRoomState().artworkSnapshots?.[id];
  if (stagedSnapshot && typeof stagedSnapshot === 'object') return {id,...stagedSnapshot};
  return getArtworkById(id);
}

function selectArtwork(id, {navigate = true} = {}) {
  const artwork = findArtwork(id);
  if (!artwork) { showToast('That artwork is no longer available in this selection.'); return; }
  currentArtwork = artwork;
  try { globalThis.sessionStorage?.setItem(SESSION_ARTWORK_KEY, artwork.id); } catch { /* Keep current selection in memory if tab storage is unavailable. */ }
  updateAssistantContextLabel();
  acquisitionMode = hasConfirmedRentalOffer(artwork) ? 'rent_3mo' : 'purchase';
  $('#workspace-heading').textContent = artwork.title || 'Artwork';
  $('#workspace-artist').textContent = [artwork.artist, artwork.medium, dimensionsLabel(artwork)].filter(Boolean).join(' · ');
  const sourceLink = $('#workspace-source-link');
  const sourceUrl = typeof artwork.sourceUrl === 'string' && /^https:\/\//i.test(artwork.sourceUrl) ? artwork.sourceUrl : '';
  sourceLink.hidden = !sourceUrl;
  if (sourceUrl) {
    sourceLink.href = sourceUrl;
    sourceLink.textContent = `View on ${artwork.providerName || artwork.source || 'source site'}`;
  } else {
    sourceLink.removeAttribute('href');
  }
  renderArtworkDetails(artwork);
  renderCuratorArtworkContext(artwork);
  updateStudioFavourite(artwork);
  const imageUrl = sanitizeArtworkImageUrl(artwork.imageUrl);
  const imageFrame = $('#workspace-heading-image');
  const image = $('#workspace-heading-artwork-image');
  imageFrame.classList.toggle('has-image', Boolean(imageUrl));
  if (imageUrl) { image.src = imageUrl; image.referrerPolicy = 'no-referrer'; image.hidden = false; }
  else { image.removeAttribute('src'); image.hidden = true; }
  const roomState = getRoomState();
  roomState.artworkSnapshots = {...(roomState.artworkSnapshots || {}),[artwork.id]:artworkSnapshot(artwork)};
  if (!Array.isArray(roomState.artworkIds) || roomState.artworkIds.length === 0) roomState.artworkIds = [artwork.id];
  saveRoomState(roomState);
  applyRoomState(roomState);
  $('#visualizer-subtitle').textContent = roomState.artworkIds.includes(artwork.id)
    ? 'This artwork is in the room grouping.'
    : 'Add this work to compare it with the staged pieces.';
  $$('[data-acquisition]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.acquisition === acquisitionMode)));
  updatePriceBreakdown();
  renderFramingQuoteForArtwork(artwork);
  updateAcquisitionButton();
  updateFramingServiceAvailability();
  setStudioTab('artwork');
  if (navigate) setView('workspace');
  updateAssistantContextLabel();
  updateAgentState();
}

function moneyCAD(value) { return Number.isFinite(value) && value >= 0 ? `CA$${value.toLocaleString('en-CA', {maximumFractionDigits:2})}` : 'Not supplied'; }

function updatePriceBreakdown() {
  if (!currentArtwork) return;
  const rentalButton = document.querySelector('[data-acquisition="rent_3mo"]');
  const rentalAvailable = hasConfirmedRentalOffer(currentArtwork);
  if (rentalButton) {
    rentalButton.disabled = !rentalAvailable;
    rentalButton.setAttribute('aria-label', rentalAvailable ? 'Choose three-month rental' : 'Three-month rental unavailable; provider terms are not confirmed');
    const hint = rentalButton.querySelector('small');
    if (hint) hint.textContent = rentalAvailable ? 'Try it in your space' : 'Not confirmed by provider';
  }
  if (!rentalAvailable && acquisitionMode === 'rent_3mo') acquisitionMode = 'purchase';
  $$('[data-acquisition]').forEach((button) => button.setAttribute('aria-pressed',String(button.dataset.acquisition === acquisitionMode)));
  const price = currentArtwork.priceCAD;
  const monthly = rentalAvailable ? currentArtwork.rental.monthlyCAD : null;
  const credit = currentArtwork.rental?.purchaseCreditCAD;
  const rentalTotal = Number.isFinite(monthly) ? monthly * 3 : null;
  const balanceAfterCredit = Number.isFinite(price) && price >= 0 && Number.isFinite(credit) && credit >= 0
    ? Math.max(0,price - Math.min(price,credit)) : null;
  const rentToOwnTotal = rentalAvailable && Number.isFinite(rentalTotal) && Number.isFinite(balanceAfterCredit)
    ? rentalTotal + balanceAfterCredit : null;
  const rentToOwnLine = `<div><span>Rent 3 months, then purchase (projection)</span><strong>${moneyCAD(rentToOwnTotal)}</strong></div>`;
  const baseBreakdown = currentArtwork.externalReference === true
    ? `<div><span>Listing price</span><strong>${moneyCAD(price)}</strong></div>`
    : acquisitionMode === 'rent_3mo'
      ? `<div><span>Monthly rental</span><strong>${moneyCAD(monthly)}</strong></div><div><span>3-month rental total</span><strong>${moneyCAD(rentalTotal)}</strong></div><div><span>Purchase equity credit</span><strong>${moneyCAD(credit)}</strong></div><div><span>Purchase price</span><strong>${moneyCAD(price)}</strong></div><div><span>Balance after credit</span><strong>${moneyCAD(balanceAfterCredit)}</strong></div>${rentToOwnLine}`
      : `<div><span>Purchase price</span><strong>${moneyCAD(price)}</strong></div><div><span>3-month rental alternative</span><strong>${moneyCAD(rentalTotal)}</strong></div><div><span>Rental equity credit</span><strong>${moneyCAD(credit)}</strong></div>${rentToOwnLine}`;
  $('#price-breakdown').innerHTML = baseBreakdown;
}

function displayCatalogueValue(value) {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function renderArtworkDetails(artwork) {
  const fields = [
    ['Medium', artwork.medium], ['Dimensions', dimensionsLabel(artwork)], ['Year', artwork.yearCreated],
    ['Artist location', artwork.city], ['Technique', artwork.technique], ['Movement', artwork.movement],
    ['Availability', artwork.availability], ['Gallery or source', artwork.providerName || artwork.source]
  ].map(([label,value]) => [label,displayCatalogueValue(value)]).filter(([,value]) => value);
  const sourceLink = artwork.sourceUrl && /^https:\/\//i.test(artwork.sourceUrl)
    ? `<p class="artwork-source-credit">Listing details supplied by <a href="${escapeHTML(artwork.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHTML(artwork.providerName || artwork.source || 'the original source')} ↗</a></p>` : '';
  $('#artwork-details-content').innerHTML = `${fields.length ? `<dl class="artwork-facts">${fields.map(([label,value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join('')}</dl>` : '<p>Additional catalogue details have not been supplied for this artwork.</p>'}${sourceLink}`;
}

function renderCuratorArtworkContext(artwork) {
  const artist = ARTIST_PROFILES.find((item) => item.name.toLocaleLowerCase() === String(artwork.artist || '').toLocaleLowerCase());
  const sections = [];
  const artworkReading = artist?.lookFor || artwork.artworkNote;
  const artistContext = artist?.introduction || artwork.artistBackground;
  const materialContext = artist?.learning || artwork.technique;
  if (artworkReading) sections.push(`<section><h3>Reading this work</h3><p>${escapeHTML(artworkReading)}</p></section>`);
  if (artistContext) sections.push(`<section><h3>Artist and practice</h3><p>${escapeHTML(artistContext)}</p></section>`);
  if (materialContext) sections.push(`<section><h3>Materials and process</h3><p>${escapeHTML(materialContext)}</p></section>`);
  if (artwork.movement) sections.push(`<section><h3>Artistic context</h3><p>${escapeHTML(artwork.movement)}</p></section>`);
  $('#curator-artwork-reading').innerHTML = sections.length ? sections.join('') : '<p>Artist commentary and interpretive notes have not been supplied for this work. The curator can still discuss the listed medium, dimensions and visible composition.</p>';
}

function setStudioTab(tab) {
  const isArtwork = tab !== 'room';
  $('#artwork-tab').hidden = !isArtwork;
  $('#room-tab').hidden = isArtwork;
  $('#artwork-tab-button').setAttribute('aria-selected', String(isArtwork));
  $('#room-tab-button').setAttribute('aria-selected', String(!isArtwork));
  $('#artwork-tab-button').tabIndex = isArtwork ? 0 : -1;
  $('#room-tab-button').tabIndex = isArtwork ? -1 : 0;
}

function updateStudioFavourite(artwork = currentArtwork) {
  if (!artwork) return;
  const button = $('#studio-favourite');
  if (!button) return;
  const saved = isArtworkFavourite(artwork.id);
  button.dataset.favourite = artwork.id;
  button.setAttribute('aria-pressed', String(saved));
  button.setAttribute('aria-label', `${saved ? 'Remove from' : 'Save to'} my collection: ${artwork.title || 'artwork'}`);
  button.innerHTML = `${saved ? '♥' : '♡'} <span>${saved ? 'Saved to collection' : 'Save to collection'}</span>`;
}


function applyRoomState(room) {
  const presets = ['living','bedroom','dining','office'];
  const validIds = Array.isArray(room.artworkIds) ? [...new Set(room.artworkIds.filter((id) => typeof id === 'string'))].slice(0,5) : [];
  const normalized = {
    preset:presets.includes(room.preset) ? room.preset : 'living',
    wall:/^#[0-9a-fA-F]{6}$/.test(room.wall || '') ? room.wall : '#ded2c3',
    scaleReference:['sofa','console','none'].includes(room.scaleReference) ? room.scaleReference : 'sofa',
    artworkIds:validIds,
    wallWidthFt:Number.isFinite(room.wallWidthFt) && room.wallWidthFt >= 3 && room.wallWidthFt <= 40 ? room.wallWidthFt : 12,
    wallHeightFt:Number.isFinite(room.wallHeightFt) && room.wallHeightFt >= 2 && room.wallHeightFt <= 20 ? room.wallHeightFt : 8,
    positions:room.positions && typeof room.positions === 'object' && !Array.isArray(room.positions) ? room.positions : {},
    savedLayouts:Array.isArray(room.savedLayouts) ? room.savedLayouts.slice(0,10) : [],
    artworkSnapshots:room.artworkSnapshots && typeof room.artworkSnapshots === 'object' && !Array.isArray(room.artworkSnapshots) ? {...room.artworkSnapshots} : {}
  };
  // Preserve a compact artwork snapshot for every staged work. This makes saved
  // room arrangements portable even if a live catalogue record later disappears.
  for (const id of validIds) {
    if (normalized.artworkSnapshots[id]) continue;
    const source = currentCatalogue.find((item) => item.id === id)
      || getCollection().find((item) => typeof item === 'object' && item.id === id)
      || getArtworkById(id);
    if (source) normalized.artworkSnapshots[id] = artworkSnapshot(source);
  }
  $('#room-stage').dataset.roomPreset = normalized.preset;
  $('#room-wall-surface').style.backgroundColor = normalized.wall;
  $('#room-preset').value = normalized.preset;
  $('#room-furniture').className = `room-furniture ${normalized.scaleReference === 'console' ? 'console' : 'sofa'} ${normalized.preset}`;
  $('#room-furniture').hidden = normalized.scaleReference === 'none';
  $('#room-wall-width').value = normalized.wallWidthFt;
  $('#room-wall-height').value = normalized.wallHeightFt;
  $('#room-wall-dimensions').textContent = `${normalized.wallWidthFt} × ${normalized.wallHeightFt} ft wall`;
  $$('[data-wall]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.wall.toLowerCase() === normalized.wall.toLowerCase())));
  $$('[data-scale-ref]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.scaleRef === normalized.scaleReference)));
  const presetLabel = ({living:'Living room',bedroom:'Bedroom',dining:'Dining room',office:'Office'})[normalized.preset];
  $('#room-stage').setAttribute('aria-label', `${presetLabel} preview with ${normalized.artworkIds.length} staged artwork(s) and a ${normalized.wallWidthFt} by ${normalized.wallHeightFt} foot wall`);
  renderRoomArtworks(normalized);
  updateSavedRoomLayoutsUI(normalized);
  saveRoomState(normalized);
}

function renderRoomArtworks(room = getRoomState()) {
  const artworks = (room.artworkIds || []).map((id) => findArtwork(id)).filter(Boolean);
  const group = $('#room-artwork-group');
  if (!artworks.length) {
    group.innerHTML = '<p class="room-empty-label">Add an artwork to begin staging.</p>';
    $('#room-art-dimensions').textContent = 'No artwork staged';
    $('#room-layout-note').textContent = 'Add up to five artworks to compare their placement.';
    $('#room-layout-note').classList.remove('room-layout-warning');
    $('#room-layout-save').disabled = true;
    $('#room-layout-reset').disabled = true;
    return;
  }
  const layout = calculateRoomLayout(artworks, room.wallWidthFt, room.wallHeightFt, group.clientWidth || 600, group.clientHeight || 400, room.positions || {});
  group.innerHTML = layout.map((position, index) => {
    const artwork = artworks[index];
    const imageUrl = sanitizeArtworkImageUrl(artwork.imageUrl);
    const label = `${artwork.title} · ${dimensionsLabel(artwork)}`;
    return `<div class="room-art-unit" role="group" style="left:${position.leftPercent.toFixed(2)}%;top:${position.topPercent.toFixed(2)}%;width:${position.widthPercent.toFixed(2)}%;height:${position.heightPercent.toFixed(2)}%" aria-label="${escapeHTML(label)}"><div class="room-art-frame"><div class="room-artwork${imageUrl ? ' has-image' : ' image-unavailable'}">${imageUrl ? `<img src="${escapeHTML(imageUrl)}" alt="" referrerpolicy="no-referrer">` : ''}</div></div><div class="room-art-actions" role="group" aria-label="Position ${escapeHTML(artwork.title)}"><button type="button" data-nudge-room-art="${escapeHTML(artwork.id)}" data-direction="left" aria-label="Move ${escapeHTML(artwork.title)} left" title="Move left">‹</button><button type="button" data-nudge-room-art="${escapeHTML(artwork.id)}" data-direction="up" aria-label="Move ${escapeHTML(artwork.title)} up" title="Move up">↑</button><button type="button" data-nudge-room-art="${escapeHTML(artwork.id)}" data-direction="down" aria-label="Move ${escapeHTML(artwork.title)} down" title="Move down">↓</button><button type="button" data-nudge-room-art="${escapeHTML(artwork.id)}" data-direction="right" aria-label="Move ${escapeHTML(artwork.title)} right" title="Move right">›</button></div><button type="button" class="room-art-remove" data-remove-room-art="${escapeHTML(artwork.id)}" aria-label="Remove ${escapeHTML(artwork.title)} from room">×</button><span class="room-art-caption">${escapeHTML(artwork.title)} · ${escapeHTML(dimensionsLabel(artwork))}</span></div>`;
  }).join('');
  $('#room-art-dimensions').textContent = `${artworks.length} artwork${artworks.length === 1 ? '' : 's'} staged`;
  $('#room-layout-reset').disabled = !Object.keys(room.positions || {}).length;
  const missing = layout.some((item) => item.estimated);
  const collisions = detectRoomLayoutCollisions(layout,room.wallWidthFt,room.wallHeightFt);
  if (collisions.length) {
    const titles = collisions.flatMap((item) => [findArtwork(item.firstId)?.title,findArtwork(item.secondId)?.title]).filter(Boolean);
    $('#room-layout-note').textContent = `Frames overlap${titles.length ? `: ${[...new Set(titles)].join(', ')}` : ''}. Move the artworks apart before saving this arrangement.`;
    $('#room-layout-note').classList.add('room-layout-warning');
    $('#room-layout-save').disabled = true;
  } else {
    $('#room-layout-note').classList.remove('room-layout-warning');
    $('#room-layout-save').disabled = false;
    $('#room-layout-note').textContent = missing
      ? 'Some artwork dimensions are unavailable; those frames use an estimated size.'
      : `Frame proportions use the supplied artwork dimensions and the wall size entered (${room.wallWidthFt} × ${room.wallHeightFt} ft).`;
  }
}

function updateSavedRoomLayoutsUI(room = getRoomState()) {
  const select = $('#room-layout-saved');
  if (!select) return;
  const previous = select.value;
  const layouts = Array.isArray(room.savedLayouts) ? room.savedLayouts : [];
  const options = layouts.map((item) => `<option value="browser|${escapeHTML(item.id)}">${escapeHTML(item.name)}</option>`).join('');
  select.innerHTML = '<option value="">Choose a saved arrangement</option>' + (options ? `<optgroup label="Saved on this device">${options}</optgroup>` : '');
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  $('#room-layout-load').disabled = !select.value;
  $('#room-layout-delete').disabled = !select.value;
}

function saveCurrentRoomLayout() {
  const room = getRoomState();
  if (!room.artworkIds?.length) { showToast('Add at least one artwork before saving an arrangement.'); return; }
  const staged = room.artworkIds.map((id) => findArtwork(id)).filter(Boolean);
  const layout = calculateRoomLayout(staged,room.wallWidthFt,room.wallHeightFt,$('#room-artwork-group').clientWidth || 600,$('#room-artwork-group').clientHeight || 400,room.positions || {});
  if (detectRoomLayoutCollisions(layout,room.wallWidthFt,room.wallHeightFt).length) { showToast('Move overlapping frames apart before saving this arrangement.'); return; }
  const name = $('#room-layout-name').value.trim();
  if (!name) { $('#room-layout-name').focus(); showToast('Enter a name for this arrangement.'); return; }
  const artworkSnapshots = Object.fromEntries(room.artworkIds.map((id) => {
    const artwork = findArtwork(id);
    return [id,artwork ? artworkSnapshot(artwork) : room.artworkSnapshots?.[id] || null];
  }).filter(([,value]) => value));
  const snapshot = {
    preset:room.preset, wall:room.wall, scaleReference:room.scaleReference,
    artworkIds:[...room.artworkIds], wallWidthFt:room.wallWidthFt, wallHeightFt:room.wallHeightFt,
    positions:{...(room.positions || {})}, artworkSnapshots
  };
  const layouts = Array.isArray(room.savedLayouts) ? [...room.savedLayouts] : [];
  const existing = layouts.find((item) => item.name.toLowerCase() === name.toLowerCase());
  if (existing) { existing.room = snapshot; existing.artworkSnapshots = artworkSnapshots; existing.savedAt = new Date().toISOString(); }
  else {
    if (layouts.length >= 10) { showToast('You can save up to ten browser arrangements. Delete one before saving another.'); return; }
    layouts.push({id:crypto.randomUUID(),name,room:snapshot,artworkSnapshots,savedAt:new Date().toISOString()});
  }
  room.savedLayouts = layouts;
  saveRoomState(room);
  updateSavedRoomLayoutsUI(room);
  const saved = layouts.find((item) => item.name.toLowerCase() === name.toLowerCase());
  $('#room-layout-saved').value = `browser|${saved?.id || ''}`;
  updateSavedRoomLayoutsUI(room);
  showToast(existing ? 'Arrangement updated.' : 'Arrangement saved.');
}

function loadSavedRoomLayout() {
  const selected = $('#room-layout-saved').value;
  if (!selected) { showToast('Choose a saved arrangement first.'); return; }
  const layoutId = selected.replace(/^browser\|/, '');
  const room = getRoomState();
  const saved = (room.savedLayouts || []).find((item) => item.id === layoutId);
  const artworkSnapshots = saved?.artworkSnapshots || saved?.room?.artworkSnapshots || {};
  if (!saved?.room) { showToast('That saved arrangement is no longer available.'); updateSavedRoomLayoutsUI(room); return; }
  applyRoomState({...room,...saved.room,artworkSnapshots:{...(room.artworkSnapshots || {}),...artworkSnapshots},savedLayouts:room.savedLayouts});
  $('#visualizer-subtitle').textContent = `Loaded arrangement: ${saved.name}`;
  showToast(`Loaded ${saved.name}.`);
}

function deleteSavedRoomLayout() {
  const selected = $('#room-layout-saved').value;
  if (!selected) return;
  const layoutId = selected.replace(/^browser\|/, '');
  const room = getRoomState();
  const saved = (room.savedLayouts || []).find((item) => item.id === layoutId);
  if (!saved) return;
  room.savedLayouts = room.savedLayouts.filter((item) => item.id !== layoutId);
  saveRoomState(room);
  updateSavedRoomLayoutsUI(room);
  showToast(`Deleted ${saved.name}.`);
}
function nudgeRoomArtwork(artworkId, direction) {
  const room = getRoomState();
  const artworks = (room.artworkIds || []).map((id) => findArtwork(id)).filter(Boolean);
  const layout = calculateRoomLayout(artworks,room.wallWidthFt,room.wallHeightFt,$('#room-artwork-group').clientWidth || 600,$('#room-artwork-group').clientHeight || 400,room.positions || {});
  const position = layout.find((item) => item.id === artworkId);
  if (!position) return;
  const moved = moveRoomArtwork(position,direction,2.5,room.wallWidthFt,room.wallHeightFt);
  room.positions = {...(room.positions || {}),[artworkId]:{x:moved.leftPercent,y:moved.topPercent}};
  applyRoomState(room);
}

function addCurrentArtworkToRoom() {
  if (!currentArtwork) { showToast('Select an artwork first.'); return; }
  const room = getRoomState();
  room.artworkIds = Array.isArray(room.artworkIds) ? room.artworkIds : [];
  if (room.artworkIds.includes(currentArtwork.id)) { showToast('This artwork is already staged.'); return; }
  if (room.artworkIds.length >= 5) { showToast('A room preview can contain up to five artworks.'); return; }
  room.artworkIds.push(currentArtwork.id);
  room.artworkSnapshots = {...(room.artworkSnapshots || {}),[currentArtwork.id]:artworkSnapshot(currentArtwork)};
  applyRoomState(room);
  $('#visualizer-subtitle').textContent = `${room.artworkIds.length} artworks staged`;
}

function applyLocalRoomChange(changes) {
  const state = { ...getRoomState(), ...changes };
  applyRoomState(state);
  $('#acquisition-feedback').textContent = 'Room preview updated locally. This is not an agent action.';
}

function appendMessage(role, text, resultCards = []) {
  const paragraphs = [];
  const feeds = [$('#conversation'), $('#global-conversation')].filter(Boolean);
  feeds.forEach((feed) => {
    const wrapper = document.createElement('div');
    wrapper.className = `message ${role === 'user' ? 'user-message' : 'assistant-message'}`;
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    wrapper.append(paragraph);
    if (resultCards.length) {
      const list = document.createElement('div');
      list.className = 'message-results';
      resultCards.slice(0, 5).forEach((artwork) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.artwork = artwork.id;
        button.textContent = `${artwork.title} — ${artwork.medium || 'Medium not supplied'} (${dimensionsLabel(artwork)})`;
        list.append(button);
      });
      wrapper.append(list);
    }
    feed.append(wrapper);
    feed.scrollTop = feed.scrollHeight;
    paragraphs.push(paragraph);
  });
  return paragraphs;
}

function appendSearchCards(artworks) {
  if (!Array.isArray(artworks) || !artworks.length) return;
  appendMessage('assistant', 'Catalogue results. Select a work to open it in Art Studio.', artworks);
}

function updateAgentState() {
  const ready = isProviderReady();
  const studioStatus = $('#agent-state');
  if (studioStatus) {
    studioStatus.hidden = !ready;
    studioStatus.textContent = ready ? 'AI curator ready' : '';
  }
  const globalStatus = $('#global-agent-state');
  if (globalStatus) globalStatus.textContent = ready ? 'Connected · catalogue, learning and room actions are available' : 'AI provider not connected';
  updateAssistantContextLabel();
}

function reviewHtml({ name, effect, args, source }) {
  const effectLabel = effect === 'irreversible' ? 'External request' : 'Local update';
  return `<p>${effectLabel}. The browser is asking you to review the action before it is applied.</p>
    <dl class="review-list"><dt>Action</dt><dd>${escapeHTML(name)}</dd><dt>Effect</dt><dd>${escapeHTML(effect)}</dd><dt>Requested by</dt><dd>${escapeHTML(source)}</dd><dt>Destination</dt><dd>artzy or the approved external service</dd><dt>Arguments</dt><dd><pre>${escapeHTML(JSON.stringify(args, null, 2))}</pre></dd></dl>`;
}

function showActionReview(details) {
  return new Promise((resolve) => {
    pendingReview = details;
    reviewResolve = resolve;
    $('#review-title').textContent = details.effect === 'irreversible' ? 'Confirm this request' : 'Review proposed update';
    $('#review-content').innerHTML = reviewHtml(details);
    $('#review-approve').textContent = details.effect === 'irreversible' ? 'Confirm request' : 'Apply update';
    setDialogOpen('review-dialog', true);
    $('#review-approve').focus();
  });
}

function showPeerConsent(details) {
  return new Promise((resolve) => {
    pendingReview = { ...details, type:'peer' };
    reviewResolve = resolve;
    $('#review-title').textContent = 'Approve provider contact';
    const fields = details.fields.map((item) => `<li><strong>${escapeHTML(item.name.replaceAll('_',' '))}</strong>: ${escapeHTML(typeof item.value === 'object' ? JSON.stringify(item.value) : item.value)}</li>`).join('');
    const excluded = details.excluded.map((item) => `<li>${escapeHTML(item)}</li>`).join('');
    $('#review-content').innerHTML = `<p>Before artzy contacts this provider, review the destination and the exact request data.</p><dl class="review-list"><dt>Provider</dt><dd>${escapeHTML(details.partner)}</dd><dt>Origin</dt><dd>${escapeHTML(details.origin)}</dd><dt>Purpose</dt><dd>${escapeHTML(details.purpose)}</dd><dt>Fields to be shared</dt><dd><ul>${fields}</ul></dd><dt>Excluded</dt><dd><ul>${excluded}</ul></dd></dl><p class="settings-help">The peer network is untrusted input. It cannot change artzy's model provider, access your key or receive private context.</p>`;
    $('#review-approve').textContent = 'Approve and contact provider';
    setDialogOpen('review-dialog', true);
    $('#review-approve').focus();
  });
}

function resolveReview(approved) {
  const resolve = reviewResolve;
  reviewResolve = null;
  const pending = pendingReview;
  pendingReview = null;
  setDialogOpen('review-dialog', false);
  if (resolve) resolve(Boolean(approved));
  if (!approved && pending?.type === 'peer') showToast('Provider not contacted.');
}

async function runSiteAction(name, args) {
  try {
    const result = await artActions.execute(name, args, { source:'user' });
    if (result.status === 'succeeded') {
      $('#acquisition-feedback').textContent = result.message || 'Update saved.';
    
      showToast(result.message || 'Update applied.');
    } else {
      $('#acquisition-feedback').textContent = result.message || 'The action was not completed.';
      showToast(result.message || 'The action was not completed.');
    }
    if (name === 'confirm_artwork_hold' && currentArtwork) persistGalleryRequest(result,args,currentArtwork);
    if (name === 'add_to_proposal_or_cart') updateAcquisitionButton();
    return result;
  } catch (error) {
    $('#acquisition-feedback').textContent = error.message;
    showToast(error.message);
    return { status:'failed', message:error.message };
  }
}

function renderCollection() {
  const collection = getCollection();
  const unique = collection.map((item) => typeof item === 'string' ? findArtwork(item) : item).filter(Boolean);
  $('#collection-grid').innerHTML = unique.map((artwork) => getCardHtml(artwork)).join('');
  $('#collection-empty').hidden = unique.length > 0;
  if (currentArtwork) updateStudioFavourite(currentArtwork);
}

function toggleFavourite(id) {
  const artwork = findArtwork(id);
  if (!artwork) return;
  const collection = getCollection();
  const index = collection.findIndex((item) => (typeof item === 'string' ? item : item?.id) === id);
  if (index >= 0) {
    collection.splice(index, 1);
    saveCollection(collection);
    showToast('Removed from your collection.');
  } else {
    collection.push({ id:artwork.id, ...artworkSnapshot(artwork) });
    saveCollection(collection);
    showToast('Saved to your collection.');
  }
  renderCatalogue(currentCatalogue, false);
  if (activeView === 'collection') renderCollection();
  if (currentArtwork?.id === id) updateStudioFavourite(currentArtwork);
}

function getAcquisitionItem(artworkId) {
  const selection = getCurrentAcquisitionSelection(false);
  return selection?.items?.find((item) => item.artworkId === artworkId) || null;
}

function updateAcquisitionButton() {
  const button = $('#acquisition-add');
  if (!button || !currentArtwork) return;
  const existing = getAcquisitionItem(currentArtwork.id);
  button.textContent = existing ? 'Update saved option' : 'Save acquisition option';
}

function renderFramingQuoteForArtwork(artwork) {
  const target = $('#framing-quote-breakdown');
  if (!target) return;
  const saved = getAcquisitionItem(artwork?.id || '');
  const record = saved?.framingQuote;
  const quote = record?.quote;
  if (!quote) {
    target.textContent = 'No framing quote has been requested for this artwork.';
    return;
  }
  const rows = (quote.line_items || []).map((line) => `<div><span>${escapeHTML(line.description)}</span><strong>${moneyCAD(line.amount)}</strong></div>`).join('');
  const expiry = quote.valid_until ? `Valid until ${escapeHTML(new Date(quote.valid_until).toLocaleString('en-CA'))}` : 'Validity period not supplied';
  target.innerHTML = `<p><strong>${escapeHTML(record.provider || 'Framing provider')}</strong></p><p class="quote-origin">${escapeHTML(record.origin || '')}</p><div class="quote-lines">${rows}<div><span>Subtotal</span><strong>${moneyCAD(quote.subtotal)}</strong></div><div><span>Delivery</span><strong>${moneyCAD(quote.delivery)}</strong></div><div><span>Taxes</span><strong>${moneyCAD(quote.taxes)}</strong></div><div class="quote-total"><span>Total</span><strong>${moneyCAD(quote.total)}</strong></div></div><p class="quote-validity">${expiry}</p>`;
}

function updateFramingServiceAvailability() {
  const url = document.documentElement.dataset.framingNetworkUrl || '';
  const button = $('#framing-quote-request');
  const status = $('#framing-service-status');
  if (button) button.disabled = !url || !currentArtwork;
  if (status) status.textContent = url
    ? 'Connected peer: Queen West Custom Framing & Courier. The exact origin and fields will be shown for approval before contact.'
    : 'Framing quotes are not connected in this deployment. No external provider will be contacted.';
}

async function requestSelectedFramingQuote() {
  if (!currentArtwork) return;
  const networkUrl = document.documentElement.dataset.framingNetworkUrl || '';
  if (!networkUrl) { showToast('A framing provider network is not configured.'); return; }
  const frame = $('#framing-moulding').value.trim();
  const glazing = $('#framing-glazing').value;
  const deliveryCity = $('#framing-city').value.trim();
  if (!frame || !deliveryCity) {
    $('#framing-service-status').textContent = 'Enter a moulding preference and delivery city before requesting a quote.';
    return;
  }
  const button = $('#framing-quote-request');
  const prior = button.textContent;
  button.disabled = true;
  button.textContent = 'Preparing request…';
  try {
    const result = await peerClient.requestFramingQuote({
      networkUrl,
      partner:'Queen West Custom Framing & Courier',
      artwork:currentArtwork,
      frame,
      glazing,
      deliveryCity,
      runNetwork:(network,front,prompt,slyData = {},budget = null,peerContext = {}) => runtime.runExternalNetwork(network,front,prompt,{slyData,budget,manifest:peerContext.manifest,networkLinks:peerContext.networkLinks,linkDeclarations:peerContext.linkDeclarations,peerPath:peerContext.peerPath})
    });
    if (result.status === 'succeeded') {
      storeFramingQuoteInAcquisition(result,currentArtwork);
      renderFramingQuoteForArtwork(currentArtwork);
      $('#framing-service-status').textContent = 'A structured quote was returned by the provider.';
      showToast('Framing quote received.');
    } else {
      $('#framing-service-status').textContent = result.message || 'The provider did not return a quote.';
    }
  } catch (error) {
    $('#framing-service-status').textContent = error.message || 'The quote request could not be completed.';
  } finally {
    button.disabled = !document.documentElement.dataset.framingNetworkUrl;
    button.textContent = prior;
  }
}


function renderGalleryRequests() {
  const container = $('#provider-requests');
  const list = $('#provider-requests-list');
  const summary = $('#provider-requests-summary');
  if (!container || !list || !summary) return;
  const records = getGalleryRequests()
    .filter((record) => record && typeof record.id === 'string')
    .sort((a,b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  container.hidden = records.length === 0;
  if (!records.length) {
    list.replaceChildren();
    return;
  }
  summary.textContent = 'Provider request history';
  const modeLabels = {
    hold_48h:'48-hour hold',
    rent_3mo:'3-month rental',
    consultation:'Consultation'
  };
  const statusLabels = {
    submitted:'Submitted',
    confirmed:'Confirmed',
    rejected:'Unavailable',
    cancelled:'Cancelled',
    outcome_unknown:'Unknown outcome',
    failed:'Failed'
  };
  list.innerHTML = records.map((record) => {
    const title = record.artworkSnapshot?.title || 'Artwork';
    const mode = modeLabels[record.mode] || 'Request';
    const status = statusLabels[record.status] || 'Unknown';
    const canCancel = Boolean(record.cancelUrl) && ['submitted','confirmed','outcome_unknown'].includes(record.status);
    const receipt = record.receiptId ? `<p class="request-receipt">Receipt ${escapeHTML(record.receiptId)}</p>` : '';
    const actions = `${record.statusUrl ? `<button type="button" class="text-button" data-refresh-gallery-request="${escapeHTML(record.id)}">Refresh</button>` : ''}${canCancel ? `<button type="button" class="text-button danger" data-cancel-gallery-request="${escapeHTML(record.id)}">Cancel</button>` : ''}`;
    return `<article class="gallery-request-card">
      <div class="gallery-request-heading"><h3>${escapeHTML(title)}</h3><span class="request-status status-${escapeHTML(record.status)}">${escapeHTML(status)}</span></div>
      <p>${escapeHTML([record.providerName,mode,record.deliveryCity].filter(Boolean).join(' · '))}</p>
      ${receipt}
      ${actions ? `<div class="request-actions">${actions}</div>` : ''}
    </article>`;
  }).join('');
}

function persistGalleryRequest(result, args, artwork) {
  const settings = getSettings();
  const provider = getProviderConnections(settings).find((item) => item.id === artwork.providerId);
  const record = buildGalleryRequestRecord({
    result,args,project:null,artwork,
    serviceUrl:result?.serviceUrl || getGalleryRequestEndpoint(settings,artwork),
    providerName:result?.providerName || provider?.name || artwork.providerName || artwork.source || '',
    providerId:result?.providerId || artwork.providerId || ''
  });
  if (!record) return null;
  const records = getGalleryRequests();
  const index = records.findIndex((item) => item.id === record.id);
  if (index >= 0) records[index] = record;
  else records.unshift(record);
  saveGalleryRequests(records.slice(0,100));
  renderGalleryRequests();
  return record;
}

async function updateGalleryRequest(requestId, operation, trigger) {
  const record = getGalleryRequests().find((item) => item.id === requestId);
  if (!record || !['refresh','cancel'].includes(operation)) return;
  const originalLabel = trigger?.textContent || '';
  if (trigger) { trigger.disabled = true; trigger.textContent = operation === 'refresh' ? 'Refreshing…' : 'Cancelling…'; }
  try {
    const updated = operation === 'refresh'
      ? await refreshGalleryRequest(record)
      : await cancelGalleryRequest(record);
    const records = getGalleryRequests().map((item) => item.id === requestId ? updated : item);
    saveGalleryRequests(records);
    renderGalleryRequests();
    showToast(operation === 'refresh' ? 'Request status updated.' : 'Cancellation confirmed.');
  } catch (error) {
    showToast(error.message || 'The request could not be updated.');
    if (trigger?.isConnected) { trigger.disabled = false; trigger.textContent = originalLabel; }
  }
}

function artworkSnapshot(artwork) {
  return {
    title:artwork.title, artist:artwork.artist || null, medium:artwork.medium || null, yearCreated:artwork.yearCreated || null, artworkNote:artwork.artworkNote || null,
    dimensions:artwork.dimensions || null, imageUrl:sanitizeArtworkImageUrl(artwork.imageUrl), imageClass:artworkImageClass(artwork),
    priceCAD:artwork.priceCAD ?? null, tradePriceCAD:artwork.tradePriceCAD ?? null,
    rental:artwork.rental || null, rentEligible:artwork.rentEligible === true, city:artwork.city || null,
    availability:artwork.availability || null, provenance:artwork.provenance || null,
    artistBackground:artwork.artistBackground || null, movement:artwork.movement || null,
    technique:artwork.technique || null, sample:artwork.sample === true, externalReference:artwork.externalReference === true,
    source:artwork.source || null, sourceUrl:artwork.sourceUrl || null, artistProfileUrl:artwork.artistProfileUrl || null, imageCredit:artwork.imageCredit || null, priceCheckedAt:artwork.priceCheckedAt || null, artistCountry:artwork.artistCountry || null, providerId:artwork.providerId || null, providerName:artwork.providerName || artwork.source || null, providerArtworkId:artwork.providerArtworkId || artwork.id
  };
}

function renderStudioGuide(topic) {
  const guide = getGuide(topic);
  const target = $('#studio-guide-content');
  if (!guide || !target) return;
  const sections = (guide.sections || []).slice(0,2).map((section) => `<section><h3>${escapeHTML(section.heading)}</h3><p>${escapeHTML(section.text)}</p></section>`).join('');
  target.innerHTML = `<h3>${escapeHTML(guide.title)}</h3><p>${escapeHTML(guide.summary)}</p>${sections}<p class="settings-help">${escapeHTML(guide.note || 'General learning only. Check artwork-specific information with the artist or source listing.')}</p>`;
}

let activeLearnTopic = 'canadian_art';
let activeLearnQuery = '';

function getLearnTopics(query = '') {
  const needle = query.trim().toLocaleLowerCase();
  const terms = needle.split(/\s+/).filter(Boolean);
  return GUIDE_GROUPS.flatMap((group) => group.topics.map((topic) => ({ ...topic, group:group.title, guide:getGuide(topic.id) })))
    .map((item) => {
      if (!item.guide || !terms.length) return { ...item, score:0 };
      const title = [item.label,item.guide.title].join(' ').toLocaleLowerCase();
      const headings = (item.guide.sections || []).map((section) => section.heading).join(' ').toLocaleLowerCase();
      const body = [item.group,item.guide.summary,item.guide.source,...(item.guide.sections || []).map((section) => section.text),...(item.guide.sources || []).flatMap((source) => [source.title,source.publisher])].join(' ').toLocaleLowerCase();
      const searchable = `${title} ${headings} ${body}`;
      if (!terms.every((term) => searchable.includes(term))) return { ...item, score:0, matches:false };
      let score = title.includes(needle) ? 16 : 0;
      if (headings.includes(needle)) score += 10;
      terms.forEach((term) => { if (title.includes(term)) score += 5; if (headings.includes(term)) score += 3; if (body.includes(term)) score += 1; });
      return { ...item, score, matches:true };
    }).filter((item) => item.guide && (!terms.length || item.matches))
    .sort((a,b) => b.score - a.score || a.label.localeCompare(b.label));
}

function renderLearnArticle(topicId) {
  const guide = getGuide(topicId);
  if (!guide) {
    $('#learn-article').innerHTML = '<div class="learn-welcome"><h2>No topic selected</h2><p>Choose a topic from the list.</p></div>';
    return;
  }
  const sources = (guide.sources || []).filter((source) => /^https:\/\//.test(source.url)).map((source) =>
    `<li><a href="${escapeHTML(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(source.title)}</a>${source.publisher ? `<span>${escapeHTML(source.publisher)}</span>` : ''}</li>`).join('');
  const sections = (guide.sections || []).map((section) =>
    `<section class="guide-article-section"><h3>${escapeHTML(section.heading)}</h3><p>${escapeHTML(section.text)}</p></section>`).join('');
  $('#learn-article').innerHTML = `<div class="guide-article"><h2>${escapeHTML(guide.title)}</h2><p class="guide-intro">${escapeHTML(guide.summary)}</p>${sections}${guide.note ? `<p class="settings-help guide-disclaimer">${escapeHTML(guide.note)}</p>` : ''}${sources ? `<section class="guide-sources"><h3>Sources and further reading</h3><ul>${sources}</ul></section>` : ''}</div>`;
}

function renderLearnPage(query = activeLearnQuery, preferFirst = false) {
  activeLearnQuery = query;
  const results = getLearnTopics(query);
  const groups = GUIDE_GROUPS.map((group) => {
    const topics = results.filter((item) => item.group === group.title);
    if (!topics.length) return '';
    return `<section class="learn-topic-group"><h2>${escapeHTML(group.title)}</h2><div class="learn-topic-buttons">${topics.map((topic) => `<button type="button" data-learn-guide="${escapeHTML(topic.id)}" aria-pressed="${topic.id === activeLearnTopic ? 'true' : 'false'}"><strong>${escapeHTML(topic.label)}</strong><span>${escapeHTML(topic.guide.summary)}</span></button>`).join('')}</div></section>`;
  }).join('');
  $('#learn-topic-groups').innerHTML = groups || '<p class="learn-no-results">No guides match that search. Try another term or browse a section.</p>';
  $('#learn-results-status').textContent = query ? `Relevant guides for “${query}”. Select a guide to read it.` : '';
  if (preferFirst && results.length) activeLearnTopic = results[0].id;
  if (results.some((item) => item.id === activeLearnTopic)) renderLearnArticle(activeLearnTopic);
  else if (results.length) { activeLearnTopic = results[0].id; renderLearnArticle(activeLearnTopic); }
  else renderLearnArticle('');
  $('#learn-search-input').value = query;
  updateAssistantContextLabel();
}

let curatorBusy = false;

async function sendCuratorMessage(request, inputSelector = '#curator-input') {
  const clean = String(request || '').trim();
  if (!clean || curatorBusy) return;
  const sourceInput = $(inputSelector);
  if (sourceInput) sourceInput.value = '';
  appendMessage('user', clean);
  chatHistory.push({ role:'user', content:clean });
  persistSessionChatHistory();
  if (!isProviderReady()) {
    const message = 'Add your provider, model and API key under “AI settings and API key” in this panel. Browsing and saving favourites work without an AI connection.';
    appendMessage('assistant', message);
    chatHistory.push({ role:'assistant', content:message });
    persistSessionChatHistory();
    $('#assistant-provider-settings').open = true;
    setAssistantOpen(true, {focus:false});
    return;
  }
  curatorBusy = true;
  const submitButtons = [$('#curator-form button[type="submit"]'), $('#assistant-curator-form button[type="submit"]')].filter(Boolean);
  submitButtons.forEach((button) => { button.disabled = true; });
  ['#agent-state', '#global-agent-state'].map($).filter(Boolean).forEach((status) => { status.hidden = false; status.textContent = 'Artzy is working…'; });
  try {
    const recentHistory = chatHistory.slice(-10, -1);
    const sessionContext = buildAssistantSessionContext();
    const contextualRequest = `${clean}\n\nCurrent artzy session context (use only where relevant): ${JSON.stringify(sessionContext)}`;
    const responseLines = appendMessage('assistant', '');
    let streamedText = '';
    const result = await runtime.run(contextualRequest, recentHistory, {
      onContentDelta:(delta) => {
        streamedText += delta;
        responseLines.forEach((line) => {
          line.textContent = streamedText;
          const feed = line.closest('.conversation, .global-conversation');
          if (feed) feed.scrollTop = feed.scrollHeight;
        });
      }
    });
    responseLines.forEach((line) => { line.textContent = result.text; });
    chatHistory.push({ role:'assistant', content:result.text });
    if (chatHistory.length > 20) chatHistory = chatHistory.slice(-20);
    persistSessionChatHistory();
    executionEvents.unshift({type:'completion',agent:'gallery_curator',status:'succeeded',model:result.model,at:new Date().toISOString()});
  } catch (error) {
    const message = `The curator could not complete that request. ${error.message}`;
    appendMessage('assistant', message);
    chatHistory.push({role:'assistant',content:message});
    if (chatHistory.length > 20) chatHistory = chatHistory.slice(-20);
    persistSessionChatHistory();
    executionEvents.unshift({type:'completion',agent:'gallery_curator',status:'failed',message:error.message,at:new Date().toISOString()});
  } finally {
    curatorBusy = false;
    submitButtons.forEach((button) => { button.disabled = false; });
    updateAgentState();
  }
}

async function downloadArtzyBackup() {
  const status = $('#data-backup-status');
  let persistenceWarning = '';
  try {
    try { await flushStorageWrites(); }
    catch (error) {
      persistenceWarning = getStorageStatus().persistent
        ? ' IndexedDB could not confirm the latest save; the backup includes the data currently available in this tab.'
        : ' IndexedDB is unavailable; the backup contains only data currently available in this tab.';
    }
    const backup = createArtzyBackup({
      origin:window.location.origin,
      collection:getCollection(),projects:getProjects(),galleryRequests:getGalleryRequests(),
      room:getRoomState(),preferences:getPreferences(),settings:getSettings()
    });
    const blob = new Blob([JSON.stringify(backup,null,2)],{type:'application/json'});
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `artzy-backup-${new Date().toISOString().slice(0,10)}.json`;
    document.body.append(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
    status.textContent = `Backup exported. AI access credentials were not included.${persistenceWarning}`;
  } catch (error) {
    status.textContent = error.message || 'The backup could not be exported.';
  }
}

async function restoreArtzyBackup(file) {
  if (!file) return;
  const status = $('#data-backup-status');
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('Backup file must be no larger than 5 MB.');
    const text = await file.text();
    const backup = parseArtzyBackup(text,window.location.origin);
    const localBytes = new TextEncoder().encode(JSON.stringify(backup)).byteLength;
    if (localBytes > 4 * 1024 * 1024) throw new Error('The restored data would exceed artzy’s 4 MB browser-storage safety limit. Remove older records or use a smaller backup.');
    if (!window.confirm('Replace your saved artwork, room arrangements and settings with this backup? AI access credentials will be cleared.')) return;
    const previous = {
      collection:getCollection(),projects:getProjects(),galleryRequests:getGalleryRequests(),room:getRoomState(),
      preferences:getPreferences(),settings:getSettings()
    };
    try {
      await Promise.all([
        saveCollection(backup.collection),
        saveProjects(backup.projects),
        saveGalleryRequests(backup.galleryRequests),
        saveRoomState(backup.room),
        savePreferences(backup.preferences),
        // saveSettings intentionally clears the current session key because backups never contain credentials.
        saveSettings(backup.settings)
      ]);
      await flushStorageWrites();
    } catch (error) {
      try {
        await Promise.all([saveCollection(previous.collection), saveProjects(previous.projects), saveGalleryRequests(previous.galleryRequests),
          saveRoomState(previous.room), savePreferences(previous.preferences), saveSettings(previous.settings)]);
        await flushStorageWrites();
      } catch { /* The original browser storage quota may also block rollback. */ }
      throw new Error(`Restore could not be completed. Previous data was restored where browser storage allowed it. ${error.message}`);
    }
    status.textContent = 'Backup restored. Reloading artzy…';
    window.location.reload();
  } catch (error) {
    status.textContent = error.message || 'The backup could not be restored.';
  } finally {
    $('#data-import-file').value = '';
  }
}


function populateProviderForm() {
  const settings = getSettings();
  const provider = settings.provider || 'mozilla_otari';
  $('#router-provider').value = provider;
  $('#router-model').value = settings.model || '';
  $('#router-base-url').value = settings.baseUrl || '';
  $('#router-key').value = settings.apiKey || '';
  $('#router-key').disabled = !getProviderDefaults(provider).needsKey;
  $('#router-key').type = 'password';
  $('#router-key-toggle').textContent = 'Show';
  $('#router-key-toggle').setAttribute('aria-pressed','false');
  $('#router-key-toggle').setAttribute('aria-label','Show API key');
  $('#router-status').textContent = '';
}

function openSettings() {
  setDialogOpen('settings-dialog', true);
}

function providerFromForm() {
  const provider = $('#router-provider').value;
  const defaults = getProviderDefaults(provider);
  return {
    ...getSettings(), provider,
    model:$('#router-model').value.trim() || defaults.model,
    baseUrl:$('#router-base-url').value.trim() || defaults.baseUrl,
    apiKey:$('#router-key').value.trim()
  };
}

function setProviderDefaultsInForm() {
  const defaults = getProviderDefaults($('#router-provider').value);
  $('#router-model').value = defaults.model;
  $('#router-base-url').value = defaults.baseUrl;
  $('#router-key').value = '';
  $('#router-key').disabled = !defaults.needsKey;
  $('#router-key').type = 'password';
  $('#router-key-toggle').textContent = 'Show';
  $('#router-key-toggle').setAttribute('aria-pressed','false');
  $('#router-key-toggle').setAttribute('aria-label','Show API key');
}

async function saveProvider() {
  const settings = providerFromForm();
  saveSettings(settings);
  $('#router-status').textContent = isProviderReady(getSettings()) ? 'Connection settings saved. Artzy is ready.' : (getProviderDefaults(settings.provider).needsKey ? 'Provider settings saved. Add an API key to enable chat.' : 'Provider settings saved.');
  updateAgentState();
}



function storeFramingQuoteInAcquisition(result, artwork) {
  const selection = getCurrentAcquisitionSelection(true);
  const records = getProjects();
  const selected = records.find((entry) => entry.id === selection.id);
  if (!selected) return;
  ensureProjectAlternatives(selected);
  let item = selected.items.find((entry) => entry.artworkId === artwork.id);
  if (!item) {
    item = {artworkId:artwork.id,mode:acquisitionMode,addedAt:new Date().toISOString(),artworkTitle:artwork.title,artworkSnapshot:artworkSnapshot(artwork)};
    selected.items.push(item);
  }
  item.framingQuote = {status:'structured quote received',peer:result.peer,provider:result.partner || 'Framing provider',origin:result.origin,quote:result.quote,requestedAt:new Date().toISOString(),sharedFields:result.sharedFields};
  syncActiveProposal(selected);
  saveProjects(records);
  if (currentArtwork?.id === artwork.id) renderFramingQuoteForArtwork(artwork);
}



// Main navigation and destination shortcuts.
$$('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
$('[data-home-link]').addEventListener('click', (event) => { event.preventDefault(); setView('home'); });
$('#collection-browse').addEventListener('click', () => setView('discover'));
$('#artist-search-form').addEventListener('submit', (event) => { event.preventDefault(); renderArtists($('#artist-search-input').value); });
$('#artist-search-input').addEventListener('input', (event) => renderArtists(event.target.value));
$('#artist-grid').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-artist-marketplace]');
  if (!button) return;
  $('#search-input').value = button.dataset.artistMarketplace;
  currentFilters = {...currentFilters,q:button.dataset.artistMarketplace};
  setView('discover');
  await loadCatalogue(currentFilters);
});
$('#search-form').addEventListener('submit', async (event) => { event.preventDefault(); currentFilters = filtersFromForm(); await loadCatalogue(currentFilters); });
$('#filters-toggle').addEventListener('click', () => {
  const open = $('#filters-panel').hidden;
  $('#filters-panel').hidden = !open;
  $('#filters-toggle').setAttribute('aria-expanded', String(open));
});
$('#filters-panel').addEventListener('submit', async (event) => { event.preventDefault(); currentFilters = filtersFromForm(); await loadCatalogue(currentFilters); });
$('#filters-panel').addEventListener('reset', () => setTimeout(async () => { currentFilters = filtersFromForm(); await loadCatalogue(currentFilters); }, 0));
$('#art-grid').addEventListener('click', (event) => { const favourite = event.target.closest('[data-favourite]'); if (favourite) { toggleFavourite(favourite.dataset.favourite); return; } const card = event.target.closest('[data-artwork]'); if (card) selectArtwork(card.dataset.artwork); });
$('#conversation').addEventListener('click', (event) => { const card = event.target.closest('[data-artwork]'); if (card) selectArtwork(card.dataset.artwork); });
document.addEventListener('error', (event) => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.matches('.art-image img, .artist-feature-image img, .landing-image img, #workspace-heading-artwork-image, #selected-art-image, .room-artwork img')) return;
  const frame = image.parentElement;
  image.hidden = true;
  image.removeAttribute('src');
  if (frame) {
    frame.classList.remove('has-image');
    frame.classList.add('image-unavailable');
  }
}, true);
$('#collection-grid').addEventListener('click', (event) => {
  const favourite = event.target.closest('[data-favourite]');
  if (favourite) { toggleFavourite(favourite.dataset.favourite); return; }
  const card = event.target.closest('[data-artwork]');
  if (card) selectArtwork(card.dataset.artwork);
});
$('#back-discover').addEventListener('click', () => setView('discover'));

// Display preferences.
$$('.pref-group button[data-theme]').forEach((button) => button.addEventListener('click', () => {
  const preferences = { ...getPreferences(), theme:button.dataset.theme };
  setPreferences(preferences);
  try { savePreferences(preferences); } catch { showToast('Theme changed for this page, but browser storage prevented it from being saved.'); }
}));
$$('.text-size button[data-scale]').forEach((button) => button.addEventListener('click', () => {
  const preferences = { ...getPreferences(), scale:button.dataset.scale };
  setPreferences(preferences);
  try { savePreferences(preferences); } catch { showToast('Text size changed for this page, but browser storage prevented it from being saved.'); }
}));

// Room preview controls are direct local UI operations, not registered agent writes.
$$('[data-wall]').forEach((button) => button.addEventListener('click', () => applyLocalRoomChange({wall:button.dataset.wall})));
$$('[data-scale-ref]').forEach((button) => button.addEventListener('click', () => applyLocalRoomChange({scaleReference:button.dataset.scaleRef})));
$('#room-preset').addEventListener('change', (event) => applyLocalRoomChange({preset:event.target.value}));
$('#room-add-artwork').addEventListener('click', addCurrentArtworkToRoom);
window.addEventListener('resize', () => renderRoomArtworks());

$('#room-artwork-group').addEventListener('click', (event) => {
  const move = event.target.closest('[data-nudge-room-art]');
  if (move) { nudgeRoomArtwork(move.dataset.nudgeRoomArt,move.dataset.direction); return; }
  const remove = event.target.closest('[data-remove-room-art]');
  if (!remove) return;
  const room = getRoomState();
  room.artworkIds = (room.artworkIds || []).filter((id) => id !== remove.dataset.removeRoomArt);
  const positions = {...(room.positions || {})};
  delete positions[remove.dataset.removeRoomArt];
  room.positions = positions;
  applyRoomState(room);
});
$('#room-layout-save').addEventListener('click',saveCurrentRoomLayout);
$('#room-layout-load').addEventListener('click',loadSavedRoomLayout);
$('#room-layout-delete').addEventListener('click',deleteSavedRoomLayout);
$('#room-layout-saved').addEventListener('change',() => {
  const selected = Boolean($('#room-layout-saved').value);
  $('#room-layout-load').disabled = !selected;
  $('#room-layout-delete').disabled = !selected;
});
$('#room-size-apply').addEventListener('click', () => {
  const width = Number($('#room-wall-width').value);
  const height = Number($('#room-wall-height').value);
  if (!Number.isFinite(width) || width < 3 || width > 40 || !Number.isFinite(height) || height < 2 || height > 20) {
    $('#room-layout-note').textContent = 'Enter a wall width from 3 to 40 ft and a wall height from 2 to 20 ft.';
    return;
  }
  applyLocalRoomChange({wallWidthFt:width,wallHeightFt:height});
});
$('#room-layout-reset').addEventListener('click',() => {
  const room = getRoomState();
  room.positions = {};
  applyRoomState(room);
  showToast('Arrangement reset to an even layout.');
});
$$('[data-acquisition]').forEach((button) => button.addEventListener('click', () => {
  acquisitionMode = button.dataset.acquisition;
  $$('[data-acquisition]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
  updatePriceBreakdown();
}));

// Registered site actions.
$('#studio-favourite').addEventListener('click', (event) => { const button = event.target.closest('[data-favourite]'); if (button) toggleFavourite(button.dataset.favourite); });
$$('[data-studio-tab]').forEach((button) => {
  button.addEventListener('click', () => setStudioTab(button.dataset.studioTab));
  button.addEventListener('keydown', (event) => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = $$('[data-studio-tab]');
    const current = tabs.indexOf(button);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    setStudioTab(tabs[next].dataset.studioTab);
  });
}); 
$('#acquisition-add').addEventListener('click', () => {
  if (!currentArtwork) return;
  runSiteAction('add_to_proposal_or_cart',{artwork_id:currentArtwork.id,mode:acquisitionMode});
});
$('#framing-quote-request').addEventListener('click',requestSelectedFramingQuote);
$('#provider-request-submit').addEventListener('click',() => {
  if (!currentArtwork) return;
  const args = {artwork_id:currentArtwork.id,mode:$('#provider-request-mode').value,buyer_name:$('#buyer-name').value.trim(),delivery_city:$('#buyer-delivery-city').value.trim()};
  if (!args.buyer_name || !args.delivery_city) {
    $('#provider-request-status').textContent = 'Enter your name and delivery city before reviewing the request.';
    return;
  }
  if (args.mode === 'rent_3mo' && !hasConfirmedRentalOffer(currentArtwork)) {
    $('#provider-request-status').textContent = 'This listing does not provide confirmed three-month rental terms. No request was sent.';
    return;
  }
  runSiteAction('confirm_artwork_hold',args).then((result) => {
    $('#provider-request-status').textContent = result.message || (result.status === 'succeeded' ? 'The provider returned a confirmation.' : 'The provider did not confirm this request.');
    renderGalleryRequests();
  });
});
$('#provider-request-mode').addEventListener('change',(event) => {
  const isRental = event.target.value === 'rent_3mo';
  $('#provider-request-status').textContent = isRental && currentArtwork && !hasConfirmedRentalOffer(currentArtwork)
    ? 'Rental is not available for this listing based on the supplied source terms.'
    : 'The request will be sent only after you review and confirm it.';
});
$('#provider-requests-list').addEventListener('click',(event) => {
  const refresh = event.target.closest('[data-refresh-gallery-request]');
  if (refresh) { updateGalleryRequest(refresh.dataset.refreshGalleryRequest,'refresh',refresh); return; }
  const cancel = event.target.closest('[data-cancel-gallery-request]');
  if (cancel) {
    const request = getGalleryRequests().find((item) => item.id === cancel.dataset.cancelGalleryRequest);
    if (!request) return;
    if (!window.confirm(`Request cancellation for ${request.artworkSnapshot?.title || 'this artwork'}? The provider must confirm cancellation.`)) return;
    updateGalleryRequest(request.id,'cancel',cancel);
  }
});

function setAssistantOpen(open, {focus = true} = {}) {
  const panel = $('#artzy-assistant-panel');
  const toggle = $('#assistant-toggle');
  if (!panel || !toggle) return;
  panel.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', open ? 'Hide Ask artzy' : 'Open Ask artzy');
  $('.assistant-open-label', toggle).hidden = open;
  $('.assistant-close-label', toggle).hidden = !open;
  if (open) {
    updateAssistantContextLabel();
    if (!isProviderReady()) $('#assistant-provider-settings').open = true;
    if (focus) requestAnimationFrame(() => $('#assistant-curator-input')?.focus());
  } else if (focus) {
    toggle.focus();
  }
}

function buildAssistantSessionContext() {
  const room = getRoomState();
  const artwork = currentArtwork ? {
    id:currentArtwork.id,
    title:currentArtwork.title || null,
    artist:currentArtwork.artist || null,
    medium:currentArtwork.medium || null,
    dimensions:currentArtwork.dimensions || null,
    year:currentArtwork.yearCreated || currentArtwork.year || null
  } : null;
  return {
    currentPage:activeView,
    selectedArtwork:artwork,
    room:{
      preset:room.preset,
      wallColour:room.wall,
      scaleReference:room.scaleReference,
      wallWidthFt:room.wallWidthFt,
      wallHeightFt:room.wallHeightFt,
      stagedArtworkIds:Array.isArray(room.artworkIds) ? room.artworkIds.slice(0,5) : []
    },
    learning:activeView === 'learn' ? {search:activeLearnQuery || '', selectedTopic:activeLearnTopic || ''} : null
  };
}

function updateAssistantContextLabel() {
  const label = $('#assistant-context-label');
  if (!label) return;
  if (currentArtwork) label.textContent = `Selected artwork: ${[currentArtwork.title,currentArtwork.artist].filter(Boolean).join(' · ')}`;
  else if (activeView === 'learn') label.textContent = activeLearnTopic ? `Learning topic: ${activeLearnTopic}` : 'Browsing art learning.';
  else if (activeView === 'discover') label.textContent = 'Browsing the Marketplace.';
  else if (activeView === 'artists') label.textContent = 'Exploring Canadian artists.';
  else if (activeView === 'collection') label.textContent = 'Looking at your saved artwork.';
  else label.textContent = 'Available throughout artzy.';
}

function renderSavedSessionConversation() {
  if (!chatHistory.length) return;
  ['#conversation','#global-conversation'].forEach((selector) => {
    const feed = $(selector);
    if (feed) feed.replaceChildren();
  });
  chatHistory.forEach((entry) => appendMessage(entry.role, entry.content));
}

$('#assistant-toggle').addEventListener('click', () => setAssistantOpen($('#artzy-assistant-panel').hidden));
$('#assistant-hide').addEventListener('click', () => setAssistantOpen(false));
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || $('#artzy-assistant-panel').hidden) return;
  if ($('#review-dialog').open || $('#settings-dialog').open) return;
  event.preventDefault();
  setAssistantOpen(false);
});

// Site-wide curator conversations share one browser runtime and conversation history.
$('#curator-form').addEventListener('submit', (event) => { event.preventDefault(); sendCuratorMessage($('#curator-input').value, '#curator-input'); });
$('#assistant-curator-form').addEventListener('submit', (event) => { event.preventDefault(); sendCuratorMessage($('#assistant-curator-input').value, '#assistant-curator-input'); });
$$('[data-prompt]').forEach((button) => button.addEventListener('click', () => {
  const insideAssistant = button.closest('#artzy-assistant-panel');
  sendCuratorMessage(button.dataset.prompt, insideAssistant ? '#assistant-curator-input' : '#curator-input');
}));
$('#global-conversation').addEventListener('click', (event) => { const card = event.target.closest('[data-artwork]'); if (card) selectArtwork(card.dataset.artwork); });
$('#learn-search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  renderLearnPage($('#learn-search-input').value.trim(), true);
});
$('#learn-search-input').addEventListener('input', (event) => renderLearnPage(event.target.value.trim(), true));
$('#learn-topic-groups').addEventListener('click', (event) => {
  const button = event.target.closest('[data-learn-guide]');
  if (!button) return;
  activeLearnTopic = button.dataset.learnGuide;
  renderLearnPage(activeLearnQuery);
});

// Settings and provider routing.
$('#settings-open').addEventListener('click', openSettings);
$('#data-export').addEventListener('click',downloadArtzyBackup);
$('#data-import').addEventListener('click',() => $('#data-import-file').click());
$('#data-import-file').addEventListener('change',(event) => restoreArtzyBackup(event.target.files?.[0]));
$$('[data-close-dialog]').forEach((button) => button.addEventListener('click', () => setDialogOpen(button.dataset.closeDialog, false)));
$('#router-provider').addEventListener('change', setProviderDefaultsInForm);
$('#router-key-toggle').addEventListener('click', () => {
  const key = $('#router-key');
  const show = key.type === 'password';
  key.type = show ? 'text' : 'password';
  $('#router-key-toggle').textContent = show ? 'Hide' : 'Show';
  $('#router-key-toggle').setAttribute('aria-pressed',String(show));
  $('#router-key-toggle').setAttribute('aria-label',show ? 'Hide API key' : 'Show API key');
});
$('#router-save').addEventListener('click', saveProvider);
$('#router-clear').addEventListener('click', () => {
  clearProviderCredentials();
  $('#router-key').value = '';
  $('#router-status').textContent = 'API key cleared from this browser tab.';
  updateAgentState();
});
$('#router-test').addEventListener('click', async () => {
  const settings = providerFromForm();
  $('#router-status').textContent = 'Testing provider connection…';
  try {
    const result = await chatCompletion([{role:'user',content:'Reply with the single word OK.'}], [], settings);
    $('#router-status').textContent = `Connection successful. Response from ${result.model}: ${result.message.content || 'Tool-only response'}`;
  } catch (error) {
    $('#router-status').textContent = error.message;
  }
});

// Action review modal: the runtime, not the model, owns approval.
$('#review-approve').addEventListener('click', () => resolveReview(true));
$('#review-cancel').addEventListener('click', () => resolveReview(false));
$('#review-dialog').addEventListener('cancel', (event) => { event.preventDefault(); resolveReview(false); });
$('#settings-dialog').addEventListener('cancel', () => setDialogOpen('settings-dialog', false));

// Startup.
window.addEventListener('artzy:storage-error', (event) => {
  showToast(event.detail?.message || 'A saved change could not be written to this browser.');
});
if (!initialStorageStatus.persistent) {
  showToast('IndexedDB is unavailable. Changes may not persist after this tab closes.');
  const backupStatus = document.querySelector('#data-backup-status');
  if (backupStatus) backupStatus.textContent = `Browser storage is unavailable. Changes will not persist after this tab closes. ${initialStorageStatus.error}`;
}
setPreferences();
populateProviderForm();
$('#assistant-provider-settings').open = !isProviderReady();
applyRoomState(getRoomState());
renderArtists();
renderLandingArtwork();
renderCatalogue(currentCatalogue, false);
renderCollection();
updateFramingServiceAvailability();
renderGalleryRequests();
setView('home');
const restoredArtworkId = readSessionArtworkId();
if (restoredArtworkId) selectArtwork(restoredArtworkId, {navigate:false});
renderSavedSessionConversation();
updateAgentState();
renderLearnPage();
setAssistantOpen(false, {focus:false});

