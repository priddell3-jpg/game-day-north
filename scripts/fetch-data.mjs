#!/usr/bin/env node
/**
 * Builds data.json: every fixture for the followable teams, with scores.
 *
 * Runs in CI, not in anyone's browser. That is the whole point — one
 * machine talks to ESPN on a schedule and commits the result, instead of
 * every visitor rediscovering the same endpoint quirks for themselves.
 *
 * Three of those quirks are load-bearing:
 *   - a game is filed under its US Eastern date, not UTC
 *   - the season schedule reports finished games as scheduled, 0-0;
 *     only the scoreboard carries the result
 *   - `limit` is honoured to exactly 1000 and silently collapses to 25
 *     above it, so the most generous-looking value returns almost
 *     nothing. A response that comes back exactly full is indistinguishable
 *     from a truncated one and is never trusted.
 *
 * A fourth quirk has now changed twice. A YYYYMMDD-YYYYMMDD range once
 * returned the first day only; measured on 2026-09-09 it returned the
 * whole span, the same event ids as one request per day, and the build
 * moved onto one such request per competition. On 2026-09-15 ESPN began
 * answering that form with HTTP 400 on every league, and nothing was
 * published for a day. So the build no longer bets on one behaviour: it
 * tries the range first, because it is cheap, and when the range is
 * refused it asks one day at a time, which is the form the scoreboard
 * has accepted throughout. Which plan each competition used is logged
 * and written into counts.planByComp. See scripts/lib/fetch-plan.mjs and
 * tests/fetch-plan.test.mjs, tests/fetch-fallback.test.mjs.
 *
 * No dependencies. Node 20+ for built-in fetch.
 */
import { writeFileSync, readFileSync } from "node:fs";
import { isGCBlock, resultBlocks, ridersInBlock, gcLeaderFrom, gcStageFrom, freshestLeader,
         stageSections, titleWords, titleMatches } from "./lib/cycling.mjs";
import { seasonTitle, worldsTitle, sameTitle, parseSeasonCalendar, parseChampionship, parseStageTable,
         statedStages, poolFromPage, inPool, missingRaces, calendarEntry, sourceFor,
         sameRace, dueMissing } from "./lib/cycling-calendar.mjs";
import { RUGBY_COMPS, fromEspnEvent, fromWrMatch, dedupe, isTerminal,
         FORWARD_DAYS as RUGBY_FORWARD } from "./lib/rugby.mjs";
import { RACE_SOURCES, groupsFrom, groupIdFor, seasonOf, heldGroups,
         STANDINGS_HOLD } from "./lib/race.mjs";
import { TABLE_SOURCES, tableProblem } from "./lib/records.mjs";
import { MAX_LIMIT, planRanges, planDays, splitRange, dateKey, compFloorProblems, describeFloor,
         isCarriedSeason, quickDays, carriedFixtures } from "./lib/fetch-plan.mjs";
import { disputeKickoffs, unknownSides } from "./lib/nations.mjs";
import { normalizeTennis, normalizeRankings, KEEP_COMPLETED_DAYS as TENNIS_BACK_DAYS,
         HORIZON_DAYS as TENNIS_FORWARD_DAYS } from "./lib/tennis.mjs";
import { readRights, rightsProblems } from "./lib/rights.cjs";
import { TEAM_LOGOS, logoPath } from "./lib/logos.mjs";
import { stampChannels } from "./lib/channels.mjs";
import { editionFor, articleTitle, parseWorldJuniors, rowsToKeep } from "./lib/world-juniors.mjs";

/* Every club this build knows about, and every name each answers to.
   One committed file, shared with the page, so the two cannot drift —
   which they did three times before it existed, each time detaching a
   club's fixtures in a way that looked exactly like a quiet season. */
const TEAMS = JSON.parse(readFileSync(new URL("../data/teams.json", import.meta.url), "utf8"));

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/";
const PATHS = {
  NHL:"hockey/nhl", NBA:"basketball/nba", NFL:"football/nfl", MLB:"baseball/mlb",
  MLS:"soccer/usa.1", EPL:"soccer/eng.1", UCL:"soccer/uefa.champions",
  EFL:"soccer/eng.league_cup", FAC:"soccer/eng.fa",
  LALIGA:"soccer/esp.1", SERIEA:"soccer/ita.1", BUNDES:"soccer/ger.1", LIGUE1:"soccer/fra.1",
  /* Men's national teams. Slugs read from the live feeds on 2026-09-29;
     the Concacaf one is concacaf.nations.league — concacaf.nations
     answers HTTP 400. World Cup qualifying (fifa.worldq.uefa,
     fifa.worldq.concacaf and the rest) starts in 2027 and is left out
     until it has fixtures: each feed would cost a request a day to be
     told there is nothing. */
  INTF:"soccer/fifa.friendly", UNL:"soccer/uefa.nations", CNL:"soccer/concacaf.nations.league"
};
const NA = new Set(["NHL","NBA","NFL","MLB"]);
const DAY = 86400000;
const BACK = 8, FORWARD = 75;          // days of history / lookahead to keep

const norm = x => (x||"").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/[^a-z0-9]/g,"");
/* Match on the name, and on the name minus a club suffix. ESPN says
   "Vancouver Whitecaps" where the roster said "Vancouver Whitecaps FC",
   and that one word silently detached every one of their fixtures from
   the person following them. Tolerate the difference both ways. */
const trimSuffix = n => n.replace(/\b(fc|cf|sc|afc)\b/gi, "").replace(/\s+/g," ").trim();
/* Names the feed uses that no rule could derive from ours live on each
   club in the manifest. Each of them silently detached a club until the
   unmatched-team warning caught it. */
const NAME_TO_ID = new Map();
for(const t of TEAMS.teams){
  const id = t.id;
  const variants = [t.feedName].concat(t.aliases || []);
  for(const v of variants){
    if(!NAME_TO_ID.has(norm(v))) NAME_TO_ID.set(norm(v), id);
    const bare = norm(trimSuffix(v));
    if(bare && !NAME_TO_ID.has(bare)) NAME_TO_ID.set(bare, id);
  }
}
function idFor(displayName){
  const n = norm(displayName);
  if(NAME_TO_ID.has(n)) return NAME_TO_ID.get(n);
  const bare = norm(trimSuffix(displayName || ""));
  return NAME_TO_ID.get(bare) || null;
}

/* A 404 and an outage are different answers and must stop looking alike.

   get() returned null for both: routine, out-of-season 404s and requests
   that failed twice. That was survivable while one request covered one
   day of one league. It is not survivable now that one request covers a
   league's entire window — a single hard failure is a whole competition
   missing, and the caller could not tell that from a competition that is
   simply out of season.

   So a 404 still answers null, meaning "asked, and there is nothing",
   and a hard failure answers FAILED, meaning "never got an answer". The
   distinction is a fact the build already had and was throwing away. */
const FAILED = Symbol("fetch failed");
/* A third answer, for one caller only: the request's FORM was refused.

   On 2026-09-15 ESPN began answering every ranged scoreboard request
   with HTTP 400 — "Failed to get events endpoint." — while the same
   endpoint asked for a single day carried on answering. That is not an
   outage and retrying it asks the same rejected question again; it is
   the API saying this form no longer exists, and the right response is
   a different form. Only a caller that has one asks for the distinction
   (`rejectable`); every other call site sees a 400 as the failure it
   otherwise is, exactly as before. */
const REJECTED = Symbol("request rejected");

let calls = 0, failures = 0, consecutive = 0, ok = 0, rejected = 0;
async function get(url, opts = {}){
  calls++;
  // If the very first requests all fail there is no route to the API at
  // all. Bail immediately rather than spending twenty minutes proving it.
  if(!ok && consecutive >= 3){
    throw new Error("no route to the sports API — " + consecutive + " requests failed with nothing succeeding");
  }
  for(let attempt=0; attempt<2; attempt++){
    try{
      const res = await fetch(url, {headers:{"accept":"application/json"}, signal:AbortSignal.timeout(15000)});
      if(res.status === 404){ ok++; consecutive = 0; return null; }   // routine: out of season
      if(res.status === 400 && opts.rejectable){ rejected++; return REJECTED; }
      if(!res.ok) throw new Error("HTTP "+res.status);
      const j = await res.json();
      ok++; consecutive = 0;
      return j;
    }catch(err){
      if(attempt === 1){
        failures++; consecutive++;
        console.warn("  ! " + url.replace(ESPN,"") + " — " + err.message);
        return FAILED;
      }
      await new Promise(r=>setTimeout(r, 700));
    }
  }
}
/* One competition's whole window, as few requests as it safely takes.

   The window is planned into chunks no one of which is expected to
   overflow, and a chunk that comes back exactly full is halved and asked
   again rather than believed: a full page and a truncated page look
   identical, and shipping a truncated fixture set silently is the worst
   thing this file could do. A single day that still comes back full is
   the end of the road and throws.

   The ranged request replaced two things at once. The per-team season
   schedules, which cost one request per followed team and were the only
   source of the forward window for the North American leagues; and the
   per-date scoreboards, which covered eight days back and three forward.
   The range covers both spans and carries scores exactly as the per-date
   scoreboard did.

   And when the range is refused — HTTP 400, which ESPN began answering
   on 2026-09-15 for every league — the same span is asked for one day
   at a time instead. Not the per-team schedules: those never published
   the basketball regular season, so going back to them would drop a
   league the file already carries. A day is the form that has always
   worked, it carries scores, and it cannot be silently truncated below
   the ceiling. It costs about eighty-four requests per competition
   rather than one, which is the price of not depending on a behaviour
   that has now changed twice. The plan each competition ended up on is
   recorded in planByComp, logged, and written into the file. */
let preseasonSkipped = 0;
const planByComp = {};
/* Which season each competition is actually playing, as its own fixtures
   state it. Read here because this is the only place the raw events are
   in hand, and used far below to tell a current table from last
   season's — see scripts/lib/records.mjs, where the reasoning lives.
   Preseason counts: an exhibition is not carried onto the board, but it
   is still evidence of which season is under way. */
const seasonYears = new Map();
/* Sides in a Nations League feed that resolved to no nation, by
   competition. The manifest holds each of those competitions' whole
   entry list, so a name here is one that drifted. See
   scripts/lib/nations.mjs. */
const unknownNations = {};
const noteSeason = (comp, ev) => {
  const y = Number(((ev && ev.season) || {}).year);
  if(!Number.isFinite(y)) return;
  if(!seasonYears.has(comp)) seasonYears.set(comp, new Set());
  seasonYears.get(comp).add(y);
};
/* The same span, one request per day. The fallback, not the default:
   it is reached only when the ranged form is refused, and it is held
   to the same rule — a day that cannot be fetched is fatal, because
   every day is part of the window and a file missing part of a league
   is a file with a league missing. */
