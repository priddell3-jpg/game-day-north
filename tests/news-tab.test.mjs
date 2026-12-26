import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadFromPage, styleText, mediaBlock, ruleFor } from "./helpers/page.mjs";
import { NEWS_PATHS, normalizeNews } from "../scripts/lib/news.mjs";

/* Team news 3/3: the Team news control on the home strip. These run the
   page's own functions against what the news function (api/news.mjs)
   would return for the raw ESPN responses saved on 18 Dec 2026. */
const SRC = readFileSync(new URL("../src/page.html", import.meta.url), "utf8");
const fixture = name => JSON.parse(readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8"));
const NOW = Date.parse("2026-12-18T20:00:00Z");
const answer = (id, espn, file) => ({team:id, source:"ESPN", fetched:new Date(NOW).toISOString(),
  items: normalizeNews(fixture(file), {espn, now:NOW}).items});

const { NEWS_COMPS, newsLink, cleanNews, newsFeed, newsHeld, newsWhen, newsDue, newsPick } =
  loadFromPage(["NEWS_COMPS", "NEWS_KINDS", "NEWS_FRESH_MS", "NEWS_RETRY_MS", "NEWS_RETRY_MAX_MS",
    "newsLink", "cleanNews", "newsFeed", "newsHeld", "newsWhen", "newsDue", "newsPick"]);

test("the page asks for news only in the competitions the function serves", () => {
  assert.deepEqual([...NEWS_COMPS].sort(), Object.keys(NEWS_PATHS).sort());
});

test("every row the function returns for the saved feeds is drawn", () => {
  for(const [id, espn, file] of [["tor-nhl", "21", "news-nhl-team-21.json"], ["tor-nba", "28", "news-nba-team-28.json"],
      ["liv", "364", "news-epl-team-364.json"], ["van-mls", "9727", "news-mls-team-9727.json"]]){
    const a = answer(id, espn, file);
    assert.ok(a.items.length > 0, file + " has stories");
    const rows = cleanNews(a, id);
    assert.equal(rows.length, a.items.length, file);
    rows.forEach((r, i) => {
      assert.equal(r.headline, a.items[i].headline, "ESPN's headline, unchanged");
      assert.equal(r.url, a.items[i].url);
      assert.equal(r.team, id);
      assert.match(r.url, /^https:\/\/([a-z0-9-]+\.)*espn\.(com|co\.uk)\//);
    });
  }
});

test("an answer for another team, or not an answer, is refused whole", () => {
  const a = answer("tor-nhl", "21", "news-nhl-team-21.json");
  assert.equal(cleanNews(a, "van-nhl"), null);
  assert.equal(cleanNews(null, "tor-nhl"), null);
  assert.equal(cleanNews({team:"tor-nhl"}, "tor-nhl"), null);
  assert.equal(cleanNews({error:"News is temporarily unavailable"}, "tor-nhl"), null);
  assert.deepEqual(cleanNews({team:"tor-nhl", items:[]}, "tor-nhl"), []);
});

test("a row without a headline, an ESPN link or a time is left out", () => {
  const ok = {id:"1", headline:"A", url:"https://www.espn.com/nhl/story/_/id/1", published:"2026-12-18T10:00:00.000Z", kind:"story", byline:""};
  const rows = cleanNews({team:"tor-nhl", items:[ok,
    {...ok, id:"2", headline:"  "},
    {...ok, id:"3", url:"https://example.com/story"},
    {...ok, id:"4", url:"javascript:alert(1)"},
    {...ok, id:"5", published:"soon"},
    {...ok, id:"6", kind:"sponsored"},
    null, "x"]}, "tor-nhl");
  assert.deepEqual(rows.map(r => r.key), ["1", "6"]);
  assert.equal(rows[1].kind, "story", "an unknown kind is an ordinary story");
});

test("only https links on ESPN become links", () => {
  assert.equal(newsLink("https://www.espn.com/nhl/story/_/id/1"), "https://www.espn.com/nhl/story/_/id/1");
  assert.ok(newsLink("https://www.espn.co.uk/football/story/1"));
  for(const bad of ["http://www.espn.com/a", "https://espn.com.evil.example/a", "https://evilespn.com/a",
      "https://user@www.espn.com/a", "https://www.espn.com:8443/a", "javascript:alert(1)", "/nhl/story", "", null, 7])
    assert.equal(newsLink(bad), "", String(bad));
});

test("the list is newest first, capped, and shows a shared story once", () => {
  const row = (key, at, url) => ({team:"t", key, headline:key, url: url || "https://www.espn.com/" + key, at, byline:"", kind:"story"});
  const a = [row("a1", 30), row("both", 20, "https://www.espn.com/both")];
  const b = [row("b1", 40), row("both2", 20, "https://www.espn.com/both"), row("b2", 10)];
  assert.deepEqual(newsFeed([a, null, b], 20).map(r => r.key), ["b1", "a1", "both", "b2"]);
  assert.equal(newsFeed([a, b], 2).length, 2);
});

test("a story shared by two followed teams is held when either has a hidden result", () => {
  const row = team => ({team, key:"s", headline:"h", url:"https://www.espn.com/s", at:50, byline:"", kind:"story"});
  const [merged] = newsFeed([[row("tor-nhl")], [row("van-nhl")]], 20);
  assert.deepEqual(merged.teams, ["tor-nhl", "van-nhl"]);
  assert.equal(merged.team, "tor-nhl", "labelled with the first team");
  const at = SRC.indexOf("function renderNews");
  const body = SRC.slice(at, SRC.indexOf("function homeFilterState", at));
  assert.match(body, /it\.teams\.filter\(id => spoilFrom\.has\(id\)\)/, "every team the story came from is checked");
});

test("hiding a competition in All sports does not switch off its spoiler guard", () => {
  const at = SRC.indexOf("function newsSpoilFrom");
  const body = SRC.slice(at, SRC.indexOf("\n}", at));
  assert.match(body, /GAMES\.filter\(isMine\)/);
  assert.doesNotMatch(body, /myGames\(\)|hiddenComps/);
});

test("with scores off, a headline waits for Reveal when it could give a hidden result away", () => {
  const it = (kind, at) => ({key:"9", kind, at});
  const none = new Set(), GAME = 1000;
  // A recap always names a result.
  assert.equal(newsHeld(it("recap", 1), false, none, null), true);
  // No game with a hidden result: stories, previews and clips are shown.
  for(const kind of ["story", "preview", "video"]) assert.equal(newsHeld(it(kind, 5000), false, none, null), false, kind);
  // A game has started and its result is hidden: anything published since waits,
  // whatever its kind ("back to the final", "after overtime win").
  for(const kind of ["story", "preview", "video"]){
    assert.equal(newsHeld(it(kind, GAME), false, none, GAME), true, kind + " at the start");
    assert.equal(newsHeld(it(kind, GAME + 1), false, none, GAME), true, kind + " after");
    assert.equal(newsHeld(it(kind, GAME - 1), false, none, GAME), false, kind + " before it started");
  }
  assert.equal(newsHeld(it("recap", 1), true, none, GAME), false, "scores on: nothing is held");
  assert.equal(newsHeld(it("story", GAME + 1), true, none, GAME), false, "scores on: nothing is held");
  assert.equal(newsHeld(it("story", GAME + 1), false, new Set(["news:9"]), GAME), false, "revealed");
  const at = SRC.indexOf("function renderNews");
  const body = SRC.slice(at, SRC.indexOf("function homeFilterState", at));
  const held = body.slice(body.indexOf("if(newsHeld("), body.indexOf("return '<li class=\"news-item\"><a"));
  assert.doesNotMatch(held, /it\.headline|it\.url|it\.byline/, "a held row carries nothing from the story");
  assert.match(held, /data-reveal="'\+esc\("news:"\+it\.key\)/);
});

test("the saved feeds' result headlines are held once the game has started", () => {
  // Whitecaps played on 13 Dec; with that result hidden, the stories that name it wait.
  const rows = cleanNews(answer("van-mls", "9727", "news-mls-team-9727.json"), "van-mls");
  const spoilers = rows.filter(r => /back to MLS Cup final|after loss/.test(r.headline));
  assert.ok(spoilers.length >= 1, "the fixture has a result-bearing story");
  const since = Math.min(...spoilers.map(r => r.at)) - 3600000;
  spoilers.forEach(r => assert.equal(newsHeld(r, false, new Set(), since), true, r.headline));
});

test("the games that hold headlines back are the unrevealed ones that have started", () => {
  const at = SRC.indexOf("function newsSpoilFrom");
  const body = SRC.slice(at, SRC.indexOf("\n}", at));
  assert.match(body, /if\(showScores\) return out;/);
  assert.match(body, /RESULTS_DAYS \* DAY/);
  assert.match(body, /g\.start > now\) continue/);
  assert.match(body, /revealed\.has\(g\.id\)\) continue/);
});

test("Try again retries what failed at once and leaves alone what loaded", () => {
  const now = 10 * 3600000;
  assert.equal(newsDue(undefined, now, false), true, "never asked");
  assert.equal(newsDue({asked: now, loading: true}, now, true), false, "already asking");
  assert.equal(newsDue({asked: now - 1000, failed: true, fails: 1}, now, true), true, "Try again one second after a failure");
  assert.equal(newsDue({asked: now - 1000, failed: true, fails: 1}, now, false), false);
  assert.equal(newsDue({asked: now - 1000, failed: false}, now, true), false, "fresh news is not asked for again");
  assert.equal(newsDue({asked: now - 31 * 60000, failed: false}, now, false), true, "half an hour old");
});

test("a failing feed is retried less and less often, and a 404 not at all", () => {
  const now = 10 * 3600000, failed = (fails, agoMs) => ({asked: now - agoMs, failed: true, fails});
  assert.equal(newsDue(failed(1, 61000), now, false), true, "1 min after the first failure");
  assert.equal(newsDue(failed(2, 61000), now, false), false, "2 min after the second");
  assert.equal(newsDue(failed(2, 121000), now, false), true);
  assert.equal(newsDue(failed(4, 7 * 60000), now, false), false, "8 min after the fourth");
  assert.equal(newsDue(failed(20, 29 * 60000), now, false), false, "never longer than half an hour");
  assert.equal(newsDue(failed(20, 31 * 60000), now, false), true);
  assert.equal(newsDue({asked: 0, none: true}, now, true), false, "the server said there is no feed");
  const at = SRC.indexOf("function loadNews");
  const body = SRC.slice(at, SRC.indexOf("function homeNewsState", at));
  assert.match(body, /\/\^HTTP 404\\b\/\.test\(e && e\.message \|\| ""\)\)\{ s\.none = true/);
  assert.match(body, /if\(!force && typeof document !== "undefined" && document\.hidden\) return Promise\.resolve\(0\)/,
    "a hidden tab asks for nothing");
});

test("past twelve teams, each competition keeps a place and the panel says so", () => {
  const nhl = Array.from({length: 14}, (_, i) => ({id: "n" + i, comp: "NHL"}));
  const picked = newsPick([...nhl, {id: "liv", comp: "EPL"}, {id: "tor-nba", comp: "NBA"}], 12);
  assert.equal(picked.length, 12);
  assert.ok(picked.some(t => t.id === "liv"), "the one EPL club is not pushed off the end");
  assert.ok(picked.some(t => t.id === "tor-nba"));
  assert.equal(picked.filter(t => t.comp === "NHL").length, 10);
  assert.deepEqual(newsPick(nhl.slice(0, 3), 12).map(t => t.id), ["n0", "n1", "n2"]);
  assert.match(SRC, /Showing news for '\+teams\.length\+' of the '\+followed\+' teams you follow\./);
});

test("a story's age reads in minutes, hours, then a date", () => {
  const now = Date.parse("2026-12-18T20:00:00Z");
  assert.equal(newsWhen(now, now), "just now");
  assert.equal(newsWhen(now - 12*60000, now), "12 min ago");
  assert.equal(newsWhen(now - 5*3600000, now), "5 h ago");
  assert.doesNotMatch(newsWhen(now - 3*86400000, now), /ago/);
});

test("Team news is on the home strip, closed, and asks for nothing until opened", () => {
  const at = SRC.indexOf("function renderHomeTools");
  const body = SRC.slice(at, SRC.indexOf("function renderList", at));
  assert.match(body, /if\(news\) tools\.push\(\{kind:"news",label:"Team news"/);
  assert.match(body, /if\(open && open\.kind==="news"\) queueMicrotask\(\(\)=>\{ loadNews\(\); \}\)/);
  assert.match(SRC, /let newsOpen = false;/);
  const calls = SRC.match(/\bloadNews\(/g) || [];
  assert.equal(calls.length, 3, "defined once, called when the panel is open and by Try again");
});

test("the request is exactly ?team=<id>, the one spelling the function caches", () => {
  const at = SRC.indexOf("function newsUrl");
  const body = SRC.slice(at, SRC.indexOf("function newsLink", at));
  assert.match(body, /new URL\("api\/news", base\)\.href \+ "\?team=" \+ id/);
});

test("news links open the story on ESPN in a new context", () => {
  const at = SRC.indexOf("function renderNews");
  const body = SRC.slice(at, SRC.indexOf("function homeFilterState", at));
  assert.match(body, /href="'\+esc\(it\.url\)\+'" target="_blank" rel="noopener noreferrer"/);
  assert.match(body, /esc\(it\.headline\)/);
});

test("four controls use a single compact row and wrap in pairs below 360px", () => {
  const phone = mediaBlock("(max-width:359px)");
  assert.match(ruleFor(styleText(), ".tool-strip"), /repeat\(var\(--tool-count\),minmax\(0,1fr\)\)/);
  assert.match(ruleFor(styleText(), ".tool-btn"), /min-height:44px/);
  assert.match(SRC, /class="tool-short"/);
  assert.match(ruleFor(phone, ".tool-strip.many"), /repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(ruleFor(styleText(), ".news-head"), /overflow-wrap\s*:\s*anywhere/);
});

test("the privacy policy says that Team news asks for headlines by team", () => {
  const privacy = readFileSync(new URL("../privacy.html", import.meta.url), "utf8");
  assert.match(privacy, /Team news/);
  assert.match(privacy, /those requests name the clubs/);
  assert.doesNotMatch(privacy, /Nothing you do in the app is sent to us\.</);
});
