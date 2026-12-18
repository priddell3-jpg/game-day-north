import { readFileSync } from "node:fs";
import { newsRequest, normalizeNews } from "../scripts/lib/news.mjs";

/*
 * Team news for one followed team, from ESPN's per-team news feed.
 *
 * The caller names a team from the committed manifest (?team=tor-nhl) and
 * nothing else: the ESPN URL is built here from the manifest, so no
 * caller-supplied URL, id or parameter ever reaches upstream. Any other
 * query parameter is refused rather than ignored, because each distinct
 * URL is its own edge-cache entry and a free-form parameter would let
 * anyone turn one cached answer into an ESPN call per request.
 *
 * The edge cache is the point. One answer per team is shared by every
 * viewer for thirty minutes, so ESPN sees at most 48 calls a day for a
 * team however many people follow it. No secret, no write, no user data.
 */
const TEAMS = JSON.parse(readFileSync(new URL("../data/teams.json", import.meta.url), "utf8")).teams;
const BY_ID = new Map(TEAMS.map(t => [t.id, t]));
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
  let params;
  try{ params = new URL(request.url).searchParams; }catch(e){ return refuse(400, "Bad request"); }
  const keys = [...params.keys()];
  if(keys.length !== 1 || keys[0] !== "team") return refuse(400, "Ask for one team: ?team=<id>");
  const team = BY_ID.get(params.get("team"));
  if(!team) return refuse(404, "Unknown team");
  const req = newsRequest(team);
  // A real answer, and a stable one: worth caching like any other.
  if(!req) return refuse(404, "No news feed for this team", "public, max-age=0, s-maxage=86400");

  try{
    const response = await fetch(req.url, {
      headers: {accept: "application/json"},
      signal: AbortSignal.timeout(10000)
    });
    if(!response.ok) throw new Error("Upstream HTTP " + response.status);
    const text = await response.text();
    if(new TextEncoder().encode(text).byteLength > SOURCE_LIMIT)
      throw new Error("Upstream response is too large");
    const now = Date.now();
    const {items} = normalizeNews(JSON.parse(text), {espn: req.espn, now});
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
    console.error("Team news refresh failed", team.id, error && error.message || error);
    return refuse(502, "News is temporarily unavailable");
  }
}
