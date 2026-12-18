import { newsRequest, normalizeNews } from "../scripts/lib/news.mjs";
/* Imported, not read with readFileSync: an import is what Vercel's bundler
   follows when it decides which files ship with the function, so the
   manifest cannot be left behind and fail every request at cold start. */
import MANIFEST from "../data/teams.json" with { type: "json" };

/*
 * Team news for one followed team, from ESPN's per-team news feed.
 *
 * The caller names a team from the committed manifest (?team=tor-nhl) and
 * nothing else: the ESPN URL is built here from the manifest, so no
 * caller-supplied URL, id or parameter ever reaches upstream. The query
 * string has to be exactly "?team=<id>", character for character: each
 * distinct URL is its own edge-cache entry, and "?team=tor-nhl&",
 * "?team=tor%2Dnhl" and the like all parse to the same team, so checking
 * the parsed value alone would let anyone turn one cached answer into an
 * ESPN call per request.
 *
 * Errors are not shared at the edge, so a failing feed is remembered here
 * for a minute per team: while ESPN is down, a warm instance answers 502
 * without calling upstream again, instead of once per page view.
 *
 * The edge cache is the point. One answer per team is shared by every
 * viewer for thirty minutes, so ESPN sees at most 48 calls a day for a
 * team however many people follow it. No secret, no write, no user data.
 */
const BY_ID = new Map(MANIFEST.teams.map(t => [t.id, t]));
export const RETRY_AFTER_FAILURE_MS = 60 * 1000;
const failedAt = new Map();   // team id -> when its feed last failed
const SOURCE_LIMIT = 4 * 1024 * 1024;
export const CACHE_SECONDS = 1800;
export const STALE_SECONDS = 600;

const headers = cache => ({
  "content-type": "application/json; charset=utf-8",
  "cache-control": cache,
  "x-content-type-options": "nosniff"
});
const refuse = (status, error, cache = "no-store") =>
  new Response(JSON.stringify({error}), {status, headers: headers(cache)});

export async function GET(request){
  let url;
  try{ url = new URL(request.url); }catch(e){ return refuse(400, "Bad request"); }
  const keys = [...url.searchParams.keys()];
  if(keys.length !== 1 || keys[0] !== "team") return refuse(400, "Ask for one team: ?team=<id>");
  const team = BY_ID.get(url.searchParams.get("team"));
  if(!team) return refuse(404, "Unknown team");
  if(url.search !== "?team=" + team.id) return refuse(400, "Ask for one team: ?team=<id>");
  const req = newsRequest(team);
  // A real answer, and a stable one: worth caching like any other.
  if(!req) return refuse(404, "No news feed for this team", "public, max-age=0, s-maxage=86400");

  const failed = failedAt.get(team.id);
  if(failed !== undefined && Date.now() - failed < RETRY_AFTER_FAILURE_MS)
    return refuse(502, "News is temporarily unavailable");

  try{
    const response = await fetch(req.url, {
      headers: {accept: "application/json"},
      signal: AbortSignal.timeout(10000)
    });
    if(!response.ok) throw new Error("Upstream HTTP " + response.status);
    const text = await response.text();
    if(new TextEncoder().encode(text).byteLength > SOURCE_LIMIT)
      throw new Error("Upstream response is too large");
    const payload = JSON.parse(text);
    /* A 200 that is not a news payload (an error object, null) must not be
       served as "no news" and cached for half an hour. */
    if(!payload || !Array.isArray(payload.articles)) throw new Error("Upstream answer is not a news payload");
    const now = Date.now();
    failedAt.delete(team.id);
    const {items} = normalizeNews(payload, {espn: req.espn, now});
    const body = JSON.stringify({
      team: team.id,
      source: "ESPN",
      fetched: new Date(now).toISOString(),
      items
    });
    return new Response(body, {
      status: 200,
      headers: headers("public, max-age=0, s-maxage=" + CACHE_SECONDS + ", stale-while-revalidate=" + STALE_SECONDS)
    });
  }catch(error){
    failedAt.set(team.id, Date.now());
    console.error("Team news refresh failed", team.id, error && error.message || error);
    return refuse(502, "News is temporarily unavailable");
  }
}
