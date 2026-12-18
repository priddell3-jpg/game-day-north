import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeNews, newsRequest, safeEspnLink, MAX_TEAMS, NEWS_PATHS } from "../scripts/lib/news.mjs";

/* Raw ESPN responses, saved byte-for-byte on 2026-12-18 at 01:02 UTC. */
const CAPTURED = Date.parse("2026-12-18T01:02:34Z");
const raw = name => JSON.parse(readFileSync(new URL("./fixtures/news-" + name + ".json", import.meta.url), "utf8"));
const TEAMS = JSON.parse(readFileSync(new URL("../data/teams.json", import.meta.url), "utf8")).teams;
const run = (name, espn) => normalizeNews(raw(name), {espn, now: CAPTURED});

test("Maple Leafs: round-ups that tag every NHL team are dropped", () => {
  const {items, dropped} = run("nhl-team-21", "21");
  assert.equal(dropped.roundup, 13);                     // 9 "NHL Tonight" (32 tags) + 4 with 34+ tags
  assert.equal(items.length, 12);
  assert.ok(items.every(i => !/^NHL Tonight/.test(i.headline)));
  assert.equal(items[0].headline, "Maple Leafs visit the Devils, try to stop road losing streak");
  assert.equal(items[0].kind, "preview");
  assert.equal(items[0].published, "2026-12-16T19:28:38.000Z");
});

test("recaps and highlight clips are marked so the page can hide spoilers", () => {
  const {items} = run("nhl-team-21", "21");
  const recap = items.find(i => i.id === "50795411");
  assert.equal(recap.kind, "recap");
  assert.match(recap.headline, /Wild beat Maple Leafs 3-2$/);
  assert.equal(items.find(i => i.id === "50795373").kind, "video");
});

test("ESPN's http:// preview and recap links are upgraded to https, nothing else changes", () => {
  const {items} = run("nhl-team-21", "21");
  assert.equal(items.find(i => i.id === "50795411").url, "https://www.espn.com/nhl/recap?gameId=401892939");
  assert.ok(items.every(i => i.url.startsWith("https://www.espn.com/")));
});

test("Liverpool: the cup draw that tags four clubs is kept, the 8-club ranking is not", () => {
  const {items, dropped} = run("epl-team-364", "364");
  assert.equal(items.length, 12);
  assert.equal(dropped.roundup, 3);
  const heads = items.map(i => i.headline);
  assert.equal(heads[0], "Carabao Cup semifinal draw: Liverpool to face Palace, holders Man City get Everton");
  assert.ok(heads.includes("Iraola sees new options as youngsters shine, put Liverpool in cup semis"));
  assert.ok(!heads.some(h => h.startsWith("Ranked: New Premier League managers")));
  assert.equal(items[0].byline, items[0].byline.trim());
  assert.ok(items.every(i => i.publisher === "ESPN"));
});

test("Whitecaps: stories older than 14 days are left out, newest first", () => {
  const {items, dropped} = run("mls-team-9727", "9727");
  assert.ok(dropped.old > 0);
  const times = items.map(i => Date.parse(i.published));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  assert.ok(times.every(t => CAPTURED - t <= 14 * 86400000));
  assert.equal(items[0].headline, "Mitrovic downplays Revs' past finals heartbreak ahead of MLS Cup");
});

test("every kept article is tagged by ESPN with the followed team and at most MAX_TEAMS teams", () => {
  for(const [name, espn] of [["nhl-team-21","21"],["nba-team-28","28"],["epl-team-364","364"],["mls-team-9727","9727"],["nfl-team-1","1"]]){
    const byId = new Map(raw(name).articles.map(a => [String(a.id), a]));
    for(const item of run(name, espn).items){
      const tags = new Set(byId.get(item.id).categories.filter(c => c.type === "team").map(c => String(c.teamId)));
      assert.ok(tags.has(espn), name + " " + item.id);
      assert.ok(tags.size <= MAX_TEAMS, name + " " + item.id);
      assert.equal(item.headline, byId.get(item.id).headline.replace(/\s+/g, " ").trim());   // never rewritten
    }
  }
});

test("the league feed only yields articles about the asked-for team", () => {
  const {items, dropped} = run("nhl-league", "21");
  assert.equal(items.length, 1);
  assert.equal(dropped.otherTeam, 23);
  assert.match(items[0].headline, /^Maple Leafs associate coach Daniel Alfredsson/);
});

test("an unknown team id answers 200 with no articles, and that is an empty list", () => {
  const p = raw("nhl-team-999999");
  assert.deepEqual(p.articles, []);
  assert.deepEqual(run("nhl-team-999999", "999999").items, []);
});

test("bad input gives an empty list rather than a throw", () => {
  for(const p of [null, undefined, "x", {}, {articles: "no"}, {articles: [null, 3, {}]}])
    assert.deepEqual(normalizeNews(p, {espn: "21", now: CAPTURED}).items, []);
  assert.deepEqual(normalizeNews(raw("nhl-team-21"), {now: CAPTURED}).items, []);   // no team, no news
});

test("only ESPN links survive", () => {
  assert.equal(safeEspnLink("https://www.espn.com/nhl/story/_/id/1/x"), "https://www.espn.com/nhl/story/_/id/1/x");
  assert.equal(safeEspnLink("http://www.espn.co.uk/football/x"), "https://www.espn.co.uk/football/x");
  for(const bad of ["javascript:alert(1)", "https://espn.com.evil.test/x", "https://evil.test/?espn.com",
                    "/nhl/story", "https://user@www.espn.com/x", "https://www.espn.com:8443/x", "ftp://espn.com/x", 42, null])
    assert.equal(safeEspnLink(bad), "", String(bad));
});

test("requests come only from manifest teams, never from a caller's URL", () => {
  const leafs = TEAMS.find(t => t.id === "tor-nhl");
  assert.equal(newsRequest(leafs).url, "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/news?team=21&limit=25");
  assert.equal(newsRequest(TEAMS.find(t => t.id === "liv")).url, "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/news?team=364&limit=25");
  assert.equal(newsRequest({comp: "NHL", espn: "21&x=1"}), null);
  assert.equal(newsRequest({comp: "INTF", espn: "206"}), null);
  assert.equal(newsRequest(null), null);
  // every club in the manifest has a feed; national teams have none
  for(const t of TEAMS) assert.equal(!!newsRequest(t), t.comp !== "INTF", t.id);
  assert.ok(Object.keys(NEWS_PATHS).length === 10);
});
