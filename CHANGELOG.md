# Changelog

## Version 2 — Rich Metadata, Thumbnails, Read Ticks & Upvotes (`2027-01-02`)

### Scraper & Pipeline
- Replaced basic title scraping in `scrape.py` with full metadata extraction using `BeautifulSoup` (`title`, `description`, `author`, `publication`, `published` date, and estimated `read_time` at 220 WPM).
- Downloaded and optimized article thumbnails locally into `docs/thumbs/` as WebP images (max 640px wide, quality 75) via `Pillow`, with graceful fallback when images are missing or fail.
- Added `--backfill` mode to enrich all 30 existing articles in `docs/articles.json` while preserving their original `found` dates and cleaning weak/slug titles.
- Added `requirements.txt` and updated `.github/workflows/bot.yml` to install dependencies and commit `docs/thumbs/`.

### Website UI
- Redesigned dispatch cards with 16:9 thumbnail banners (monogram fallback), 3-line clamped descriptions, author/publication labels, read-time badges, and non-redundant dual dates (showing day precision when published and logged dates share the same month and year).
- Separated card rows cleanly with grid gaps, 4-sided borders, distinct header/footer hierarchy, and hover states across desktop, tablet, and mobile.
- Added personal **Read tick marks** stored privately in browser `localStorage` (never shared), with dimmed read styling and a **Your progress** KPI (`read / total`).
- Added **Read/Unread** filter and **Sort** controls (`Newest logged`, `Most upvoted`, `Oldest logged`, `Title A–Z`), expanded search to cover description/author/publication, and added `Read` and `Actions` columns to the Source Index table.
- Fixed misplaced `footer a` / `.hero-feedback` mobile CSS rules.

### Shared Upvotes Backend
- Added a zero-auth **Cloudflare Worker + D1** upvotes API under `worker/` (`src/index.js`, `schema.sql`, `wrangler.toml`, `README.md`) supporting atomic 1-vote-per-browser toggleable upvotes via anonymous `voterId` and strict CORS/validation, with graceful local-only fallback until deployed.

---

## Version 1 — Core Scraper, Auto-Bot & Reading Ledger (`2026-12-30` – `2027-01-01`)

### Scraper & Automation
- Built `scrape.py` to pull creator-comment article links from Aevy TV YouTube community posts (`@aevytv`), strip tracking parameters, fetch `og:title`, and write `docs/articles.json` and `docs/status.json`.
- Set up daily GitHub Actions auto-scraper (`.github/workflows/bot.yml`) running at 09:00 IST (`30 3 * * *`) to commit and push newly discovered articles.

### Website UI
- Launched **State of Aevy Reads** (`docs/`) as a static GitHub Pages site at `https://reads.baldha-sec.me` with a dark editorial theme (Instrument Serif, Figtree, JetBrains Mono).
- Included KPI overview strip, search bar, domain dropdown filter, **Substack only** toggle, card grid (**Field Dispatches**), and compact **Source Index** table.
- Added Cloudflare Web Analytics, feedback email, and maintainer footer link.
