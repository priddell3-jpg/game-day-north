/* When the refresh pacer should start a refresh, and which kind.

   GitHub's own scheduler lands the three-hourly "Refresh fixtures" cron
   about twice a day (11 hours apart on average in Dec 2026, 26 at worst).
   The pacer (.github/workflows/refresh-pacer.yml) is one long-running job
   that stays awake and starts the refresh itself through workflow_dispatch,
   which GitHub runs within about a minute. This file is the whole of its
   judgement, kept pure so the tests can pin it. */

export const FULL_EVERY_MS = 3 * 60 * 60 * 1000;   // the plan all along
export const TODAY_EVERY_MS = 30 * 60 * 1000;      // during game hours only
/* Eastern hours when a "today" refresh is worth a commit (and a deploy):
   noon to 1 a.m. covers European football at the early end and West Coast
   finals at the late one. Outside them only the three-hourly full runs. */
export const GAME_HOURS = { from: 12, to: 1 };

const etHour = now => Number(new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(now));

export function inGameHours(now) {
  const h = etHour(now);
  return GAME_HOURS.from <= GAME_HOURS.to
    ? h >= GAME_HOURS.from && h < GAME_HOURS.to
    : h >= GAME_HOURS.from || h < GAME_HOURS.to;
}

/* lastFull / lastAny: start times (ms) of the most recent full refresh and
   of the most recent refresh of either kind, or null if none is known.
   Returns "full", "today" or null (nothing due). */
export function nextRefresh({ now, lastFull, lastAny }) {
  if (lastFull == null || now - lastFull >= FULL_EVERY_MS) return "full";
  const last = Math.max(lastFull, lastAny ?? lastFull);
  if (inGameHours(now) && now - last >= TODAY_EVERY_MS) return "today";
  return null;
}

/* Which mode a "Refresh fixtures" run was, from its title. The workflow's
   run-name writes it as "Refresh fixtures (full)" / "(today)"; runs from
   before that line existed have other titles and are treated as full,
   which is what every one of them was. */
export const runMode = title => /\(today\b/.test(title || "") ? "today" : "full";
