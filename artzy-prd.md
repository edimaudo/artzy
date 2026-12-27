# Product Requirements Document (PRD): artzy

## 1. Executive Summary & Vision
**Product Name:** artzy
**Inspiration:** 
artsy.net
Saatchi Art 
ArtMatch 
Partial Gallery

They would all be used for (art discovery & education, local Canadian curation & interior mockups, accessible rent-to-own & local artist support
the app design should follow artsy.net

**Target Standard:** Worldwide Agentic Web MVP Profile 0.3  (https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md)
**Core Value Proposition:** An easy to multi-origin Canadian art discovery, education, curation serving **art-curious consumers**. It combines art learning, art history guidance, interactive room wall visualization, flexible rent-to-own vs. purchase workflows, and cross-site custom framing/courier quoting—powered client-side via the Open Agentic Web specification.

---

## 2. Target Audience & Personas
1. **First-Time & Curious Art Buyers (Consumers):** Everyday art lovers who feel intimidated by galleries. They want to learn about artists, mediums, brushwork, and Canadian art movements ("Art Collecting 101"), visualize pieces on their own wall colors


---

## 3. Alignment with Judging Criteria
* **Technological Implementation:** Demonstrates multi-agent orchestration across `gallery_curator`, `art_historian_educator`, and `room_stylist`, paired with true cross-origin agent federation between the Gallery site and a peer Custom Framing & Courier site.
* **Potential Impact:** Addresses real friction in the local Canadian art market—helping independent artists, galleries, and custom framers collaborate digitally while empowering designers and buyers to make confident local acquisitions.
* **Quality of the Idea:** Unifies education, spatial visualization, rent-to-own economics, and multi-vendor framing logistics into a single portable, user-owned agentic workflow.

---

## 4. Core Functional Requirements

### 4.1 Multi-Agent Network Architecture (`artzy.network.json`)
* **`gallery_curator` (Front Agent):** Understands aesthetic goals, spatial constraints (wall dimensions, lighting, room style), city/region (Toronto, Vancouver, Calgary, Montreal). Delegates to specialist agents.
* **`art_historian_educator` (Education & Provenance Specialist):** Explains mediums (encaustic, oil on linen, archival giclée), framing conservation, artist backgrounds, and Canadian art movements using grounded catalog metadata.
* **`room_stylist` (Visual Staging & Proposal Specialist):** Controls the interactive **Room Wall Visualizer** and **Designer Tear-Sheet / Cart** via `write` site actions.

### 4.2 Registered Site Actions (`site-actions.js`)
| Action Name | Effect Classification | Input Schema Summary | Behavior & Guardrails |
| :--- | :--- | :--- | :--- |
| `search_local_artworks` | `read` | `{ city, style, medium, max_price, min_width_in, max_width_in, rent_eligible }` | Queries local Canadian artist catalog; executes immediately. |
| `get_art_collecting_guide` | `read` | `{ topic }` | Retrieves grounded "Art Collecting 101" articles (e.g., framing types, caring for oil paintings, rent-to-own terms); executes immediately. |
| `stage_room_mockup` | `write` | `{ artwork_id, room_preset, wall_hex_color, scale_reference }` | Updates the live **Room Wall Visualizer** canvas with accurate proportional scaling and wall color contrast. |
| `add_to_proposal_or_cart` | `write` | `{ artwork_id, mode: "rent_3mo" \| "purchase", client_project_tag }` | Adds artwork to the visible Acquisition Cart / Designer Tear-Sheet and calculates monthly rental vs. purchase totals. |
| `confirm_artwork_hold` | `irreversible` | `{ artwork_id, mode, buyer_name, delivery_city }` | Opens mandatory browser confirmation modal before placing a 48-hour collector hold, initiating a rental agreement, or booking a virtual studio consultation. |

### 4.3 Cross-Site Interoperability: Gallery + Custom Framer (`links.json`)
* **Primary Site (`artzy Gallery`):** Publishes `agent-manifest.json`, `artzy.network.json`, and `links.json`.
* **Peer Site (`Queen West Custom Framing & Courier`):** Hosted on a separate origin/port with CORS enabled, publishing `framing_advisor.network.json`.
* **Workflow:** When a user asks, *"Add a walnut float frame and white-glove delivery to North York for this 36x48 painting,"* `gallery_curator` requests consent to contact the peer framer network. Upon approval, the framer agent runs locally in the user's browser, calculates frame molding + UV acrylic + local delivery pricing based on the canvas dimensions, and returns a structured quote into the Gallery's proposal breakdown.

### 4.4 Pluggable Inference & Modes
* **Persona Toggle (`Collector Mode` vs. `Designer / Consultant Mode`):**
  * *Collector Mode:* Emphasizes art history storytelling, plain-language education, and rent-to-own affordability.
  <!-- * *Designer Mode:* Surfaces trade pricing, multi-piece room grouping, downloadable PDF client tear-sheets, and framing specs. -->
* **BYOK / Default Router:** Supports Mozilla Otari, OpenRouter, OpenAI, and local Ollama models.

---


---

## 6. MVP Interoperability & Acceptance Criteria
1. Publishes valid `agent-manifest.json`, `artzy.network.json`, and `links.json` with CORS headers.
2. Executes multi-agent routing (`gallery_curator` -> `art_historian_educator` / `room_stylist`) and live UI `write` updates to the Room Wall Visualizer.
3. Completes a cross-origin peer network call to `Queen West Custom Framing & Courier` gated by an explicit user consent card.
4. Enforces user confirmation on `confirm_artwork_hold` (`irreversible`) and gracefully handles declined peer consent or budget limits.


light and dark mode
WCAG compliant
responsive
font size changer
non verbose text


Use https://www.one.com/en-us/academy/best-copywriting-formulas/ and julian shapiro (https://www.julian.com/guide/startup/landing-pages) as baseline for the copywriting of the app