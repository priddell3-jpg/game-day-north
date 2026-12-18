import { test } from "node:test";
import assert from "node:assert/strict";
import { loadFromPage } from "./helpers/page.mjs";

/* The NBA rows of the rights table, as updated on 2026-11-15: Bell and
   Rogers renewed to 2035-36, and Prime Video Canada's package began this
   season. The Cup is the one Prime window the schedule can place, by
   Eastern listing night, and that is what most of this file checks. */

const page = loadFromPage(
  ["SRC", "CHECKED", "RIGHTS",
   "ZONE_IANA", "_zoneFmt", "zoneParts", "listingDay", "resolveRights"],
  "const tourneyOf = () => null;");

const team = id => ({ id, name: id, abbr: id.slice(0, 3).toUpperCase() });
const nba = (home, away, startIso) => ({
  comp: "NBA", home: team(home), away: team(away), start: Date.parse(startIso), stage: "",
  localDow: new Date(startIso).getUTCDay(), slotHour: 0,
  result: { status: "scheduled", label: "", score: null } });
const names = r => r.carriers.map(c => c.name);
/* The Cup nights are the day list on the Cup row of data/rights.json. */
const CUP_NIGHTS = page.RIGHTS.find(r => r.comp === "NBA" && r.if && r.if.day).if.day;

/* 00:00 UTC on the 21st is 7 p.m. Eastern on the 20th: a Cup night. */
const CUP_NIGHT_TOR = () => nba("det", "tor-nba", "2026-11-21T00:00:00Z");
const CUP_NIGHT_OTHER = () => nba("ind", "nyk", "2026-11-14T00:30:00Z");
const PLAIN_NIGHT_TOR = () => nba("tor-nba", "mem", "2026-11-22T00:30:00Z");
const PLAIN_NIGHT_OTHER = () => nba("den", "no", "2026-11-15T01:00:00Z");

test("the shared CHECKED date is untouched and the NBA rows carry their own", () => {
  assert.equal(page.CHECKED, "2026-08-22");
  const rows = page.RIGHTS.filter(r => r.comp === "NBA");
  assert.equal(rows.length, 4);
  /* The two Raptors rows were re-checked against TSN's list on 18 Dec. */
  const raptors = rows.filter(r => r.if && r.if.teams && r.if.teams.includes("tor-nba"));
  assert.equal(raptors.length, 2);
  for(const r of rows) assert.equal(r.checked, raptors.includes(r) ? "2026-12-18" : "2026-11-15", r.note);
});

test("a Cup night is Prime Video's alone, whoever is playing", () => {
  for(const g of [CUP_NIGHT_TOR(), CUP_NIGHT_OTHER()]){
    const r = page.resolveRights(g);
    assert.deepEqual(names(r), ["Prime Video"]);
    assert.equal(r.carriers[0].kind, "stream");
    assert.equal(r.confidence, "confirmed");
    assert.equal(r.src, page.SRC.nbaprime);
    assert.match(r.src.url, /^https:\/\/www\.aboutamazon\.ca\//);
  }
});

test("the Cup nights are keyed on the Eastern listing date, like the INTF rows", () => {
  assert.equal(page.listingDay(CUP_NIGHT_TOR().start), "2026-11-20");
  assert.ok(CUP_NIGHTS.includes("2026-11-20"));
  assert.ok(!CUP_NIGHTS.includes("2026-11-21"));
  /* Eleven nights, from the first group-play Friday to the Championship. */
  assert.equal(CUP_NIGHTS.length, 11);
  assert.equal(CUP_NIGHTS[0], "2026-10-30");
  assert.equal(CUP_NIGHTS[CUP_NIGHTS.length - 1], "2026-12-11");
  assert.deepEqual([...CUP_NIGHTS].sort(), CUP_NIGHTS, "in calendar order");
});

test("a Raptors game on TSN's own list is TSN, confirmed, citing that list", () => {
  /* Rockets at Raptors, Sun 20 Dec 2026: on TSN's list (TSN4). */
  const r = page.resolveRights(nba("tor-nba", "hou", "2026-12-20T20:30:00Z"));
  assert.deepEqual(names(r), ["TSN", "TSN+"]);
  assert.equal(r.confidence, "confirmed");
  assert.equal(r.src, page.SRC.raptorstsn);
  assert.match(r.src.url, /^https:\/\/www\.tsn\.ca\//);
});

test("TSN's list is keyed on the Eastern date: a late tip-off is still that night", () => {
  /* Raptors at Trail Blazers, Tue 23 Mar 2027, 10 p.m. ET: 02:00 UTC on the 24th. */
  const r = page.resolveRights(nba("por", "tor-nba", "2027-03-24T02:00:00Z"));
  assert.deepEqual(names(r), ["TSN", "TSN+"]);
});

test("TSN's list holds forty Raptors games, in calendar order, all in the 2026-27 season", () => {
  const row = page.RIGHTS.find(r => r.src === page.SRC.raptorstsn);
  const days = row.if.day;
  assert.equal(days.length, 40);
  assert.deepEqual([...days].sort(), days);
  assert.ok(days[0] >= "2026-10-20" && days[days.length - 1] <= "2027-04-15");
});

test("a Raptors game not on TSN's list is Sportsnet's half, and only likely", () => {
  /* Memphis at Toronto, Sat 21 Nov 2026: not on TSN's list. One channel,
     never both: the split gives each game to one of the two. */
  const r = page.resolveRights(PLAIN_NIGHT_TOR());
  assert.deepEqual(names(r), ["Sportsnet", "Sportsnet+"]);
  assert.equal(r.confidence, "expected");
  assert.equal(r.src, page.SRC.nbasn);
  assert.match(r.note, /41\/41/);
  assert.match(r.note, /Prime Video exclusives/, "the two streaming-only games are admitted to");
});

test("a Raptors Cup night still belongs to Prime Video, ahead of both Raptors rows", () => {
  assert.deepEqual(names(page.resolveRights(CUP_NIGHT_TOR())), ["Prime Video"]);
});

test("any other game names Prime Video among the carriers and cites the Sportsnet renewal", () => {
  const r = page.resolveRights(PLAIN_NIGHT_OTHER());
  assert.deepEqual(names(r), ["TSN", "Sportsnet", "Prime Video", "NBA League Pass"]);
  assert.equal(r.confidence, "expected");
  assert.equal(r.src, page.SRC.nbasn);
  assert.match(r.note, /Play-In/);
});

test("the superseded SI source is gone and the three new ones are present", () => {
  assert.equal("raptors" in page.SRC, false);
  for(const k of ["nbatsn", "nbasn", "nbaprime"]){
    assert.ok(page.SRC[k], k);
    assert.match(page.SRC[k].url, /^https:\/\//);
    assert.match(page.SRC[k].label, /2035-36|NBA package/);
  }
});