async function scoreboardDays(comp, path, days, consume){
  let asked = 0;
  for(const [key] of days){
    const r = await get(ESPN + path + "/scoreboard?dates=" + key + "&limit=" + MAX_LIMIT);
    asked++;
    if(r === FAILED){
      throw new Error(comp + " " + key + " could not be fetched. That day is part of the "
        + "competition's window, so continuing would publish a file with part of "
        + comp + " missing.");
    }
    const events = ((r || {}).events) || [];
    if(events.length >= MAX_LIMIT){
      throw new Error(comp + " returned " + events.length + " events for the single day "
        + key + " — at the request ceiling, so the answer may be truncated and "
        + "cannot be trusted");
    }
    consume(events);
  }
  return asked;
}
/* What happens to one page of a competition's events, however it was
   asked for: the full build's ranges and days and the quick refresh's
   three days all read them the same way. */
const consumerFor = (comp, out) => events => {
  for(const name of unknownSides(events, comp, idFor)){
    if(!unknownNations[comp]) unknownNations[comp] = new Set();
    unknownNations[comp].add(name);
  }
  for(const ev of events){
    noteSeason(comp, ev);
    /* Preseason is dropped deliberately, and the reasoning lives with
       the filter in scripts/lib/fetch-plan.mjs rather than here, so it
       is one line to revisit rather than archaeology. */
    if(!isCarriedSeason(ev)){ preseasonSkipped++; continue; }
    out(parseEvent(ev, comp));
  }
};
async function scoreboardRange(comp, path, fromMs, toMs, out){
  let asked = 0, dayRequests = 0, refused = 0;
  const consume = consumerFor(comp, out);
  const queue = planRanges(comp, fromMs, toMs);
  while(queue.length){
    const [fromKey, toKey, a, b] = queue.shift();
    const url = ESPN + path + "/scoreboard?dates=" + fromKey + "-" + toKey + "&limit=" + MAX_LIMIT;
    const r = await get(url, { rejectable: true });
    asked++;
    /* Fatal, and deliberately so. This request is the competition's
       whole window; carrying on would publish a file with a league
       silently missing, which the count floor would then have to infer
       from arithmetic. The build already knows. */
    if(r === FAILED){
      throw new Error(comp + " " + fromKey + "-" + toKey + " could not be fetched. That request "
        + "is the competition's entire window, so continuing would publish a file with "
        + comp + " missing.");
    }
    /* Refused, not failed: the API answered, and said this form is not
       one it takes. The same span is asked for a day at a time, under
       the same fatal-on-failure rule, and the run log says so. */
    if(r === REJECTED){
      refused++;
      console.warn("  ! " + comp + " " + fromKey + "-" + toKey + " refused as a range (HTTP 400)"
        + " — asking one day at a time instead");
      const n = await scoreboardDays(comp, path, planDays(a, b), consume);
      asked += n; dayRequests += n;
      continue;
    }
    const events = ((r || {}).events) || [];
    if(events.length >= MAX_LIMIT){
      const halves = splitRange(a, b);
      if(!halves){
        throw new Error(comp + " returned " + events.length + " events for the single day "
          + fromKey + " — at the request ceiling, so the answer may be truncated and "
          + "cannot be trusted");
      }
      console.warn("  ! " + comp + " " + fromKey + "-" + toKey + " came back at the "
        + MAX_LIMIT + " ceiling — splitting rather than trusting a full page");
      queue.unshift([dateKey(halves[0][0]), dateKey(halves[0][1]), halves[0][0], halves[0][1]],
                    [dateKey(halves[1][0]), dateKey(halves[1][1]), halves[1][0], halves[1][1]]);
      continue;
    }
    consume(events);
  }
  /* "ranged" when every chunk was accepted, "per-day" when every chunk
     was refused, "mixed" when a competition with more than one chunk
     had one accepted and one refused — baseball is two chunks. */
  planByComp[comp] = !dayRequests ? "ranged" : refused === asked - dayRequests ? "per-day" : "mixed";
  console.log("    " + comp.padEnd(7) + planByComp[comp].padEnd(8) + String(asked).padStart(4)
    + " request(s)" + (refused ? " — " + refused + " range(s) refused, " + dayRequests + " day(s) asked" : ""));
  return asked;
}

/* Where the match is actually being played, as the source states it.

   This is a fact about the FIXTURE, not about the home club, and the
   difference is not academic: the 2026 League Cup final is filed as
   "Manchester City at Arsenal" and played at Wembley. Reading a location
   off the home team would have labelled it with Arsenal's own ground.

   Deliberately no mapping and no inference. If ESPN states a venue it is
   carried through verbatim; if it states none, the fixture carries none
   and the page shows nothing rather than guessing. ESPN populates this
   on every soccer and North American event seen so far, on both the
   scoreboard and the per-team season schedule. */
function venueOf(cp){
  const v = cp && cp.venue;
  if(!v) return null;
  const a = v.address || {};
  const out = {};
  if(v.fullName) out.name = v.fullName;
  if(a.city) out.city = a.city;
  /* state is a US/Canadian field and is absent for English grounds;
     country is absent for US ones. Both are kept when given because
     "Kansas City" alone is two different places. */
  if(a.state) out.state = a.state;
  if(a.country) out.country = a.country;
  return Object.keys(out).length ? out : null;
}

/* Where a game stands in a best-of series, as the source words it:
   "MIL leads series 2-0", "Series tied 1-1", "TB wins series 4-1".

   Read off competitions[0].series, verified against the live feeds on
   14 Oct 2026. The scoreboard states one object there, typed "playoff",
   with a pre-formatted summary and per-side win counts; the summary
   endpoint states an ARRAY, and for a regular-season game that array
   holds entries typed "current" and "season" — the head-to-head set and
   the season series, "TB wins series 3-0" — which is not a standing and
   must not reach the board. So only an entry typed "playoff" counts,
   and the regular season, which the scoreboard gives no series at all,
   carries no field whatever.

   MLS is the odd one out: its scoreboard series object has no type and
   no summary, only the title "Playoff Series", and the wording lives in
   the event note ("Series tied 1-1", "PHI win series 2-0"). That note is
   taken only when the series itself says nothing and the note talks of
   a series — on MLB the note is "NLCS - Game 3", which is not a
   standing. The wording is kept verbatim and only trimmed; it is a
   string from outside and the page escapes it on output. */
function seriesOf(cp){
  const raw = cp && cp.series;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const s = list.find(x => x && (x.type === "playoff"
    || (x.type == null && /playoff/i.test(String(x.title || "")))));
  if(!s) return null;
  let text = typeof s.summary === "string" ? s.summary.trim() : "";
  if(!text){
    const note = (Array.isArray(cp.notes) ? cp.notes : []).find(n =>
      n && typeof n.headline === "string" && /series/i.test(n.headline));
    text = note ? note.headline.trim() : "";
  }
  return text ? text.slice(0, 80) : null;
}

function parseEvent(ev, comp){
  const cp = (ev.competitions && ev.competitions[0]) || ev;
  const cs = cp.competitors || [];
  const H = cs.find(c=>c.homeAway==="home") || cs[0];
  const A = cs.find(c=>c.homeAway==="away") || cs[1];
  if(!H || !A || !H.team || !A.team) return null;
  const start = Date.parse(ev.date || cp.date);
  if(!start) return null;
  const ty = ((cp.status || ev.status || {}).type) || {};
  const nm = ty.name || "";
  const status = /FINAL|FULL_TIME|POST/.test(nm) ? "final"
               : /IN_PROGRESS|HALFTIME|END_PERIOD|FIRST_HALF|SECOND_HALF|DELAY|RAIN/.test(nm) ? "live"
               : "scheduled";
  const num = v => { const n = parseInt(String(v==null?"":v).replace(/[^0-9-]/g,""),10); return Number.isNaN(n)?null:n; };
  const side = c => {
    const t = c.team;
    /* ESPN's own logo for the team, as a checked path; see lib/logos.mjs. */
    const logo = TEAM_LOGOS ? logoPath(t.logo) : "";
    return { id: idFor(t.displayName),
             name: t.displayName || t.name || "", abbr: (t.abbreviation||"?").slice(0,4),
             /* ESPN's team.location is the club's own label, and for
                soccer that is the club name rather than a town —
                "Ipswich Town", "New York City FC". It is kept because
                the roster matches against it, but it is NOT where the
                page gets a location from: that comes from venueOf above,
                which is a fact about the fixture. */
             city: t.location || "",
             color: t.color ? "#"+String(t.color).replace("#","") : null,
             ...(logo ? {logo} : {}) };
  };
  const sh = num(H.score && H.score.displayValue != null ? H.score.displayValue : H.score);
  const sa = num(A.score && A.score.displayValue != null ? A.score.displayValue : A.score);
  const venue = venueOf(cp);
  const series = seriesOf(cp);
  return {
    /* The source's own event id. Team names drift, start times move, and
       a composite key built from them has to guess whether two records
       are one game. An id does not guess. Kept as eid so it never
       collides with the page's internal row ids. */
    eid: (ev.id != null ? String(ev.id) : (cp.id != null ? String(cp.id) : null)),
    comp, start, home: side(H), away: side(A), status,
    ...(venue ? {venue} : {}),
    /* Present only on a game in a best-of series; see seriesOf. */
    ...(series ? {series} : {}),
    label: ty.shortDetail || ty.description || (status==="final" ? "Final" : ""),
    score: (status === "scheduled" || sh === null || sa === null) ? null : [sh, sa]
  };
}
/* ---- one event, asked about by its own id ------------------------------

   A score used to be read only off the scoreboard for the day a fixture
   falls on. That is one request for however many games are on, which is
   why it was built that way, but it makes every result on that date
   depend on one page being complete: whatever is not in it — not filed
   there yet, served short — is a fixture nothing can settle, and the row
   stays "scheduled" until something else happens to fix it.

   Royals at Blue Jays on 26 Aug 2026 is the case this was written for.
   It sat in data.json reading "scheduled" long after the final out,
   while this endpoint, asked for that one event by id, had the complete
   post-game record. Why the day route did not carry it was not
   established; that it needed a second route was.

   So a fixture whose event id we already hold is asked about by that id.
   The scoreboard remains the source for fixtures that carry no id, and
   for discovering games the season schedule omits.

   The response is enormous — the boxscore, every pitch, odds, standings,
   and 892 KB of it for one baseball game. Only header.competitions[0] is
   read; the rest is parsed and dropped. Note that a summary states no
   venue there (it files one under gameInfo), which is why applySummary
   below patches a fixture in place instead of replacing it. */
