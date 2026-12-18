import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { judgeRuns, judgeData, errorLines, alertFor } from "../scripts/lib/feed-health.mjs";
import { feedWatch, issueBody, LABEL } from "../scripts/feed-watch.mjs";

const at = iso => Date.parse(iso);
const H = 3600 * 1000;
const load = name => JSON.parse(readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8"))
  .map(r => ({ id: r.id, conclusion: r.conclusion, startedAt: at(r.startedAt) }));
/* What the watch would have seen at `now`: only runs that had finished. */
const seenAt = (runs, now) => runs.filter(r => r.startedAt <= now - 10 * 60 * 1000);

test("September: ESPN refusing ranged requests is called down hours before the sentinel", () => {
  const runs = load("refresh-runs-2026-09.json");
  const watch = iso => judgeRuns(seenAt(runs, at(iso)), at(iso));
  // The last success was 11:53 on the 15th. Three hours on, not yet.
  assert.equal(watch("2026-09-15T15:00:00Z").down, false);
  // Four hours with no success: down by 16:00, three hours before the
  // sentinel's issue at 19:11 (and with the pacer retrying every 30
  // minutes, three failures in a row would have said so by about 13:30).
  const v = watch("2026-09-15T16:00:00Z");
  assert.equal(v.down, true);
  assert.match(v.problems.join(" "), /No refresh has succeeded for 4\.1 hours/);
  // By the third failure in a row it says that too.
  assert.equal(watch("2026-09-16T05:30:00Z").fails, 3);
  // Back up after the fix: the 14:51 success clears it.
  assert.equal(watch("2026-09-16T15:30:00Z").down, false);
  // The lone failure at 18:35 on the 16th (a push race) is not an outage.
  assert.equal(watch("2026-09-16T19:00:00Z").down, false);
});

test("November: nine days of failed builds would have been called down from the start", () => {
  const runs = load("refresh-runs-2026-11.json");
  const v = judgeRuns(seenAt(runs, at("2026-11-14T12:00:00Z")), at("2026-11-14T12:00:00Z"));
  assert.equal(v.down, true);
  assert.ok(v.fails >= 3);
  assert.match(v.problems.join(" "), /in a row have failed/);
  assert.equal(judgeRuns(seenAt(runs, at("2026-11-15T19:30:00Z")), at("2026-11-15T19:30:00Z")).down, false);
});

test("cancelled runs say nothing, and no success at all is down", () => {
  const now = at("2026-12-18T12:00:00Z");
  const r = (h, conclusion) => ({ id: h, conclusion, startedAt: now - h * H });
  assert.equal(judgeRuns([r(0.5, "cancelled"), r(1, "success")], now).down, false);
  assert.equal(judgeRuns([r(0.5, "failure"), r(1, "cancelled"), r(1.5, "failure"), r(2, "success")], now).down, false);
  assert.equal(judgeRuns([r(0.5, "failure"), r(1, "failure"), r(1.5, "failure"), r(2, "success")], now).down, true);
  assert.equal(judgeRuns([r(4.5, "success")], now).down, true);
  assert.equal(judgeRuns([], now).down, true);
});

test("the committed data.json looks right", () => {
  const data = JSON.parse(readFileSync(new URL("../data.json", import.meta.url), "utf8"));
  const v = judgeData(data);
  assert.equal(v.changed, false, v.problems.join(" "));
});

const game = (startH, status, score = status === "final" ? { home: 1, away: 0 } : null) =>
  ({ comp: "NHL", start: at("2026-12-18T12:00:00Z") - startH * H, status, score,
     home: { name: "Home" }, away: { name: "Away" } });
const file = games => ({ generated: "2026-12-18T12:00:00Z", fixtures: games });

test("one postponed-looking game is normal; games stuck before final mean the feed changed", () => {
  const finals = Array.from({ length: 10 }, (_, i) => game(8 + i, "final"));
  assert.equal(judgeData(file([...finals, game(7, "scheduled")])).changed, false);
  const v = judgeData(file([...finals, game(7, "scheduled"), game(9, "live"), game(20, "scheduled")]));
  assert.equal(v.changed, true);
  assert.match(v.problems[0], /3 of 13 games/);
  // A game that started two hours ago is not late yet.
  assert.equal(judgeData(file([...finals, game(2, "live"), game(3, "live"), game(4, "live")])).changed, false);
});

test("finals without scores mean the feed changed", () => {
  const v = judgeData(file([game(8, "final", null), game(9, "final", null), game(10, "final", null), game(11, "final")]));
  assert.equal(v.changed, true);
  assert.match(v.problems.join(" "), /3 finished games have no score/);
});

test("an unreadable or empty file is reported", () => {
  assert.equal(judgeData({}).changed, true);
  assert.equal(judgeData(null).changed, true);
});

test("the log excerpt keeps the reason and drops the routine notices", () => {
  const log = [
    "2026-11-15T16:28:01.1Z   ! NHL 20261107-20270129 refused as a range (HTTP 400) — asking one day at a time instead",
    "2026-11-15T16:28:02.1Z A competition collapsed between runs — keeping the existing file:",
    "2026-11-15T16:28:02.2Z   MLB: 20 fixtures last run, 0 now — the competition is entirely absent",
    "2026-11-15T16:28:02.3Z ##[error]Process completed with exit code 1.",
    "2026-11-15T16:28:03.0Z Post job cleanup."
  ].join("\n");
  assert.deepEqual(errorLines(log), [
    "A competition collapsed between runs — keeping the existing file:",
    "  MLB: 20 fixtures last run, 0 now — the competition is entirely absent",
    "##[error]Process completed with exit code 1."
  ]);
  assert.deepEqual(errorLines("all fine"), []);
});

test("the alert names the kind, and a drill says so first", () => {
  const down = { down: true, problems: ["3 refresh runs in a row have failed."] };
  const fine = { down: false, problems: [] };
  assert.equal(alertFor({ runs: fine, data: { problems: [] } }), null);
  assert.equal(alertFor({ runs: down, data: { problems: [] } }).kind, "down");
  assert.equal(alertFor({ runs: fine, data: { changed: true, problems: ["x"] } }).kind, "changed");
  const d = alertFor({ runs: fine, data: { problems: [] }, drill: true });
  assert.equal(d.kind, "drill");
  assert.match(issueBody(d, { runs: { fails: 0, lastOk: null }, data: {}, repoUrl: "u", checkedAt: "t" }), /^> ### 🧪 This is a drill/);
});

/* A stand-in for the GitHub API: enough to watch an alert open, update and
   close without touching the real repository. */
function fakeGitHub({ runs, data }) {
  const issues = [], calls = [];
  const gh = async (path, init = {}) => {
    const method = init.method || "GET";
    calls.push(method + " " + path);
    const body = init.body ? JSON.parse(init.body) : null;
    if (path.startsWith("/actions/workflows/refresh-data.yml/runs")) return { workflow_runs: runs() };
    if (path.startsWith("/contents/data.json")) return JSON.stringify(data());
    if (path.startsWith("/actions/runs/")) return { jobs: [{ id: 7, conclusion: "failure" }] };
    if (path === "/actions/jobs/7/logs") return "x\nMLB: 0 now\n##[error]Process completed with exit code 1.\n";
    if (path === "/labels") return {};
    if (path.startsWith("/issues?")) return issues.filter(i => i.state === "open");
    if (path === "/issues" && method === "POST") { const i = { number: 100 + issues.length, state: "open", ...body }; issues.push(i); return i; }
    const m = path.match(/^\/issues\/(\d+)(\/comments)?$/);
    if (m) { const i = issues.find(x => x.number === Number(m[1])); if (!m[2]) Object.assign(i, body); else (i.comments ||= []).push(body.body); return i; }
    throw new Error("unexpected " + method + " " + path);
  };
  return { gh, issues, calls };
}

test("the watch opens one issue assigned to the owner, rewrites it, and closes it when things recover", async () => {
  const now = at("2026-12-18T12:00:00Z");
  const run = (h, conclusion, id) => ({ id, conclusion, run_started_at: new Date(now - h * H).toISOString() });
  let runs = [run(0.5, "failure", 3), run(1, "failure", 2), run(1.5, "failure", 1), run(2, "success", 0)];
  const good = file(Array.from({ length: 10 }, (_, i) => game(8 + i, "final")));
  const fake = fakeGitHub({ runs: () => runs, data: () => good });
  const quiet = () => {};

  await feedWatch({ gh: fake.gh, owner: "pat", repoUrl: "https://github.com/o/r", now, log: quiet });
  assert.equal(fake.issues.length, 1);
  assert.deepEqual(fake.issues[0].assignees, ["pat"]);
  assert.deepEqual(fake.issues[0].labels, [LABEL]);
  assert.equal(fake.issues[0].title, "ESPN feed: the refresh is failing");
  assert.match(fake.issues[0].body, /MLB: 0 now/);

  await feedWatch({ gh: fake.gh, owner: "pat", repoUrl: "u", now, log: quiet });
  assert.equal(fake.issues.length, 1, "a second check rewrites, it does not open another");

  runs = [run(0.2, "success", 4), ...runs];
  await feedWatch({ gh: fake.gh, owner: "pat", repoUrl: "u", now, log: quiet });
  assert.equal(fake.issues[0].state, "closed");
  assert.match(fake.issues[0].comments[0], /Closed by the feed watch/);
});

test("a dry run reads but never writes", async () => {
  const now = at("2026-12-18T12:00:00Z");
  const fake = fakeGitHub({ runs: () => [], data: () => ({}) });
  const { alert } = await feedWatch({ gh: fake.gh, dryRun: true, now, log: () => {} });
  assert.equal(alert.kind, "down");
  assert.ok(fake.calls.every(c => c.startsWith("GET ")), fake.calls.join(", "));
});

test("the pacer runs the watch, may open issues, and can be drilled by hand", () => {
  const flow = readFileSync(new URL("../.github/workflows/refresh-pacer.yml", import.meta.url), "utf8");
  assert.match(flow, /issues: write/);
  assert.match(flow, /FEED_WATCH_DRILL: \$\{\{ inputs\.drill \}\}/);
  const loop = readFileSync(new URL("../scripts/pace-refresh.mjs", import.meta.url), "utf8");
  assert.match(loop, /feedWatch\(/);
  assert.match(loop, /dispatch\("freshness-sentinel\.yml"\)/);
  const sentinel = readFileSync(new URL("../.github/workflows/freshness-sentinel.yml", import.meta.url), "utf8");
  assert.match(sentinel, /--assignee "\$\{GITHUB_REPOSITORY_OWNER\}"/);
});
