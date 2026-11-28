/* Team logos.

   ESPN's scoreboard names a logo for every team it lists, on its image
   server. The schedule file carries only the part of that address after
   /i/teamlogos/ ("nhl/500/scoreboard/van.png"), and only when it has
   exactly that shape: a logo address is something another server said,
   and the page puts it in an <img>, so nothing that is not a plain PNG
   path under that one folder gets through. The page holds the same check
   (logoPath in src/page.html) for the addresses it reads from ESPN
   directly; tests/logos.test.mjs keeps the two in step.

   TEAM_LOGOS is the switch. Set it to false and the next data refresh
   writes no logo paths and tells every installed app to stop showing the
   ones it already has, without an app update. */
export const TEAM_LOGOS = true;
export const LOGO_BASE = "https://a.espncdn.com/i/teamlogos/";

export function logoPath(v){
  let s = String(v == null ? "" : v).trim();
  if(s.startsWith(LOGO_BASE)) s = s.slice(LOGO_BASE.length);
  else if(/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith("/")) return "";
  return /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*){1,4}\.png$/i.test(s) ? s : "";
}
