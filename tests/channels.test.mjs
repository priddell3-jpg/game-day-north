import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { channelLookup, stampChannels, asFixtureGame, asRugbyGame, asTennisGame } from "../scripts/lib/channels.mjs";
import { loadFromPage } from "./helpers/page.mjs";

/* The data build now works out each game's channel with the page's own
   rules engine and writes the matching rule's index onto the game
   (scripts/lib/channels.mjs). These tests pin known answers taken from
   the rights table as committed, and check that the build and the page
   agree on every game in the committed data.json. */
const require_ = createRequire(import.meta.url);
const { readRights } = require_("../scripts/lib/rights.cjs");
const RIGHTS = readRights();
const DATA = JSON.parse(readFileSync(new URL("../data.json", import.meta.url), "utf8"));

const rule = (doc, i) => i < 0 ? null : doc.rules[i];
const names = r => r ? r.carriers.map(c => c.name) : [];
const game = (comp, start, home, away) => ({comp, start, home:{id:home}, away:{id:away}});

/* Known answers. Kickoffs are the real ones from the 17 Dec 2026
   refresh, written as UTC instants so the test does not depend on the
   machine's clock or zone. */
const KNOWN = [
  {what:"Flames at Lightning, Thu 17 Dec 7:00 PM ET: Flames regional on Sportsnet, inferred",
   g:game("NHL", Date.UTC(2026,11,18,0,0), "tb-nhl", "cgy"), carriers:["Sportsnet West","Sportsnet+"], confidence:"expected"},
  {what:"Maple Leafs at Devils, Thu 17 Dec 7:30 PM ET: Leafs regional on Sportsnet Ontario, inferred",
   g:game("NHL", Date.UTC(2026,11,18,0,30), "nj", "tor-nhl"), carriers:["Sportsnet Ontario","Sportsnet+"], confidence:"expected"},
  {what:"Canucks at Ducks, Wed 16 Dec 9:00 PM ET: Prime Video's Wednesday exclusive",
   g:game("NHL", Date.UTC(2026,11,17,2,0), "ana", "van-nhl"), carriers:["Prime Video"], confidence:"confirmed"},
  {what:"Lightning at Maple Leafs, Sat 19 Dec 7:00 PM ET: NHL's published list puts it on Sportsnet Ontario and Pacific, not national Sportsnet",
   g:game("NHL", Date.UTC(2026,11,20,0,0), "tor-nhl", "tb-nhl"), carriers:["Sportsnet Ontario","Sportsnet Pacific","Sportsnet+"], confidence:"confirmed"},
  {what:"Warriors at Raptors, Fri 18 Dec: not on TSN's published Raptors list, so Sportsnet's half, inferred",
   g:game("NBA", Date.UTC(2026,11,19,0,0), "tor-nba", "gsw"), carriers:["Sportsnet","Sportsnet+"], confidence:"expected"},
  {what:"Spurs at Liverpool, Sat 19 Dec: Premier League on Fubo",
   g:game("EPL", Date.UTC(2026,11,19,17,30), "liv", "tot"), carriers:["Fubo Canada"], confidence:"confirmed"}
];

test("the build's lookup gives the known channel for real December games", () => {
  const lookup = channelLookup(RIGHTS);
  for(const k of KNOWN){
    const r = rule(RIGHTS, lookup(k.g));
    assert.ok(r, k.what + ": no rule matched");
    assert.deepEqual(names(r), k.carriers, k.what);
    assert.equal(r.confidence, k.confidence, k.what);
  }
});

test("a competition no rule names gets -1 and is counted, never a guess", () => {
  const rows = [{comp:"ZZZ", start:Date.UTC(2026,11,18), home:{id:"a"}, away:{id:"b"}}];
  const uncovered = stampChannels(RIGHTS, {fixtures: rows});
  assert.equal(rows[0].rightsRule, -1);
  assert.deepEqual(uncovered, {ZZZ: 1});
});

test("a rights document whose rules do not line up with what the page compiles is refused", () => {
  /* A comment-only row is dropped by the page's compiler, so an index
     into the file would point one row off. The published file never
     has one; this proves the lookup notices if it ever does. */
  const doc = JSON.parse(JSON.stringify(RIGHTS));
  doc.rules.splice(3, 0, {"//": "a comment row"});
  assert.throws(() => channelLookup(doc), /do not line up/);
});

test("the build and the page agree on every game in the committed data.json", () => {
  const page = loadFromPage(["RIGHTS", "resolveRights"],
    "const TOURNEYS = new Map(((" + JSON.stringify(DATA.tennis || {}) + ").tournaments || []).map(t => [t.id, t]));"
    + "const tourneyOf = g => (g.match && TOURNEYS.get(g.match.tid)) || null;");
  const lookup = channelLookup(RIGHTS, (DATA.tennis && DATA.tennis.tournaments) || []);
  const rows = [
    ...DATA.fixtures.map(f => asFixtureGame(f)),
    ...(DATA.rugby || []).map(f => asRugbyGame(f)),
    ...((DATA.tennis && DATA.tennis.matches) || []).map(m => asTennisGame(m))
  ];
  assert.ok(rows.length > 1000, "the committed file should hold a full window of games");
  let checked = 0;
  for(const g of rows){
    const fromPage = page.resolveRights(g);
    const fromBuild = rule(RIGHTS, lookup(g));
    const pageIndex = page.RIGHTS.indexOf(fromPage);
    assert.equal(pageIndex, fromBuild ? RIGHTS.rules.indexOf(fromBuild) : -1,
      g.comp + " game at " + new Date(g.start).toISOString());
    checked++;
  }
  assert.equal(checked, rows.length);
});
