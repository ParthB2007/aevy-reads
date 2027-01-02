# State of Aevy Reads

Curated reading list automatically scraped from Aevy TV creator comments on YouTube, published as a searchable static site at **[reads.baldha-sec.me](https://reads.baldha-sec.me)**.

## How it works

1. **Daily scraper (`scrape.py`)** runs via GitHub Actions (`.github/workflows/bot.yml`) every day at 09:00 IST.
2. **Metadata & thumbnails** are extracted into `docs/articles.json` with optimized WebP previews in `docs/thumbs/`.
3. **Static site (`docs/`)** is served via GitHub Pages with search, domain/Substack/read-status filtering, sorting, private browser Read tick marks (`localStorage`), and optional shared upvotes via Cloudflare Worker + D1 (`worker/`).

## Versions

- **Version 2 (`2027-01-02`)** — Rich article metadata (descriptions, author, publication, published date, read time), local WebP thumbnails, separated card layout, smart dual-date formatting, private Read tick marks, progress KPI, Read/Unread filter & sorting, Source Index `Read` & `Actions` columns, and Cloudflare Worker + D1 zero-auth upvote API.
- **Version 1 (`2026-12-30` – `2027-01-01`)** — Core YouTube community comment scraper, daily GitHub Actions auto-scraper, and static editorial reading ledger UI with search, domain filter, Substack toggle, KPI strip, and analytics.

See [CHANGELOG.md](CHANGELOG.md) for full details.

## Local usage

```bash
pip install -r requirements.txt

# Scrape new articles from YouTube
python scrape.py

# Refresh metadata and thumbnails for existing articles
python scrape.py --backfill

# Preview site locally
python -m http.server --directory docs 8000
```

## Shared Upvotes Setup (optional)

Until deployed, upvotes work in local-only fallback mode. To enable shared public upvote counts across visitors without requiring accounts, follow [worker/README.md](worker/README.md) and paste your deployed Worker URL into `<meta name="upvotes-api" content="...">` in `docs/index.html`.