function parseSummary(sum, comp){
  const h = sum && sum.header;
  const cp = h && Array.isArray(h.competitions) && h.competitions[0];
  if(!cp) return null;
  return parseEvent({ id: h.id != null ? h.id : cp.id, date: cp.date, competitions: [cp] }, comp);
}

/* Take a summary's status and score into the fixture it was asked about.

   The id was ours to begin with, so this is not an identity question —
   but it is still a question of which way round the two copies list the
   clubs, and a score whose orientation cannot be established is worse
   than no score at all. Undecidable means nothing is applied.

   A known final is never erased by a copy carrying no score: the same
   rule the page applies wherever two records of one fixture meet. */
function applySummary(f, s){
  if(!f || !s) return false;
  const k = t => t.id || norm(t.name);
  const straight = k(s.home)===k(f.home) && k(s.away)===k(f.away);
  const reversed = k(s.home)===k(f.away) && k(s.away)===k(f.home);
  if(!straight && !reversed) return false;
  if(f.status === "final" && f.score && !s.score) return false;
  const sc = s.score && reversed ? [s.score[1], s.score[0]] : s.score;
  /* A series standing moves when the game it is on does, so the summary
     is the fresher reading and is taken whenever it states one. A copy
     stating none says nothing about the series, not that there is none. */
  const seriesMoved = !!s.series && s.series !== f.series;
  if(f.status === s.status && f.label === s.label && !seriesMoved &&
     JSON.stringify(f.score) === JSON.stringify(sc)) return false;
  f.status = s.status;
  f.label = s.label;
  f.score = sc;
  if(s.series) f.series = s.series;
  return true;
}

const SAME = 4*3600000;
function sameGame(a,b){
  if(a.comp !== b.comp || Math.abs(a.start-b.start) >= SAME) return false;
  const k = s => s.id || norm(s.name);
  return (k(a.home)===k(b.home) && k(a.away)===k(b.away))
      || (k(a.home)===k(b.away) && k(a.away)===k(b.home));
}

const now = Date.now();
/* REFRESH_MODE=today is the quick refresh (see quickDays in
   scripts/lib/fetch-plan.mjs): three Eastern days asked fresh, every
   other fixture carried from the previous file. It needs that file, so
   without one it is a full build. */
let quickPrevious = null;
if(process.env.REFRESH_MODE === "today"){
  try{ quickPrevious = JSON.parse(readFileSync(new URL("../data.json", import.meta.url), "utf8")); }catch(e){}
  /* seasonYears arrived with the quick refresh; a file from before it
     cannot say which season each league is in, so build in full once. */
  if(!quickPrevious || !Array.isArray(quickPrevious.fixtures) || !quickPrevious.fixtures.length
     || !quickPrevious.counts || !quickPrevious.counts.seasonYears){
    console.warn("  ! quick refresh asked for, but the previous data.json cannot be carried — building in full");
    quickPrevious = null;
  }
}
const QUICK = !!quickPrevious;
const fixtures = [];
/* Fixtures already held, indexed by the source's own event id.

   This used to be a linear scan of everything accumulated so far,
   calling sameGame() — which normalises two club names, each an NFD
   normalise and two regexes — against every record held. That was
   affordable while most events were discarded on arrival. It stops being
   affordable the moment more of them are kept, because the number of
   inserts and the length of the array being scanned grow together.

   Almost every record carries an id, and an id does not need guessing
   at. The scan survives only for the few that do not. */
const byEid = new Map();
function merge(held, f){
  if(f.score && !held.score){
    /* The copy with a score wins, but must not lose a venue it lacks:
       two readings of one fixture do not always both state one. */
    if(!f.venue && held.venue) f.venue = held.venue;
    if(!f.series && held.series) f.series = held.series;
    return f;
  }
  if(!held.venue && f.venue) held.venue = f.venue;
  if(!held.series && f.series) held.series = f.series;
  return held;
}
function add(f){
  if(!f) return;
  if(f.start < now - BACK*DAY || f.start > now + FORWARD*DAY) return;
  if(!f.home.id && !f.away.id) return;                 // nobody follows either club
  if(f.eid){
    const held = byEid.get(f.eid);
    if(!held){ fixtures.push(f); byEid.set(f.eid, f); return; }
    const keep = merge(held, f);
    if(keep !== held){ fixtures[fixtures.indexOf(held)] = keep; byEid.set(f.eid, keep); }
    return;
  }
  /* No id to key on, so identity has to be argued from clubs and
     kickoff. Rare, and the scan is bounded by however few of these
     there are rather than by the whole file. */
  const i = fixtures.findIndex(x=>!x.eid && sameGame(x,f));
  if(i < 0){ fixtures.push(f); return; }
  fixtures[i] = merge(fixtures[i], f);
}

/* Every competition worth asking about: each club's own league, plus the
   cups and continental competitions it enters. Declared per club in the
   manifest rather than per league, because at twenty clubs a league that
   is what it actually is — Liverpool enter the Champions League and
   Newcastle do not. */
const comps = new Set();
for(const t of TEAMS.teams){
  comps.add(t.comp);
  (t.extraComps || []).forEach(c => comps.add(c));
}

console.log("Building fixtures for " + TEAMS.teams.length + " teams across " + comps.size + " competitions");

/* One ranged request per competition, covering the whole window — or,
   where ESPN refuses the range, one request per day of it.

   This used to be three loops. The North American leagues were built
   from one season-schedule request per followed team, which is the cost
   that would have multiplied by five as the roster grows, plus per-date
   scoreboards over a narrow near window; soccer was fetched a month at a
   time. All three are the same question asked three ways, and the ranged
   scoreboard answers it once — when it answers. Since 2026-09-15 it has
   not, and the per-day plan in scoreboardRange answers it eighty-four
   times instead, which is still one question.

   Verified before the swap, over this exact window and against every
   team in each league: every event id the per-team schedules returned is
   present in the ranged scoreboard, for all four leagues, with none
   missing. The range also returns more — preseason hockey, and the
   basketball regular season, which the per-team endpoint does not yet
   publish and which this file has therefore been missing. */
const scoreboardWindow = { from: now - BACK*DAY, to: now + FORWARD*DAY };
let scoreboardCalls = 0;
if(QUICK){
  /* One request per competition per Eastern day, under the same fatal
     rule as the full build's per-day plan: a day that cannot be fetched
     stops the run and the previous file stays. */
  const days = quickDays(now);
  for(const comp of comps){
    if(!PATHS[comp]) continue;
    scoreboardCalls += await scoreboardDays(comp, PATHS[comp], days, consumerFor(comp, add));
    planByComp[comp] = "today";
  }
  /* The season each competition is playing, as the last full build read
     it, so a league with no game in these three days still has its
     table judged against its own season rather than against nothing. */
  for(const [comp, years] of Object.entries((quickPrevious.counts || {}).seasonYears || {})){
    if(!seasonYears.has(comp)) seasonYears.set(comp, new Set());
    (years || []).forEach(y => seasonYears.get(comp).add(y));
  }
  const carried = carriedFixtures(quickPrevious.fixtures, {
    askedKeys: new Set(days.map(([k]) => k)),
    freshIds: new Set(fixtures.map(f => f.eid).filter(Boolean)),
    comps: new Set([...comps].filter(c => PATHS[c])),
    from: scoreboardWindow.from, to: scoreboardWindow.to
  });
  carried.forEach(add);
  console.log("Quick refresh: " + scoreboardCalls + " scoreboard request(s) for " + days.map(([k]) => k).join(", ")
    + " (Eastern); " + carried.length + " fixture(s) on other days carried from the previous file");
} else {
  for(const comp of comps){
    if(!PATHS[comp]) continue;
    scoreboardCalls += await scoreboardRange(comp, PATHS[comp],
      scoreboardWindow.from, scoreboardWindow.to, add);
  }
}
const planTally = Object.values(planByComp).reduce((a, p) => { a[p] = (a[p] || 0) + 1; return a; }, {});
console.log("Fixtures: " + scoreboardCalls + " scoreboard request(s) across " + comps.size
  + " competition(s), " + dateKey(scoreboardWindow.from) + "-" + dateKey(scoreboardWindow.to)
  + " — plans: " + Object.entries(planTally).map(([p, n]) => n + " " + p).join(", ")
  + (preseasonSkipped ? ", " + preseasonSkipped + " preseason event(s) skipped" : ""));

/* Score top-up, one event at a time.

   Everything that has started and is not settled gets asked about by its
   own id, whatever the day's scoreboard said. A fixture already carrying
   a final is left alone; so is one with no event id, which has nothing
   to ask with and keeps whatever the scoreboard gave it.

   Newest first, and capped: a postponement that never resolves would
   otherwise be re-asked on every run for the eight days it stays in the
   window. If the cap bites it is said out loud rather than quietly
   leaving the oldest fixtures looking settled. */
/* Fixtures asked about by their own event id when the scoreboard left
   them unsettled. This is a correctness cap, not a performance knob:
   anything past it keeps whatever the scoreboard gave it, which for an
   older game means a stale score or none.

   Measured on 2026-09-09, league-wide across all thirteen competitions,
   the busiest three-hour window — one build's spacing — starts 25
   fixtures, in both a September and a November sample. Add the handful
   that stay unsettled across the eight-day back window, postponements
   and abandonments, and a realistic worst case is around 40. 120 is
   threefold headroom on that, and it is affordable because dropping the
   per-team schedule loop freed far more requests than it spends. */
const SUMMARY_CAP = 120;
const stale = fixtures
  .filter(f => f.eid && PATHS[f.comp] && f.start <= now && !(f.status === "final" && f.score))
  .sort((a,b) => b.start - a.start);
/* Recorded in the file, not only warned about: a warning inside a
   three-hourly cron is read by nobody, and the fixtures past the cap are
   the ones showing a stale score. */
const summaryCapped = Math.max(0, stale.length - SUMMARY_CAP);
if(summaryCapped){
  console.warn("  !! " + stale.length + " unsettled fixtures exceeds the cap of " + SUMMARY_CAP
    + " — " + summaryCapped + " will keep whatever the scoreboard gave them, which for an "
    + "older game means a stale score. Raise SUMMARY_CAP.");
}
let toppedUp = 0;
for(const f of stale.slice(0, SUMMARY_CAP)){
  const r = await get(ESPN + PATHS[f.comp] + "/summary?event=" + encodeURIComponent(f.eid));
  /* One unreachable summary is one fixture keeping what the scoreboard
     gave it, which is the behaviour this top-up already degrades to. */
  if(r !== FAILED && applySummary(f, parseSummary(r, f.comp))) toppedUp++;
}
if(stale.length){
  console.log("Summary top-up: " + toppedUp + " of " +
    Math.min(stale.length, SUMMARY_CAP) + " unsettled fixtures moved on");
}

