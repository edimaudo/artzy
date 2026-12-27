const generalDisclaimer = 'General learning information, not a condition assessment or conservation instruction for a specific object. Materials, age and condition vary. Ask the artist, gallery or a qualified conservator before cleaning, moving, repairing or reframing a work.';

export const GUIDE_GROUPS = [
  {title:'Materials and care',topics:[
    {id:'mediums',label:'Art materials'},
    {id:'prints',label:'Prints and editions'},
    {id:'framing',label:'Framing basics'},
    {id:'care',label:'Artwork care'},
    {id:'lighting',label:'Light and display'}
  ]},
  {title:'Canadian art histories',topics:[
    {id:'canadian_art',label:'Canadian art overview'},
    {id:'group_seven',label:'Group of Seven'},
    {id:'inuit_art',label:'Inuit art and Kinngait'},
    {id:'indigenous_art',label:'First Nations, Inuit and Métis artists'}
  ]},
  {title:'Collecting and buying',topics:[
    {id:'provenance',label:'Provenance and authenticity'},
    {id:'buying',label:'Questions before buying'},
    {id:'rent',label:'Rent-to-own terms'}
  ]}
];

export const GUIDES = {
  mediums: {
    title:'Understanding art materials and mediums',
    summary:'A medium identifies the material or process used to make an artwork. The same subject can look and age very differently depending on its support, binder, pigments, surface and finish.',
    sections:[
      {heading:'Common materials',text:'Oil and acrylic paint are commonly used on canvas, panel and other prepared supports. Watercolour is usually made with transparent pigment on paper. Pastel and charcoal remain as particles on the surface and can be vulnerable to rubbing. Photography, screenprints, etchings and digital prints have their own production and display considerations. “Mixed media” means more than one material or process is present; ask the gallery to identify the components rather than treating the label as a full description.'},
      {heading:'Questions to ask',text:'Ask for the exact medium, support, surface coating, date, dimensions and whether the work is framed. For works on paper, ask whether the medium is friable, meaning it can be disturbed by touch or static. Ask whether the artist or gallery has object-specific care instructions.'}
    ],
    source:'artzy Art Collecting 101 — materials overview',
    note:generalDisclaimer,
    sources:[
      {title:'Canadian Conservation Institute — Paintings and polychrome surfaces',publisher:'Government of Canada',url:'https://www.canada.ca/en/conservation-institute/services/care-objects/fine-art.html'},
      {title:'Canadian Conservation Institute — Basic care for works of art on paper',publisher:'Government of Canada',url:'https://www.canada.ca/en/conservation-institute/services/care-objects/paper-books/basic-care-art-paper.html'}
    ]
  },
  prints: {
    title:'Understanding prints and editions',
    summary:'A print can be an original artwork made through a printmaking process or a reproduction of another image. The catalogue description should tell you which it is; the word “print” alone does not establish how the image was produced.',
    sections:[
      {heading:'Edition information',text:'For a limited edition, ask for the edition size and the individual number, commonly written as a fraction such as 12/50. Ask whether it is signed, dated and numbered by the artist, and whether it is an artist’s proof or another documented proof. An edition number is a description, not by itself a guarantee of authenticity or value.'},
      {heading:'Production and condition',text:'Printmaking includes processes such as relief, intaglio, lithography, screenprinting and digital processes. Ask for the specific process where it is known, the paper or other support, and whether the work has been altered, trimmed or previously framed. Paper works are particularly vulnerable to light, handling, moisture and unsuitable framing materials.'}
    ],
    source:'artzy Art Collecting 101 — print editions',
    note:'Edition practices differ by artist and process. Treat the artist or gallery’s written description and documentation as the source for a particular edition.',
    sources:[
      {title:'Canadian Conservation Institute — Caring for paper objects',publisher:'Government of Canada',url:'https://www.canada.ca/en/conservation-institute/services/preventive-conservation/guidelines-collections/paper-objects.html'},
      {title:'Canadian Conservation Institute — Basic care for works of art on paper',publisher:'Government of Canada',url:'https://www.canada.ca/en/conservation-institute/services/care-objects/paper-books/basic-care-art-paper.html'}
    ]
  },
  framing: {
    title:'Framing basics',
    summary:'A frame should protect and support a work without putting pressure on its surface. The best approach depends on the medium, support, condition and display environment.',
    sections:[
      {heading:'Works on paper',text:'Ask about suitable matting, a spacer between the artwork and glazing, backing materials and attachment methods. Archival-quality materials can reduce risks from acidic materials and direct contact. Pastel, charcoal and other friable media need special care; some glazing and enclosure choices may be unsuitable.'},
      {heading:'Paintings and objects',text:'Not every painting should automatically be placed behind glazing. Surface texture, varnish, media, condition and environmental risks affect the choice. Confirm frame depth, hanging hardware, weight, glazing, backing, delivery and installation responsibilities before approving a quote.'}
    ],
    source:'artzy Art Collecting 101 — framing overview',
    note:generalDisclaimer,
    sources:[
      {title:'Canadian Conservation Institute — Paintings and polychrome surfaces',publisher:'Government of Canada',url:'https://www.canada.ca/en/conservation-institute/services/care-objects/fine-art.html'},
      {title:'Canadian Conservation Institute — Caring for paper objects',publisher:'Government of Canada',url:'https://www.canada.ca/en/conservation-institute/services/preventive-conservation/guidelines-collections/paper-objects.html'}
    ]
  },
  care: {
    title:'Caring for artwork at home',
    summary:'Preventive care is mainly about reducing avoidable exposure to light, moisture, pollutants, heat and physical damage. The right conditions depend on the materials and current condition of the work.',
    sections:[
      {heading:'Display location',text:'Avoid direct sunlight, fireplaces, radiators, heating and cooling vents, kitchens, bathrooms and damp basements. Keep artwork away from smoke, grease, food and drink. Avoid locations where doors, furniture or people may strike the frame.'},
      {heading:'Handling and cleaning',text:'Handle a work as little as possible and support it securely when moving it. Do not spray cleaner onto glazing or use household products on an artwork. Do not dust the painted surface, remove the frame, flatten paper or attempt repairs unless the artist or a conservator has provided instructions.'}
    ],
    source:'artzy Art Collecting 101 — preventive care',
    note:'These are preventive principles, not a condition assessment. Ask a conservator about fragile, damaged, mould-affected or high-value works.',
    sources:[
      {title:'Canadian Conservation Institute — Basic care for paintings',publisher:'Government of Canada',url:'https://www.canada.ca/en/conservation-institute/services/care-objects/fine-art/basic-care-paintings.html'},
      {title:'Canadian Conservation Institute — Caring for paper objects',publisher:'Government of Canada',url:'https://www.canada.ca/en/conservation-institute/services/preventive-conservation/guidelines-collections/paper-objects.html'}
    ]
  },
  lighting: {
    title:'Light and artwork display',
    summary:'Visible light can fade or alter sensitive pigments, dyes and paper. UV filtering does not prevent all light-related damage: visible light itself can cause fading.',
    sections:[
      {heading:'Choosing a location',text:'Avoid direct daylight and strong spotlights. Do not assume that a UV-filtering window film or glazing makes a sunny wall safe for every work. Light sensitivity varies with pigments, dyes, binders and supports; works on paper can be especially sensitive.'},
      {heading:'Practical display choices',text:'Choose a location with indirect, moderate lighting and avoid heat from fixtures. Consider closing blinds when direct sunlight reaches the artwork. For unusually sensitive or valuable works, ask the gallery or a conservator about the appropriate display duration, light level and glazing.'}
    ],
    source:'artzy Art Collecting 101 — light and display',
    note:'The Canadian Conservation Institute provides technical guidance for collections. Household advice cannot establish a safe exposure limit for an unidentified artwork.',
    sources:[
      {title:'Canadian Conservation Institute — Environmental guidelines for paintings',publisher:'Government of Canada',url:'https://www.canada.ca/en/conservation-institute/services/conservation-preservation-publications/canadian-conservation-institute-notes/environmental-display-guidelines-paintings.html'},
      {title:'Canadian Conservation Institute — Caring for paper objects',publisher:'Government of Canada',url:'https://www.canada.ca/en/conservation-institute/services/preventive-conservation/guidelines-collections/paper-objects.html'}
    ]
  },
  canadian_art: {
    title:'A starting point for Canadian art history',
    summary:'Canadian art history is not one continuous style or a single national story. It includes distinct Indigenous artistic traditions, colonial and settler-era practices, regional and immigrant histories, modernist movements, photography, craft and contemporary interdisciplinary work.',
    sections:[
      {heading:'More than one timeline',text:'The National Gallery of Canada organizes its collection across Canadian, Indigenous, international, contemporary and photographic areas. These are useful entry points, but institutional categories do not replace the histories, knowledge and perspectives of artists and communities.'},
      {heading:'How to explore a work',text:'Start with the artist’s name, the work’s date, medium, place of creation and the artist’s own account of the work. Look for reliable collection records, artist interviews, exhibition histories and scholarly publications. Avoid assigning a movement or cultural identity based only on visual style.'}
    ],
    source:'artzy Art Collecting 101 — contextual overview',
    note:'This is an introductory map, not an exhaustive history. Use period-, artist- and community-specific sources for deeper interpretation.',
    sources:[
      {title:'National Gallery of Canada — Collection',publisher:'National Gallery of Canada',url:'https://www.gallery.ca/collection'},
      {title:'Art Canada Institute — Art books and artist histories',publisher:'Art Canada Institute',url:'https://www.aci-iac.ca/'}
    ]
  },
  group_seven: {
    title:'The Group of Seven in context',
    summary:'The Group of Seven was a modernist Canadian landscape-painting group whose first exhibition took place in 1920. The group was active until 1933. Its work helped shape public ideas about Canadian landscape, but it represents one influential strand rather than the whole of Canadian art.',
    sections:[
      {heading:'Who was involved?',text:'The founding members were Franklin Carmichael, Lawren S. Harris, A.Y. Jackson, Frank H. Johnston, Arthur Lismer, J.E.H. MacDonald and F.H. Varley. Tom Thomson was closely associated with the artists and their approach, but died before the group’s 1920 first exhibition.'},
      {heading:'Looking beyond the familiar story',text:'When studying the group, consider the artistic ambitions and debates of the period, the relationship between landscape imagery and national identity, and whose perspectives were left outside those narratives. Compare this work with regional, Indigenous, immigrant, abstract, photographic and contemporary practices.'}
    ],
    source:'artzy Art Collecting 101 — Canadian modernism',
    note:'Movement labels are useful starting points, not complete explanations of an artist or a work.',
    sources:[
      {title:'Art Canada Institute — Eli Bornstein: Life & Work (reference to the Group of Seven)',publisher:'Art Canada Institute',url:'https://www.aci-iac.ca/wp-content/uploads/2024/12/Art-Canada-Institute_Eli-Bornstein-Life-and-Work.pdf'},
      {title:'National Gallery of Canada — The Group of Seven and Tom Thomson',publisher:'National Gallery of Canada',url:'https://boutique.gallery.ca/collections/tom-thomson'}
    ]
  },
  inuit_art: {
    title:'Inuit art and Kinngait printmaking',
    summary:'Inuit artists work across generations, communities and many media. Kinngait (formerly widely known in English as Cape Dorset), in Nunavut, became an important centre for drawing and printmaking through a community cooperative and printmaking studios.',
    sections:[
      {heading:'A community-based printmaking history',text:'The West Baffin Eskimo Cooperative was established in Kinngait in the 1950s, with printmaking production developing through artists, printmakers and studio collaboration. Pitseolak Ashoona was among the early generation of Inuit artists whose drawings documented community life and place. Kinngait’s printmaking history includes many artists and changing practices; it should not be reduced to a single visual style.'},
      {heading:'Buying and learning responsibly',text:'Ask for the artist’s name, community or place where supplied, title, date, medium, print process, edition details and the gallery’s documentation. Use artist-specific and Inuit-led sources where possible. Do not assume that one artist’s imagery or story represents all Inuit artists or communities.'}
    ],
    source:'artzy Art Collecting 101 — Inuit art and printmaking',
    note:'Respect artists’ own names, spellings, community affiliations and descriptions. Do not infer identity or cultural meaning from imagery alone.',
    sources:[
      {title:'Art Canada Institute — Pitseolak Ashoona and community-based art',publisher:'Art Canada Institute',url:'https://www.aci-iac.ca/wp-content/uploads/2024/03/aci-education-newsletter_celebrating-visual-perspectives-four-women-artists-to-know.pdf'},
      {title:'National Gallery of Canada — Inuit Art: Kinngait collection resources',publisher:'National Gallery of Canada',url:'https://boutique.gallery.ca/collections/indigenous-collection'}
    ]
  },
  indigenous_art: {
    title:'First Nations, Inuit and Métis artists',
    summary:'First Nations, Inuit and Métis are distinct peoples with distinct histories, rights, territories, languages and artistic practices. “Indigenous art” can be a broad institutional category, but it should never be treated as one style or one shared cultural tradition.',
    sections:[
      {heading:'Artist, community and context',text:'When information is supplied by the artist or a trusted source, use the artist’s chosen name, Nation or community, language and context accurately. Contemporary Indigenous artists work across painting, sculpture, photography, installation, performance, textiles, digital media and many other forms. Contemporary practice is not separate from tradition; artists may maintain, reinterpret, challenge or combine forms in their own ways.'},
      {heading:'Representation and collecting',text:'Learn from artist-authored and community-informed sources. Consider how an artwork was made, who it was made for, and whether any community-specific protocols or permissions are described. For older objects, provenance and the circumstances of collection can matter as much as the formal description.'}
    ],
    source:'artzy Art Collecting 101 — distinct Indigenous art histories',
    note:'Do not infer an artist’s identity, Nation, community, cultural permissions or the meaning of a work from its appearance. Prefer artist-approved and community-informed sources.',
    sources:[
      {title:'Art Canada Institute — Iljuwas Bill Reid: Significance and Critical Issues',publisher:'Art Canada Institute',url:'https://www.aci-iac.ca/art-books/iljuwas-bill-reid/significance-and-critical-issues/'},
      {title:'National Gallery of Canada — Indigenous collection resources',publisher:'National Gallery of Canada',url:'https://boutique.gallery.ca/collections/indigenous-collection'},
      {title:'Art Canada Institute — Indigenous art learning resources',publisher:'Art Canada Institute',url:'https://www.aci-iac.ca/'}
    ]
  },
  provenance: {
    title:'Provenance, authenticity and condition',
    summary:'Provenance is the documented history of an artwork’s ownership and custody. It can help researchers understand a work, but gaps are not automatically proof of wrongdoing and a document is not automatically proof of authenticity.',
    sections:[
      {heading:'Documents to request',text:'Ask what is known about the artist, title, date, medium, dimensions, previous owners, gallery or auction history, exhibitions, publications, condition and restoration. Request copies of relevant invoices, certificates, labels, records or artist-estate documentation where available. Ask the gallery to distinguish verified documentation from information reported by a previous owner.'},
      {heading:'Authenticity and appraisal',text:'An appraisal estimates value for a stated purpose; it is not the same as an authentication opinion. A signature or certificate by itself does not settle authenticity. For significant purchases, ask who is making the attribution, what evidence supports it, whether there are gaps in the history, and whether an independent specialist should be consulted.'},
      {heading:'Condition',text:'Request a written condition description and disclose known damage, repairs, fading, tears, retouching or restoration. Ask for clear photographs, including the reverse and frame labels when appropriate. Do not remove or dismantle a work yourself to inspect it.'}
    ],
    source:'artzy Art Collecting 101 — due diligence',
    note:'This is a buyer checklist, not an authentication service, valuation or legal opinion. artzy does not independently verify catalogue provenance or authenticity.',
    sources:[
      {title:'International Foundation for Art Research — Provenance Guide',publisher:'IFAR',url:'https://www.ifar.org/Provenance_Guide.pdf'},
      {title:'Government of Canada — Provenance research in Canadian art museums and galleries',publisher:'Canadian Heritage',url:'https://www.canada.ca/en/heritage-information-network/services/collections-documentation-standards/holocaust-research-art-museums-galleries.html'},
      {title:'Art Dealers Association of Canada — Appraisals and authentication',publisher:'ADAC',url:'https://www.ad-ac.ca/learn-more'}
    ]
  },
  buying: {
    title:'Questions to ask before buying artwork',
    summary:'A clear written description and a written record of the transaction help you understand exactly what is being offered and what is included.',
    sections:[
      {heading:'Artwork details',text:'Confirm the artist’s name, title, date, medium, support, dimensions, edition details where applicable, signature details and whether the frame is included. Ask whether the artwork is an original, an editioned print or a reproduction. Request a condition description and known restoration history.'},
      {heading:'Commercial terms',text:'Confirm the total price and currency, applicable taxes, deposit, payment timing, delivery, installation, insurance during transport, return policy, cancellation terms and who is responsible if the work is damaged. Ask for a written invoice or agreement that identifies the specific artwork and the agreed terms.'},
      {heading:'Rights and documentation',text:'Ask what documentation accompanies the work and what rights are included. Buying a physical artwork does not automatically transfer copyright or reproduction rights. Clarify any restrictions on photography, reproduction, public display or temporary loans in writing.'}
    ],
    source:'artzy Art Collecting 101 — buyer checklist',
    note:'Terms vary by artist and gallery. Review the actual written agreement; this guide is not legal, tax or investment advice.',
    sources:[
      {title:'College Art Association — artist bill of sale and consignment practices',publisher:'College Art Association',url:'https://www.collegeart.org/standards-and-guidelines/guidelines/practices'},
      {title:'Art Dealers Association of Canada — Appraisals and authentication',publisher:'ADAC',url:'https://www.ad-ac.ca/learn-more'}
    ]
  },
  rent: {
    title:'Understanding rent-to-own terms',
    summary:'A rental may include an option to buy, but the financial treatment of rental payments varies by gallery. Do not assume that all payments become equity or that purchase credit is guaranteed.',
    sections:[
      {heading:'Get the complete terms in writing',text:'Confirm the rental period, monthly amount, deposits, taxes, delivery and return costs, insurance, damage responsibilities, late fees, cancellation conditions and whether extension is possible. Ask who pays for packing and collection at the end of the term.'},
      {heading:'Understand any purchase credit',text:'Ask exactly how much of each payment is credited toward a purchase, whether there is a maximum credit, the option expiry date, the purchase price used to calculate the credit, and what happens if you decide not to buy. Confirm whether fees, delivery and tax are excluded from the credit.'}
    ],
    source:'artzy Art Collecting 101 — commercial terms checklist',
    note:'Rental and purchase terms are set by each gallery. This guide is not an offer, legal advice or a statement about any artwork’s eligibility.',
    sources:[]
  }
};

export function getGuide(topic) {
  return GUIDES[topic] || null;
}
