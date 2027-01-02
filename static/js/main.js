import { REFERENCE_ARTWORKS, fetchCatalogue, getArtworkById, dimensionsLabel, sanitizeArtworkImageUrl, artworkImageUrl, artworkImageFallbackUrl, artworkImageFallbackUrls, hasConfirmedRentalOffer } from './data/catalogue.js';
import { ARTIST_PROFILES, findCuratedArtists, fetchArtistDirectoryPage, findNamedArtistRecords } from './data/artists.js?v=20270102-recovery-v22';
import { getGuide, GUIDE_GROUPS } from './data/guides.js';
import { SiteActions, ACTION_DEFINITIONS } from './core/actions.js?v=20270102-recovery-v22';
import { PeerNetworkClient } from './core/peer-network.js';
import { createArtzyBackup, parseArtzyBackup } from './core/backup.js';
import { getProviderDefaults, getActiveProvider, isProviderReady, chatCompletion } from './core/router.js';
import { initializeStorage, flushStorageWrites, getStorageStatus, getPreferences, savePreferences, getSettings, saveSettings, clearProviderCredentials, getCollection, saveCollection, getAcquisitionSelection, saveAcquisitionSelection } from './core/storage.js';

// Hydrate the origin-local IndexedDB before any synchronous UI reads occur.
const initialStorageStatus = await initializeStorage();

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

let currentCatalogue = [...REFERENCE_ARTWORKS];
let currentArtwork = null;
let acquisitionMode = 'rent_3mo';
let activeView = 'landing';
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

const artActions = new SiteActions({
  getCurrentArtworkId:() => currentArtwork?.id || null,
  getSelectedMode:() => acquisitionMode,
  getArtwork:(id) => currentArtwork?.id === id ? currentArtwork : findArtwork(id),
  getDirectoryArtists:() => dynamicArtists,
  reviewAction:showActionReview,
  notify:showToast
});

window.__artzySiteActions = artActions;

// First-party UI initialization must never depend on publication endpoints.
// A public manifest can be unavailable during deployment or configuration; that
// must not prevent navigation, search, settings or other local interactions.
// Seed the runtime with the same local action definitions synchronously, then
// replace them with the published registerActions module if it loads correctly.
let actionManifest = { peer_policy:{mode:'open',deny_origins:[]}, networks:[{name:'artzy',front_man:'gallery_curator'}] };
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
    actionModuleUrl.searchParams.set('v','20270102-recovery-v22');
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

const peerClient = new PeerNetworkClient({
  consent:showPeerConsent,
  onEvent:(event) => {
    executionEvents.unshift({...event, at:new Date().toISOString()});
    executionEvents = executionEvents.slice(0,40);
  }
});

// First-party chat receives its own graph, manifest and link map with the page.
// Public JSON routes remain available for other Agentic Web sites, but an
// unavailable publication endpoint must not prevent local inference.
function readLocalAgentResources() {
  const source = $('#artzy-local-agent-resources');
  if (!source) return null;
  try {
    const origin = window.location.origin;
    const data = JSON.parse(source.textContent, (_key, value) => {
      if (typeof value !== 'string') return value;
      return value.replaceAll('https://artzy-agent-mcp.invalid/api/mcp', origin + '/api/mcp')
        .replaceAll('https://artzy-agent.invalid/artzy', origin + '/artzy');
    });
    return data.network && data.manifest && data.links ? data : null;
  } catch (error) {
    console.warn('[artzy] Local agent configuration could not be read.', error);
    return null;
  }
}
const localAgentResources = readLocalAgentResources();

// Keep ordinary pages independent of the optional AI runtime. Load it only
// when the visitor submits a chat request; a failed import cannot stop the UI.
let assistantRuntimePromise = null;
function getAssistantRuntime() {
  if (!assistantRuntimePromise) {
    assistantRuntimePromise = (async () => {
      const {ArtzyAgentRuntime} = await import('./core/agent-runtime.js?v=20270102-recovery-v22');
      const runtime = new ArtzyAgentRuntime({
        ...(localAgentResources ? {
          getNetwork: () => localAgentResources.network,
          getManifest: () => localAgentResources.manifest,
          getLinks: () => localAgentResources.links
        } : {}),
        actions:artActions,
        registeredActions:registeredSiteActions,
        requestConsent:showPeerConsent,
        onToolEvent:(event) => {
          executionEvents.unshift({...event, at:event.at || new Date().toISOString()});
          executionEvents = executionEvents.slice(0,40);
        },
        onToolResult:(result, metadata = {}) => {
          if (Array.isArray(result?.artworks)) {
            currentCatalogue = result.artworks;
            appendSearchCards(result.artworks);
          }
          if (metadata.action === 'save_acquisition_selection' && result?.status === 'succeeded') {
            updateAcquisitionButton();
            if (activeView === 'collection') renderCollection();
          }
        }
      });
      
      runtime.setRemoteNetworkRunner(async ({networkUrl,request,slyData = {},budget = null,deadline = 0,sourceManifest = null,peerPath = []}) => peerClient.loadAndRunNetwork({
        networkUrl, request, partner:'Linked peer agent network',
        purpose:'Load and run the linked network locally in the artzy browser.',
        fields:[], slyData, budget, deadline:deadline || budget?.deadline || 0, sourceManifest, peerPath,
        runNetwork:(network,front,prompt,privateContext = {},sharedBudget = null,peerContext = {}) => runtime.runExternalNetwork(network,front,prompt,{slyData:privateContext,budget:sharedBudget,manifest:peerContext.manifest,networkLinks:peerContext.networkLinks,linkDeclarations:peerContext.linkDeclarations,peerPath:peerContext.peerPath})
      }));
      return runtime;
    })().catch(error => {
      assistantRuntimePromise = null;
      throw error;
    });
  }
  return assistantRuntimePromise;
}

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

const VIEW_PATHS = {landing:'/',artists:'/artists',learn:'/learn',discover:'/marketplace',collection:'/collection'};

