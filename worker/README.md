# Upvotes API (Cloudflare Worker + D1)

Shared, zero-auth, toggleable article upvotes backend for `https://reads.baldha-sec.me`.

## Setup

Run these commands from inside `worker/`:

```bash
cd worker
npx wrangler login
npx wrangler d1 create aevy-reads-votes
```

Copy the `database_id` printed by Wrangler into `worker/wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`.

Create the D1 table and index:

```bash
npx wrangler d1 execute aevy-reads-votes --remote --file=schema.sql
```

Deploy the Worker:

```bash
npx wrangler deploy
```

Copy the deployed Worker URL (for example `https://aevy-reads-upvotes.<subdomain>.workers.dev`) into the `<meta name="upvotes-api">` tag in `docs/index.html`:

```html
<meta name="upvotes-api" content="https://aevy-reads-upvotes.<subdomain>.workers.dev">
```

## Quick Test (`curl`)

Replace `<WORKER_URL>` with your deployed URL:

```bash
# Health check
curl -sS "<WORKER_URL>/api/health"

# Fetch counts and a voter's voted article IDs
curl -sS "<WORKER_URL>/api/votes?voter=test-voter-id-123456"

# Toggle an upvote (run twice to add, then remove)
curl -sS -X POST "<WORKER_URL>/api/votes/toggle" \
  -H "Content-Type: application/json" \
  -d '{"articleId":"https://example.com/post","voterId":"test-voter-id-123456"}'
```

## API

- `GET /api/health` → `{ "ok": true }`
- `GET /api/votes?voter=<voterId>` → `{ "counts": { "<articleId>": <int> }, "voted": ["<articleId>", ...] }` (`voter` optional; invalid format returns `400`)
- `POST /api/votes/toggle` with `{ "articleId": "<http(s) url>", "voterId": "<id>" }` → `{ "articleId", "count", "voted" }` (`400` on invalid JSON/fields, `413` if body exceeds 2048 bytes)

CORS allows `https://reads.baldha-sec.me` (configurable via comma-separated `ALLOWED_ORIGINS` in `wrangler.toml`) plus `http://localhost:<port>` and `http://127.0.0.1:<port>` for local testing.
