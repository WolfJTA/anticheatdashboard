/**
 * AntiCheatDashboard Cloudflare Worker.
 *
 * Replaces the plugin's old embedded Javalin server + MySQL entirely.
 * The Bukkit plugin POSTs offenses here; the Cloudflare Pages dashboard
 * reads from here. Every route - reads AND writes - requires the
 * X-API-Key header to match the API_KEY secret, since the dashboard is
 * meant to need a password to view, not just to write to.
 *
 * Bindings expected (see wrangler.toml):
 *   DB       - D1 database binding
 *   API_KEY  - secret, set via `wrangler secret put API_KEY`
 *
 * CORS is wide open (Access-Control-Allow-Origin: *) since the API key
 * check is what actually gates access, not origin - this keeps the Pages
 * site free to be served from any *.pages.dev subdomain or a custom
 * domain without needing to hardcode/update an allowed origin.
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-API-Key",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function unauthorized() {
  return json({ error: "Unauthorized - missing or invalid X-API-Key" }, 401);
}

function checkAuth(request, env) {
  const key = request.headers.get("X-API-Key");
  return key && env.API_KEY && key === env.API_KEY;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS_HEADERS });
    }

    if (!checkAuth(request, env)) {
      return unauthorized();
    }

    try {
      // POST /api/offenses - insert a single offense (called by the plugin)
      if (pathname === "/api/offenses" && request.method === "POST") {
        const body = await request.json();
        return await insertOffense(env, body);
      }

      // GET /api/offenses?limit=200 - recent feed, newest first
      if (pathname === "/api/offenses" && request.method === "GET") {
        const limit = clampLimit(url.searchParams.get("limit"), 100, 500);
        return await recentOffenses(env, limit);
      }

      // GET /api/users - all-time per-player aggregate, worst offenders first
      if (pathname === "/api/users" && request.method === "GET") {
        return await allUserSummaries(env);
      }

      // GET /api/users/{uuid} - full offense history for one player
      const userMatch = pathname.match(/^\/api\/users\/([0-9a-fA-F-]{36})$/);
      if (userMatch && request.method === "GET") {
        const limit = clampLimit(url.searchParams.get("limit"), 500, 2000);
        return await offensesForPlayer(env, userMatch[1], limit);
      }

      // GET /api/offenses/{uuid} - kept for parity with the old plugin API shape
      const offenseUserMatch = pathname.match(/^\/api\/offenses\/([0-9a-fA-F-]{36})$/);
      if (offenseUserMatch && request.method === "GET") {
        const limit = clampLimit(url.searchParams.get("limit"), 100, 500);
        return await offensesForPlayer(env, offenseUserMatch[1], limit);
      }

      return json({ error: "Not found" }, 404);
    } catch (err) {
      return json({ error: "Internal error: " + err.message }, 500);
    }
  },
};

function clampLimit(raw, fallback, max) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

async function insertOffense(env, body) {
  const {
    playerUuid, playerName, source, checkName,
    violationScore, details, actionTaken, timestamp,
  } = body;

  if (!playerUuid || !playerName || !source || !checkName) {
    return json({ error: "Missing required fields" }, 400);
  }

  const createdAt = timestamp ? new Date(timestamp).toISOString() : new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO offenses (player_uuid, player_name, source, check_name,
                            violation_score, details, action_taken, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    playerUuid,
    playerName,
    source,
    checkName,
    violationScore ?? 0,
    details ?? null,
    actionTaken ? 1 : 0,
    createdAt
  ).run();

  return json({ ok: true });
}

async function recentOffenses(env, limit) {
  const { results } = await env.DB.prepare(
    `SELECT id, player_uuid, player_name, source, check_name,
            violation_score, details, action_taken, created_at
     FROM offenses ORDER BY created_at DESC LIMIT ?`
  ).bind(limit).all();

  return json(results.map(rowToOffense));
}

async function offensesForPlayer(env, uuid, limit) {
  const { results } = await env.DB.prepare(
    `SELECT id, player_uuid, player_name, source, check_name,
            violation_score, details, action_taken, created_at
     FROM offenses WHERE player_uuid = ? ORDER BY created_at DESC LIMIT ?`
  ).bind(uuid, limit).all();

  return json(results.map(rowToOffense));
}

async function allUserSummaries(env) {
  // Same aggregate the old MySQL Database.allUserSummaries() did: one row
  // per distinct player_uuid, with a correlated subquery for the player's
  // most recent name (so a name change shows the latest IGN, not whichever
  // sorts alphabetically first). D1/SQLite supports correlated subqueries
  // the same way MySQL does, so this ports over unchanged in spirit.
  const { results } = await env.DB.prepare(
    `SELECT o.player_uuid AS player_uuid,
            (SELECT o2.player_name FROM offenses o2
             WHERE o2.player_uuid = o.player_uuid
             ORDER BY o2.created_at DESC LIMIT 1) AS latest_name,
            COUNT(*) AS total_offenses,
            SUM(CASE WHEN o.action_taken = 1 THEN 1 ELSE 0 END) AS total_punishments,
            MAX(o.created_at) AS last_offense_at,
            MIN(o.created_at) AS first_offense_at
     FROM offenses o
     GROUP BY o.player_uuid
     ORDER BY total_offenses DESC`
  ).all();

  return json(results.map(r => ({
    playerUuid: r.player_uuid,
    playerName: r.latest_name,
    totalOffenses: r.total_offenses,
    totalPunishments: r.total_punishments,
    lastOffenseAt: r.last_offense_at,
    firstOffenseAt: r.first_offense_at,
  })));
}

function rowToOffense(r) {
  return {
    id: r.id,
    playerUuid: r.player_uuid,
    playerName: r.player_name,
    source: r.source,
    checkName: r.check_name,
    violationScore: r.violation_score,
    details: r.details,
    actionTaken: !!r.action_taken,
    timestamp: r.created_at,
  };
}
