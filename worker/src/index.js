const DEFAULT_ALLOWED_ORIGIN = "https://reads.baldha-sec.me";
const LOCAL_DEV_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(?::(\d{1,5}))?$/;
const VOTER_ID_RE = /^[a-zA-Z0-9_-]{16,64}$/;
const MAX_ARTICLE_ID_LENGTH = 512;
const MAX_BODY_BYTES = 2048;

class PayloadTooLargeError extends Error {
  constructor() {
    super("Payload too large");
    this.name = "PayloadTooLargeError";
  }
}

function getAllowedOrigins(env) {
  const raw = typeof env?.ALLOWED_ORIGINS === "string" ? env.ALLOWED_ORIGINS : "";
  const parsed = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : [DEFAULT_ALLOWED_ORIGIN];
}

function resolveAllowedOrigin(origin, env) {
  if (!origin) return null;
  if (getAllowedOrigins(env).includes(origin)) {
    return origin;
  }
  const localMatch = LOCAL_DEV_ORIGIN_RE.exec(origin);
  if (localMatch) {
    if (!localMatch[2]) return origin;
    const port = Number(localMatch[2]);
    if (port >= 1 && port <= 65535) {
      return origin;
    }
  }
  return null;
}

function buildCorsHeaders(origin, env) {
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
  const allowedOrigin = resolveAllowedOrigin(origin, env);
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
  }
  return headers;
}

function jsonResponse(payload, status, origin, env, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...buildCorsHeaders(origin, env),
      ...extraHeaders,
    },
  });
}

function validateArticleId(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ARTICLE_ID_LENGTH) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  return trimmed;
}

function validateVoterId(value) {
  if (typeof value !== "string") return false;
  return VOTER_ID_RE.test(value);
}

async function readBodyWithLimit(request, maxBytes) {
  const contentLengthHeader = request.headers.get("Content-Length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new PayloadTooLargeError();
    }
  }

  if (request.body && typeof request.body.getReader === "function") {
    const reader = request.body.getReader();
    const chunks = [];
    let totalBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel errors after rejecting oversized body.
        }
        throw new PayloadTooLargeError();
      }
      chunks.push(chunk);
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8").decode(merged);
  }

  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    throw new PayloadTooLargeError();
  }
  return new TextDecoder("utf-8").decode(buffer);
}

async function handleGetVotes(url, env, origin) {
  const rawVoter = url.searchParams.get("voter");
  let voterId = null;

  if (rawVoter !== null && rawVoter !== "") {
    if (!validateVoterId(rawVoter)) {
      return jsonResponse({ error: "Invalid voter ID" }, 400, origin, env);
    }
    voterId = rawVoter;
  }

  const countsResult = await env.DB.prepare(
    "SELECT article_id, COUNT(*) AS count FROM votes GROUP BY article_id"
  ).all();

  const counts = {};
  for (const row of countsResult?.results ?? []) {
    counts[row.article_id] = Number(row.count);
  }

  let voted = [];
  if (voterId !== null) {
    const votedResult = await env.DB.prepare(
      "SELECT article_id FROM votes WHERE voter_id = ?"
    )
      .bind(voterId)
      .all();
    voted = (votedResult?.results ?? []).map((row) => row.article_id);
  }

  return jsonResponse({ counts, voted }, 200, origin, env);
}

async function handleToggleVote(request, env, origin) {
  let rawText;
  try {
    rawText = await readBodyWithLimit(request, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return jsonResponse({ error: "Payload too large" }, 413, origin, env);
    }
    throw err;
  }

  if (!rawText) {
    return jsonResponse({ error: "Invalid JSON body" }, 400, origin, env);
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400, origin, env);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "Invalid JSON body" }, 400, origin, env);
  }

  const articleId = validateArticleId(body.articleId);
  if (!articleId) {
    return jsonResponse({ error: "Invalid articleId" }, 400, origin, env);
  }

  if (!validateVoterId(body.voterId)) {
    return jsonResponse({ error: "Invalid voterId" }, 400, origin, env);
  }

  const voterId = body.voterId;

  const deleted = await env.DB.prepare(
    "DELETE FROM votes WHERE article_id = ? AND voter_id = ?"
  )
    .bind(articleId, voterId)
    .run();

  let voted;
  if ((deleted?.meta?.changes ?? 0) > 0) {
    voted = false;
  } else {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO votes (article_id, voter_id) VALUES (?, ?)"
    )
      .bind(articleId, voterId)
      .run();
    voted = true;
  }

  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM votes WHERE article_id = ?"
  )
    .bind(articleId)
    .first();

  const count = Number(countRow?.count ?? 0);
  return jsonResponse({ articleId, count, voted }, 200, origin, env);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(origin, env),
      });
    }

    try {
      const url = new URL(request.url);
      const { pathname } = url;

      if (pathname === "/api/health") {
        if (request.method !== "GET") {
          return jsonResponse(
            { error: "Method not allowed" },
            405,
            origin,
            env,
            { Allow: "GET, OPTIONS" }
          );
        }
        return jsonResponse({ ok: true }, 200, origin, env);
      }

      if (pathname === "/api/votes") {
        if (request.method !== "GET") {
          return jsonResponse(
            { error: "Method not allowed" },
            405,
            origin,
            env,
            { Allow: "GET, OPTIONS" }
          );
        }
        if (!env?.DB) {
          return jsonResponse({ error: "Database unavailable" }, 500, origin, env);
        }
        return await handleGetVotes(url, env, origin);
      }

      if (pathname === "/api/votes/toggle") {
        if (request.method !== "POST") {
          return jsonResponse(
            { error: "Method not allowed" },
            405,
            origin,
            env,
            { Allow: "POST, OPTIONS" }
          );
        }
        if (!env?.DB) {
          return jsonResponse({ error: "Database unavailable" }, 500, origin, env);
        }
        return await handleToggleVote(request, env, origin);
      }

      return jsonResponse({ error: "Not found" }, 404, origin, env);
    } catch (err) {
      console.error("Worker error:", err);
      return jsonResponse({ error: "Internal server error" }, 500, origin, env);
    }
  },
};