fixtures.sort((a,b)=>a.start-b.start);

/* A kickoff a broadcaster has published and the feed states differently.
   The feed's time stays as the one shown; the listing's is kept beside
   it and the source named, so the page can say the two disagree instead
   of this build choosing between them in silence. */
const disputedKickoffs = disputeKickoffs(fixtures);
if(disputedKickoffs.length){
  console.warn("  ! " + disputedKickoffs.length + " kickoff(s) stated differently by ESPN and a "
    + "published listing; ESPN's reading is shown and the listing's is kept as altStart:");
  disputedKickoffs.forEach(f => console.warn("     " + f.away.name + " at " + f.home.name
    + "  ESPN " + new Date(f.start).toISOString() + " vs " + f.altSource + " "
    + new Date(f.altStart).toISOString()));
}
const unknownNationNames = Object.entries(unknownNations)
  .flatMap(([comp, names]) => [...names].sort().map(n => n + " (" + comp + ")"));
if(unknownNationNames.length){
  console.warn("\n  !! " + unknownNationNames.length + " side(s) in a Nations League feed matched no "
    + "nation — a name has drifted; add it to that nation's aliases in data/teams.json:");
  unknownNationNames.forEach(n => console.warn("     " + n));
  console.warn("");
}

/* The previously committed file. Three things read it: the outage guard
   below, the no-change guard, and the cycling block, which keeps a
   settled stage result rather than re-fetching one that cannot change. */
let previous = null;
try{ previous = JSON.parse(readFileSync(new URL("../data.json", import.meta.url), "utf8")); }catch(e){}

/* ============================================================
   CYCLING RESULTS — stage podiums and the race lead, from Wikipedia.

   Wikipedia is the deliberate source choice: the MediaWiki API is
   explicitly open to automation and the licence permits reuse, where
   ProCyclingStats has actively reserved against scraping. Results for
   WorldTour races land on Wikipedia within hours of a finish.

   Grand Tours keep per-stage results in split articles ("<race>, Stage
   1 to Stage 11"). Those are the correct titles — the main article's
   leadership table links to exactly them — but they are created only
   once the race is under way, so early on the main article is the only
   source, and it carries the standings as a plain wikitable instead.

   Within a stage section the results are not tables at all: each
   classification is a run of {{cyclingresult}} templates opened by
   {{cyclingresult start|title=...}}, the stage result first and the
   general classification second. A parse that cannot produce exactly
   three names produces nothing: results are fetched or absent, never
   invented. A team time trial and a neutralised stage both correctly
   yield nothing, having no rider podium to report.
   ============================================================ */
const WIKI_API = "https://en.wikipedia.org/w/api.php";
const WIKI_UA = "IsItOn/1.0 (personal sports schedule; github.com/priddell3-jpg/game-day-north)";
const CYCLING_SOURCES = [
  {name:"Vuelta a España",
   /* the race's own promotional site publishes the day's timetable —
      the one source whose whole purpose is telling people when to watch */
   official:{base:"https://www.lavuelta.es/en/stage-", tz:"+02:00"},
   dates:[
    "2026-08-22","2026-08-23","2026-08-24","2026-08-25","2026-08-26","2026-08-27",
    "2026-08-28","2026-08-29","2026-08-30","2026-09-01","2026-09-02","2026-09-03",
    "2026-09-04","2026-09-05","2026-09-06","2026-09-08","2026-09-09","2026-09-10",
    "2026-09-11","2026-09-12","2026-09-13"],
   /* The split per-stage articles are the right titles — the main
      article's leadership table links to exactly these — but they are
      created only once the race is under way, so the main article is
      listed too: early on it is the only place the leader appears. */
   pages:["2026 Vuelta a España, Stage 1 to Stage 11","2026 Vuelta a España, Stage 12 to Stage 21",
          "2026 Vuelta a España"]},
  {name:"Bretagne Classic", dates:["2026-08-30"], oneDay:true, pages:["2026 Bretagne Classic"]},
  {name:"GP de Québec", dates:["2026-09-11"], oneDay:true, pages:["2026 Grand Prix Cycliste de Québec"]},
  {name:"GP de Montréal", dates:["2026-09-13"], oneDay:true, pages:["2026 Grand Prix Cycliste de Montréal"]},
  {name:"Il Lombardia", dates:["2026-10-10"], oneDay:true, pages:["2026 Il Lombardia"]},
  {name:"Tour of Guangxi", dates:[
    "2026-10-13","2026-10-14","2026-10-15","2026-10-16","2026-10-17","2026-10-18"],
   pages:["2026 Tour of Guangxi"]}
];
/* An article and the title it actually answered under, which after a
   redirect is not the one asked for. Callers decide what a different
   title means; this only reports it. */
let wikiCalls = 0, wikiError = "";   // why the last article did not come back
async function wikiArticle(title){
  const url = WIKI_API + "?action=parse&prop=wikitext&format=json&formatversion=2&redirects=1&page="
    + encodeURIComponent(title);
  wikiCalls++;
  wikiError = "";
  try{
    const res = await fetch(url, {headers:{"user-agent":WIKI_UA, "accept":"application/json"},
      signal:AbortSignal.timeout(20000)});
    if(!res.ok){ wikiError = "HTTP " + res.status; return null; }
    const j = await res.json();
    const text = (j.parse && j.parse.wikitext) || null;
    if(!text){ wikiError = (j.error && j.error.code) || "no text"; return null; }
    return { text, title: (j.parse && j.parse.title) || "" };
  }catch(e){ wikiError = String(e && e.message || e); return null; }
}
async function wikitextOf(title){
  try{
    const a = await wikiArticle(title);
    if(!a) return null;
    const text = a.text;
    /* A title that does not exist yet can still answer, by redirecting
       to a season overview — "2026 Il Lombardia" lands on "2026 UCI
       World Tour". Parsing that would attribute one page's contents to
       a race it says nothing about. Reject an answer whose title shares
       no significant word with the request, and name the mismatch so
       the title can be corrected rather than quietly returning nothing. */
    const got = a.title;
    if(!titleMatches(title, got)){
      console.warn("  ! \"" + title + "\" resolved to \"" + got
        + "\" — no shared words, treating as missing; the title needs fixing");
      return null;
    }
    return text;
  }catch(e){ return null; }
}
const todayISO = new Date(now).toISOString().slice(0,10);
const prevCycling = (previous && Array.isArray(previous.cycling)) ? previous.cycling : [];
const cyclingOut = [];

/* ============================================================
   THE SEASON — what is on, read rather than typed.

   The race list in the page is typed by hand, and for a month nothing
   noticed the 2026 Road World Championships were not in it, because
   nothing compared it with anything. Three things happen here so that
   cannot recur quietly, and scripts/lib/cycling-calendar.mjs is where
   each is argued:

     1. The season article is read and compared with the hand list.
        What the list lacks is logged and written to counts.missingRaces.
     2. The World Championships article is read too. They are not a
        WorldTour race and appear in no WorldTour calendar, so the
        season article alone would never have caught them.
     3. The season's races are written to the file as cyclingCalendar,
        and the page prefers that to its own list.

   None of it is fatal. A calendar that cannot be read leaves the one
   from the previous run in place and the hand list behind that, and
   missingRaces is written as null — "not checked" — rather than as an
   empty list, which would say the check had passed.
   ============================================================ */
const isoDay = ms => new Date(ms).toISOString().slice(0,10);
const calendarCutoff = isoDay(now - BACK*DAY);
const calendarHorizon = isoDay(now + FORWARD*DAY);
const cyclingYears = [...new Set([new Date(now).getUTCFullYear(), new Date(now + FORWARD*DAY).getUTCFullYear()])];
const prevCalendar = (previous && Array.isArray(previous.cyclingCalendar)) ? previous.cyclingCalendar : [];
let cyclingCalendar = prevCalendar.filter(e => e && e.end >= calendarCutoff);
let missingRacesOut = null, missingRacesEarlier = null;
const calendarProblems = [];
const generatedSources = [];
try{
  const handPool = poolFromPage(readFileSync(new URL("../src/page.html", import.meta.url), "utf8"));
  const season = [], watched = [];
  let seasonsRead = 0;
  for(const year of cyclingYears){
    const want = seasonTitle(year);
    const a = await wikiArticle(want);
    if(!a){ calendarProblems.push(want + " — unreachable"); }
    else if(!sameTitle(want, a.title)){
      /* Next season's article is written during this one. Until it is,
         the title redirects to the article about the competition, which
         has no calendar of any year in it. */
      calendarProblems.push(want + " — not written yet (answers as \"" + a.title + "\")");
    }else{
      const races = parseSeasonCalendar(a.text, year);
      if(races.length){ season.push(...races); seasonsRead++; }
      else calendarProblems.push(want + " — its calendar table could not be read");
    }
    const wantW = worldsTitle(year);
    const w = await wikiArticle(wantW);
    const champ = w && sameTitle(wantW, w.title) ? parseChampionship(w.text, year, wantW) : null;
    if(champ) watched.push(champ);
    else calendarProblems.push(wantW + (w ? " — no dates could be read" : " — unreachable"));
  }
  if(seasonsRead){
    const built = [];
    for(const r of season){
      if(r.end < calendarCutoff) continue;
      const held = inPool(r, handPool);
      let stages = null;
      /* A stage list is asked for only once a race is near: an article
         for a race months away seldom has one, and asking for every
         stage race of a season on every run is a dozen requests to be
         told so. */
      if(!r.oneDay && r.article && r.start <= calendarHorizon){
        const a = await wikiArticle(r.article);
        if(a && sameTitle(r.article, a.title)){
          stages = parseStageTable(a.text, Number(r.start.slice(0,4)),
            { start: r.start, end: r.end, stages: statedStages(a.text) });
        }
      }
      let entry = calendarEntry(r, held, stages);
      /* A stage list read on an earlier run is kept over anything
         lesser. The article did not un-publish its stages; this run
         failed to read them. */
      if(entry.from !== "article"){
        const was = prevCalendar.find(x => x && x.from === "article" && x.race === entry.race
          && x.year === entry.year && x.start === entry.start && x.end === entry.end);
        if(was) entry = was;
      }
      built.push(entry);
      const year = String(entry.year);
      const typed = CYCLING_SOURCES.some(src => String(src.dates[0]).slice(0,4) === year
        && (src.name === entry.race || sameRace(src.name, entry.race)));
      if(!typed){
        const src = sourceFor(entry, stages);
        if(src) generatedSources.push(src);
      }
    }
    cyclingCalendar = built;
    const missing = missingRaces(season.concat(watched), handPool);
    const due = dueMissing(missing, calendarCutoff);
    missingRacesEarlier = missing.length - due.length;
    /* `shown` is whether the page draws the race anyway, from the
       calendar above. A race that is missing and not shown is the
       failure this exists for. */
    missingRacesOut = due.map(m => Object.assign({}, m, {
      shown: built.some(e => String(e.year) === m.start.slice(0,4) && sameRace(e.race, m.race)) }));
  }
  console.log("Cycling calendar: " + cyclingCalendar.length + " race(s) from "
    + (seasonsRead ? seasonsRead + " season article(s)" : "the previous run — no season article could be read")
    + (generatedSources.length ? ", " + generatedSources.length + " with results read from their own article" : ""));
  if(missingRacesOut && missingRacesOut.length){
    const unshown = missingRacesOut.filter(m => !m.shown);
    console.warn("\n  !! " + missingRacesOut.length + " race(s) of the season are not in the hand-typed list in "
      + "src/page.html" + (unshown.length ? ", and " + unshown.length + " of them the page does not show at all:" : ":"));
    missingRacesOut.forEach(m => console.warn("     " + m.race + "  " + m.start
      + (m.end !== m.start ? " to " + m.end : "") + (m.shown ? "  (shown from the calendar)" : "  NOT SHOWN")));
    console.warn("");
  }
  if(missingRacesEarlier){
    console.log("  " + missingRacesEarlier + " earlier race(s) of the season are not in the hand-typed list either; "
      + "they finished before " + calendarCutoff);
  }
}catch(e){
  calendarProblems.push("season check failed — " + (e && e.message || e));
}
const missingStages = cyclingCalendar.filter(e => e && !e.oneDay && e.from === "range")
  .map(e => e.race + " " + e.year + (e.partial ? " — first and last day only" : " — days, not stages"));
