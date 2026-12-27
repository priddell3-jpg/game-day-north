import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadFromPage, styleText } from "./helpers/page.mjs";

/* The board's matchup rows, as chosen on the phone trial (PR #75): side
   by side, away first and home second with "at" between in every sport ("LA at
   New York"), no
   three-letter badge beside a name that already says it, and the score
   between the two names. */

const SRC = readFileSync(new URL("../src/page.html", import.meta.url), "utf8");
const P = loadFromPage(["SOCCER", "esc", "fullName", "orderedTeams", "scoreFor", "teamNameHtml", "midScore"]);
const team = (id, comp, city, name, more = {}) => ({id, home:comp, city, name, abbr:id.toUpperCase(), color:"#123", ...more});
const VAN = team("van", "NHL", "Vancouver", "Canucks"), DET = team("det", "NHL", "Detroit", "Red Wings");
const LIV = team("liv", "EPL", "Liverpool", "Liverpool");
const BRU = {id:"feed:UCL:BRU", home:"UCL", city:"Club Brugge", name:"Club Brugge", abbr:"BRU", full:true};

test("every sport is written away first, home second, at between", () => {
  for(const g of [{comp:"NHL", away:VAN, home:DET}, {comp:"UCL", away:LIV, home:BRU},
                  {comp:"RUGBY", rugby:true, away:{name:"Canada"}, home:{name:"Wales"}}]){
    const o = P.orderedTeams(g);
    assert.equal(o.a, g.away); assert.equal(o.b, g.home);
    assert.equal(o.sep, "at"); assert.equal(o.flip, true);
  }
});

test("the score is printed the same way round as the names", () => {
  // score is held [home, away]: Liverpool won 3-0 at Brugge
  assert.deepEqual(P.scoreFor({comp:"UCL", away:LIV, home:BRU}, {score:[0, 3]}), [3, 0]);
});

