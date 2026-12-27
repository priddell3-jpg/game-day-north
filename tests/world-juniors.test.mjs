import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { editionFor, articleTitle, parseWorldJuniors, resultOf, rowsToKeep } from "../scripts/lib/world-juniors.mjs";
import { stampChannels } from "../scripts/lib/channels.mjs";
import { createRequire } from "node:module";
import { loadFromPage } from "./helpers/page.mjs";

/* The fixture is the 2027 article as it stood on the evening of 26 Dec
   2026, cut down to its game boxes: two games finished, Canada v
   Switzerland being played, with its running score inside comments. */
const TEXT = readFileSync(new URL("./fixtures/world-juniors-2027.wikitext", import.meta.url), "utf8");
const NOW = Date.UTC(2026, 11, 27, 1, 30);
const read = (text = TEXT, now = NOW) => parseWorldJuniors(text, 2027, now);
const byId = (games, id) => games.find(g => g.eid === "wjc:2027:" + id);
const et = ms => new Date(ms).toLocaleString("en-US", {timeZone:"America/New_York",
  month:"short", day:"numeric", hour:"numeric", minute:"2-digit"});

test("the edition is the January it ends in, and nothing is asked for out of season", () => {
  assert.equal(editionFor(Date.UTC(2026, 11, 26)), 2027);
  assert.equal(editionFor(Date.UTC(2027, 0, 5)), 2027);
  assert.equal(editionFor(Date.UTC(2027, 1, 1)), null);
  assert.equal(articleTitle(2027), "2027 World Junior Ice Hockey Championships");
});

test("all 29 games are read, and no lower division", () => {
  const { games, problems } = read();
  assert.equal(games.length, 29);
  assert.deepEqual(problems, []);
  assert.equal(new Set(games.map(g => g.eid)).size, 29);
  assert.ok(!games.some(g => g.home.code === "DEN"));
});

/* Eastern times as NHL.com and Hockey Canada list them, independently. */
test("start times match the published schedule", () => {
  const { games } = read();
  const known = [["CZE-NOR", "Dec 26, 1:00 PM"], ["CAN-SUI", "Dec 26, 6:00 PM"], ["GER-USA", "Dec 26, 8:30 PM"],
    ["GER-SVK", "Dec 30, 5:30 PM"], ["CAN-CZE", "Dec 31, 6:00 PM"], ["relegation-1", "Jan 2, 11:00 AM"],
    ["quarterfinal-4", "Jan 2, 8:30 PM"], ["semifinal-1", "Jan 4, 4:30 PM"], ["gold-medal-game-1", "Jan 5, 8:30 PM"]];
  for(const [id, when] of known) assert.equal(et(byId(games, id).start).replace(/\u202f/g, " "), when, id);
});

test("finished games carry their real scores; the one being played carries none", () => {
  const { games } = read();
  const cz = byId(games, "CZE-NOR");
  assert.deepEqual([cz.home.name, cz.away.name, cz.status, cz.label], ["Czechia", "Norway", "final", "Final"]);
  assert.deepEqual(cz.score, [8, 3]);
  assert.deepEqual(byId(games, "FIN-SWE").score, [2, 5]);
  const can = byId(games, "CAN-SUI");
  assert.deepEqual([can.status, can.score], ["scheduled", null]);
  assert.equal(games.filter(g => g.status === "final").length, 2);
});

test("undecided knockout sides are TBD, and the game keeps its id once they are known", () => {
  const before = byId(read().games, "quarterfinal-1");
  assert.equal(before.home.tbd, true);
  assert.equal(before.away.name, "TBD");
  const at = TEXT.indexOf("==== Quarterfinals");
  const known = TEXT.slice(0, at) + TEXT.slice(at).replace("| team1 = \n", "| team1 = {{ihj-rt|CAN}}\n")
    .replace("| team2 = \n", "| team2 = {{ihj|SVK}}\n");
  const after = byId(read(known).games, "quarterfinal-1");
  assert.equal(after.home.name, "Canada");
  assert.equal(after.start, before.start);
});