if(missingStages.length){
  console.warn("  ! no stage list for " + missingStages.length + " race(s) in the calendar:");
  missingStages.forEach(x => console.warn("     " + x));
}
if(calendarProblems.length){
  console.warn("  ! cycling calendar: " + calendarProblems.length + " source(s) not read:");
  calendarProblems.forEach(x => console.warn("     " + x));
}
/* Results are fetched for the typed sources and for every calendar race
   that has none typed, so a race the page shows is a race whose result
   is looked for. */
const cyclingSources = CYCLING_SOURCES.concat(generatedSources);

/* A stage entry may exist only to carry a timetable, so a podium is a
   stage that actually has three riders, not merely a stage present. */
const podiumCount = r => (r && r.stages || []).filter(x=>x && Array.isArray(x.top3) && x.top3.length===3).length;
try{
  for(const rc of cyclingSources){
    if(rc.dates[0] > todayISO) continue;                       // hasn't started
    /* By name and by edition: next year's Il Lombardia has the same
       name as this year's, and must not inherit its podium. */
    const prev = prevCycling.find(x=>x.race===rc.name
        && (x.stages||[]).some(st=>st && rc.dates.indexOf(st.date) >= 0))
      || prevCycling.find(x=>x.race===rc.name && !(x.stages||[]).length) || {};
    const prevStages = prev.stages || [];
    const settled = d => prevStages.find(x=>x.date===d && Array.isArray(x.top3) && x.top3.length===3);
    const due = rc.dates.filter(d=>d <= todayISO && !(settled(d) && d < todayISO));
    let stages = rc.dates.filter(d=>d <= todayISO).map(settled).filter(Boolean);
    /* The leader carries forward with the stage it was read after, so a
       value kept from a previous run can be compared for freshness
       against anything parsed this run rather than outranking it. */
    let leader = prev.leader || null;
    let leaderStage = Number.isFinite(prev.leaderStage) ? prev.leaderStage : null;
    if(due.length){
      const texts = [];
      for(const pg of rc.pages){ const t = await wikitextOf(pg); if(t) texts.push(t); }
      if(texts.length){
        if(rc.oneDay){
          // one table, after a Result heading where there is one
          const t = texts[0];
          const at = t.search(/^=+\s*Results?\s*=+\s*$/im);
          const blocks = resultBlocks(at >= 0 ? t.slice(at) : t).filter(b=>!isGCBlock(b));
          const top3 = blocks.length ? ridersInBlock(blocks[0], 3) : [];
          stages = top3.length === 3 ? [{date:rc.dates[0], top3}] : stages;
        } else {
          const sections = {};
          texts.forEach(t=>Object.assign(sections, stageSections(t)));
          const fresh = [];
          /* Every source offers a leader together with the stage its
             standings are current to, and the freshest offer wins.
             Freshness is compared, not assumed. */
          const offers = [];
          rc.dates.forEach((date, i)=>{
            if(date > todayISO) return;
            const sec = sections[i+1];
            const blocks = sec ? resultBlocks(sec) : [];
            /* The GC is read from every stage section present, including
               one whose podium is already settled. A podium cannot
               change once ridden but the standings under it can, and
               returning early on a settled stage meant only the current
               day's GC was ever consulted — which froze the leader at a
               rider who had since abandoned the race. */
            const gcBlock = blocks.filter(isGCBlock)[0];
            if(gcBlock) offers.push([ridersInBlock(gcBlock, 1)[0], i + 1]);
            const kept = settled(date);
            if(kept && date < todayISO){ fresh.push(kept); return; }
            if(!blocks.length) return;
            const notGC = blocks.filter(b=>!isGCBlock(b));
            // prefer the block actually titled as the stage result; a
            // neutralised stage carries a "time gaps" block instead
            const res = notGC.filter(b=>/result/i.test(b.slice(0,240)))[0] || notGC[0] || "";
            const top3 = ridersInBlock(res, 3);
            if(top3.length === 3) fresh.push({date, top3});
          });
          if(fresh.length) stages = fresh;
          /* The main article carries the standings too, and before any
             split article exists it is the only place they appear. It
             competes on the stage number in its caption rather than
             filling in only when nothing else was found: gated behind a
             leader that had been carried forward, it could never be
             reached, because a carried value is always truthy. */
          for(const t of texts){
            const at = gcStageFrom(t);
            if(at) offers.push([gcLeaderFrom(t), at]);
          }
          /* The value carried from the previous run competes rather than
             being replaced by whatever happened to parse. It is offered
             last, so a fresh reading of the same stage supersedes it
             while an older one cannot: stages 12 onwards live in a split
             article that does not exist until the race reaches them, and
             on a run that reaches only the stage 1-11 article, its "GC
             after stage 11" must not walk a stage-12 leader backwards. */
          offers.push([leader, leaderStage]);
          const pick = freshestLeader(offers);
          if(pick){ leader = pick.leader; leaderStage = pick.leaderStage; }
        }
      }
    }
    /* Start and expected-finish times from the official race site, for
       today's stage and tomorrow's. Fetched fresh each run because
       timetables shift; at most two small requests per race per run.
       Times are the site's local clock, made absolute via the race's
       fixed UTC offset. */
    /* A timetable is a fact about a day, and it does not stop being
       true once the day passes. The fetch window only covers today and
       the next two, and the stages array is rebuilt each run from
       settled podiums, so without this a past stage silently reverted
       to "All day". Carry any previously known times forward, filling
       only what is missing so a freshly fetched time still wins, and
       merging into the settled entry rather than displacing it. */
    const TIME_KEYS = ["start","startUtc","finish","finishUtc"];
    prevStages.forEach(p=>{
      if(!p || !p.date || !TIME_KEYS.some(k=>p[k] != null)) return;
      let entry = stages.find(x=>x && x.date === p.date);
      if(!entry){ entry = {date:p.date}; stages.push(entry); }
      TIME_KEYS.forEach(k=>{ if(entry[k] == null && p[k] != null) entry[k] = p[k]; });
    });
    stages.sort((a,b)=>a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    if(rc.official){
      let fetched = 0;
      for(let i = 0; i < rc.dates.length; i++){
        const date = rc.dates[i];
        const ahead = Date.parse(date) - Date.parse(todayISO);
        if(ahead > 2*86400000) break;              // not published this far out
        const known = stages.find(x=>x && x.date === date && x.startUtc != null);
        /* Today and the next two are refetched because timetables shift.
           An earlier day is fetched only to fill a gap — a stage whose
           times were lost before they were carried forward. */
        if(ahead < 0 && known) continue;
        if(fetched >= 4) break;                    // bound the work per run
        fetched++;
        try{
          const res = await fetch(rc.official.base + (i+1), {headers:{
            "user-agent":WIKI_UA, "accept":"text/html"}, signal:AbortSignal.timeout(15000)});
          if(!res.ok) continue;
          /* Scripts first: their contents are not page text and can
             carry digits that look like a clock. */
          const text = (await res.text())
            .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
            .replace(/<[^>]+>/g, " ");
          /* The label depends on the stage type, and the site puts a
             space before the colon: a mass-start stage is neutralised
             and has an expected arrival, while a time trial has a first
             start and a last arrival. */
          const st  = text.match(/(?:Neutrali[sz]ed|First)\s+start\s*:?\s*(\d{1,2})[:h.](\d{2})/i);
          const fin = text.match(/(?:Expected|Last)\s+arrival\s*:?\s*(\d{1,2})[:h.](\d{2})/i);
          if(!st) continue;
          const p2 = x => String(x).padStart(2, "0");
          const at = m => Date.parse(date + "T" + p2(m[1]) + ":" + m[2] + ":00" + rc.official.tz);
          let entry = stages.find(x=>x.date===date);
          if(!entry){ entry = {date}; stages.push(entry); }
          entry.start = p2(st[1]) + ":" + st[2];
          entry.startUtc = at(st);
          if(fin){ entry.finish = p2(fin[1]) + ":" + fin[2]; entry.finishUtc = at(fin); }
        }catch(e){ /* timetable is a nicety — never let it cost a run */ }
      }
    }
    stages.sort((a,b)=>a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    if(stages.length || leader) cyclingOut.push({race:rc.name, oneDay:!!rc.oneDay, leader, leaderStage, stages});
  }
  const podiums = cyclingOut.reduce((a,r)=>a+podiumCount(r), 0);
  console.log("Cycling (Wikipedia): " + podiums + " stage podium" + (podiums===1?"":"s")
    + " across " + cyclingOut.length + " race(s)");
}catch(e){
  console.warn("  ! cycling results skipped — " + (e && e.message || e));
  if(prevCycling.length && !cyclingOut.length) cyclingOut.push(...prevCycling);
}


/* ============================================================
   WORLD JUNIORS — one Wikipedia article, on every run, quick or full.

   Never fatal: a failed read keeps the rows from the previous file and
   says so in counts.worldJuniorsProblems. See lib/world-juniors.mjs.
   ============================================================ */
let worldJuniorsOut = [], worldJuniorsProblems = [];
const wjcYear = editionFor(now);
if(wjcYear){
  let parsed = null;
  try{
    let a = await wikiArticle(articleTitle(wjcYear));
    /* Asked last, after the cycling's run of articles, so a refusal here
       is worth waiting out once. */
    if(!a){
      console.warn("  ! World Juniors: " + wikiError + ", asking once more");
      await new Promise(res => setTimeout(res, 10000));
      a = await wikiArticle(articleTitle(wjcYear));
    }
    /* The exact article or nothing: a redirect to another year's would
       pass a looser check and publish the wrong tournament. */
    if(!a) worldJuniorsProblems.push("the article could not be read (" + wikiError + ")");
    else if(a.title !== articleTitle(wjcYear)) worldJuniorsProblems.push("the article answered as \"" + a.title + "\"");
    else { parsed = parseWorldJuniors(a.text, wjcYear, now); worldJuniorsProblems.push(...parsed.problems); }
  }catch(e){ worldJuniorsProblems.push(String(e && e.message || e)); }
  worldJuniorsOut = rowsToKeep(parsed, previous && previous.worldJuniors, wjcYear);
  if(!parsed || worldJuniorsOut !== parsed.games) worldJuniorsProblems.push("carrying the previous rows");
  console.log("World Juniors (Wikipedia): " + worldJuniorsOut.length + " game(s), "
    + worldJuniorsOut.filter(g => g.status === "final").length + " final");
  worldJuniorsProblems.forEach(p => console.warn("  ! World Juniors: " + p));
}

/* ============================================================
   MEN'S INTERNATIONAL RUGBY UNION

   Two independent sources, deliberately kept independent. ESPN carries
   the six numbered rugby leagues; World Rugby's own match feed carries
   the Pacific Nations Cup and the World Rugby Nations Cup, which ESPN
   has no league for at all, and the Nations Championship finals
   weekend, which ESPN's copy of that competition omits.

   Neither may suppress the other. A competition reachable through only
   one of them must still appear when the other is unreachable, so each
   adapter is wrapped on its own and a failure is recorded rather than
   thrown. What could not be reached is reported; nothing is filled in.
   ============================================================ */
const RUGBY_BACK_DAYS = 5;      // the browser applies the exact 3-local-day
                                // cutoff; the file keeps a superset, because
                                // "three local days" is 26 hours wider in
                                // Auckland than in Vancouver and the build
                                // does not know where the reader is
const rugbyFrom = now - RUGBY_BACK_DAYS*DAY, rugbyTo = now + RUGBY_FORWARD*DAY;
const rugbyReject = new Set();
const rugbySourceErrors = [];
const rugbyCompsSeen = {};

/* Years the window touches. A window that straddles New Year needs both,
   and ESPN answers a whole season to ?dates=YYYY — the same request that
   returns 15 Six Nations fixtures for 2026 and nothing for 2027. */
const rugbyYears = [...new Set([
  new Date(rugbyFrom).getUTCFullYear(), new Date(rugbyTo).getUTCFullYear()
])];

/* ---- ESPN, one league at a time ---- */
const espnRugby = [];
for(const [compId, cfg] of Object.entries(RUGBY_COMPS)){
  /* Not every competition has an ESPN league. The Pacific Nations Cup
     and the World Rugby Nations Cup have none, which is a fact about
     the source and not a failure to reach it — recorded as such so the
     log does not report a working source as broken. */
  if(!cfg.espn){ rugbyCompsSeen[compId] = {espn:"none"}; continue; }
  let reached = false, kept = 0;
  for(const year of rugbyYears){
    let r = null;
    try{
      r = await get(ESPN + "rugby/" + cfg.espn + "/scoreboard?dates=" + year);
    }catch(err){
      rugbySourceErrors.push("ESPN " + compId + " " + year + ": " + (err && err.message || err));
      continue;
    }
    /* Both mean nothing was added, and neither may mark the competition
       as reached: a 404 is a league with no fixtures published for that
       year, and FAILED is a request that never answered. Recorded apart
       further down, where "asked and got nothing" and "never got an
       answer" are reported as the different claims they are. */
    if(r === null || r === FAILED) continue;
    reached = true;
    for(const ev of r.events || []){
      const f = fromEspnEvent(ev, compId, rugbyReject);
      if(f){ espnRugby.push(f); kept++; }
    }
  }
  /* An empty competition is normal — The Rugby Championship publishes
     nothing until it is scheduled — but "we asked and got nothing" and
     "we never got an answer" are different claims and are recorded as
     different things. */
  rugbyCompsSeen[compId] = {espn: reached ? kept : null};
}

/* ---- World Rugby's own feed ---- */
const WR_API = "https://api.wr-rims-prod.pulselive.com/rugby/v3/match";
const WR_PAGE = 100;
const wrRugby = [];
let wrReached = false;
try{
  const iso = ms => new Date(ms).toISOString().slice(0,10);
  const qs = p => WR_API + "?startDate=" + iso(rugbyFrom) + "&endDate=" + iso(rugbyTo)
    + "&sort=asc&pageSize=" + WR_PAGE + "&page=" + p;
  /* This host answers 429 to a burst, so the pages are walked in order
     with a pause, and a rate-limited page is retried once rather than
     silently leaving a hole in the middle of the window. */
  let page = 0, pages = 1;
  while(page < pages && page < 40){
    let body = null;
    for(let attempt = 0; attempt < 3 && !body; attempt++){
      if(attempt) await new Promise(r=>setTimeout(r, 1500*attempt));
      try{
        const res = await fetch(qs(page), {headers:{"user-agent":WIKI_UA, "accept":"application/json"},
          signal:AbortSignal.timeout(20000)});
        if(res.status === 429) continue;        // backs off on the next pass
        if(!res.ok) break;
        body = await res.json();
      }catch(e){ /* retried, then given up on below */ }
    }
    if(!body){ rugbySourceErrors.push("World Rugby: page " + page + " unavailable"); break; }
    wrReached = true;
    pages = (body.pageInfo && body.pageInfo.numPages) || 1;
    for(const m of body.content || []){
      const f = fromWrMatch(m, rugbyReject);
      if(f) wrRugby.push(f);
    }
    page++;
    await new Promise(r=>setTimeout(r, 350));
  }
}catch(err){
  rugbySourceErrors.push("World Rugby: " + (err && err.message || err));
}
for(const compId of Object.keys(RUGBY_COMPS)){
  const seen = rugbyCompsSeen[compId] || (rugbyCompsSeen[compId] = {espn:null});
  if(seen.espn === undefined) seen.espn = null;
  seen.wr = wrReached ? wrRugby.filter(f=>f.comp === compId).length : null;
}

/* One list, ids first and nations-plus-kickoff only where the id
   namespaces do not overlap.

   ESPN is concatenated first on purpose rather than by accident: where
   both sources carry a fixture the base copy's kickoff is the one kept,
   and ESPN agreed with World Rugby on every fixture already played
   while disagreeing with it on several still to come. Where they do
   disagree the other reading is recorded on the fixture as altStart. */
const rugbyAll = dedupe(espnRugby.concat(wrRugby));
/* Old results are dropped here rather than in the browser so the file
   does not carry a season of finished matches to every visitor. The
   browser applies the exact local-calendar rule on top of this. */
const rugbyOut = rugbyAll.filter(f =>
  f.start <= rugbyTo && (!isTerminal(f.status) || f.start >= rugbyFrom))
  /* __src is a merge hint about which feed a venue came from; it has
     done its job by now and does not belong in the shipped file. */
  .map(f => f.venue ? Object.assign({}, f, {venue:(({__src, ...v}) => v)(f.venue)}) : f);

if(rugbyReject.size){
  console.warn("\n  !! " + rugbyReject.size + " rugby side(s) matched no nation and are not a known "
    + "non-test side — check the name against the feed:");
  [...rugbyReject].sort().forEach(n=>console.warn("     " + n));
  console.warn("");
}
/* A competition neither source answered for. Distinct from one that
   answered with nothing: The Rugby Championship legitimately publishes
   no 2026 fixtures yet, and that is not the same as not being asked. */
const rugbyUnavailable = Object.entries(rugbyCompsSeen)
  .filter(([,v]) => (v.espn === null || v.espn === "none") && v.wr === null)
  .map(([k]) => RUGBY_COMPS[k].label);
console.log("Rugby: " + rugbyOut.length + " fixture(s) in window from "
  + (espnRugby.length ? "ESPN" : "") + (espnRugby.length && wrRugby.length ? " + " : "")
  + (wrRugby.length ? "World Rugby" : "") + (!espnRugby.length && !wrRugby.length ? "no source" : "")
  + " (" + espnRugby.length + " + " + wrRugby.length + " before dedup)");
Object.entries(rugbyCompsSeen).forEach(([k,v])=>{
  const label = RUGBY_COMPS[k].label;
  const say = x => x === null ? "unreachable" : x === "none" ? "no league" : x;
  const bits = ["espn=" + say(v.espn), "wr=" + say(v.wr)];
  console.log("    " + label.padEnd(26) + " " + bits.join("  "));
});
const rugbyDisputed = rugbyOut.filter(f => f.altStart != null);
if(rugbyDisputed.length){
  console.warn("  ! " + rugbyDisputed.length + " kickoff(s) reported differently by the two sources; "
    + "the ESPN reading is shown and the other is kept as altStart:");
  rugbyDisputed.forEach(f => console.warn("     " + f.home.name + " v " + f.away.name
    + "  " + new Date(f.start).toISOString() + " vs " + new Date(f.altStart).toISOString()
    + " (" + f.altSource + ")"));
}
if(rugbyUnavailable.length){
  console.warn("  ! no source answered for: " + rugbyUnavailable.join(", ")
    + " — reported as unavailable rather than shown as empty");
}
if(rugbySourceErrors.length){
  console.warn("  ! rugby source problems: " + rugbySourceErrors.length);
  rugbySourceErrors.forEach(e=>console.warn("     " + e));
}


/* ============================================================
   RACE — normalised standings, so the page can say why a game matters.

   Kept structurally apart from the fixtures above and sharing nothing
   with them but the team matcher: a standings row is not a fixture, and
   no code path here reads or writes one.

   One request per source, each against a named ESPN standings view.
   Which view matters more than it looks: the same field means different
   things in different ones, so scripts/lib/race.mjs records the view
   each source reads and the field meanings that belong to it.

   Three of those URLs are also full-table sources for the records under
   the team names, so the fetch below is cached by URL and asks for each
   one once.

   The volatile figures ESPN publishes beside these — playoff and
   wild-card percentages, magic numbers — are deliberately not read. They
   move on every run whether or not a game has been played, and carrying
   them would put a commit and a site rebuild on the schedule rather than
   on the results.

   Cutoffs are not here. Where the source publishes its own qualification
   zones they are read from the payload, because how many places qualify
   is a competition rule that changes: the Premier League sent five clubs
   to the Champions League in 2025-26 and sends four this season. Where
   the source publishes none, the cutoff lives in the page's dated RACES
   table beside a note and a link, the way a rights row does.
   ============================================================ */
/* Race and the full tables overlap on three URLs — the NFL divisions and
   the Premier League and Champions League tables are the same view read
   for two purposes. Asking twice would spend a request to receive a
   second copy of an answer already in hand. */
const standingsPayloads = new Map();
async function standingsPayload(url){
  if(!standingsPayloads.has(url)){
    let p = null;
    try{ p = await get(url); }catch(err){ p = null; }
    standingsPayloads.set(url, p === FAILED ? null : p);
  }
  return standingsPayloads.get(url);
}

const prevStandings = (previous && Array.isArray(previous.standings)) ? previous.standings : [];
const prevGenerated = (previous && previous.generated) || new Date(now).toISOString();
const standings = [];
const standingsUnavailable = [];
for(const src of RACE_SOURCES){
  /* Standings are not fatal: a source that cannot be reached falls
     through to the group held from a previous run, and the page draws
     nothing rather than a card if there is none. */
  const payload = await standingsPayload(src.url);
  const fresh = payload ? groupsFrom(payload, {comp:src.comp, kind:src.kind, idFor,
    groupFor: node => groupIdFor(src, node)}) : [];
  if(fresh.length){
    fresh.forEach(g=>{ g.view = src.view; });
    standings.push(...fresh);
    continue;
  }
  /* Nothing usable. Either the source could not be reached, or it
     answered with a table nothing has been played in yet — week one of
     the NFL seeds every team zero, which is not an order. The page
     treats both the same way and shows no card at all.

     A previous answer is carried forward so a brief outage does not
     empty the board, but only for a few days, and never across a season
     boundary: last season's final table standing in for this season's
     empty one would be the most confident wrong answer this file could
     give. */
  const held = heldGroups(prevStandings, src, {
    now, since: prevGenerated, answeredSeason: payload ? seasonOf(payload) : null });
  if(held.length) standings.push(...held);
  standingsUnavailable.push(src.comp + " " + src.view
    + (payload ? " — answered, nothing orderable yet" : " — unreachable")
    + (held.length ? "; holding " + held.length + " group(s) read earlier"
        : "; nothing held (never answered, or last answer older than "
          + Math.round(STANDINGS_HOLD/3600000) + "h)"));
}
console.log("Race standings: " + standings.length + " group(s) across "
  + new Set(standings.map(g=>g.comp)).size + " competition(s)");
standings.forEach(g=>console.log("    " + (g.comp + "/" + g.group).padEnd(18)
  + String(g.rows.length).padStart(2) + " rows"
  + (g.played ? "  played " + g.played.min + "-" + g.played.max : "")
  + (g.zones ? "  zones " + g.zones.map(z=>z.from + "-" + z.to).join(",") : "")
  + (g.heldFrom ? "  HELD from " + g.heldFrom : "")));
if(standingsUnavailable.length){
  console.warn("  ! no usable standings for " + standingsUnavailable.length + " source(s):");
  standingsUnavailable.forEach(x=>console.warn("     " + x));
}

/* ============================================================
   RECORDS — the full table for every competition that has one.

   Separate from Race on purpose, and scripts/lib/records.mjs carries the
   argument for that. The short version: Race publishes the slice around
   a cutoff and this publishes every club, because the question "what is
   this team's record" is asked about whoever is on the board, not about
   whoever is in contention.

   Nothing is held forward here. A record is a convenience under a team
   name, not a card the page is built around, so a source that cannot be
   reached simply renders nothing this run rather than showing a figure
   that is now some hours old with no way to say so.
   ============================================================ */
const tables = [];
const tablesSkipped = [];
for(const src of TABLE_SOURCES){
  const payload = await standingsPayload(src.url);
  if(!payload){ tablesSkipped.push(src.comp + " " + src.view + " — unreachable"); continue; }
  const groups = groupsFrom(payload, {comp:src.comp, kind:src.kind, idFor,
    groupFor: node => groupIdFor(src, node)});
  if(!groups.length){ tablesSkipped.push(src.comp + " " + src.view + " — nothing orderable"); continue; }
  /* Judged per competition rather than per group: whether a season has
     begun is a fact about the league, and one division happening to have
     played a game first must not publish that division alone. */
  const years = seasonYears.get(src.comp) || new Set();
  const problem = groups.map(g => tableProblem(g, years)).find(Boolean);
  if(problem){ tablesSkipped.push(src.comp + " " + src.view + " — " + problem); continue; }
  groups.forEach(g => { g.view = src.view; });
  tables.push(...groups);
}
const tableRows = tables.reduce((a,g)=>a+g.rows.length, 0);
const tableNamed = tables.reduce((a,g)=>a+g.rows.filter(r=>r.id).length, 0);
console.log("Records: " + tables.length + " table group(s) across "
  + new Set(tables.map(g=>g.comp)).size + " competition(s), "
  + tableRows + " rows, " + tableNamed + " matched to a club in the manifest");
if(tablesSkipped.length){
  console.warn("  ! no table for " + tablesSkipped.length + " competition(s):");
  tablesSkipped.forEach(x=>console.warn("     " + x));
}

/* ============================================================
   TENNIS — ATP and WTA singles.

   The two scoreboards come to about 3.6 MB together and carry every
   doubles draw nobody asked for, with a Grand Slam published in full
   under both tours. That is why this happens here and not in a browser:
   one machine reads it, keeps the singles, deduplicates the Slam by
   ESPN's own competition id, and writes a few tens of kilobytes.

   This replaces a serverless endpoint the paused branch used. The
   endpoint existed because the reduction had to happen somewhere other
   than the browser; the scheduled build is somewhere other than the
   browser, and it is already here.

   Tennis keeps its own retention window rather than the fixture one.
   The reasoning is with the constants in scripts/lib/tennis.mjs.
   ============================================================ */
const TENNIS_FEEDS = { ATP: "atp", WTA: "wta" };
/* The rankings live under the site API rather than the scoreboard host.
   Both tours answer the same shape. */
const SITE_RANKINGS = "https://site.api.espn.com/apis/site/v2/sports/tennis/";
/* The tours publish a new list every Monday, so a held one is stale
   rather than wrong for a few days and worth complaining about after
   more than a week. */
const RANK_STALE_DAYS = 8;
let tennisOut = { matches: [], tournaments: [] };
try{
  const payloads = [];
  for(const [tour, slug] of Object.entries(TENNIS_FEEDS)){
    const r = await get(ESPN + "tennis/" + slug + "/scoreboard");
    /* Unreachable is not fatal here the way a fixture league is: tennis
       ships dark, and a tour that could not be read is a tour with no
       matches rather than a competition silently missing from a board
       somebody is looking at. */
    if(r && r !== FAILED) payloads.push(r);
    else console.warn("  ! tennis " + tour + " could not be read");
  }
  tennisOut = normalizeTennis(payloads, { now });
  console.log("Tennis: " + tennisOut.matches.length + " singles match(es) across "
    + tennisOut.tournaments.length + " tournament(s), keeping "
    + TENNIS_BACK_DAYS + "d back and " + TENNIS_FORWARD_DAYS + "d forward");

  /* World rankings, so the page can show the top of the draw rather than
     all of it. Two more requests, about two kilobytes, and keyed on the
     same athlete id the scoreboard uses.

     A tour that cannot be read keeps the list from the previous file,
     dated as it was: a ranking list is a week old the moment it is
     published and being a few days stale changes almost nothing, while
     replacing it with nothing would widen the draw back out under
     somebody with no idea why. The page treats an absent list as "do not
     narrow", so the worst case is more tennis rather than none. */
  const prevRanks = ((previous && previous.tennis) || {}).rankings || {};
  const prevRankedAt = ((previous && previous.tennis) || {}).rankedAt || {};
  const rankings = {}, rankedAt = {};
  for(const [tour, slug] of Object.entries(TENNIS_FEEDS)){
    let fresh = null;
    const r = await get(SITE_RANKINGS + slug + "/rankings");
    if(r && r !== FAILED) fresh = normalizeRankings(r);
    if(fresh){
      rankings[tour] = fresh;
      rankedAt[tour] = new Date(now).toISOString();
      continue;
    }
    if(prevRanks[tour]){
      rankings[tour] = prevRanks[tour];
      rankedAt[tour] = prevRankedAt[tour] || prevGenerated;
      const age = Math.round((now - Date.parse(rankedAt[tour])) / DAY);
      console.warn("  ! " + tour + " rankings could not be read — holding the list from "
        + rankedAt[tour] + " (" + age + "d old)");
    } else {
      console.warn("  ! " + tour + " rankings could not be read and none were held — "
        + "the page will show the whole draw rather than the top of it");
    }
  }
  /* A list nobody has been able to refresh for over a week is no longer
     "current rankings", and the tours publish weekly. Said out loud
     rather than left to be noticed. */
  for(const [tour, at] of Object.entries(rankedAt)){
    const age = (now - Date.parse(at)) / DAY;
    if(age > RANK_STALE_DAYS)
      console.warn("  ! " + tour + " rankings are " + Math.round(age) + " days old — "
        + "the tours publish weekly, so this list has stopped being current");
  }
  if(Object.keys(rankings).length){
    tennisOut.rankings = rankings;
    tennisOut.rankedAt = rankedAt;
    console.log("  rankings: " + Object.entries(rankings)
      .map(([t, r]) => t + " " + Object.keys(r).length + (rankedAt[t] === new Date(now).toISOString() ? "" : " (held)"))
      .join(", "));
  }
}catch(err){
  console.warn("  ! tennis skipped — " + (err && err.message || err));
}

/* A roster entry that matched no fixture at all is almost always a name
   that drifted, not a team with an empty schedule. Say so loudly: this
   failure is invisible in the app, where it just looks like a team that
   never plays. */
const matched = new Set();
fixtures.forEach(f=>{ if(f.home.id) matched.add(f.home.id); if(f.away.id) matched.add(f.away.id); });
const unmatched = TEAMS.teams.filter(t=>!matched.has(t.id)).map(t=>t.id+" ("+t.feedName+", "+t.comp+")");
if(unmatched.length){
  console.warn("\n  !! " + unmatched.length + " roster team(s) matched no fixture — check the name against the feed:");
  unmatched.forEach(u=>console.warn("     " + u));
  console.warn("");
}
const withScore = fixtures.filter(f=>f.score).length;
const byComp = {};
fixtures.forEach(f=>{ byComp[f.comp] = (byComp[f.comp]||0)+1; });

if(!fixtures.length){
  console.error("No fixtures built — refusing to overwrite data.json with an empty file.");
  process.exit(1);
}
// Never replace a healthy file with a much thinner one: a partial outage
// upstream should leave yesterday's good data in place.
if(previous && previous.fixtures && previous.fixtures.length > 20 &&
   fixtures.length < previous.fixtures.length * 0.5){
  console.error("Built " + fixtures.length + " fixtures against " + previous.fixtures.length +
    " previously — looks like an upstream outage. Keeping the existing file.");
  process.exit(1);
}

/* ...and never replace it with one that has quietly lost a whole
   competition.

   The guard above counts the file as a whole, which was adequate while a
   request covered one day of one league. It is not adequate now that one
   request covers one league's entire window: hockey alone is 35% of this
   file, so losing all of it leaves 65% behind and sails straight through
   a 50% floor. A request that fails outright is fatal in scoreboardRange;
   this is for the answer that arrives and says "nothing".

   `counts.byComp` is already written every run, which makes the previous
   file the reference — the previous file alone. A high-water mark was
   consulted as well from September to November 2026, and the one thing
   it ever did was refuse this write for ten days after the World Series
   because baseball had, correctly, run out (issue #60). The reasoning
   is with compFloorProblems in scripts/lib/fetch-plan.mjs. */
const prevCounts = (previous && previous.counts) || {};
const floorProblems = compFloorProblems(prevCounts.byComp || null, byComp);
if(floorProblems.length){
  console.error("A competition collapsed between runs — keeping the existing file:");
  console.error(describeFloor(floorProblems));
  console.error("If this is real and not an outage, the previous file has to be updated "
    + "deliberately rather than by a build that cannot tell the two apart.");
  process.exit(1);
}

/* The Canadian rights table travels in this file so a fix reaches
   installed apps without a new build (see scripts/lib/rights.cjs). It is
   never fatal: a scoreboard refresh must not stop because a rights edit
   has a typo. A document that fails the check is not published; the last
   good copy from the previous file is carried instead, and the problems
   are named in the log and counted in the file. */
let rightsOut = null;
let rightsIssues = [];
try{
  const doc = readRights();
  rightsIssues = rightsProblems(doc);
  if(!rightsIssues.length) rightsOut = doc;
}catch(e){
  rightsIssues = ["data/rights.json could not be read: " + (e && e.message || e)];
}
if(rightsIssues.length){
  console.error("data/rights.json was not published; carrying the previous copy. Problems:\n  "
    + rightsIssues.join("\n  "));
  rightsOut = (previous && previous.rights) || null;
}

/* Which rule carries each game, worked out here once with the page's own
   engine (lib/channels.mjs), so a reader of this file (the native iPhone
   app first) needs no rules engine of its own. Each fixture, rugby match
   and tennis match gets `rightsRule`, an index into `rights.rules` below,
   or -1 when no rule covers it. Never fatal, like the rights themselves:
   if the lookup fails, no game carries the field and the page carries on
   working it out for itself. */
let rightsUncovered = null, rightsLookupError = "";
if(rightsOut){
  try{
    rightsUncovered = stampChannels(rightsOut, {fixtures, rugby: rugbyOut, tennis: tennisOut, worldJuniors: worldJuniorsOut});
  }catch(e){
    rightsLookupError = String(e && e.message || e);
    console.error("Channel lookup failed; publishing without rightsRule: " + rightsLookupError);
    for(const row of [...fixtures, ...rugbyOut, ...worldJuniorsOut, ...((tennisOut && tennisOut.matches) || [])])
      if(row) delete row.rightsRule;
  }
}

/* Don't rewrite the file just to move a timestamp. The build stamps
   `generated`, which differs on every run, so writing unconditionally
   meant a commit and a site rebuild every time — including all through
   the off-season when nothing had moved. Write when the fixtures
   actually changed, or when the stamp is old enough that the page would
   otherwise start treating the file as stale. */
const MAX_AGE = 6*3600000;
const cyclingSame = previous && JSON.stringify(previous.cycling || []) === JSON.stringify(cyclingOut);
const rugbySame = previous && JSON.stringify(previous.rugby || []) === JSON.stringify(rugbyOut);
const worldJuniorsSame = previous && JSON.stringify(previous.worldJuniors || []) === JSON.stringify(worldJuniorsOut);
const standingsSame = previous && JSON.stringify(previous.standings || []) === JSON.stringify(standings);
const tablesSame = previous && JSON.stringify(previous.tables || []) === JSON.stringify(tables);
const tennisSame = previous && JSON.stringify(previous.tennis || {matches:[],tournaments:[]}) === JSON.stringify(tennisOut);
const calendarSame = previous && JSON.stringify(previous.cyclingCalendar || []) === JSON.stringify(cyclingCalendar);
/* A rights-only edit must still be written, or it would wait for the
   next scoreboard change to reach anyone. */
const rightsSame = previous && JSON.stringify(previous.rights || null) === JSON.stringify(rightsOut);
if(previous && calendarSame && cyclingSame && rugbySame && worldJuniorsSame && standingsSame && tablesSame && tennisSame && rightsSame &&
   JSON.stringify(previous.fixtures) === JSON.stringify(fixtures)){
  const age = now - (Date.parse(previous.generated) || 0);
  if(age < MAX_AGE){
    console.log("No fixture changed and the file is " + Math.round(age/60000) +
      " min old — leaving it alone.");
    process.exit(0);
  }
  console.log("No fixture changed, but the file is " + Math.round(age/3600000) +
    "h old — refreshing the stamp.");
}

const out = {
  generated: new Date(now).toISOString(),
  window: { from: new Date(now - BACK*DAY).toISOString(), to: new Date(now + FORWARD*DAY).toISOString() },
  source: "ESPN public scoreboard API",
  /* Present only when team logos are switched off (lib/logos.mjs): the
     page then stops showing the ones it reads from ESPN directly too. */
  ...(TEAM_LOGOS ? {} : {logos:false}),
  counts: { fixtures: fixtures.length, withScore, byComp, requests: calls, failed: failures,
            /* "full" asks for the whole window; "today" asked for three
               Eastern days and carried the rest from the previous file. */
            mode: QUICK ? "today" : "full",
            /* The seasons each competition's fixtures stated, kept so a
               quick refresh can judge a table against them too. */
            seasonYears: Object.fromEntries([...seasonYears].map(([c, ys]) => [c, [...ys].sort()])),
            /* Which form each competition's window was fetched by. "ranged"
               is one request; "per-day" is one per day, the fallback the
               build takes when ESPN refuses the range. Written so the file
               says which, rather than a log nobody reads. */
            planByComp, rangedRefused: rejected,
            /* Fixtures the summary top-up could not reach because the cap
               bit. Any number here means some older games are showing a
               score the scoreboard happened to have rather than the one
               that settled them. */
            summaryCapped,
            unmatchedTeams: unmatched,
            /* The other side of that question, for the competitions whose
               whole entry list the manifest holds: names the feed used
               that matched no nation. */
            unknownNations: unknownNationNames,
            /* Kickoffs where ESPN and a published listing disagree. The
               fixture itself carries the other reading as altStart. */
            disputedKickoffs: disputedKickoffs.length,
            cyclingPodiums: cyclingOut.reduce((a,r)=>a+podiumCount(r),0),
            rugby: rugbyOut.length, rugbyByComp: rugbyOut.reduce((a,f)=>{a[f.comp]=(a[f.comp]||0)+1;return a;},{}),
            /* Named in the file so the page can say a competition is
               unavailable instead of implying the feed is complete. */
            rugbyUnavailable, rugbyUnknownSides: [...rugbyReject].sort(),
            rugbyDisputedKickoffs: rugbyDisputed.length,
            worldJuniors: worldJuniorsOut.length, worldJuniorsProblems,
            standings: standings.length,
            /* Named so the page never has to infer why a race is absent,
               and so a source that quietly stopped answering is visible
               in the file rather than only in a log nobody reads. */
            standingsUnavailable,
            /* The full tables behind the record under each team name,
               and every competition that has none this run with the
               reason. A record that is simply absent should be
               answerable from the file, not from a log. */
            tables: tables.length, tableRows, tablesSkipped,
            tennis: tennisOut.matches.length,
            /* Races of the season that the hand-typed list in the page
               does not hold, still to come or finished inside the last
               eight days. `shown` says whether the page draws the race
               anyway from cyclingCalendar. null means the season could
               not be read and nothing was checked, which is not the
               same as nothing being missing. */
            missingRaces: missingRacesOut, missingRacesEarlier,
            /* Stage races the calendar holds without a stage list, and
               sources the season check could not read. */
            missingStages, cyclingCalendar: cyclingCalendar.length, calendarProblems,
            wikiRequests: wikiCalls,
            /* Problems that kept this run's data/rights.json out of the
               file. Zero means `rights` below is the committed table. */
            rightsProblems: rightsIssues.length,
            /* Games no rights rule covers, by competition, and why the
               lookup did not run if it did not. null = not attempted. */
            rightsUncovered, rightsLookupError },
  fixtures,
  cycling: cyclingOut,
  /* The season's races, read from Wikipedia. The page prefers these to
     its own hand-typed list, race by race. */
  cyclingCalendar,
  rugby: rugbyOut,
  /* Apart from `fixtures` because an installed app from before this
     existed reads every fixture there as a club's. */
  worldJuniors: worldJuniorsOut,
  /* Standings live beside the fixtures, not inside them. Nothing in the
     Race model is keyed on a fixture and nothing in a fixture is keyed
     on a standing; the only thing they share is the team id. */
  standings,
  /* Full tables, kept apart from `standings` for the same reason
     standings are kept apart from fixtures: they answer a different
     question and are read by different code. A Race card reads
     `standings`; the record under a team name reads this. */
  tables,
  tennis: tennisOut,
  /* Which Canadian service carries each game: data/rights.json, comments
     stripped. The page prefers this copy to the one built into it unless
     its own is newer, so a rights fix reaches the iOS app without a
     review. */
  rights: rightsOut
};
writeFileSync(new URL("../data.json", import.meta.url), JSON.stringify(out) + "\n");
console.log("Wrote data.json — " + fixtures.length + " fixtures, " + withScore + " with scores, " +
  rugbyOut.length + " rugby, " + standings.length + " standings groups, " +
  tableRows + " table rows, " +
  calls + " requests, " + failures + " failed, " + rejected + " refused");
console.log("  " + Object.entries(byComp).map(([k,v])=>k+":"+v).join("  "));
