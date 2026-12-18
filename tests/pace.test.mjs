import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nextRefresh, inGameHours, runMode } from "../scripts/lib/pace.mjs";

const at = iso => Date.parse(iso);
const H = 60 * 60 * 1000, M = 60 * 1000;

test("game hours are noon to 1 a.m. Eastern, across both clock settings", () => {
  assert.equal(inGameHours(at("2026-12-18T16:59:00Z")), false); // 11:59 am EST
  assert.equal(inGameHours(at("2026-12-18T17:00:00Z")), true);  // noon EST
  assert.equal(inGameHours(at("2026-12-19T05:59:00Z")), true);  // 12:59 am EST
  assert.equal(inGameHours(at("2026-12-19T06:00:00Z")), false); // 1:00 am EST
  assert.equal(inGameHours(at("2026-07-01T16:00:00Z")), true);  // noon EDT
  assert.equal(inGameHours(at("2026-07-01T15:59:00Z")), false);
});

test("a full refresh is due three hours after the last one, at any hour", () => {
  const now = at("2026-12-18T09:00:00Z"); // 4 am Eastern, outside game hours
  assert.equal(nextRefresh({ now, lastFull: now - 3 * H, lastAny: now - 3 * H }), "full");
  assert.equal(nextRefresh({ now, lastFull: now - 2 * H, lastAny: now - 2 * H }), null);
  assert.equal(nextRefresh({ now, lastFull: null, lastAny: null }), "full");
});

test("in game hours a quick refresh follows 30 minutes after any refresh", () => {
  const now = at("2026-12-19T00:30:00Z"); // 7:30 pm Eastern
  assert.equal(nextRefresh({ now, lastFull: now - 1 * H, lastAny: now - 30 * M }), "today");
  assert.equal(nextRefresh({ now, lastFull: now - 1 * H, lastAny: now - 10 * M }), null);
  assert.equal(nextRefresh({ now, lastFull: now - 20 * M, lastAny: now - 20 * M }), null);
  /* Full wins when both are due. */
  assert.equal(nextRefresh({ now, lastFull: now - 4 * H, lastAny: now - 45 * M }), "full");
});

test("the run title says which mode ran; older titles count as full", () => {
  assert.equal(runMode("Refresh fixtures (today)"), "today");
  assert.equal(runMode("Refresh fixtures (full)"), "full");
  assert.equal(runMode("Refresh fixtures"), "full");
  assert.equal(runMode(undefined), "full");
});

test("the refresh writes its mode into the run title the pacer reads", () => {
  const flow = readFileSync(new URL("../.github/workflows/refresh-data.yml", import.meta.url), "utf8");
  assert.match(flow, /^run-name: "Refresh fixtures \(\$\{\{ inputs\.mode \|\| 'full' \}\}\)"$/m);
});

test("the pacer can dispatch, runs only from main, and hands over before the six-hour limit", () => {
  const flow = readFileSync(new URL("../.github/workflows/refresh-pacer.yml", import.meta.url), "utf8");
  assert.match(flow, /actions: write/);
  assert.match(flow, /if: github\.ref == 'refs\/heads\/main'/);
  const timeout = Number(flow.match(/timeout-minutes: (\d+)/)[1]);
  const loop = readFileSync(new URL("../scripts/pace-refresh.mjs", import.meta.url), "utf8");
  const lifetime = Number(loop.match(/PACER_LIFETIME_MIN \|\| (\d+)/)[1]);
  assert.ok(lifetime + 10 <= timeout && timeout < 360, "lifetime " + lifetime + ", timeout " + timeout);
});
