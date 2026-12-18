import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GET } from "../api/news.mjs";

const fixture = name => readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8");
const CAPTURED = Date.parse("2026-12-18T01:02:34Z");
const ask = q => GET(new Request("https://example.test/api/news" + q));

async function withEspn(fn, answer){
  const realFetch = globalThis.fetch, realNow = Date.now;
  const calls = [];
  Date.now = () => CAPTURED;
  globalThis.fetch = async (url, init) => {
    calls.push({url: String(url), init});
    return answer ? answer(String(url)) :
      new Response(fixture("news-nhl-team-21.json"), {status: 200, headers: {"content-type": "application/json"}});
  };
  try{ return await fn(calls); }
  finally{ globalThis.fetch = realFetch; Date.now = realNow; }
}

test("a manifest team becomes exactly one fixed ESPN request", async () => {
  await withEspn(async calls => {
    const response = await ask("?team=tor-nhl");
    assert.equal(response.status, 200);
    assert.deepEqual(calls.map(c => c.url), ["https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/news?team=21&limit=25"]);
    assert.equal(calls[0].init.headers.accept, "application/json");
    const body = await response.json();
    assert.equal(body.team, "tor-nhl");
    assert.equal(body.source, "ESPN");
    assert.equal(body.fetched, "2026-12-18T01:02:34.000Z");
    assert.equal(body.items.length, 12);
    assert.equal(body.items[0].headline, "Maple Leafs visit the Devils, try to stop road losing streak");
  });
});

test("one answer per team is shared at the edge for thirty minutes", async () => {
  await withEspn(async () => {
    const response = await ask("?team=tor-nhl");
    assert.equal(response.headers.get("cache-control"), "public, max-age=0, s-maxage=1800, stale-while-revalidate=600");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  });
});

test("anything but one manifest team is refused without calling ESPN", async () => {
  await withEspn(async calls => {
    for(const q of ["", "?team=", "?team=nope", "?team=tor-nhl&x=1", "?url=https://evil.test",
                    "?team=tor-nhl&team=liv", "?team=../../etc"]){
      const response = await ask(q);
      assert.ok([400, 404].includes(response.status), q);
      assert.equal(response.headers.get("cache-control"), "no-store", q);
    }
    assert.equal(calls.length, 0);
  });
});

test("a national team has no per-team feed: a cached 404, no ESPN call", async () => {
  const nation = JSON.parse(fixture("../../data/teams.json")).teams.find(t => t.comp === "INTF");
  await withEspn(async calls => {
    const response = await ask("?team=" + encodeURIComponent(nation.id));
    assert.equal(response.status, 404);
    assert.match(response.headers.get("cache-control"), /s-maxage=86400/);
    assert.equal(calls.length, 0);
  });
});

test("an empty ESPN answer is a real, empty list", async () => {
  await withEspn(async () => {
    const response = await ask("?team=liv");
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).items, []);
  }, () => new Response(fixture("news-nhl-team-999999.json"), {status: 200}));
});

test("an upstream failure says so, exposes no detail and is never cached", async () => {
  for(const answer of [() => new Response("down", {status: 503}), () => new Response("not json", {status: 200}),
                       () => { throw new Error("network"); }]){
    await withEspn(async () => {
      const response = await ask("?team=liv");
      assert.equal(response.status, 502);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), {error: "News is temporarily unavailable"});
    }, answer);
  }
});

test("only the exact ?team=<id> spelling is served, so the edge cache cannot be sidestepped", async () => {
  await withEspn(async calls => {
    for(const q of ["?team=tor-nhl&", "?team=tor-nhl&&", "?&team=tor-nhl", "?team=tor%2Dnhl", "?%74eam=tor-nhl", "?team=tor-nh%6C", "?team=tor-nhl#x&"]){
      const response = await ask(q);
      if(q.includes("#")){ assert.equal(response.status, 200, q); continue; }  // a fragment never reaches a server
      assert.equal(response.status, 400, q);
      assert.equal(response.headers.get("cache-control"), "no-store", q);
    }
    assert.equal(calls.length, 1, "only the fragment case, which is the canonical URL, reached ESPN");
  });
});

test("a 200 that is not a news payload is an error, not an empty list cached for half an hour", async () => {
  for(const body of ['{"code":404,"message":"no"}', "null", '{"articles":"none"}']){
    await withEspn(async () => {
      const response = await ask("?team=mtl-nhl");
      assert.equal(response.status, 502, body);
      assert.equal(response.headers.get("cache-control"), "no-store", body);
    }, () => new Response(body, {status: 200}));
    await clearFailures();
  }
});

test("while a team's feed is failing, a warm instance asks ESPN again only after a minute", async () => {
  const realNow = Date.now;
  let calls = 0, clock = CAPTURED, up = false;
  const realFetch = globalThis.fetch;
  Date.now = () => clock;
  globalThis.fetch = async () => { calls++; return up
    ? new Response(fixture("news-nhl-team-21.json"), {status: 200})
    : new Response("busy", {status: 503}); };
  try{
    assert.equal((await ask("?team=ott")).status, 502);
    assert.equal((await ask("?team=ott")).status, 502);
    assert.equal((await ask("?team=ott")).status, 502);
    assert.equal(calls, 1, "three page views, one upstream call");
    // Another team is not held back by this one's failure.
    up = true;
    assert.equal((await ask("?team=tor-nhl")).status, 200);
    assert.equal(calls, 2);
    clock += 61 * 1000;
    assert.equal((await ask("?team=ott")).status, 200);
    assert.equal(calls, 3);
  } finally { globalThis.fetch = realFetch; Date.now = realNow; }
});

/* The failure memory is per team and module-wide; move the clock past it
   so one test's failure does not answer the next test's request. */
async function clearFailures(){
  const realNow = Date.now, realFetch = globalThis.fetch;
  Date.now = () => CAPTURED + 10 * 60 * 1000;
  globalThis.fetch = async () => new Response(fixture("news-nhl-team-21.json"), {status: 200});
  try{ await ask("?team=mtl-nhl"); } finally { Date.now = realNow; globalThis.fetch = realFetch; }
}