function setView(view, {historyMode = 'push'} = {}) {
  const allowed = new Set(['landing','artists','learn','discover','collection','workspace']);
  if (!allowed.has(view)) view = 'landing';
  activeView = view;
  const path = view === 'workspace' && currentArtwork?.id
    ? `/artwork/${encodeURIComponent(currentArtwork.id)}`
    : (VIEW_PATHS[view] || '/');
  if (historyMode === 'push' && window.location.pathname !== path) window.history.pushState({view}, '', path);
  else if (historyMode === 'replace' && window.location.pathname !== path) window.history.replaceState({view}, '', path);

  $('#landing-view').hidden = view !== 'landing';
  $('#artists-view').hidden = view !== 'artists';
  $('#discover-view').hidden = view !== 'discover';
  $('#workspace-view').hidden = view !== 'workspace';
  $('#collection-view').hidden = view !== 'collection';
  $('#learn-view').hidden = view !== 'learn';
  const navView = view === 'workspace' ? 'discover' : view;
  $$('.nav-link').forEach((link) => {
    const current = link.dataset.view === navView;
    link.classList.toggle('is-active', current);
    if (current) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
  });
  if (view === 'landing') renderLandingPage();
  if (view === 'discover') void loadCatalogue(currentFilters);
  if (view === 'artists') void loadArtists($('#artist-search-input')?.value || '');
  if (view === 'artists') renderArtists($('#artist-search-input')?.value || '');
  if (view === 'collection') renderCollection();
  if (view === 'learn') renderLearnPage();
  window.scrollTo({ top:0, behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function routeFromLocation() {
  const path = window.location.pathname;
  const artworkMatch = path.match(/^\/artwork\/([^/]+)\/?$/);
  if (artworkMatch) {
    let artworkId = '';
    try { artworkId = decodeURIComponent(artworkMatch[1]); } catch { artworkId = ''; }
    return {view:'workspace',artworkId};
  }
  const routes = {'/':'landing','/marketplace':'discover','/artists':'artists','/learn':'learn','/collection':'collection'};
  return {view:routes[path.replace(/\/$/,'') || '/'] || 'discover',artworkId:''};
}

async function restoreLocation() {
  const route = routeFromLocation();
  if (route.view === 'workspace' && route.artworkId) {
    let artwork = findArtwork(route.artworkId);
    if (!artwork && (route.artworkId.startsWith('ontario-art-') || route.artworkId.startsWith('mac-art-'))) {
      try {
        const response = await fetch(`/api/catalogue/artwork/${encodeURIComponent(route.artworkId)}`,{credentials:'same-origin',headers:{Accept:'application/json'}});
        if (response.ok) { artwork = await response.json(); currentCatalogue.push(artwork); }
      } catch { /* Fall through to the normal route recovery. */ }
    }
    if (artwork) {
      selectArtwork(route.artworkId,{navigate:false});
      setView('workspace',{historyMode:'none'});
      return;
    }
    showToast('That artwork could not be found. Showing the Marketplace instead.');
    setView('discover',{historyMode:'replace'});
    return;
  }
  setView(route.view,{historyMode:'none'});
}

function setViewFromControl(event) {
  const control = event.currentTarget;
  if (control instanceof HTMLAnchorElement) event.preventDefault();
  setView(control.dataset.view);
}

window.addEventListener('popstate', restoreLocation);

function isArtworkFavourite(id) {
  return getCollection().some((item) => (typeof item === 'string' ? item : item?.id) === id);
}

function favouriteButtonHtml(artwork, context = 'card') {
  const saved = isArtworkFavourite(artwork.id);
  const label = saved ? 'Remove from my collection' : 'Save to my collection';
  return `<button type="button" class="favourite-toggle${context === 'card' ? ' favourite-toggle-card' : ''}" data-favourite="${escapeHTML(artwork.id)}" aria-pressed="${saved ? 'true' : 'false'}" aria-label="${label}: ${escapeHTML(artwork.title || 'artwork')}" title="${label}">${saved ? '♥' : '♡'}${context === 'studio' ? `<span>${saved ? 'Saved to collection' : 'Save to collection'}</span>` : ''}</button>`;
}

function getCardHtml(artwork, actionLabel = 'Explore this artwork') {
  const imageUrl = artworkImageUrl(artwork);
  const artist = artwork.artist || 'Artist not listed';
  const dims = dimensionsLabel(artwork) || artwork.dimensionsText || '';
  const year = Number.isInteger(artwork.yearCreated) ? String(artwork.yearCreated) : '';
  const metadata = [artwork.medium, year, dims].filter(Boolean).join(' · ');
  const isCollectionRecord = artwork.isForSale === false || artwork.recordType === 'collection';
  const price = isCollectionRecord
    ? '<span class="card-price">Public collection</span>'
    : Number.isFinite(artwork.priceCAD)
      ? `<span class="card-price">CA$${artwork.priceCAD.toLocaleString('en-CA')}</span>`
      : '<span class="card-price">Price not supplied</span>';
  const fallbackUrls = artworkImageFallbackUrls(artwork);
  return `<article class="art-card">
    <a class="art-card-main" href="/artwork/${encodeURIComponent(artwork.id)}" data-artwork="${escapeHTML(artwork.id)}" aria-label="${escapeHTML(actionLabel)}: ${escapeHTML(artwork.title)} by ${escapeHTML(artist)}">
      <span class="art-image ${imageUrl ? 'has-image' : 'no-image'}">${imageUrl ? `<img src="${escapeHTML(imageUrl)}"${fallbackUrls.length ? ` data-fallback-urls="${escapeHTML(JSON.stringify(fallbackUrls))}"` : ''} alt="${escapeHTML(artwork.title)} by ${escapeHTML(artist)}" loading="lazy" decoding="async">` : ''}</span>
      <span class="art-card-copy"><strong class="art-title">${escapeHTML(artwork.title)}</strong><span class="art-artist">${escapeHTML(artist)}</span>${metadata ? `<span class="card-meta">${escapeHTML(metadata)}</span>` : ''}<span class="art-card-bottom">${price}<span class="card-open-label">Explore artwork →</span></span></span>
    </a>
    ${favouriteButtonHtml(artwork)}
  </article>`;
}

let dynamicArtists = [];
let artistPage = 1;
let artistHasMore = false;
let artistTotal = 0;
let artistQuery = '';
let artistSearchTimer = null;

function renderArtists(query = '', append = false) {
  const grid = $('#artist-grid');
  if (!grid) return;
  const needle = String(query || '').trim().toLocaleLowerCase();
  const curated = findCuratedArtists(query);
  const external = dynamicArtists.filter((artist) => !ARTIST_PROFILES.some((item) => item.name.toLocaleLowerCase() === String(artist.name || '').toLocaleLowerCase()));
  const records = [...curated,...external];
  const html = records.map((artist) => {
    const artwork = artist.profileType === 'curated'
      ? REFERENCE_ARTWORKS.find((item) => item.id === artist.featuredArtworkId)
      : {id:artist.featuredArtworkId,title:artist.featuredArtworkTitle || 'Artwork in a Canadian public collection',medium:artist.featuredArtworkMedium || '',yearCreated:artist.featuredArtworkYear,imageUrl:artist.imageUrl,sourceUrl:artist.sourceUrl,recordType:'collection',isForSale:false};
    const imageUrl = artwork ? artworkImageUrl(artwork) : '';
    const fallbackUrls = artwork ? artworkImageFallbackUrls(artwork) : [];
    const image = imageUrl ? `<img src="${escapeHTML(imageUrl)}"${fallbackUrls.length ? ` data-fallback-urls="${escapeHTML(JSON.stringify(fallbackUrls))}"` : ''} alt="${escapeHTML(artwork.title)} by ${escapeHTML(artist.name)}" loading="lazy" decoding="async">` : '';
    const caption = artwork ? `<span class="artist-image-label"><strong>${escapeHTML(artwork.title)}</strong><span>${escapeHTML([artwork.medium,artwork.yearCreated].filter(Boolean).join(' · '))}</span></span>` : '';
    const introduction = artist.introduction || 'A biographical statement is not supplied in the public collection record.';
    const materials = artist.learning || artist.practice || 'The public collection records these works under the mediums shown below.';
    const location = artist.location || 'Location not supplied';
    const profileLink = artist.profileUrl ? `<a href="${escapeHTML(artist.profileUrl)}" target="_blank" rel="noopener noreferrer">Artist profile ↗</a>` : `<a href="${escapeHTML(artist.sourceUrl || 'https://macm.org/collection/')}" target="_blank" rel="noopener noreferrer">Collection record ↗</a>`;
    const count = Number.isFinite(artist.artworkCount) ? `<p class="artist-work-count">${artist.artworkCount} recorded works in this collection</p>` : '';
    return `<article class="artist-card"><div class="artist-feature-image${imageUrl ? ' has-image' : ' no-image'}">${image}${caption}</div><div class="artist-card-body"><p class="artist-location">${escapeHTML(location)}</p><h2>${escapeHTML(artist.name)}</h2><p class="artist-practice">${escapeHTML(artist.practice || 'Practice details not supplied')}</p><section class="artist-info-block"><h3>Background and practice</h3><p class="artist-introduction">${escapeHTML(introduction)}</p></section><section class="artist-info-block artist-materials-block"><h3>Materials and approach</h3><p>${escapeHTML(materials)}</p></section>${count}<div class="artist-card-actions">${profileLink}<button type="button" class="button secondary small" data-artist-marketplace="${escapeHTML(artist.name)}">Explore artworks</button></div></div></article>`;
  }).join('');
  grid.innerHTML = append ? grid.innerHTML + html : html;
  $('#artist-empty').hidden = grid.children.length > 0;
  $('#artist-search-status').textContent = needle ? `${curated.length + external.length} artist records found` : '';
  const summary = $('#artist-results-summary');
  if (summary) summary.textContent = `${grid.children.length.toLocaleString('en-CA')} shown${artistTotal ? ` · ${artistTotal.toLocaleString('en-CA')} artist records in the collection` : ''}.`;
  const more = $('#artist-load-more');
  if (more) more.hidden = !artistHasMore;
}

async function loadArtists(query = '') {
  artistQuery = String(query || '').trim();
  artistPage = 1;
  dynamicArtists = [];
  artistHasMore = false;
  const grid = $('#artist-grid');
  if (grid) grid.innerHTML = '<p class="settings-help">Loading artists…</p>';
  try {
    const data = await fetchArtistDirectoryPage(artistQuery,{page:1,pageSize:24});
    dynamicArtists = Array.isArray(data.artists) ? data.artists : [];
    artistTotal = Number(data.total || 0);
    artistHasMore = data.hasMore === true;
  } catch {
    artistTotal = 0;
    artistHasMore = false;
  }
  renderArtists(artistQuery);
}

async function loadMoreArtists() {
  if (!artistHasMore) return;
  const button = $('#artist-load-more');
  if (button) button.disabled = true;
  try {
    const data = await fetchArtistDirectoryPage(artistQuery,{page:artistPage+1,pageSize:24});
    artistPage = Number(data.page || artistPage + 1);
    dynamicArtists = [...dynamicArtists,...(Array.isArray(data.artists) ? data.artists : [])];
    artistTotal = Number(data.total || artistTotal);
    artistHasMore = data.hasMore === true;
    renderArtists(artistQuery);
  } catch { showToast('More artists could not be loaded right now.'); }
  finally { if (button) button.disabled = false; }
}

let cataloguePage = 1;
let catalogueHasMore = false;
let catalogueMode = 'all';

async function loadCatalogue(filters = currentFilters, {append = false} = {}) {
  const summary = $('#catalogue-results-summary');
  if (summary) { summary.textContent = ''; summary.hidden = true; }
  const modeControl = $('#catalogue-mode');
  catalogueMode = modeControl?.value || catalogueMode || 'all';
  const requestedPage = append ? cataloguePage + 1 : 1;
  if (!append) {
    $('#catalogue-empty').hidden = true;
    $('#art-grid').innerHTML = '<p class="settings-help">Loading artworks…</p>';
    currentCatalogue = [];
  }
  const button = $('#catalogue-load-more');
  if (button) button.disabled = true;
  try {
    const results = await fetchCatalogue(filters,'',{page:requestedPage,pageSize:24,mode:catalogueMode});
    currentCatalogue = append ? [...currentCatalogue,...results] : [...results];
    cataloguePage = results.page || requestedPage;
    catalogueHasMore = results.hasMore === true;
    renderCatalogue(currentCatalogue,false);
    if (summary && catalogueMode !== 'listings' && results.sourceAvailable === false) {
      summary.textContent = 'Public collection search is temporarily unavailable.';
      summary.hidden = false;
    }
    if (button) button.hidden = !catalogueHasMore;
  } catch (error) {
    if (!append) {
      currentCatalogue = catalogueMode === 'collection' ? [] : [...REFERENCE_ARTWORKS];
      renderCatalogue(currentCatalogue,false);
    }
    if (summary) {
      summary.textContent = 'Artwork search is temporarily unavailable.';
      summary.hidden = false;
    }
    if (button && !append) button.hidden = true;
  } finally {
    if (button) button.disabled = false;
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
  $('#catalogue-note').textContent = sourceErrors.length ? `${sourceErrors.length} source results could not be loaded.` : '';
}

function renderLandingPage() {
  const feature = REFERENCE_ARTWORKS.find((item) => item.id === 'saatchi-rapids') || REFERENCE_ARTWORKS[0];
  const image = $('#landing-feature-image');
  const link = $('#landing-featured-work');
  if (feature && image && link) {
    const imageUrl = artworkImageUrl(feature);
    image.alt = `${feature.title} by ${feature.artist}`;
    image.hidden = !imageUrl;
    if (!image.dataset.fallbackUrls) image.dataset.fallbackUrls = JSON.stringify(artworkImageFallbackUrls(feature));
    if (!image.dataset.fallbackIndex) image.dataset.fallbackIndex = '0';
    // Preserve an artist-hosted fallback already selected by the early image-error handler.
    if (imageUrl && !image.getAttribute('src')) image.src = imageUrl;
    link.href = `/artwork/${encodeURIComponent(feature.id)}`;
    link.dataset.artwork = feature.id;
    $('#landing-feature-title').textContent = feature.title;
    $('#landing-feature-meta').textContent = [feature.artist, feature.medium, feature.yearCreated].filter(Boolean).join(' · ');
    link.setAttribute('aria-label', `Explore ${feature.title} by ${feature.artist}`);
  }
  const grid = $('#landing-art-grid');
  if (grid) {
    const featured = REFERENCE_ARTWORKS.filter((item) => item.id !== feature?.id).slice(0, 3);
    grid.innerHTML = featured.map((item) => getCardHtml(item)).join('');
  }
}

async function loadLandingHighlights() {
  try {
    const records = await fetchCatalogue({},'',{page:1,pageSize:3,mode:'collection'});
    if (!records.length) return;
    const grid = $('#landing-art-grid');
    if (!grid) return;
    const currentIds = new Set([...grid.querySelectorAll('[data-artwork]')].map((el) => el.dataset.artwork));
    const fresh = records.filter((item) => !currentIds.has(item.id));
    if (fresh.length) grid.insertAdjacentHTML('beforeend',fresh.slice(0,3).map((item) => getCardHtml(item,'Explore this collection artwork')).join(''));
  } catch { /* Landing page keeps its built-in real sales-listing selection. */ }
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

function artworkImageClass() { return 'artwork'; }

function findArtwork(id) {
  const catalogueRecord = currentCatalogue.find((item) => item.id === id);
  if (catalogueRecord) return catalogueRecord;
  const saved = getCollection().find((item) => typeof item === 'object' && item.id === id);
  if (saved) return saved;
  const selectionSnapshot = getAcquisitionSelection().find((item) => item.artworkId === id && item.artworkSnapshot && typeof item.artworkSnapshot === 'object');
  if (selectionSnapshot) return {id:selectionSnapshot.artworkId,...selectionSnapshot.artworkSnapshot};
  return getArtworkById(id);
}

function selectArtwork(id, {navigate = true} = {}) {
  const artwork = findArtwork(id);
  if (!artwork) { showToast('That artwork is no longer available in this selection.'); return; }
  currentArtwork = artwork;
  try { globalThis.sessionStorage?.setItem(SESSION_ARTWORK_KEY, artwork.id); } catch { /* Keep current selection in memory if tab storage is unavailable. */ }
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
  const imageUrl = artworkImageUrl(artwork);
  const imageFrame = $('#workspace-heading-image');
  const image = $('#workspace-heading-artwork-image');
  imageFrame.classList.toggle('has-image', Boolean(imageUrl));
  if (imageUrl) { image.src = imageUrl; image.hidden = false; image.dataset.fallbackUrls = JSON.stringify(artworkImageFallbackUrls(artwork)); image.dataset.fallbackIndex = '0'; }
  else { image.removeAttribute('src'); image.hidden = true; }
  $$('[data-acquisition]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.acquisition === acquisitionMode)));
  updatePriceBreakdown();
  updateAcquisitionButton();
  if (navigate) setView('workspace');
}

function moneyCAD(value) { return Number.isFinite(value) && value >= 0 ? `CA$${value.toLocaleString('en-CA', {maximumFractionDigits:2})}` : 'Not supplied'; }

function updatePriceBreakdown() {
  if (!currentArtwork) return;
  const collectionRecord = currentArtwork.isForSale === false || currentArtwork.recordType === 'collection';
  const acquisitionControls = $('#acquisition-controls');
  const collectionNote = $('#acquisition-collection-note');
  if (acquisitionControls) acquisitionControls.hidden = collectionRecord;
  if (collectionNote) collectionNote.hidden = !collectionRecord;
  if (collectionRecord) { $('#price-breakdown').innerHTML = ''; return; }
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
    ['Medium', artwork.medium], ['Dimensions', dimensionsLabel(artwork) || artwork.dimensionsText], ['Year', artwork.yearCreated],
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


function appendMessage(role, text, resultCards = []) {
  const paragraphs = [];
  const feeds = [$('#global-conversation')].filter(Boolean);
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
        button.className = 'message-result-card';
        button.dataset.artwork = artwork.id;
        button.setAttribute('aria-label',`Open ${artwork.title || 'artwork'} by ${artwork.artist || 'artist'} in Art Studio`);
        const imageUrl = artworkImageUrl(artwork);
        if (imageUrl) {
          const image = document.createElement('img');
          image.src = imageUrl;
          image.dataset.fallbackUrls = JSON.stringify(artworkImageFallbackUrls(artwork)); image.dataset.fallbackIndex = '0';
          image.alt = '';
          image.loading = 'lazy';
          image.decoding = 'async';
          button.append(image);
        }
        const copy = document.createElement('span');
        copy.className = 'message-result-copy';
        const title = document.createElement('strong');
        title.textContent = artwork.title || 'Artwork';
        const metadata = document.createElement('small');
        metadata.textContent = [artwork.artist,artwork.medium,dimensionsLabel(artwork)].filter(Boolean).join(' · ');
        copy.append(title,metadata);
        button.append(copy);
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


function reviewHtml({ name, effect, args, source }) {
  if (name === 'get_my_collection') return '<p>Allow Ask artzy to read your requested saved artworks or acquisition options and share those records with your selected AI provider for this answer?</p><p>No API key or unrelated settings will be included.</p>';
  const effectLabel = effect === 'write' ? 'Local update' : 'Read action';
  const actionLabel = ({save_acquisition_selection:'Save acquisition option',search_local_artworks:'Search artwork catalogue',get_art_collecting_guide:'Open art learning guide'})[name] || 'Review action';
  const readableArgs = Object.fromEntries(Object.entries(args || {}).map(([key,value]) => [key.replaceAll('_',' '),value]));
  return `<p>${effectLabel}. Review the details before continuing.</p><dl class="review-list"><dt>Action</dt><dd>${escapeHTML(actionLabel)}</dd><dt>Requested by</dt><dd>${escapeHTML(source)}</dd><dt>Destination</dt><dd>artzy browser storage</dd><dt>Details</dt><dd><pre>${escapeHTML(JSON.stringify(readableArgs,null,2))}</pre></dd></dl>`;
}

function showActionReview(details) {
  return new Promise((resolve) => {
    pendingReview = details;
    reviewResolve = resolve;
    $('#review-title').textContent = details.name === 'get_my_collection' ? 'Allow collection access' : details.effect === 'irreversible' ? 'Confirm this request' : 'Review proposed update';
    $('#review-content').innerHTML = reviewHtml(details);
    $('#review-approve').textContent = details.name === 'get_my_collection' ? 'Allow access' : details.effect === 'irreversible' ? 'Confirm request' : 'Apply update';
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
    const result = await artActions.execute(name,args,{source:'user'});
    $('#acquisition-feedback').textContent = result.message || (result.status === 'succeeded' ? 'Update saved.' : 'The action was not completed.');
    showToast(result.message || 'Action complete.');
    if (name === 'save_acquisition_selection' && result.status === 'succeeded') {
      updateAcquisitionButton();
      if (activeView === 'collection') renderCollection();
    }
    return result;
  } catch (error) {
    $('#acquisition-feedback').textContent = error.message;
    showToast(error.message);
    return {status:'failed',message:error.message};
  }
}

function renderCollection() {
  const collection = getCollection();
  const unique = collection.map((item) => typeof item === 'string' ? findArtwork(item) : item).filter(Boolean);
  $('#collection-grid').innerHTML = unique.map((artwork) => getCardHtml(artwork)).join('');
  $('#collection-empty').hidden = unique.length > 0;

  const savedOptions = getAcquisitionSelection();
  const optionGrid = $('#acquisition-selection-grid');
  const optionEmpty = $('#acquisition-selection-empty');
  if (optionGrid) {
    optionGrid.innerHTML = savedOptions.map((item) => {
      const artwork = item.artworkSnapshot ? {id:item.artworkId,...item.artworkSnapshot} : findArtwork(item.artworkId);
      if (!artwork) return '';
      const imageUrl = artworkImageUrl(artwork);
      const imageFallback = artworkImageFallbackUrl(artwork);
      const mode = item.mode === 'rent_3mo' ? 'Three-month rental' : 'Purchase';
      return `<article class="saved-acquisition-card">
        <a class="saved-acquisition-image" href="/artwork/${encodeURIComponent(item.artworkId)}" data-artwork="${escapeHTML(item.artworkId)}" aria-label="Review ${escapeHTML(artwork.title)} in Art Studio">${imageUrl ? `<img src="${escapeHTML(imageUrl)}"${imageFallback ? ` data-fallback-urls="${escapeHTML(JSON.stringify(artworkImageFallbackUrls(artwork)))}"` : ''} alt="${escapeHTML(artwork.title)} by ${escapeHTML(artwork.artist || '')}" loading="lazy" decoding="async">` : ''}</a>
        <div class="saved-acquisition-copy"><span class="saved-acquisition-mode">${mode}</span><h3>${escapeHTML(artwork.title || item.artworkTitle || 'Artwork')}</h3><p>${escapeHTML(artwork.artist || '')}</p><p class="saved-acquisition-details">${escapeHTML([artwork.medium,dimensionsLabel(artwork)].filter(Boolean).join(' · '))}</p><div class="saved-acquisition-actions"><a class="button secondary small" href="/artwork/${encodeURIComponent(item.artworkId)}" data-artwork="${escapeHTML(item.artworkId)}">Review artwork</a><button type="button" class="text-button danger" data-remove-acquisition="${escapeHTML(item.artworkId)}">Remove option</button></div></div>
      </article>`;
    }).join('');
  }
  if (optionEmpty) optionEmpty.hidden = savedOptions.length > 0;
  if (currentArtwork) updateStudioFavourite(currentArtwork);
}

async function toggleFavourite(id) {
  const artwork = findArtwork(id);
  if (!artwork) return;
  const collection = getCollection();
  const index = collection.findIndex((item) => (typeof item === 'string' ? item : item?.id) === id);
  const removing = index >= 0;
  if (removing) collection.splice(index, 1);
  else collection.push({ id:artwork.id, ...artworkSnapshot(artwork) });
  const saved = await saveCollection(collection);
  if (!saved) {
    showToast('Your collection could not be saved in this browser. Check storage availability and try again.');
    return;
  }
  showToast(removing ? 'Removed from your collection.' : 'Saved to your collection.');
  renderCatalogue(currentCatalogue, false);
  renderLandingPage();
  if (activeView === 'collection') renderCollection();
  if (currentArtwork?.id === id) updateStudioFavourite(currentArtwork);
}

function getAcquisitionItem(artworkId) {
  return getAcquisitionSelection().find((item) => item.artworkId === artworkId) || null;
}

function updateAcquisitionButton() {
  const button = $('#acquisition-add');
  if (!button || !currentArtwork) return;
  const existing = getAcquisitionItem(currentArtwork.id);
  button.textContent = existing ? 'Update saved option' : 'Save acquisition option';
}

function artworkSnapshot(artwork) {
  return {
    title:artwork.title, artist:artwork.artist || null, medium:artwork.medium || null,
    yearCreated:artwork.yearCreated || artwork.year || null, artworkNote:artwork.artworkNote || null,
    dimensions:artwork.dimensions || null, dimensionsText:artwork.dimensionsText || null,
    imageUrl:sanitizeArtworkImageUrl(artwork.imageUrl), imageFallbackUrl:sanitizeArtworkImageUrl(artwork.imageFallbackUrl || ''),
    sourceUrl:artwork.sourceUrl || null, priceCAD:artwork.priceCAD ?? null,
    city:artwork.city || null, availability:artwork.availability || null,
    artistBackground:artwork.artistBackground || null, movement:artwork.movement || null,
    technique:artwork.technique || null, source:artwork.source || null,
    artistProfileUrl:artwork.artistProfileUrl || null, artistCountry:artwork.artistCountry || null,
    recordType:artwork.recordType || 'listing', isForSale:artwork.isForSale !== false
  };
}

let activeLearnTopic = '';
let activeLearnSection = '';
let activeLearnQuery = '';

const LEARN_SECTION_DESCRIPTIONS = {
  'History':'Canadian art, movements, regions and Indigenous artistic traditions.',
  'Materials and techniques':'Painting, drawing, printmaking and mixed-media processes.',
  'Display and care':'Lighting, handling, display conditions and long-term care.',
  'Collecting and buying':'Provenance, condition, gallery questions and purchase terms.'
};

function getLearnTopics(query = '') {
  const needle = String(query || '').trim().toLocaleLowerCase();
  const terms = needle.split(/\s+/).filter(Boolean);
  return GUIDE_GROUPS.flatMap((group) => group.topics.map((topic) => ({ ...topic, group:group.title, guide:getGuide(topic.id) })))
    .filter((item) => item.guide)
    .map((item) => {
      const guide = item.guide;
      const title = `${item.label} ${guide.title}`.toLocaleLowerCase();
      const headings = (guide.sections || []).map((section) => section.heading).join(' ').toLocaleLowerCase();
      const body = [item.group,guide.summary,guide.source,guide.note,...(guide.sections || []).map((section) => section.text),...(guide.sources || []).flatMap((source) => [source.title,source.publisher])].filter(Boolean).join(' ').toLocaleLowerCase();
      const searchable = `${title} ${headings} ${body}`;
      const matches = !terms.length || terms.every((term) => searchable.includes(term));
      let score = 0;
      if (needle && title.includes(needle)) score += 18;
      if (needle && headings.includes(needle)) score += 12;
      terms.forEach((term) => {
        if (title.includes(term)) score += 6;
        if (headings.includes(term)) score += 3;
        if (body.includes(term)) score += 1;
      });
      const matchedSection = (guide.sections || []).find((section) => terms.length && terms.every((term) => `${section.heading} ${section.text}`.toLocaleLowerCase().includes(term)));
      const excerpt = matchedSection?.text || guide.summary;
      return {...item,score,matches,excerpt};
    })
    .filter((item) => item.matches)
    .sort((a,b) => b.score - a.score || a.label.localeCompare(b.label));
}

function renderLearnArticle(topicId) {
  const guide = getGuide(topicId);
  const target = $('#learn-article');
  if (!target) return;
  if (!guide) {
    target.hidden = true;
    target.innerHTML = '';
    return;
  }
  const sources = (guide.sources || []).filter((source) => /^https:\/\//.test(source.url)).map((source) =>
    `<li><a href="${escapeHTML(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(source.title)}</a>${source.publisher ? `<span>${escapeHTML(source.publisher)}</span>` : ''}</li>`).join('');
  const sections = (guide.sections || []).map((section) =>
    `<section class="guide-article-section"><h3>${escapeHTML(section.heading)}</h3><p>${escapeHTML(section.text)}</p></section>`).join('');
  const group = GUIDE_GROUPS.find((item) => item.topics.some((topic) => topic.id === topicId));
  target.innerHTML = `<div class="guide-article"><div class="guide-article-topline"><span>${escapeHTML(group?.title || 'Art learning')}</span><button type="button" class="text-button" data-learn-back>Back to results</button></div><h2>${escapeHTML(guide.title)}</h2><p class="guide-intro">${escapeHTML(guide.summary)}</p>${sections}${guide.note ? `<p class="guide-disclaimer">${escapeHTML(guide.note)}</p>` : ''}${sources ? `<section class="guide-sources"><h3>Sources and further reading</h3><ul>${sources}</ul></section>` : ''}</div>`;
  target.hidden = false;
}

function renderLearnGuideCards(items) {
  return `<div class="learn-guide-grid">${items.map((item) => `<button type="button" class="learn-guide-card" data-learn-guide="${escapeHTML(item.id)}"><span class="learn-guide-category">${escapeHTML(item.group)}</span><strong>${escapeHTML(item.guide.title)}</strong><span>${escapeHTML(item.excerpt || item.guide.summary)}</span><b>Read guide <span aria-hidden="true">→</span></b></button>`).join('')}</div>`;
}

function renderLearnPage(query = activeLearnQuery, preferFirst = false, showArticle = true) {
  activeLearnQuery = String(query || '').trim();
  const mount = $('#learn-topic-groups');
  const status = $('#learn-results-status');
  if (!mount) return;
  const allTopics = getLearnTopics('');
  if (activeLearnQuery) {
    const results = getLearnTopics(activeLearnQuery);
    activeLearnSection = '';
    if (results.length && showArticle) {
      if (preferFirst || !results.some((item) => item.id === activeLearnTopic)) activeLearnTopic = results[0].id;
      renderLearnArticle(activeLearnTopic);
    } else {
      activeLearnTopic = '';
      renderLearnArticle('');
    }
    mount.className = 'learn-search-results';
    const visibleResults = showArticle ? results.filter((item) => item.id !== activeLearnTopic) : results;
    mount.innerHTML = results.length
      ? `${visibleResults.length ? `<div class="learn-results-heading"><h2>${showArticle ? 'Related guides' : 'Matching guides'}</h2></div>${renderLearnGuideCards(visibleResults)}` : ''}`
      : '<div class="learn-empty"><h2>No matching information</h2><p>Try another term, such as “Group of Seven”, “oil paint”, “light exposure” or “provenance”.</p></div>';
    if (status) status.textContent = results.length ? `Found relevant art learning information for ${activeLearnQuery}.` : `No art learning information matched ${activeLearnQuery}.`;
  } else if (activeLearnSection) {
    const group = GUIDE_GROUPS.find((item) => item.title === activeLearnSection);
    const sectionItems = allTopics.filter((item) => item.group === activeLearnSection);
    mount.className = 'learn-section-detail';
    mount.innerHTML = `<div class="learn-section-nav"><button type="button" class="text-button" data-learn-all>All sections</button><h2>${escapeHTML(group?.title || activeLearnSection)}</h2><p>${escapeHTML(LEARN_SECTION_DESCRIPTIONS[activeLearnSection] || '')}</p></div>${renderLearnGuideCards(sectionItems)}`;
    if (showArticle && sectionItems.some((item) => item.id === activeLearnTopic)) renderLearnArticle(activeLearnTopic);
    else renderLearnArticle('');
    if (status) status.textContent = '';
  } else {
    activeLearnTopic = '';
    mount.className = 'learn-section-grid';
    mount.innerHTML = GUIDE_GROUPS.map((group) => `<section class="learn-section-card" aria-labelledby="learn-section-${escapeHTML(group.title.toLocaleLowerCase().replace(/[^a-z0-9]+/g,'-'))}"><h2 id="learn-section-${escapeHTML(group.title.toLocaleLowerCase().replace(/[^a-z0-9]+/g,'-'))}">${escapeHTML(group.title)}</h2><p>${escapeHTML(LEARN_SECTION_DESCRIPTIONS[group.title] || '')}</p><ul class="learn-section-links">${group.topics.map((topic) => `<li><button type="button" class="learn-topic-link" data-learn-guide="${escapeHTML(topic.id)}" data-learn-section="${escapeHTML(group.title)}">${escapeHTML(topic.label)}<span aria-hidden="true">→</span></button></li>`).join('')}</ul></section>`).join('');
    renderLearnArticle('');
    if (status) status.textContent = '';
  }
  const search = $('#learn-search-input');
  if (search && search.value !== activeLearnQuery) search.value = activeLearnQuery;
}

let curatorBusy = false;

async function sendCuratorMessage(request) {
  const clean = String(request || '').trim();
  if (!clean || curatorBusy) return;
  const assistantInput = $('#assistant-curator-input');
  if (!isProviderReady()) {
    if (assistantInput) assistantInput.value = clean;
    openAssistantSettings({needsConnection:true});
    return;
  }
  if (assistantInput) assistantInput.value = '';
  appendMessage('user', clean);
  chatHistory.push({ role:'user', content:clean });
  persistSessionChatHistory();
  curatorBusy = true;
  const submitButtons = [$('#assistant-curator-form button[type="submit"]')].filter(Boolean);
  submitButtons.forEach((button) => { button.disabled = true; });
  try {
    const recentHistory = chatHistory.slice(-10, -1);
    const sessionContext = buildAssistantSessionContext();
    const responseLines = appendMessage('assistant', '');
    let streamedText = '';
    const namedArtistRecords = findNamedArtistRecords(clean,dynamicArtists);
    const runtime = await getAssistantRuntime();
    const result = await runtime.run(clean, recentHistory, {
      artistRecords:namedArtistRecords,
      slyData:{artzy_session:sessionContext},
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
      collection:getCollection(),acquisitionSelection:getAcquisitionSelection(),
      preferences:getPreferences(),settings:getSettings()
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
    if (!window.confirm('Replace your saved artwork, acquisition selections and settings with this backup? AI access credentials will be cleared.')) return;
    const previous = {
      collection:getCollection(),acquisitionSelection:getAcquisitionSelection(),
      preferences:getPreferences(),settings:getSettings()
    };
    try {
      await Promise.all([
        saveCollection(backup.collection),
        saveAcquisitionSelection(backup.acquisitionSelection),
        savePreferences(backup.preferences),
        // saveSettings intentionally clears the current session key because backups never contain credentials.
        saveSettings(backup.settings)
      ]);
      await flushStorageWrites();
    } catch (error) {
      try {
        await Promise.all([saveCollection(previous.collection), saveAcquisitionSelection(previous.acquisitionSelection),
          savePreferences(previous.preferences), saveSettings(previous.settings)]);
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

function openAssistantSettings({needsConnection = false} = {}) {
  if ($('#artzy-assistant-panel').hidden) setAssistantOpen(true, {focus:false});
  populateProviderForm();
  if (needsConnection) $('#router-status').textContent = 'Select an AI provider and save the connection.';
  setDialogOpen('assistant-settings-dialog', true);
  if (needsConnection) $('#router-provider').focus();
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
  const status = $('#router-status');
  status.textContent = 'Saving provider settings…';
  const saved = await saveSettings(settings);
  if (!saved) {
    status.textContent = 'Provider settings could not be saved in this browser. Check IndexedDB and try again.';
    return;
  }
  status.textContent = isProviderReady(getSettings()) ? 'Settings saved.' : 'Settings saved. Complete the required connection fields to use Ask artzy.';
}



// Main navigation and destination shortcuts.
$$('[data-view]').forEach((control) => control.addEventListener('click', setViewFromControl));
$('#collection-browse').addEventListener('click', () => setView('discover'));
$('#artist-search-form').addEventListener('submit', (event) => { event.preventDefault(); void loadArtists($('#artist-search-input').value); });
$('#artist-search-input').addEventListener('input', (event) => { clearTimeout(artistSearchTimer); artistSearchTimer = setTimeout(() => void loadArtists(event.target.value), 240); });
$('#artist-load-more')?.addEventListener('click', loadMoreArtists);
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
$('#catalogue-mode')?.addEventListener('change', () => loadCatalogue(currentFilters));
$('#catalogue-load-more')?.addEventListener('click', () => loadCatalogue(currentFilters,{append:true}));
$('#art-grid').addEventListener('click', (event) => { const favourite = event.target.closest('[data-favourite]'); if (favourite) { toggleFavourite(favourite.dataset.favourite); return; } const card = event.target.closest('[data-artwork]'); if (card) { if (card instanceof HTMLAnchorElement) event.preventDefault(); selectArtwork(card.dataset.artwork); } });
$('#landing-featured-work').addEventListener('click', (event) => { const card = event.currentTarget; if (card?.dataset.artwork) { event.preventDefault(); selectArtwork(card.dataset.artwork); } });
$('#landing-art-grid').addEventListener('click', (event) => { const favourite = event.target.closest('[data-favourite]'); if (favourite) { toggleFavourite(favourite.dataset.favourite); return; } const card = event.target.closest('[data-artwork]'); if (card) { if (card instanceof HTMLAnchorElement) event.preventDefault(); selectArtwork(card.dataset.artwork); } });
function advanceArtworkImageFallback(image) {
  if (!(image instanceof HTMLImageElement) || !image.matches('.art-image img, .artist-feature-image img, .saved-acquisition-image img, .message-result-card img, #workspace-heading-artwork-image, #selected-art-image, #landing-feature-image')) return;
  let fallbacks = [];
  try { fallbacks = JSON.parse(image.dataset.fallbackUrls || '[]'); } catch { fallbacks = []; }
  if (!Array.isArray(fallbacks)) fallbacks = [];
  const legacyFallback = sanitizeArtworkImageUrl(image.dataset.fallbackSrc || '');
  if (legacyFallback && !fallbacks.includes(legacyFallback)) fallbacks.push(legacyFallback);
  let index = Math.max(0, Number.parseInt(image.dataset.fallbackIndex || '0',10) || 0);
  while (index < fallbacks.length) {
    const fallback = sanitizeArtworkImageUrl(fallbacks[index]);
    index += 1;
    image.dataset.fallbackIndex = String(index);
    if (fallback && fallback !== image.src) {
      image.hidden = false;
      image.removeAttribute('aria-hidden');
      image.src = fallback;
      return;
    }
  }
  const frame = image.parentElement;
  image.hidden = true;
  image.removeAttribute('src');
  image.setAttribute('aria-hidden','true');
  if (frame) {
    frame.classList.remove('has-image');
    frame.classList.add('image-failed');
  }
}

document.addEventListener('error', (event) => advanceArtworkImageFallback(event.target), true);
// The landing artwork is eager-loaded before the module executes. Catch a failed
// first request that may have completed before the delegated error listener exists.
document.querySelectorAll('.art-image img, .artist-feature-image img, .saved-acquisition-image img, .message-result-card img, #workspace-heading-artwork-image, #selected-art-image, #landing-feature-image')
  .forEach((image) => { if (image.complete && image.naturalWidth === 0) advanceArtworkImageFallback(image); });
$('#collection-grid').addEventListener('click', (event) => {
  const favourite = event.target.closest('[data-favourite]');
  if (favourite) { toggleFavourite(favourite.dataset.favourite); return; }
  const card = event.target.closest('[data-artwork]');
  if (card) { if (card instanceof HTMLAnchorElement) event.preventDefault(); selectArtwork(card.dataset.artwork); }
});

$('#acquisition-selection-grid')?.addEventListener('click', (event) => {
  const remove = event.target.closest('[data-remove-acquisition]');
  if (remove) {
    const next = getAcquisitionSelection().filter((item) => item.artworkId !== remove.dataset.removeAcquisition);
    saveAcquisitionSelection(next);
    renderCollection();
    updateAcquisitionButton();
    showToast('Saved acquisition option removed.');
    return;
  }
  const artworkLink = event.target.closest('[data-artwork]');
  if (artworkLink) {
    if (artworkLink instanceof HTMLAnchorElement) event.preventDefault();
    selectArtwork(artworkLink.dataset.artwork);
  }
});

// Display preferences.
$$('.pref-group button[data-theme]').forEach((button) => button.addEventListener('click', async () => {
  const preferences = { ...getPreferences(), theme:button.dataset.theme };
  setPreferences(preferences);
  const saved = await savePreferences(preferences);
  if (!saved) showToast('Theme changed for this page, but could not be saved in this browser.');
}));
$$('.text-size button[data-scale]').forEach((button) => button.addEventListener('click', async () => {
  const preferences = { ...getPreferences(), scale:button.dataset.scale };
  setPreferences(preferences);
  const saved = await savePreferences(preferences);
  if (!saved) showToast('Text size changed for this page, but could not be saved in this browser.');
}));

$$('[data-acquisition]').forEach((button) => button.addEventListener('click', () => {
  acquisitionMode = button.dataset.acquisition;
  $$('[data-acquisition]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
  updatePriceBreakdown();
}));

// Registered site actions.
$('#studio-favourite').addEventListener('click', (event) => { const button = event.target.closest('[data-favourite]'); if (button) toggleFavourite(button.dataset.favourite); });
$('#acquisition-add').addEventListener('click', () => {
  if (!currentArtwork) return;
  runSiteAction('save_acquisition_selection',{artwork_id:currentArtwork.id,mode:acquisitionMode});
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
    if (focus) requestAnimationFrame(() => $('#assistant-curator-input')?.focus());
  } else if (focus) {
    toggle.focus();
  }
}

function buildAssistantSessionContext() {
  const artwork = currentArtwork ? Object.fromEntries(Object.entries({
    id:currentArtwork.id,
    title:currentArtwork.title,
    artist:currentArtwork.artist,
    medium:currentArtwork.medium,
    dimensions:currentArtwork.dimensions,
    year:(currentArtwork.yearCreated || currentArtwork.year) == null ? undefined : String(currentArtwork.yearCreated || currentArtwork.year)
  }).filter(([,value]) => value !== undefined && value !== null && value !== '')) : undefined;
  const selectedGuide = activeView === 'learn' && activeLearnTopic ? getGuide(activeLearnTopic) : null;
  const context = {currentPage:activeView};
  if (artwork && Object.keys(artwork).length) context.selectedArtwork = artwork;
  if (activeView === 'learn') {
    const learning = {};
    if (activeLearnQuery) learning.search = activeLearnQuery;
    if (activeLearnSection) learning.section = activeLearnSection;
    if (selectedGuide?.title) { learning.article = selectedGuide.title; learning.topicId = activeLearnTopic; }
    context.learning = learning;
  }
  return context;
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
$('#ask-artzy-about-selected')?.addEventListener('click', () => {
  const title = currentArtwork?.title ? `“${currentArtwork.title}”` : 'this artwork';
  const input = $('#assistant-curator-input');
  if (input) input.value = `Tell me more about ${title}. Explain the artist, materials, technique and what to notice in the work.`;
  setAssistantOpen(true);
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || $('#artzy-assistant-panel').hidden) return;
  if ($('#review-dialog').open || $('#settings-dialog').open || $('#assistant-settings-dialog').open) return;
  event.preventDefault();
  setAssistantOpen(false);
});

// Site-wide curator conversations share one browser runtime and conversation history.
$('#assistant-curator-form').addEventListener('submit', (event) => { event.preventDefault(); sendCuratorMessage($('#assistant-curator-input').value); });
$$('[data-prompt]').forEach((button) => button.addEventListener('click', () => {
  sendCuratorMessage(button.dataset.prompt);
}));
$('#global-conversation').addEventListener('click', (event) => { const card = event.target.closest('[data-artwork]'); if (card) selectArtwork(card.dataset.artwork); });
$('#learn-search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  renderLearnPage($('#learn-search-input').value.trim(), true);
});
$('#learn-search-input').addEventListener('input', (event) => { if (!event.target.value.trim() && activeLearnQuery) renderLearnPage(''); });
$('#learn-topic-groups').addEventListener('click', (event) => {
  const guideButton = event.target.closest('[data-learn-guide]');
  if (guideButton) {
    activeLearnTopic = guideButton.dataset.learnGuide;
    activeLearnSection = guideButton.dataset.learnSection || GUIDE_GROUPS.find((group) => group.topics.some((topic) => topic.id === activeLearnTopic))?.title || '';
    renderLearnPage(activeLearnQuery, false, true);
    return;
  }
  const sectionButton = event.target.closest('[data-learn-section]');
  if (sectionButton) {
    activeLearnSection = sectionButton.dataset.learnSection;
    activeLearnTopic = '';
    renderLearnPage('');
    return;
  }
  if (event.target.closest('[data-learn-all]')) {
    activeLearnSection = '';
    activeLearnTopic = '';
    renderLearnPage('');
  }
});
$('#learn-article').addEventListener('click', (event) => {
  if (!event.target.closest('[data-learn-back]')) return;
  activeLearnTopic = '';
  renderLearnPage(activeLearnQuery, false, false);
  $('#learn-search-input')?.focus();
});

// Settings and provider routing.
$('#settings-open').addEventListener('click', () => setDialogOpen('settings-dialog', true));
$('#assistant-settings-open').addEventListener('click', () => openAssistantSettings());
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
$('#settings-dialog').addEventListener('cancel', (event) => { event.preventDefault(); setDialogOpen('settings-dialog', false); });
$('#assistant-settings-dialog').addEventListener('cancel', (event) => { event.preventDefault(); setDialogOpen('assistant-settings-dialog', false); });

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
renderArtists();
void loadArtists();
renderLandingPage();
void loadLandingHighlights();
renderCatalogue(currentCatalogue, false);
if (activeView === 'discover') void loadCatalogue(currentFilters);
renderCollection();
restoreLocation();
const routeOnLoad = routeFromLocation();
if (routeOnLoad.view !== 'workspace') {
  const restoredArtworkId = readSessionArtworkId();
  if (restoredArtworkId) currentArtwork = findArtwork(restoredArtworkId);
}
renderSavedSessionConversation();
renderLearnPage();
setAssistantOpen(false, {focus:false});

