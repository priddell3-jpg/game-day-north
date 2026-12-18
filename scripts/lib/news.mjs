/**
 * Team news — ESPN's per-team news feed into the small contract the page
 * is given.
 *
 * The rule that governs the rest of the app governs this too: nothing is
 * invented. A card carries only what ESPN returned for that article — its
 * own headline, byline, published time and link — and tapping it opens the
 * original on ESPN. No summaries are written, no headlines rewritten, no
 * article text copied.
 *
 * Two filters, both learned from the live feed on 2026-12-18:
 *
 *  - ESPN's team filter (?team=) is trusted but checked: an article is kept
 *    only when ESPN itself tags it with the followed team.
 *  - Round-ups are dropped. "NHL Tonight" tags all 32 NHL teams, so it
 *    would appear in every NHL fan's feed while being about none of them.
 *    An article that tags more than MAX_TEAMS teams is not team news. Four,
 *    not fewer: a cup draw or a playoff final-four piece tags four and is
 *    about the followed club; the round-ups in the 18 Dec sample tag 5+.
 *
 * Nothing here reaches the network. It takes payloads and gives back plain
 * data, so the tests can run against committed raw fixtures.
 */

export const ESPN_SPORTS = "https://site.api.espn.com/apis/site/v2/sports/";

/* Club competitions with a per-team ESPN news feed. National teams (INTF)
   are left out: their news is filed under whichever tournament is on, so
   there is no one feed to ask. */
export const NEWS_PATHS = Object.freeze({
  NHL:"hockey/nhl", NBA:"basketball/nba", NFL:"football/nfl", MLB:"baseball/mlb",
  MLS:"soccer/usa.1", EPL:"soccer/eng.1",
  LALIGA:"soccer/esp.1", SERIEA:"soccer/ita.1", BUNDES:"soccer/ger.1", LIGUE1:"soccer/fra.1"
});

export const MAX_TEAMS = 4;        // more team tags than this is a round-up
export const MAX_ITEMS = 12;       // cards per team
export const MAX_AGE_DAYS = 14;    // older stories are history, not news
const DAY = 86400000;

/* ESPN's article types, as the page needs them. A recap names the final
   score in its headline and a highlights clip shows it, so the page keeps
   both behind the spoiler reveal when that team's scores are hidden. */
const KINDS = Object.freeze({Media:"video", Recap:"recap", Preview:"preview"});
const HEADLINE_MAX = 300;
const BYLINE_MAX = 120;

/* The ESPN request for one manifest team, or null when the team has no
   per-team news feed. The caller never supplies a URL: only a team from
   the committed manifest can become a request. */
export function newsRequest(team){
  if(!team || typeof team !== "object") return null;
  const path = NEWS_PATHS[team.comp];
  const id = String(team.espn || "");
  if(!path || !/^\d{1,9}$/.test(id)) return null;
  return {url: ESPN_SPORTS + path + "/news?team=" + id + "&limit=25", espn: id};
}

/* Only links that open on ESPN itself. ESPN files its game previews and
   recaps with http:// links (seen 2026-12-18); those are upgraded to
   https, which espn.com serves, since the app's links are https-only.
   Anything else (a partner site, a relative path, a javascript: URL) is
   dropped rather than repaired. */
export function safeEspnLink(href){
  if(typeof href !== "string") return "";
  let u;
  try{ u = new URL(href); }catch(e){ return ""; }
  if(u.protocol !== "https:" && u.protocol !== "http:") return "";
  if(u.username || u.password || u.port) return "";
  const h = u.hostname.toLowerCase();
  const ok = h === "espn.com" || h.endsWith(".espn.com") || h === "espn.co.uk" || h.endsWith(".espn.co.uk");
  if(!ok) return "";
  u.protocol = "https:";
  return u.href;
}

const clean = (s, max) => typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max) : "";

function teamIds(article){
  const ids = new Set();
  for(const c of Array.isArray(article.categories) ? article.categories : []){
    if(c && c.type === "team"){
      const id = c.teamId != null ? c.teamId : c.team && c.team.id;
      if(id != null) ids.add(String(id));
    }
  }
  return ids;
}

/* One ESPN news payload for one team → {items, dropped}. dropped counts
   why articles were left out, so a test can pin each rule and a quiet
   feed can be told apart from a filtered one. */
export function normalizeNews(payload, {espn, now = Date.now(), maxItems = MAX_ITEMS} = {}){
  const dropped = {otherTeam:0, roundup:0, noHeadline:0, noLink:0, noDate:0, old:0, duplicate:0};
  const articles = payload && Array.isArray(payload.articles) ? payload.articles : [];
  const want = String(espn || "");
  const seen = new Set();
  const items = [];
  for(const a of articles){
    if(!a || typeof a !== "object") continue;
    const ids = teamIds(a);
    if(!want || !ids.has(want)){ dropped.otherTeam++; continue; }
    if(ids.size > MAX_TEAMS){ dropped.roundup++; continue; }
    const headline = clean(a.headline, HEADLINE_MAX);
    if(!headline){ dropped.noHeadline++; continue; }
    const url = safeEspnLink(a.links && a.links.web && a.links.web.href);
    if(!url){ dropped.noLink++; continue; }
    const t = Date.parse(a.published);
    if(!Number.isFinite(t)){ dropped.noDate++; continue; }
    if(now - t > MAX_AGE_DAYS * DAY){ dropped.old++; continue; }
    const key = a.id != null ? "id:" + a.id : "url:" + url;
    if(seen.has(key)){ dropped.duplicate++; continue; }
    seen.add(key);
    items.push({
      id: a.id != null ? String(a.id) : "",
      headline,
      byline: clean(a.byline, BYLINE_MAX),
      published: new Date(t).toISOString(),
      url,
      kind: KINDS[a.type] || "story",
      publisher: "ESPN"
    });
  }
  items.sort((x, y) => Date.parse(y.published) - Date.parse(x.published));
  return {items: items.slice(0, maxItems), dropped};
}