/* Overtime and shootout games of the finished 2026 article, as written. */
test("overtime and shootout results are read from the 2026 article", () => {
  const OT = "[[Overtime (ice hockey)|OT]]";
  assert.deepEqual(resultOf({ team1:"{{ihj-rt|LAT}}", team2:"'''{{ihj|CAN}}'''", score:"1–2 {{small|" + OT + "}}",
    periods:"(0–0, 0–1, 1–0)<br>(" + OT + ": 0–1)" }), { score:[1, 2], label:"Final/OT" });
  assert.deepEqual(resultOf({ team1:"'''{{ihj-rt|SWE}}'''", team2:"{{ihj|FIN}}",
    score:"4–3 <small>[[Shootout (ice hockey)|GWS]]</small>",
    periods:"(1–1, 2–1, 0–1)<br>(" + OT + ": 0–0)<br/>([[Overtime (ice hockey)#Shootout|SO]]: 1–0)" }),
    { score:[4, 3], label:"Final/SO" });
});

test("a score the article does not prove final is withheld", () => {
  const won = { team1:"'''{{ihj-rt|CAN}}'''", team2:"{{ihj|SUI}}", score:"3–1", periods:"(3–1, 0–0, 0–0)" };
  assert.ok(resultOf(won));
  assert.equal(resultOf({ ...won, team1:"{{ihj-rt|CAN}}" }), null, "nobody in bold");
  assert.equal(resultOf({ ...won, periods:"(3–1, 0–0)" }), null, "two periods");
  assert.equal(resultOf({ ...won, periods:"(2–1, 0–0, 0–0)" }), null, "periods do not add up");
  assert.equal(resultOf({ ...won, score:"1–3", periods:"(1–3, 0–0, 0–0)" }), null, "the loser in bold");
  assert.equal(resultOf({ ...won, score:"2–2", periods:"(2–2, 0–0, 0–0)" }), null, "a tie");
});

test("no stated time zone means no games, not guessed times", () => {
  const { games, problems } = read(TEXT.replace(/''All times are local.*\n/, ""));
  assert.equal(games.length, 0);
  assert.match(problems[0], /UTC offset/);
});

test("a failed or shrunken read keeps this edition's rows and no other's", () => {
  const { games } = read();
  assert.equal(rowsToKeep(null, games, 2027).length, 29);
  assert.equal(rowsToKeep({ games: games.slice(0, 5) }, games, 2027).length, 29);
  assert.equal(rowsToKeep({ games }, [], 2027), games);
  assert.deepEqual(rowsToKeep(null, games, 2028), []);
});

test("every game is on TSN and RDS, confirmed", () => {
  const { readRights } = createRequire(import.meta.url)("../scripts/lib/rights.cjs");
  const rights = readRights(), { games } = read();
  assert.deepEqual(stampChannels(rights, { worldJuniors: games }), {});
  for(const g of games){
    const r = rights.rules[g.rightsRule];
    assert.deepEqual([r.comp, r.confidence, ...r.carriers.map(c => c.name)], ["WJC", "confirmed", "TSN", "RDS"]);
  }
});

test("the tournament shows only when it is switched on, whoever else is followed", () => {
  const page = sel => loadFromPage(["RUGBY_FOLLOW", "WORLD_JUNIORS_FOLLOW", "rugbyOn", "worldJuniorsOn", "isMine", "DEFAULT_TEAMS"],
    `const selected = new Set(${JSON.stringify(sel)});`);
  const g = { comp:"WJC", home:{ id:"wjc:CAN" }, away:{ id:"wjc:SUI" } };
  assert.equal(page(["van-nhl", "nt-can"]).isMine(g), false);
  assert.equal(page(["world-juniors"]).isMine(g), true);
  assert.equal(page(["world-juniors"]).isMine({ comp:"NHL", home:{ id:"edm" }, away:{ id:"cgy" } }), false);
  assert.ok(!page([]).DEFAULT_TEAMS.includes("world-juniors"));
});
