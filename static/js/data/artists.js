import { REFERENCE_ARTWORKS } from './catalogue.js';

/**
 * Artist learning profiles built from the artists' own Saatchi Art biographies.
 * The linked marketplace listing is an authentic work by the named artist.
 * Profile copy is a concise paraphrase, not an independent biography claim.
 */
export const ARTIST_PROFILES = [
  {
    id:'juan-mildenberger', name:'Juan Mildenberger', location:'Montreal, Quebec',
    practice:'Layered abstraction · acrylic and ink',
    introduction:'Born in Argentina, Mildenberger lives and works in Montreal. He describes more than twenty years of visual-art practice across styles and completed a Master’s degree in Visual Arts at UQAM in 2011.',
    lookFor:'In 2023 / #21, notice how quick-drying acrylic and ink layers build up across the surface. The artist describes using successive layers to develop the finished painting.',
    learning:'Acrylic dries relatively quickly, so artists can build layered marks without waiting as long as they would with oil paint. Ink can add a different line quality and density.',
    featuredArtworkId:'saatchi-2023-21',
    profileUrl:'https://www.saatchiart.com/en-ca/juanmildenberger'
  },
  {
    id:'william-tully', name:'William Tully', location:'St-Jean-sur-Richelieu, Quebec',
    practice:'Fauvist colour · expressive landscapes',
    introduction:'Tully describes Fauvism as a turning point in his artistic identity. Bold, brilliant colour recurs in his paintings, including landscapes and more abstract compositions.',
    lookFor:'In Canada Place, Vancouver, compare the vivid treatment of the city scene with the painting’s source photograph. Tully identifies Fauvism as an influence on the work.',
    learning:'Fauvism is associated with expressive, often non-naturalistic colour. Rather than copying local colour exactly, painters use colour for structure, atmosphere and emotional force.',
    featuredArtworkId:'saatchi-canada-place-vancouver',
    profileUrl:'https://www.saatchiart.com/en-ca/account/profile/1030170'
  },
  {
    id:'connie-oconnor', name:'Connie O’Connor', location:'Vancouver, British Columbia',
    practice:'Abstract painting · acrylic and mixed media',
    introduction:'O’Connor works between abstracted landscapes and complete abstraction. She describes using colour, shape, form and texture intuitively, drawing on memories of broad Manitoba skies and open landscapes.',
    lookFor:'Morning Stillness combines acrylic with oil pastel, charcoal and graphite on paper. O’Connor describes the quiet of early morning as its starting point and says the work can be viewed vertically or horizontally.',
    learning:'Mixed media means an artwork combines more than one material or process. Here, opaque acrylic, dry pastel and drawing materials can create different kinds of edge and surface.',
    featuredArtworkId:'saatchi-morning-stillness',
    profileUrl:'https://www.saatchiart.com/en-ca/connieoconnorart'
  },
  {
    id:'alexandra-romano', name:'Alexandra Romano', location:'Toronto, Ontario',
    practice:'Vibrant abstraction · acrylic and mixed media',
    introduction:'Romano describes her work as bold and vibrant, intended to become a focal point and bring energy into a space. Her abstract practice draws on nature, geometric forms and the world around her.',
    lookFor:'In Rapids, deep blue, teal and purple swirls are used to suggest the force and movement of a river. The artist describes the work as an original acrylic painting.',
    learning:'Abstract art can communicate movement or place without depicting every object literally. Colour relationships, rhythm and the direction of marks carry much of the meaning.',
    featuredArtworkId:'saatchi-rapids',
    profileUrl:'https://www.saatchiart.com/en-ca/aromanoart'
  },
  {
    id:'kerry-milligan', name:'Kerry Milligan', location:'Ottawa, Ontario',
    practice:'Landscape, floral and abstract painting',
    introduction:'Milligan moves between landscape, abstract and floral subjects. She describes using bands of colour, curved lines and organic forms, with inspiration drawn from open countryside, farmland and mountain valleys.',
    lookFor:'Canadian Prairie is an oil painting based on Milligan’s memories of travelling through Alberta in summer. She describes the contrast of a large blue sky with green and yellow farmland.',
    learning:'A landscape can be built from remembered colour and simplified shapes rather than a precise view. Look at how the sky and fields organise the composition.',
    featuredArtworkId:'saatchi-canadian-prairie',
    profileUrl:'https://www.saatchiart.com/en-ca/kmstudio'
  },
  {
    id:'sandrine-pelissier', name:'Sandrine Pelissier', location:'North Vancouver, British Columbia',
    practice:'Patterned landscapes · florals · mixed media',
    introduction:'Pelissier works with landscapes, florals and life drawings. Her practice combines hand-drawn patterns with West Coast forests and floral still lifes, drawing on semi-abstract and Art Nouveau influences.',
    lookFor:'In in Langley, notice the dialogue between organic flower forms and geometric pattern. Pelissier describes the series as imagined floral paintings that mix drawing with painting.',
    learning:'Repeated lines and patterns can slow the viewer’s eye and make time and process visible. Drawing and painting need not be separate stages; they can coexist on one surface.',
    featuredArtworkId:'saatchi-in-langley',
    profileUrl:'https://www.saatchiart.com/en-ca/sandrinepelissier'
  },
  {
    id:'alla-kallass', name:'Alla Kallass', location:'London, Ontario',
    practice:'Luminous landscapes · oil and acrylic',
    introduction:'Kallass is an oil painter based in London, Ontario. She describes her work as rooted in atmosphere, emotion and the natural world, and credits close study of Old Master paintings with deepening her attention to light, colour, gesture and composition.',
    lookFor:'Distance. Seascape Sunset is an acrylic seascape on cotton canvas, finished with satin varnish. Look at how the horizon and colour shifts establish distance.',
    learning:'A varnish is a protective final coating. It can also affect surface sheen, so the choice between matte, satin and gloss changes how light reflects from a painting.',
    featuredArtworkId:'saatchi-distance-seascape-sunset',
    profileUrl:'https://www.saatchiart.com/en-ca/allakallass'
  },
  {
    id:'steve-byrnes', name:'Steve Byrnes', location:'Toronto, Ontario',
    practice:'Material-led abstraction · acrylic on canvas',
    introduction:'Byrnes describes a material-led approach: paint should feel like paint and canvas should feel like canvas. He manipulates, folds and marks surfaces to make the qualities of the materials more visible.',
    lookFor:'The listed Untitled work is acrylic on raw canvas. Rather than treating the support as an invisible background, Byrnes’ wider statement invites viewers to notice the canvas and the behaviour of the paint itself.',
    learning:'The support is the surface an artist works on, such as canvas or paper. Leaving raw canvas visible makes its weave, texture and physical presence part of the image.',
    featuredArtworkId:'saatchi-untitled-steve-byrnes',
    profileUrl:'https://www.saatchiart.com/en-ca/stevebyrnes'
  }
];


