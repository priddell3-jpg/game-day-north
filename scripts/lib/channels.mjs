/* Which Canadian service carries each game, worked out once, when
   data.json is built.

   Until now only the page answered this, by running data/rights.json
   against each game as it drew it. A native iPhone app would have had
   to copy that rules engine into Swift and keep the copy in step. So
   the build now runs the page's own engine (compileRights,
   resolveRights and the Eastern clock they read, pulled out of
   src/page.html by page-code.mjs) and writes the answer onto every
   game as `rightsRule`: the position of the matching rule in the
   `rights.rules` list of the same data.json, or -1 when no rule
   matches. A reader looks the rule up there for its carriers,
   confidence, note and source.

   An index rather than a copy of the carriers keeps the file small
   (about 1,800 games each refresh) and means the rule and the game can
   never disagree: they are published together, in one file.

   The page keeps working the answer out for itself, with the same code,
   for games it fetches without data.json (the direct ESPN fallback) and
   for listings it learns of later. A test checks that the page and the
   build agree on every game in the committed file. */
import { declarationOf } from "./page-code.mjs";

/* The page declarations the lookup needs, in the order the page
   declares them. */
const NEEDED = ["ZONE_IANA", "_zoneFmt", "zoneParts", "listingDay", "rightsClock", "compileRights", "resolveRights"];

/** A function (game) => rule index, for one rights document.
    `tournaments` are tennis tournaments as data.json carries them, so a
    match's rule can key on its tournament the way the page does. */
export function channelLookup(rightsDoc, tournaments = []){
  const body = NEEDED.map(n => declarationOf(n)).join("\n\n");
  const make = new Function("doc", "tournamentList", body + `
    const state = compileRights(doc);
    if(!state) throw new Error("the rights document cannot be compiled by the page's own check");
    const RIGHTS = state.rules, SRC = state.sources, CHECKED = state.checked;
    const TOURNEYS = new Map((tournamentList || []).map(t => [t.id, t]));
    const tourneyOf = g => (g.match && TOURNEYS.get(g.match.tid)) || null;
    return {rules: RIGHTS, resolve: resolveRights};`);
  const {rules, resolve} = make(rightsDoc, tournaments);
  /* The index is only meaningful if the page's compiled list lines up
     with the document's own list, row for row. compileRights drops a
     comment-only row; the published document has none, because
     comments are stripped before it ships. Checked rather than assumed. */
  if(rules.length !== rightsDoc.rules.length)
    throw new Error("rights rules do not line up with the document (" + rules.length + " compiled, "
      + rightsDoc.rules.length + " in the file)");
  const index = new Map(rules.map((r, i) => [r, i]));
  return g => {
    const r = resolve(g);
    return index.has(r) ? index.get(r) : -1;
  };
}

/* The game each kind of data.json row becomes in the page, reduced to
   the fields resolveRights reads. Mirrors loadStatic, attachRugby and
   tennisGame in src/page.html. */
const clockFields = start => ({localDow:new Date(start).getUTCDay(), slotHour:new Date(start).getUTCHours()});

export const asFixtureGame = f => ({comp:f.comp, start:f.start, stage:"",
  home:{id:f.home && f.home.id}, away:{id:f.away && f.away.id}, ...clockFields(f.start)});

export const asRugbyGame = f => ({comp:f.comp, start:f.start, stage:f.round || "",
  home:{id:f.home && f.home.slug ? "ru:" + f.home.slug : null},
  away:{id:f.away && f.away.slug ? "ru:" + f.away.slug : null}, ...clockFields(f.start)});

export const asTennisGame = m => ({comp:m.tour, start:m.start, stage:"", home:null, away:null,
  match:{tid:m.tid}, ...clockFields(m.start)});

export const asWorldJuniorsGame = f => ({comp:f.comp, start:f.start, stage:f.stage || "",
  home:{id:f.home && f.home.code ? "wjc:" + f.home.code : null},
  away:{id:f.away && f.away.code ? "wjc:" + f.away.code : null}, ...clockFields(f.start)});

/** Stamp `rightsRule` on every fixture, rugby, World Juniors and tennis match.
    Returns how many games no rule covers, per competition. */
export function stampChannels(rightsDoc, {fixtures = [], rugby = [], tennis = null, worldJuniors = []} = {}){
  const lookup = channelLookup(rightsDoc, (tennis && tennis.tournaments) || []);
  const uncovered = {};
  const stamp = (row, game) => {
    row.rightsRule = lookup(game);
    if(row.rightsRule < 0) uncovered[game.comp] = (uncovered[game.comp] || 0) + 1;
  };
  for(const f of fixtures) if(f && Number.isFinite(f.start)) stamp(f, asFixtureGame(f));
  for(const f of rugby) if(f && Number.isFinite(f.start)) stamp(f, asRugbyGame(f));
  for(const f of worldJuniors) if(f && Number.isFinite(f.start)) stamp(f, asWorldJuniorsGame(f));
  for(const m of (tennis && tennis.matches) || []) if(m && Number.isFinite(m.start)) stamp(m, asTennisGame(m));
  return uncovered;
}
