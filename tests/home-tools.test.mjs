import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadFromPage, styleText, ruleFor } from "./helpers/page.mjs";

const SRC = readFileSync(new URL("../src/page.html", import.meta.url), "utf8");
const CSS = styleText();

test("the title opens a compact setup menu and the view is one switch", () => {
  const header = /<header class="topbar">[\s\S]*?<\/header>/.exec(SRC)[0];
  assert.match(header, /id="appMenuToggle"[^>]*aria-expanded="false"/);
  assert.match(header, /id="appMenu"[^>]*role="menu"[^>]*hidden/);
  assert.match(header, /id="teamsToggle"[^>]*role="menuitem"/);
  assert.match(header, /id="servicesToggle"[^>]*role="menuitem"/);
  assert.match(header, /id="viewToggle"/);
  assert.match(header, /id="setupDone"[^>]*hidden/);
  assert.doesNotMatch(header, /id="v-list"|id="v-cal"/);
});

test("team and service setup become a focused screen with Done in the header", () => {
  assert.match(CSS, /\.setup-mode \.whats-on,\.setup-mode main\{display:none\}/);
  assert.match(CSS, /\.setup-mode \.drawer\{[^}]*min-height:calc\(100dvh/);
  assert.match(CSS, /\.top-actions>\[hidden\]\{display:none\}/);
  const at = SRC.indexOf("function showDrawer");
  const body = SRC.slice(at, SRC.indexOf("const openDrawer", at));
  assert.match(body, /document\.body\.classList\.toggle\("setup-mode",setupOpen\)/);
  assert.match(body, /getElementById\("scoreToggle"\)\.setAttribute\("hidden"/);
  assert.match(body, /getElementById\("viewToggle"\)\.setAttribute\("hidden"/);
  assert.match(body, /setupDone\.removeAttribute\("hidden"\)/);
  assert.match(SRC, /setupDone\.addEventListener\("click",\(\)=>\{ showDrawer\(null\)/);
});

test("followed tennis is removable from the top Following summary", () => {
  const at = SRC.indexOf("function renderDrawer");
  const body = SRC.slice(at, SRC.indexOf("/* Tennis, as a sport", at));
  assert.match(body, /<b>Following<\/b>/);
  assert.match(body, /data-tennis-off/);
  const listenerAt = SRC.indexOf('document.getElementById("teamGroups").addEventListener');
  const listener = SRC.slice(listenerAt, SRC.indexOf('const race=', listenerAt));
  assert.match(listener, /tennisTours\.clear\(\)/);
  assert.match(listener, /tennisEvents\.clear\(\)/);
});

test("What's On is shaded as a distinct region in the normal view", () => {
  const rule = ruleFor(CSS, ".whats-on");
  assert.match(rule, /color-mix\(in srgb,var\(--ground\) 94%,var\(--ink\) 6%\)/);
  assert.match(rule, /border-bottom:1px solid var\(--line-strong\)/);
});

test("the home strip adapts to the controls that actually exist", () => {
  const at = SRC.indexOf("function renderHomeTools");
  const body = SRC.slice(at, SRC.indexOf("function renderList", at));
  assert.deepEqual([...body.matchAll(/tools\.push\(\{kind:"(\w+)"/g)].map(m=>m[1]), ["results","races","standings","news"]);
  assert.match(body, /if\(race\) tools\.push/);
  assert.match(body, /if\(results\) tools\.push/);
  assert.match(body, /--tool-count:'\+tools\.length/);
  assert.match(body, /kind:"standings",label:"Standings"/);
  assert.match(body, /renderFilters\(true\).*renderResults\(/);
  assert.match(body, /kind:"races",label:"In the Race"/);
  assert.match(body, /kind:"results",label:"Results"/);
});

test("no active race means no race control", () => {
  const at = SRC.indexOf("function homeRaceState");
  const body = SRC.slice(at, SRC.indexOf("function toggleHomeTool", at));
  assert.match(body, /!showScores\) return null/);
  /* With no card left the control goes, unless races were hidden: then
     it stays as the way back to Customize. */
  assert.match(body, /if\(!cards\.length\)\{[\s\S]*?racesHidden\(now\)[\s\S]*?: null;/);
});

test("multiple races get a compact selector and a plus count", () => {
  const homeAt = SRC.indexOf("function homeRaceState");
  const home = SRC.slice(homeAt, SRC.indexOf("function toggleHomeTool", homeAt));
  assert.match(home, /cards\.length>1 \? " \\u00b7 \+"\+\(cards\.length-1\)/);
  const racesAt = SRC.indexOf("function renderRaces");
  const races = SRC.slice(racesAt, SRC.indexOf("/* ---------- rights table", racesAt));
  assert.match(races, /cards\.length>1/);
  assert.match(races, /data-race-select/);
  assert.match(races, /raceCardHtml\(chosen, now\)/);
});

test("opening one home control closes the other panels and remembers race/results", () => {
  const at = SRC.indexOf("function toggleHomeTool");
  const body = SRC.slice(at, SRC.indexOf("function renderHomeTools", at));
  assert.match(body, /standingsOpen=kind==="standings" && !was/);
  assert.match(body, /resetStandingsFilters\(\)/);
  assert.match(body, /newsOpen=kind==="news" && !was/);
  assert.match(body, /racesOpen=kind==="races" && !was/);
  assert.match(body, /resultsOpen=kind==="results" && !was/);
  assert.match(body, /LS\.set\(RACES_OPEN_KEY,racesOpen\)/);
  assert.match(body, /LS\.set\(RESULTS_OPEN_KEY,resultsOpen\)/);
});

test("recent results reuses full schedule cards inside its inline panel", () => {
  const at = SRC.indexOf("function renderResults");
  const body = SRC.slice(at, SRC.indexOf("/* ---------- Race", at));
  assert.match(body, /daySection\(k, gs, now, todayKey\)/);
  assert.match(body, /if\(compact\) return '<div class="results-in">'/);
});

test("the tennis explanation sits beside the first tennis day", () => {
  const at = SRC.indexOf("function renderList");
  const body = SRC.slice(at, SRC.indexOf("const MONTHS", at));
  assert.match(body, /let tennisHelp=tennisNote\(\)/);
  assert.match(body, /gs\.some\(g=>g\.tennis\)/);
  assert.ok(body.indexOf("tennisHelp") < body.indexOf("daySection(k, gs"));
});

test("live emphasis is strongest in What's On and quiet in the full card", () => {
  assert.match(ruleFor(CSS, ".rail-card.live"), /var\(--live-soft\)/);
  assert.match(ruleFor(CSS, ".rail-live"), /background:var\(--live\)/);
  const game = ruleFor(CSS, ".game.is-live");
  assert.match(game, /var\(--live-soft\) 34%/);
  assert.match(game, /border-left-color:transparent/);
});

test("a schedule hidden by sport filters has a way back even with Results closed", () => {
  const now=Date.now();
  const render=(mine, day)=>{
    const {renderList}=loadFromPage(["renderList"],`
      const DAY=86400000, hiddenComps=new Set(["NHL"]);
      const GAMES=[{comp:"NHL",start:${now}+DAY*${day},listed:true}];
      const myGames=()=>[], isMine=()=>${mine};
      const welcomeBanner=()=>"", renderHomeTools=()=>"tools", emptyState=()=>"empty";
    `);
    return renderList(now, "today");
  };
  assert.match(render(true,1),/data-comps-all="show">Show all sports/);
  assert.equal(render(false,1),"toolsempty","another team's schedule is not recoverable by clearing filters");
  assert.equal(render(true,-1),"toolsempty","there is only history to show");
});
