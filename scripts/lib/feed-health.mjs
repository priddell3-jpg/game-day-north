/* Is the ESPN feed still feeding us? The judgement behind the feed watch
   (scripts/feed-watch.mjs), kept pure so the tests can pin it.

   Two different failures, which look different from here:

   DOWN: the refresh keeps failing, so nothing new is published. The build
   already refuses to publish a file with a league missing or thinned
   (fetch-data.mjs), which is right, but until now a run of failures told
   nobody: on 14-15 Nov 2026 MLB's off-season emptiness failed the build
   for about a day, and on 15-16 Sep ESPN's refusal of ranged requests
   failed it for 27 hours, caught only when the served file aged past the
   freshness sentinel's 11 hours. With the refresh pacer starting a run
   every 30 minutes in game hours and every 3 hours otherwise, three
   failures in a row, or no success for four hours, is never normal.

   CHANGED: the refresh succeeds, but ESPN has changed what it sends, so
   games stop moving to final or finals arrive without a score. The build
   cannot see that; the data can. Games that started 6 to 48 hours ago and
   are still not final are counted. One happens (a postponement); in 300
   committed files from Sep to Dec 2026 there was never more than one, so
   three, and a fifth of that window's games, means the feed changed. */

export const MAX_FAILS_IN_A_ROW = 3;
export const MAX_HOURS_WITHOUT_SUCCESS = 4;
export const STUCK_MIN = 3;
export const STUCK_SHARE = 0.2;

const H = 3600 * 1000;

/* runs: completed "Refresh fixtures" runs on main, any order, as
   {conclusion, startedAt (ms), id}. Cancelled runs were superseded by a
   newer one and say nothing either way. */
export function judgeRuns(runs, now) {
  const done = runs.filter(r => r.conclusion === "success" || r.conclusion === "failure")
    .sort((a, b) => b.startedAt - a.startedAt);
  let fails = 0;
  for (const r of done) { if (r.conclusion !== "failure") break; fails++; }
  const lastOk = done.find(r => r.conclusion === "success");
  const hoursSince = lastOk ? (now - lastOk.startedAt) / H : Infinity;
  const problems = [];
  if (fails >= MAX_FAILS_IN_A_ROW)
    problems.push(fails + " refresh runs in a row have failed.");
  if (hoursSince > MAX_HOURS_WITHOUT_SUCCESS)
    problems.push(lastOk
      ? "No refresh has succeeded for " + hoursSince.toFixed(1) + " hours."
      : "No successful refresh found in the recent runs.");
  return { down: problems.length > 0, problems, fails,
           lastOk: lastOk || null, lastFail: fails ? done[0] : null };
}

/* The build only ever writes final, live or scheduled (fetch-data.mjs):
   a postponed game stays "scheduled" and a suspended one "live". ESPN's
   own words survive in the label ("Postponed", "Canceled", "Suspended",
   "Delayed"), so those are set aside rather than counted as stuck; a
   snowed-out evening must not read as a broken feed. */
const SET_ASIDE = /postpon|cancel|suspend|delay|abandon|forfeit/i;

/* data: a data.json as committed. Judged at its own generated time, so an
   old file is not blamed for games that started after it was built (age
   is the freshness sentinel's business). */
export function judgeData(data) {
  const at = Date.parse((data && data.generated) || "");
  const fixtures = (data && Array.isArray(data.fixtures)) ? data.fixtures : [];
  if (!at || !fixtures.length)
    return { changed: true, problems: ["data.json has no generated stamp or no fixtures."], stuck: [], noScore: [] };
  const recent = fixtures.filter(f => f.start < at - 6 * H && f.start > at - 48 * H);
  const stuck = recent.filter(f => f.status !== "final" && !SET_ASIDE.test(f.label || ""));
  /* The parser's /FINAL|FULL_TIME|POST/ also reads ESPN's STATUS_POSTPONED
     as "final", with no score; the label sets those aside here too. */
  const noScore = recent.filter(f => f.status === "final" && !f.score && !SET_ASIDE.test(f.label || ""));
  const problems = [];
  if (stuck.length >= STUCK_MIN && stuck.length >= recent.length * STUCK_SHARE)
    problems.push(stuck.length + " of " + recent.length + " games that started 6 to 48 hours ago are still not final.");
  if (noScore.length >= STUCK_MIN)
    problems.push(noScore.length + " finished games have no score.");
  return { changed: problems.length > 0, problems, stuck, noScore, recent: recent.length, generated: data.generated };
}

/* The lines of a failed run's log worth reading: what the build printed
   just before it gave up. Timestamps and the routine "refused as a range"
   notices (handled since September) are dropped. */
export function errorLines(log, max = 12) {
  const lines = String(log || "").split(/\r?\n/)
    .map(l => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));
  const end = lines.findIndex(l => l.startsWith("##[error]"));
  if (end < 0) return [];
  return lines.slice(Math.max(0, end - 40), end + 1)
    .filter(l => l.trim() && !/refused as a range/.test(l) && !/^##\[(group|endgroup)\]/.test(l)
                 && !/^\[command\]/.test(l))
    .slice(-max);
}

/* The runbook section (docs/FEED-RUNBOOK.md) for what the failed run
   printed, or for a data problem. First match wins, most specific first. */
const CAUSES = [
  ["espn-unreachable", /no route to the sports API/],
  ["feed-truncated", /at the request ceiling/],
  ["requests-refused", /could not be fetched|HTTP (400|403|429)/],
  ["league-vanished", /collapsed between runs|looks like an upstream outage/],
  ["push-race", /\[rejected\]|failed to push|non-fast-forward/]
];
export function likelyCause({ runs, data, logLines = [] }) {
  if (runs && runs.down) {
    if (!runs.fails) return "refresh-not-running";
    const text = logLines.join("\n");
    for (const [cause, re] of CAUSES) if (re.test(text)) return cause;
    return "unknown";
  }
  if (data && data.changed) return "data-changed";
  return null;
}

/* One alert, rewritten in place. null when all is well. */
export function alertFor({ runs, data, drill = false }) {
  const problems = [...(runs ? runs.problems : []), ...(data ? data.problems : [])];
  if (drill) problems.unshift("This is a drill: the feed watch was run by hand with drill on. Nothing is wrong; the next check closes this.");
  if (!problems.length) return null;
  const kind = drill ? "drill" : (runs && runs.down) ? "down" : "changed";
  const title = {
    drill: "Feed watch DRILL — a deliberate test, not an outage",
    down: "ESPN feed: the refresh is failing",
    changed: "ESPN feed: the data has stopped looking right"
  }[kind];
  return { kind, title, problems };
}
