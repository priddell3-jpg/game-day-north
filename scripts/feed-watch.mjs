/* The feed watch: asks GitHub how the last refreshes went and reads the
   committed data.json, judges both with scripts/lib/feed-health.mjs, and
   keeps one issue labelled "feed-down" open, assigned to the repository
   owner (so GitHub emails them), for as long as something is wrong. It
   closes the issue itself once things look right again.

   Called every 15 minutes by the refresh pacer. Can also be run by hand:
     GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo node scripts/feed-watch.mjs --dry-run
   prints the verdict and touches nothing. */
import { judgeRuns, judgeData, errorLines, alertFor, likelyCause } from "./lib/feed-health.mjs";
import { makeGh } from "./lib/gh-api.mjs";

export const LABEL = "feed-down";

async function lastFailureLog(gh, run) {
  try {
    const { jobs } = await gh("/actions/runs/" + run.id + "/jobs");
    const job = (jobs || []).find(j => j.conclusion === "failure") || (jobs || [])[0];
    if (!job) return [];
    return errorLines(await gh("/actions/jobs/" + job.id + "/logs", { raw: true }));
  } catch (e) { return ["(could not read the run's log: " + e.message.slice(0, 120) + ")"]; }
}

export function issueBody(alert, { runs, data, logLines, repoUrl, checkedAt }) {
  const out = [];
  if (alert.kind === "drill") out.push("> ### 🧪 This is a drill. No outage happened.", "");
  const cause = alert.kind === "drill" ? null : likelyCause({ runs, data, logLines });
  const book = repoUrl + "/blob/main/docs/FEED-RUNBOOK.md";
  if (cause) out.push("**Likely cause: `" + cause + "`.** What to do, and who does it: [runbook, " + cause + "](" + book + "#" + cause + ")", "");
  out.push("**What the feed watch saw**", "", ...alert.problems.map(p => "- " + p), "");
  if (runs) {
    out.push("| | |", "|---|---|",
      "| Checked | `" + checkedAt + "` |",
      "| Last successful refresh | " + (runs.lastOk ? "[" + new Date(runs.lastOk.startedAt).toISOString() + "](" + repoUrl + "/actions/runs/" + runs.lastOk.id + ")" : "none in the recent runs") + " |",
      "| Failures in a row | " + runs.fails + (runs.lastFail ? " (latest: [run](" + repoUrl + "/actions/runs/" + runs.lastFail.id + "))" : "") + " |",
      "| data.json built | `" + ((data && data.generated) || "unknown") + "` |", "");
  }
  if (logLines && logLines.length)
    out.push("**What the last failed run said before it stopped**", "", "```", ...logLines, "```", "");
  if (data && data.stuck && data.stuck.length && data.changed)
    out.push("**Games still not final** (first 10)", "",
      ...data.stuck.slice(0, 10).map(f => "- " + f.comp + " · " + (f.away && f.away.name) + " at " + (f.home && f.home.name)
        + " · started " + new Date(f.start).toISOString() + " · status `" + f.status + "`"), "");
  out.push("**What visitors see meanwhile:** the last good data.json stays published (the build never",
    "publishes a file with a league missing). Once that file is 90 minutes old the page also asks",
    "ESPN directly for anything in progress, and after 12 hours it says it is showing an older schedule.",
    "",
    "**Where to look:** the failed run's log (linked above) names the league and the reason. Every",
    "fix, by cause, with who does it and which need Pat's yes: [docs/FEED-RUNBOOK.md](" + book + ").",
    "",
    "This issue is rewritten on every check and closes itself once refreshes succeed and the data looks right.");
  return out.join("\n") + "\n";
}

export async function feedWatch({ gh, owner, repoUrl, drill = false, dryRun = false, now = Date.now(), log = console.log }) {
  const { workflow_runs } = await gh("/actions/workflows/refresh-data.yml/runs?branch=main&status=completed&per_page=30");
  const runs = judgeRuns((workflow_runs || []).map(r => ({
    id: r.id, conclusion: r.conclusion, startedAt: Date.parse(r.run_started_at || r.created_at) })), now);
  let data = null;
  try {
    data = judgeData(JSON.parse(await gh("/contents/data.json?ref=main",
      { raw: true, headers: { Accept: "application/vnd.github.raw+json" } })));
  } catch (e) { data = { changed: true, problems: ["The committed data.json could not be read: " + e.message.slice(0, 160)] }; }
  const alert = alertFor({ runs, data, drill });
  const verdict = alert ? alert.kind + ": " + alert.problems.join(" ") : "ok";
  if (dryRun) { log("feed watch (dry run): " + verdict); return { alert, runs, data }; }

  const open = await gh("/issues?labels=" + LABEL + "&state=open&per_page=1");
  const issue = open && open[0];
  if (alert) {
    const logLines = runs.lastFail ? await lastFailureLog(gh, runs.lastFail) : [];
    const body = issueBody(alert, { runs, data, logLines, repoUrl, checkedAt: new Date(now).toISOString() });
    if (issue) {
      await gh("/issues/" + issue.number, { method: "PATCH", body: JSON.stringify({ title: alert.title, body }) });
      log("feed watch: updated #" + issue.number + " (" + verdict + ")");
    } else {
      await gh("/labels", { method: "POST", body: JSON.stringify({ name: LABEL, color: "B60205",
        description: "The ESPN feed has stopped refreshing or changed shape" }) }).catch(() => {});
      const create = assignees => gh("/issues", { method: "POST", body: JSON.stringify({
        title: alert.title, body, labels: [LABEL], assignees }) });
      /* Assigning is what makes GitHub email the owner, but an owner that
         cannot be assigned (an organisation, say) makes GitHub refuse the
         whole issue. An unassigned alert beats none. */
      const made = await create(owner ? [owner] : []).catch(e => {
        if (e.status === 422 && owner) { log("feed watch: could not assign " + owner + "; opening unassigned"); return create([]); }
        throw e;
      });
      log("feed watch: opened #" + made.number + " (" + verdict + ")");
    }
  } else if (issue) {
    await gh("/issues/" + issue.number + "/comments", { method: "POST", body: JSON.stringify({
      body: "Closed by the feed watch: refreshes are succeeding and the data looks right again"
        + (runs.lastOk ? " (last good run " + new Date(runs.lastOk.startedAt).toISOString() + ")" : "") + "." }) });
    await gh("/issues/" + issue.number, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "completed" }) });
    log("feed watch: closed #" + issue.number);
  } else log("feed watch: ok");
  return { alert, runs, data };
}

if (import.meta.url === "file://" + process.argv[1]) {
  const repo = process.env.GITHUB_REPOSITORY;
  await feedWatch({ gh: makeGh(repo, process.env.GITHUB_TOKEN), owner: repo.split("/")[0],
    repoUrl: "https://github.com/" + repo, dryRun: process.argv.includes("--dry-run"),
    drill: process.env.FEED_WATCH_DRILL === "true" });
}
