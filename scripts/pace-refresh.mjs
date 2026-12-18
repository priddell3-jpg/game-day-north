/* The refresh pacer's loop. Runs inside .github/workflows/refresh-pacer.yml
   for a bit under GitHub's six-hour job limit, starting "Refresh fixtures"
   whenever scripts/lib/pace.mjs says one is due, then starts the next
   pacer run so there is always one awake. Needs GITHUB_TOKEN with
   actions: write and GITHUB_REPOSITORY. */
import { nextRefresh, runMode } from "./lib/pace.mjs";

const REPO = process.env.GITHUB_REPOSITORY;
const TOKEN = process.env.GITHUB_TOKEN;
const REF = process.env.PACER_REF || "main";
const LIFETIME_MS = Number(process.env.PACER_LIFETIME_MIN || 330) * 60 * 1000;
const TICK_MS = 5 * 60 * 1000;
const started = Date.now();

async function gh(path, init = {}) {
  const res = await fetch("https://api.github.com/repos/" + REPO + path, {
    ...init,
    headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + TOKEN,
      "X-GitHub-Api-Version": "2022-11-28", ...(init.headers || {}) }
  });
  if (!res.ok) throw new Error((init.method || "GET") + " " + path + " → " + res.status + " " + await res.text());
  return res.status === 204 ? null : res.json().catch(() => null);
}

const dispatch = (workflow, inputs) => gh("/actions/workflows/" + workflow + "/dispatches", {
  method: "POST", body: JSON.stringify({ ref: REF, ...(inputs ? { inputs } : {}) })
});

/* What has already run, so a pacer that has just taken over does not fire a
   full refresh that ran ten minutes ago. Failed runs are skipped: a refresh
   that failed is still due, and only main counts: a branch push runs the
   build too but publishes nothing. */
async function history() {
  const { workflow_runs: runs } = await gh("/actions/workflows/refresh-data.yml/runs?branch=main&per_page=50");
  let lastFull = null, lastAny = null;
  for (const r of runs) {
    if (r.conclusion && r.conclusion !== "success") continue;
    const t = Date.parse(r.run_started_at || r.created_at);
    lastAny = Math.max(lastAny ?? 0, t);
    if (runMode(r.display_title) === "full") lastFull = Math.max(lastFull ?? 0, t);
  }
  return { lastFull, lastAny };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

while (Date.now() - started < LIFETIME_MS) {
  try {
    const { lastFull, lastAny } = await history();
    const mode = nextRefresh({ now: Date.now(), lastFull, lastAny });
    if (mode) {
      await dispatch("refresh-data.yml", { mode });
      console.log(new Date().toISOString(), "started a", mode, "refresh");
    }
  } catch (e) {
    /* One failed API call is not worth ending the relay over. */
    console.log(new Date().toISOString(), "tick failed:", e.message);
  }
  await sleep(TICK_MS);
}

await dispatch("refresh-pacer.yml");
console.log(new Date().toISOString(), "handed over to the next pacer run");