test("every club is written the same way, by its full name", () => {
  assert.equal(P.teamNameHtml(VAN, "NHL"), '<span class="g-name">Vancouver Canucks</span>');
  assert.equal(P.teamNameHtml(DET, "NHL"), '<span class="g-name">Detroit Red Wings</span>');
  assert.equal(P.teamNameHtml(team("van-mls", "MLS", "Vancouver", "Whitecaps FC", {display:"Vancouver Whitecaps"}), "MLS"),
    '<span class="g-name">Vancouver Whitecaps</span>');
  assert.equal(P.teamNameHtml(LIV, "EPL"), '<span class="g-name">Liverpool</span>');
  assert.equal(P.teamNameHtml(BRU, "UCL"), '<span class="g-name">Club Brugge</span>');
  assert.equal(P.teamNameHtml(null, "NHL"), '<span class="g-name">TBD</span>');
  assert.doesNotMatch(SRC, /class="g-city"/, "no small city line for some clubs and not others");
  assert.match(styleText(), /\.game\.matchup \.g-name\{display:block;text-wrap:balance/, "a long name wraps onto even lines");
});

test("the middle score marks the winner of a final, nobody in a draw or a live game", () => {
  assert.match(P.midScore([4, 3], false, true), /<b class="win">4<\/b><i>&ndash;<\/i><b>3<\/b>/);
  assert.match(P.midScore([1, 2], false, true), /<b>1<\/b><i>&ndash;<\/i><b class="win">2<\/b>/);
  assert.doesNotMatch(P.midScore([1, 1], false, true), /win/);
  assert.doesNotMatch(P.midScore([2, 1], true, false), /win/);
  assert.match(P.midScore([2, 1], true, false), /class="mid-score live"/);
});

test("a game row carries no three-letter badge", () => {
  const body = SRC.slice(SRC.indexOf("function gameRow("), SRC.indexOf("\n}\n", SRC.indexOf("function gameRow(")));
  assert.doesNotMatch(body, /crest\(/);
  const rugby = SRC.slice(SRC.indexOf("function rugbyRow("), SRC.indexOf("\n}\n", SRC.indexOf("function rugbyRow(")));
  assert.doesNotMatch(rugby, /crest\(/);
});

test("on a phone every matchup row is side by side, never wrapped by name length", () => {
  const css = styleText();
  const phone = css.slice(css.lastIndexOf("Side by side on a phone"));
  assert.match(phone, /\.game\.matchup \.g-teams\{display:grid;grid-template-columns:minmax\(0,1fr\) auto minmax\(0,1fr\)/);
  assert.match(phone, /\.game\.matchup\{display:flex;flex-wrap:wrap/);
  assert.match(phone, /\.game\.matchup \.g-match\{display:contents\}/);
  assert.match(phone, /\.game\.matchup \.g-teams\{order:5;flex:1 0 100%\}/, "the teams always get a line of their own");
  assert.match(phone, /\.game\.matchup \.g-time\{order:1[^}]*\}\s*\.game\.matchup \.g-meta\{order:2/, "the league sits beside the time");
  assert.match(phone, /\.game\.matchup \.g-watch\{order:6;flex:1 0 100%/, "where to watch has the bottom line to itself");
  assert.match(phone, /\.game\.matchup\.scored \.score-line\{display:none\}/);
  assert.match(css, /\.mid-score\{display:none\}/, "wider screens keep their score cell");
});

test("the phone row is the simple one: no countdown, no records, no venue", () => {
  const css = styleText();
  const phone = css.slice(css.lastIndexOf("Side by side on a phone"));
  assert.match(phone, /\.game\.matchup \.g-rec\{display:none\}/, "records move to the window");
  assert.match(phone, /\.game\.matchup\.is-sched \.g-score\{display:none\}/, "no countdown before a game");
  assert.match(phone, /\.game\.matchup \.g-meta > :not\(\.lg-tag\):not\(\.conf-note\):not\(\.wj-round\)\{display:none\}/,
    "the league tag, a stale-schedule warning and a World Juniors knockout round stay; venue, stage and series move");
  assert.doesNotMatch(phone, /\.g-watch\{display:none/, "where to watch stays on the row");
});

test("the window opens from the row, closes on Escape first, and stays current", () => {
  assert.match(SRC, /const row = e\.target\.closest\("\.game\[data-game-id\]"\);\s*if\(row\) openGame\(/);
  assert.match(SRC, /if\(e\.target\.closest\("button, a, summary, input, select, label"\)\) return;/, "a row's own buttons keep their jobs");
  assert.match(SRC, /if\(e\.key!=="Escape"\) return;\s*if\(sheetGame\)\{ closeGame\(\); return; \}/);
  assert.match(SRC, /if\(sheetGame\) paintSheet\(\);/, "a re-render repaints the open window");
  assert.match(SRC, /role="dialog" aria-modal="true" aria-labelledby="sheetTitle"/);
  assert.match(styleText(), /\.sd-close\{[^}]*width:44px;height:44px/, "a 44px close target");
});

test("the condensed row keeps the save button's 44px target", () => {
  const css = styleText();
  const phone = css.slice(css.lastIndexOf("Side by side on a phone"));
  assert.match(css, /\.bell\{grid-area:bell;[^}]*width:44px;height:44px/, "mobile tap area");
  assert.match(phone, /\.game\.matchup\{[^}]*position:relative/, "each row anchors its own bookmark");
  assert.match(phone, /\.game\.matchup \.bell\{position:absolute;top:0;right:1px\}/, "long labels cannot displace the button");
  assert.match(phone, /\.game\.matchup \.hidden-score\{min-height:44px/, "reveal remains easy to tap");
  assert.doesNotMatch(phone, /\.bell\{[^}]*(width|height):\s*(?!44)\d/);
});

test("disputed kickoff times stack below the primary time clear of the bookmark", () => {
  const css = styleText();
  const phone = css.slice(css.lastIndexOf("Side by side on a phone"));
  const time = /\.game\.matchup \.g-time\{order:1;([^}]*)\}/.exec(phone)[1];
  assert.match(time, /flex-direction:column/);
  assert.match(time, /max-width:calc\(100% - 33px\)/, "reserve the full button area including the row gutter");
  assert.match(time, /overflow-wrap:anywhere/);
});

test("the team row starts below the save and reveal targets on mobile", () => {
  const css = styleText();
  const phone = css.slice(css.lastIndexOf("Side by side on a phone"));
  const rule = /\.game\.matchup\{display:flex;[^}]*gap:(\d+)px [^;]*;padding:(\d+)px/.exec(phone);
  const time = /\.game\.matchup \.g-time\{order:1;[^}]*min-height:(\d+)px/.exec(phone);
  const teams = /\.game\.matchup \.g-teams\{display:grid;[^}]*padding:(\d+)px/.exec(phone);
  const top = Number(rule[2]) + Number(time[1]) + Number(rule[1]) + Number(teams[1]);
  assert.ok(top >= 44 && top <= 48, "clear a full tap target without an extra band of padding");
});
