# Positive reference examples — human-designed local-business websites

Research date: 2026-12-14 (Australia/Melbourne). Method: `scripts/research_search.py` (SearXNG) for discovery + direct HTTP fetches of each site (Python urllib, browser UA) for live/evidence verification. Zero spend, read-only.

Note on discovery: SearXNG result quality was poor for generic queries ("independent bakery…" returned homonyms; several trade queries returned unrelated spam). Useful hits came from specific queries (e.g. "custom motorcycle workshop Sydney" → Mean Machines / Gasoline Motor Co.) and from direct fetches of known businesses. One candidate was rejected on fetch evidence: Saint Crispin (Melbourne) — homepage now carries generic SEO blog articles, not a restaurant site.

## The 12 verified examples

| # | Category | Business | URL | Why it's a good reference (one line) | Fetch evidence (2026-12-14) |
|---|---|---|---|---|---|
| 1 | Bakery | Bourke Street Bakery — Sydney, AU | https://www.bourkestreetbakery.com.au/ | Place- and product-led structure (Bakeries / Cafés / Catering / Classes), plain owner voice ("Sydney's OG Bakery"), no template hero-chip pattern; a suburban bakery could commission exactly this. | HTTP 200. Title: "Bourke Street Bakery – Sydney's OG Bakery". Nav/copy names real stores (Leichhardt, Surry Hills, Balmain…). |
| 2 | Bakery | Lune Croissanterie — Melbourne, AU | https://lunecroissanterie.com/ | Single-product focus carried through the whole site ("solely dedicated to the creation of croissants"); restrained type, menu/pre-order first, no feature-card clutter. | HTTP 200. Title: "Lune Croissanterie". Copy: "Lune is an institution solely dedicated to the creation of croissants. Welcome to Lune." |
| 3 | Bakery/café | The Dusty Knuckle — London, UK | https://www.thedustyknuckle.com/ | Alive, imperfect owner voice (youth programme, wine nights, "Dusty Dinners"), real locations and classes; typography does the work instead of decorative UI chrome. | HTTP 200. Title: "The Dusty Knuckle". H1: "Pre-orders are LIVE!". Copy references Dalston/Harringay/Highbury cafés, dough classes, youth programme. |
| 4 | Florist | Wild at Heart — London, UK | https://wildatheart.com/ | Photography-of-the-work first, plain service facts ("Order by 4pm for same day London delivery"), no eyebrow chips or accent-border cards competing with the flowers. | HTTP 200. Title: "Wild at Heart \| Luxury Flower Delivery, Weddings & Events". Copy: "Order by 4pm for same day London delivery and next day nationwide". |
| 5 | Florist | Kate Hill Flowers — Melbourne, AU | https://katehillflowers.com.au/ | A plain, human headline doing the selling ("when they have to be unforgettable"), flower/occasion lists instead of generic marketing sections; copy a local florist could actually write. | HTTP 200. Title: "Melbourne Florist \| Same Day Flower Delivery Melbourne \| Kate Hill". H1: "Your Melbourne florist when they have to be unforgettable". |
| 6 | Restaurant | St. JOHN — London, UK | https://stjohnrestaurant.com/ | The restraint benchmark: name, menu, booking — decades-old typographic identity, almost no decoration. Proof a commissionable site needs nothing else. | HTTP 200 on first fetch (title "St. JOHN"); a later re-fetch returned 403 (bot block). Canonical long-lived human-designed restaurant site. |
| 7 | Restaurant | Moro — London, UK | https://moro.co.uk/ | Minimal wordmark-led homepage; menus, journal, people/history — content organised the way a real restaurant talks, not a landing-page template. | HTTP 200. Title: "Moro – Moorish cuisine in London's Exmouth Market". H1: "Moro". Copy: Current Menu / Sunday Lunch Club / Private Dining / Journal. |
| 8 | Restaurant | Floriditas — Wellington, NZ | https://www.floriditas.co.nz/ | Owner-voice headline ("How life should always taste.") + one honest paragraph naming the actual food, coffee and room; zero templated section furniture. | HTTP 200. Title: "Floriditas Wellington \| Breakfast, lunch and dinner". H1: "How life should always taste." Copy: "We live for seasonal European-New Zealand cooking… opinionated coffee and an elegant space that never takes itself too seriously." |
| 9 | Barber | Murdock London — London, UK | https://www.murdocklondon.com/ | Heritage barber identity carried by type and product/place names (Soho, Covent Garden, Shoreditch…); booking prominent, no generic SaaS-style cards. | HTTP 200. Title: "British-Made Men's Grooming & Fragrance \| Murdock London". Copy lists named locations and book-appointment flow. |
| 10 | Salon | EdwardsAndCo — Brisbane, AU | https://www.edwardsandco.com.au/ | Real salon structure: named locations (Kippax St, Fortitude Valley), named services (Blonde & Balayage, Dynamic Colour…), book online; specific, not templated filler. | HTTP 200. Title: "EdwardsAndCo". Copy: "Kippax Street / Fortitude Valley / Book Online / Blonde & Balayage…". |
| 11 | Trades (electrician) | Rawsons Electrical — Adelaide, AU | https://rawsons.com.au/ | Heritage claim as the headline ("Electricians Since 1946") with plain residential/commercial/industrial structure; trust comes from specificity, not badges-and-cards. | HTTP 200. Title: "Electrician Adelaide \| Rawsons Electrical". H1: "Electricians Since 1946". |
| 12 | Automotive | Mean Machines — Sydney, AU (custom motorcycle workshop) | https://www.meanmachines.com.au/ | Portfolio-first: the work is the design — named builds with photos, minimal chrome; exactly how a workshop should present, and commissionable at any size. | HTTP 200. Title: "Custom Motorcycle Builders Sydney \| Mean Machines". H1: "CUSTOM MOTORCYCLE BUILDERS SYDNEY". Portfolio lists named builds (Angry Bird CBR, Mad Max Thruxton, La Bamba Yamaha TW200…). |

## Common traits worth copying (and what they avoid)

- **Type and photography carry it** — wordmark/headline, menus, named work, real places. No eyebrow chips, no accent-border card grids, no numbered "how it works" templates.
- **Owner voice in the first screen** — "Sydney's OG Bakery", "How life should always taste.", "when they have to be unforgettable", "Electricians Since 1946".
- **Specificity over sections** — named stores/suburbs, named builds, named services, cut-off times ("order by 1pm", "order by 4pm").
- **Commissionable restraint** — every site above is achievable by a small business with a competent human designer; none needs award-site avant-garde.

## Rejected / not used

- Saint Crispin (Melbourne) — fetch showed generic SEO blog content; not a usable restaurant reference.
- Grandiflora (Sydney florist) — fetched 200 but empty title/H1 in static HTML (JS-dependent); insufficient fetch evidence.
- Bloom & Wild, Interflora, Jim's Electrical — large templated e-commerce/franchise operations, not the human-scale references requested.
- Gasoline Motor Co. (Sydney) — verified live (200, "Gasoline Motor Co.") but retail-heavy; Mean Machines is the cleaner portfolio-led automotive reference.
