/* Team logos: ESPN names one for each team in its scoreboard, the data
   job carries it to the schedule file as a checked path, and the page
   shows it beside the team's name on a row and over it in the game
   window. Tennis players, cycling races and rugby sides have none. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadFromPage, styleText } from "./helpers/page.mjs";
import { loadFromBuild } from "./helpers/build.mjs";
import { TEAM_LOGOS, LOGO_BASE, logoPath } from "../scripts/lib/logos.mjs";

const read = p => readFileSync(new URL(p, import.meta.url), "utf8");
const fixture = n => JSON.parse(read("./fixtures/" + n));

const PREAMBLE = `
const TEAMS = {
  "van-nhl": {id:"van-nhl", home:"NHL", city:"Vancouver", name:"Canucks", abbr:"VAN", tz:"PT", color:"#00205B", comps:["NHL"]}
};
const allTeams = Object.values(TEAMS);`;
const page = loadFromPage(["esc", "norm", "feedKey", "staticTeam", "espnTeamObj", "logoPath", "noteLogo", "logoHtml", "logoPair", "LOGOS", "BAD_LOGOS"], PREAMBLE);

const SAMPLES = [
  ["https://a.espncdn.com/i/teamlogos/nhl/500/scoreboard/wsh.png", "nhl/500/scoreboard/wsh.png"],
  ["https://a.espncdn.com/i/teamlogos/soccer/500/349.png", "soccer/500/349.png"],
  ["https://a.espncdn.com/i/teamlogos/countries/500/ind.png", "countries/500/ind.png"],
  ["nba/500/scoreboard/okc.png", "nba/500/scoreboard/okc.png"],
  /* Anything that is not a plain PNG path under that one folder is dropped. */
  ["https://evil.example/i/teamlogos/nhl/500/wsh.png", ""],
  ["http://a.espncdn.com/i/teamlogos/nhl/500/wsh.png", ""],
  ["https://a.espncdn.com/i/teamlogos/../../secret.png", ""],
  ["https://a.espncdn.com/i/teamlogos/nhl/500/wsh.png?x=1&w=9999", ""],
  ["https://a.espncdn.com/i/teamlogos/nhl/500/wsh.svg", ""],
  ["javascript:alert(1)//a.png", ""],
  ["data:image/png;base64,AAAA", ""],
  ["//a.espncdn.com/i/teamlogos/nhl/500/wsh.png", ""],
  ["nhl/500/w\"sh.png", ""],
  ["wsh.png", ""],
  ["", ""], [null, ""], [undefined, ""], [42, ""]
];

test("a logo address is kept only as a plain PNG path under ESPN's team-logo folder", () => {
  for(const [given, want] of SAMPLES) assert.equal(logoPath(given), want, String(given));
  assert.equal(LOGO_BASE, "https://a.espncdn.com/i/teamlogos/");
});

test("the page and the data job apply the same check", () => {
  for(const [given] of SAMPLES) assert.equal(page.logoPath(given), logoPath(given), String(given));
});

test("the data job carries each team's logo from a real scoreboard, and nothing for a team without one", () => {
  const build = loadFromBuild(["parseEvent"]);
  const nhl = fixture("scoreboard-nhl-20261007.json").events[0];
  const f = build.parseEvent(nhl, "NHL");
  for(const side of [f.home, f.away]) assert.match(side.logo, /^nhl\/500\/scoreboard\/[a-z]+\.png$/);
  const epl = build.parseEvent(fixture("scoreboard-epl-20260920.json").events[0], "EPL");
  assert.match(epl.home.logo, /^soccer\/500\/\d+\.png$/);
  const intf = build.parseEvent(fixture("scoreboard-intf-20261003.json").events[0], "INTF");
  assert.match(intf.home.logo, /^countries\/500\/[a-z]+\.png$/, "a national side gets the flag ESPN names for it");

  const bare = JSON.parse(JSON.stringify(nhl));
  bare.competitions[0].competitors.forEach(c => { delete c.team.logo; });
  assert.equal("logo" in build.parseEvent(bare, "NHL").home, false, "no logo named, no logo field");
  const odd = JSON.parse(JSON.stringify(nhl));
  odd.competitions[0].competitors.forEach(c => { c.team.logo = "https://elsewhere.example/x.png"; });
  assert.equal("logo" in build.parseEvent(odd, "NHL").home, false, "an address somewhere else is not passed on");
  assert.equal(TEAM_LOGOS, true);
});

test("switching logos off writes none and tells the page", () => {
  const off = loadFromBuild(["parseEvent"], {TEAM_LOGOS: false});
  const f = off.parseEvent(fixture("scoreboard-nhl-20261007.json").events[0], "NHL");
  assert.equal("logo" in f.home, false);
  const job = read("../scripts/fetch-data.mjs");
  assert.match(job, /\.\.\.\(TEAM_LOGOS \? \{\} : \{logos:false\}\)/, "the file says logos:false");
  assert.match(read("../src/page.html"), /LOGOS\.on = r\.logos !== false;/, "and the page obeys it");
});

