import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadFromPage } from "./helpers/page.mjs";

/* Known answers for the game-by-game NHL rows added on 18 Dec 2026 from
   NHL.com's list of nationally televised games for the week of 14 Dec.
   Each one must win over the weekday windows below it, and only for its
   own team on its own Eastern date. */
const page = loadFromPage(
  ["SRC", "CHECKED", "RIGHTS", "ZONE_IANA", "_zoneFmt", "zoneParts", "listingDay", "resolveRights"],
  "const tourneyOf = () => null;");
const team = id => ({ id, name: id, abbr: id.slice(0, 3).toUpperCase() });
const nhl = (home, away, iso) => ({ comp: "NHL", home: team(home), away: team(away), start: Date.parse(iso),
  stage: "", localDow: new Date(iso).getUTCDay(), slotHour: 0 });
const names = r => r.carriers.map(c => c.name);

test("the Düsseldorf games are TSN5 and RDS, confirmed, from the NHL's list", () => {
  for(const iso of ["2026-12-18T18:00:00Z", "2026-12-20T13:00:00Z"]){
    const r = page.resolveRights(nhl("ott", "chi", iso));
    assert.deepEqual(names(r), ["TSN5", "RDS", "TSN+"], iso);
    assert.equal(r.confidence, "confirmed");
    assert.equal(r.src, page.SRC.nhltv1214);
  }
});

test("a Saturday listing names the regional Sportsnet channel, not national Sportsnet", () => {
  assert.deepEqual(names(page.resolveRights(nhl("tor-nhl", "tb", "2026-12-20T00:00:00Z"))),
    ["Sportsnet Ontario", "Sportsnet Pacific", "Sportsnet+"]);
  assert.deepEqual(names(page.resolveRights(nhl("wpg", "dal", "2026-12-20T00:00:00Z"))),
    ["Sportsnet West", "Sportsnet+"]);
  assert.deepEqual(names(page.resolveRights(nhl("min", "mtl-nhl", "2026-12-20T00:00:00Z"))),
    ["Sportsnet East", "TVA Sports", "Sportsnet+"]);
});

test("Canadiens at Sabres is on TSN2, not the TSN5 the regional row assumes", () => {
  const r = page.resolveRights(nhl("buf", "mtl-nhl", "2026-12-19T00:30:00Z"));
  assert.deepEqual(names(r), ["TSN2", "RDS", "TSN+"]);
  assert.equal(r.confidence, "confirmed");
});

test("a listing row applies only on its own date: the next Canadiens game falls through", () => {
  const r = page.resolveRights(nhl("cbj", "mtl-nhl", "2026-12-23T00:00:00Z"));
  assert.deepEqual(names(r), ["TSN5", "RDS", "TSN+"]);
  assert.equal(r.src, page.SRC.tsnreg);
});

test("the Leafs' Monday afternoon game says what the one listing found, as likely only", () => {
  const r = page.resolveRights(nhl("tor-nhl", "wsh", "2026-12-21T19:00:00Z"));
  assert.deepEqual(names(r), ["Sportsnet+"]);
  assert.equal(r.confidence, "expected");
});

test("every carrier the listings name maps to a service", () => {
  const doc = JSON.parse(readFileSync(new URL("../data/rights.json", import.meta.url), "utf8"));
  for(const n of ["Sportsnet East", "TSN2", "Sportsnet West", "TVA Sports", "RDS"])
    assert.ok(doc.carrierService[n], n + " maps to a service");
});