// The directory and the assistant share the same curated records and search.
const normalizeText = (value) => String(value ?? '').normalize('NFKD')
  .replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function findCuratedArtists(query = '') {
  const terms = normalizeText(query).split(/\s+/).filter(Boolean);
  return ARTIST_PROFILES.filter((artist) => {
    const work = REFERENCE_ARTWORKS.find((item) => item.id === artist.featuredArtworkId);
    const haystack = normalizeText([artist.name,artist.location,artist.practice,artist.introduction,artist.learning,artist.lookFor,work?.title,work?.medium].filter(Boolean).join(' '));
    return terms.every((term) => haystack.includes(term));
  }).map((artist) => ({...artist,profileType:'curated'}));
}

export async function fetchArtistDirectoryPage(query = '', {page = 1, pageSize = 24, signal} = {}) {
  const url = new URL('/api/artists/search',window.location.origin);
  url.searchParams.set('q',String(query).trim().slice(0,160));
  url.searchParams.set('page',String(page));
  url.searchParams.set('page_size',String(pageSize));
  const response = await fetch(url,{credentials:'same-origin',headers:{Accept:'application/json'},signal});
  if (!response.ok) throw new Error('Artist directory could not be loaded.');
  return response.json();
}

export function mergeArtistRecords(records = []) {
  const seen = new Set();
  return records.filter((artist) => {
    const name = normalizeText(artist?.name);
    if (!name || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

// Only source-backed public artist fields are passed to the model. No personal
// visitor data, credentials, collection or HTML are included.
export function artistAssistantRecord(artist) {
  const featured = REFERENCE_ARTWORKS.find((item) => item.id === artist.featuredArtworkId);
  const work = featured ? {
    id:featured.id,title:featured.title,medium:featured.medium,year:featured.yearCreated,
    style:featured.style,description:featured.artworkNote,sourceUrl:featured.sourceUrl
  } : {
    id:artist.featuredArtworkId,title:artist.featuredArtworkTitle,medium:artist.featuredArtworkMedium,
    year:artist.featuredArtworkYear,sourceUrl:artist.sourceUrl
  };
  const allowed = {
    id:artist.id,name:artist.name,location:artist.location,practice:artist.practice,
    introduction:artist.introduction,lookFor:artist.lookFor,learning:artist.learning,
    profileType:artist.profileType || 'collection-record',profileUrl:artist.profileUrl,
    source:artist.source,sourceUrl:artist.sourceUrl,artworkCount:artist.artworkCount
  };
  const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([,v]) => typeof v === 'string' && v.trim() || typeof v === 'number' && Number.isFinite(v)).map(([k,v]) => [k,typeof v === 'string' ? v.slice(0,2000) : v]));
  return {...compact(allowed),featuredArtwork:compact(work)};
}

export function findNamedArtistRecords(request, directoryRecords = []) {
  const needle = ' ' + normalizeText(request) + ' ';
  return mergeArtistRecords([...findCuratedArtists(),...directoryRecords])
    .filter((artist) => {
      const name = normalizeText(artist.name);
      return name.length >= 4 && needle.includes(' ' + name + ' ');
    }).slice(0,8).map(artistAssistantRecord);
}

export function filterDirectoryArtists(records, query) {
  const terms = normalizeText(query).split(/\s+/).filter(Boolean);
  return records.filter((artist) => {
    const haystack = normalizeText([artist.name,artist.location,artist.practice,artist.introduction,artist.featuredArtworkTitle,artist.featuredArtworkMedium].filter(Boolean).join(' '));
    return terms.every((term) => haystack.includes(term));
  });
}