test("a team learns its logo from the schedule file and from ESPN directly", () => {
  const van = page.staticTeam({id:"van-nhl", name:"Vancouver Canucks", abbr:"VAN", logo:"nhl/500/scoreboard/van.png"}, "NHL");
  assert.equal(van.logo, "nhl/500/scoreboard/van.png", "a team the page already knows");
  const ghost = page.staticTeam({id:null, name:"Galatasaray", abbr:"GAL", logo:"soccer/500/432.png"}, "UCL");
  assert.equal(ghost.logo, "soccer/500/432.png", "and a club it only meets in the feed");
  assert.equal(page.staticTeam({id:null, name:"Bradford City", abbr:"BRD"}, "EFL").logo, undefined);
  /* A later fixture with no logo does not take away the one already known. */
  assert.equal(page.staticTeam({id:"van-nhl", name:"Vancouver Canucks", abbr:"VAN"}, "NHL").logo, "nhl/500/scoreboard/van.png");
  const live = page.espnTeamObj({displayName:"Detroit Red Wings", abbreviation:"DET", id:"5",
    logo:"https://a.espncdn.com/i/teamlogos/nhl/500/scoreboard/det.png"}, "NHL");
  assert.equal(live.logo, "nhl/500/scoreboard/det.png");
});

test("the logo is asked for at three times its size on screen, and is decorative", () => {
  const html = page.logoHtml({logo:"nhl/500/scoreboard/van.png"}, 26);
  assert.match(html, /^<img class="g-logo" src="https:\/\/a\.espncdn\.com\/combiner\/i\?img=\/i\/teamlogos\/nhl\/500\/scoreboard\/van\.png&amp;w=78&amp;h=78"/);
  assert.match(html, / alt="" width="26" height="26" loading="lazy" decoding="async">$/, "empty alt: the name is right beside it");
  assert.match(html, /data-logo="nhl\/500\/scoreboard\/van\.png"/);
  assert.match(page.logoHtml({logo:"soccer/500/364.png"}, 44, "sd-logo"), /class="g-logo sd-logo"[^>]*w=132&amp;h=132/);
});

test("no logo: none for a team without one, none once it failed to load, none when switched off", () => {
  assert.equal(page.logoHtml({name:"Bradford City"}, 22), "");
  assert.equal(page.logoHtml(null, 22), "");
  page.BAD_LOGOS.add("soccer/500/1.png");
  assert.equal(page.logoHtml({logo:"soccer/500/1.png"}, 22), "", "a file that would not load is not asked for again");
  page.LOGOS.on = false;
  assert.equal(page.logoHtml({logo:"nhl/500/scoreboard/van.png"}, 22), "");
  page.LOGOS.on = true;
});

test("rows and the game window draw the logo; tennis, cycling and rugby rows do not", () => {
  const src = read("../src/page.html");
  const body = name => new RegExp("function " + name + "\\([^)]*\\)\\{[\\s\\S]*?\\n\\}").exec(src)[0];
  assert.match(body("gameRow"), /const logos = logoPair\(o\.a, o\.b, 26\);/);
  assert.match(body("gameRow"), /\(logo\?" has-logo":""\)/);
  assert.match(body("gameDetail"), /const logos = logoPair\(o\.a, o\.b, 44, "sd-logo"\);/);
  for(const fn of ["tennisRow", "eventRow", "rugbyRow", "tennisDetail", "eventDetail"])
    assert.doesNotMatch(body(fn), /logoHtml|logoPair/, fn);
});

test("when only one side has a logo the other gets an empty box, so the names stay level", () => {
  const van = {logo:"nhl/500/scoreboard/van.png"}, none = {name:"Bradford City"};
  const [a, b] = page.logoPair(van, none, 26);
  assert.match(a, /^<img class="g-logo"/);
  assert.equal(b, '<span class="g-logo" aria-hidden="true"></span>');
  assert.deepEqual(page.logoPair(none, none, 26), ["", ""], "neither side has one: nothing is drawn and the row keeps its old height");
  assert.equal(page.logoPair(none, van, 44, "sd-logo")[0], '<span class="g-logo sd-logo" aria-hidden="true"></span>');
  assert.match(styleText(), /\.g-logo\{display:inline-block;width:22px;height:22px/, "the empty box holds its size like the image does");
});

test("a logo that fails to load is blanked in place, not left as a broken image", () => {
  const src = read("../src/page.html");
  assert.match(src, /document\.addEventListener\("error", e => \{[\s\S]*?BAD_LOGOS\.add\(el\.getAttribute\("data-logo"\)\);\s*el\.style\.visibility = "hidden";\s*\}, true\);/,
    "error events do not bubble, so the listener is on the capture phase; the box keeps its space");
});

test("on a phone the logo sits over the name, both centred", () => {
  const css = styleText();
  assert.match(css, /\.game\.matchup \.g-team\{display:flex;flex-direction:column;align-items:center/, "the name's own column, which the logo joins");
  assert.match(css, /\.game\.matchup \.g-team\.has-logo\{gap:3px;padding-top:12px\}/, "air between the time-and-league line and the logo");
  assert.match(css, /\.game\.matchup \.g-logo\{width:26px;height:26px;margin:0\}/);
  assert.doesNotMatch(css, /row-reverse/, "no side-by-side leftovers");
  assert.match(css, /\.g-logo\{display:inline-block;width:22px;height:22px;object-fit:contain;flex:none/, "beside the name on a wide screen");
  assert.match(css, /\.sd-logo\{width:44px;height:44px/);
  assert.match(css, /:root\[data-theme="dark"\] \.g-logo\{filter:drop-shadow/, "a dark logo keeps an edge on a dark background");
});

test("only ESPN's image server may be loaded as an image, and the privacy policy names it", () => {
  const build = read("../build.js");
  assert.match(build, /"img-src 'self' data: https:\/\/a\.espncdn\.com"/);
  const privacy = read("../privacy.html");
  assert.match(privacy, /<code>a\.espncdn\.com<\/code><\/td><td>The team logos shown beside team names<\/td>/);
});
