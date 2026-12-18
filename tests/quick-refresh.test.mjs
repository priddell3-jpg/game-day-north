import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { etDateKey, quickDays, carriedFixtures } from "../scripts/lib/fetch-plan.mjs";

const at = iso => Date.parse(iso);
const BUILD = readFileSync(new URL("../scripts/fetch-data.mjs", import.meta.url), "utf8");
const FLOW = readFileSync(new URL("../.github/workflows/refresh-data.yml", import.meta.url), "utf8");

test("the Eastern date is the one ESPN files a game under", () => {
  // 00:30 UTC on 18 Dec is 7:30 pm on 17 Dec in Toronto.
  assert.equal(etDateKey(at("2026-12-18T00:30:00Z")), "20261217");
  assert.equal(etDateKey(at("2026-12-18T05:00:00Z")), "20261218");
  // Daylight time: 03:59 UTC on 1 Jul is still 30 Jun in Eastern time.
  assert.equal(etDateKey(at("2026-07-01T03:59:00Z")), "20260630");
  assert.equal(etDateKey(at("2026-07-01T04:00:00Z")), "20260701");
});

test("a quick refresh asks for yesterday, today and tomorrow in Eastern time", () => {
  assert.deepEqual(quickDays(at("2026-12-18T00:30:00Z")).map(([k]) => k),
    ["20261216", "20261217", "20261218"]);
  assert.deepEqual(quickDays(at("2026-12-18T15:00:00Z")).map(([k]) => k),
    ["20261217", "20261218", "20261219"]);
  // Across the November clock change the days stay distinct and in order.
  assert.deepEqual(quickDays(at("2026-11-01T12:00:00Z")).map(([k]) => k),
    ["20261031", "20261101", "20261102"]);
});

const fx = (eid, iso, comp = "NHL") => ({ eid, comp, start: at(iso) });

test("only fixtures outside the asked days are carried, and never twice", () => {
  const now = at("2026-12-18T00:30:00Z");
  const askedKeys = new Set(quickDays(now).map(([k]) => k));
  const prev = [
    fx("old",   "2026-12-12T00:00:00Z"),          // 11 Dec Eastern: carried
    fx("today", "2026-12-18T00:00:00Z"),          // 17 Dec Eastern: asked, comes fresh
    fx("late",  "2026-12-19T03:30:00Z"),          // 18 Dec Eastern (10:30 pm): asked
    fx("next",  "2026-12-20T00:00:00Z"),          // 19 Dec Eastern: carried
    fx("moved", "2026-12-25T00:00:00Z"),          // fresh fetch already has it
    fx("gone",  "2026-11-01T00:00:00Z"),          // before the window
    fx("tennis","2026-12-25T00:00:00Z", "ATP"),   // not a scoreboard competition
    { eid: "bad", comp: "NHL" }                   // no start: never carried
  ];
  const kept = carriedFixtures(prev, {
    askedKeys, freshIds: new Set(["moved"]), comps: new Set(["NHL"]),
    from: now - 8 * 86400000, to: now + 75 * 86400000
  }).map(f => f.eid);
  assert.deepEqual(kept, ["old", "next"]);
});

test("no previous file carries nothing", () => {
  assert.deepEqual(carriedFixtures(null, { askedKeys: new Set(), freshIds: new Set(),
    comps: new Set(["NHL"]), from: 0, to: Infinity }), []);
});

test("the build reads the mode from the environment and records it in the file", () => {
  assert.match(BUILD, /process\.env\.REFRESH_MODE/);
  assert.match(BUILD, /mode: QUICK \? "today" : "full"/);
});

test("the workflow can be started in either mode and keeps its backup schedule", () => {
  assert.match(FLOW, /workflow_dispatch:[^\n]*\n\s*inputs:\s*\n\s*mode:/);
  assert.match(FLOW, /options:\s*\n\s*- full\s*\n\s*- today/);
  assert.match(FLOW, /REFRESH_MODE: \$\{\{ inputs\.mode \|\| 'full' \}\}/);
  assert.match(FLOW, /cron: "20 \*\/3 \* \* \*"/);
});
