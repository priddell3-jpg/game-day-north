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

const { NEWS_COMPS, newsLink, cleanNews, newsFeed, newsHeld, newsWhen } =
  loadFromPage(["NEWS_COMPS", "NEWS_KINDS", "newsLink", "cleanNews", "newsFeed", "newsHeld", "newsWhen"]);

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

test("with scores off, recaps and highlight clips wait for Reveal", () => {
  const it = kind => ({key:"9", kind});
  const none = new Set();
  assert.equal(newsHeld(it("recap"), false, none), true);
  assert.equal(newsHeld(it("video"), false, none), true);
  assert.equal(newsHeld(it("story"), false, none), false);
  assert.equal(newsHeld(it("preview"), false, none), false);
  assert.equal(newsHeld(it("recap"), true, none), false, "scores on: nothing is held");
  assert.equal(newsHeld(it("recap"), false, new Set(["news:9"])), false, "revealed");
  const at = SRC.indexOf("function renderNews");
  const body = SRC.slice(at, SRC.indexOf("function homeFilterState", at));
  const held = body.slice(body.indexOf("if(newsHeld("), body.indexOf("return '<li class=\"news-item\"><a"));
  assert.doesNotMatch(held, /it\.headline|it\.url|it\.byline/, "a held row carries nothing from the story");
  assert.match(held, /data-reveal="'\+esc\("news:"\+it\.key\)/);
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

test("four controls sit two by two on a phone", () => {
  const phone = mediaBlock("(max-width:519px)");
  assert.match(ruleFor(phone, ".tool-strip.many"), /repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(ruleFor(styleText(), ".news-head"), /overflow-wrap\s*:\s*anywhere/);
});
