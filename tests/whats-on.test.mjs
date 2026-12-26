import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadFromPage } from "./helpers/page.mjs";

const SRC = readFileSync(new URL("../src/page.html", import.meta.url), "utf8");

test("the What's on strip contains no scores or carriers", () => {
  const at = SRC.indexOf("function railCard");
  const body = SRC.slice(at, SRC.indexOf("function renderRugbyPicker", at));
  assert.doesNotMatch(body, /scoreFor|resolveRights|dot-live|rail-meta|rail-row/);
  assert.match(body, /railStateLabel/);
  assert.match(body, /data-rail-game/);
});

test("finished games remain in What's on and are sorted instead of filtered", () => {
  const at = SRC.indexOf("function renderRail");
  const body = SRC.slice(at, SRC.indexOf("function railCard", at));
  assert.doesNotMatch(body, /!railFinished\(g, now\)/);
  assert.doesNotMatch(body, /4\*3600000/,
    "a completed personal event stays for the whole local day");
  assert.match(body, /railCompare/);
});

test("the rail is personal but independent of the competition filter", () => {
  const at = SRC.indexOf("function renderRail");
  const body = SRC.slice(at, SRC.indexOf("function railCard", at));
  assert.match(body, /whatsOnGames\(now,todayKey\)/);
  assert.doesNotMatch(body, /today=myGames\(\)/);
  const boundary = /function whatsOnGames\([\s\S]*?\n\}/.exec(SRC)[0];
  assert.match(boundary, /GAMES\.filter\(g=>isMine\(g\)/);
  assert.doesNotMatch(boundary, /hiddenComps/);
});

test("the fast-score boundary is exactly the personal What's On day", () => {
  globalThis.__wo = [
    {id:"today-mine", start:"today", mine:true},
    {id:"today-other", start:"today", mine:false},
    {id:"tomorrow-mine", start:"tomorrow", mine:true}
  ];
  const {whatsOnGames} = loadFromPage(["whatsOnGames"], `
    const GAMES = globalThis.__wo;
    const isMine = g => g.mine;
    const localKey = value => value;
    const ymd = () => "today";
  `);
  assert.deepEqual(whatsOnGames(0, "today").map(g=>g.id), ["today-mine"]);
});

test("a followed-race team qualifies without becoming a selected team", () => {
  const preamble = `
    const selected = new Set(["mine"]);
    const raceIncluded = new Set(["race"]);
    const rugbyOn = () => false;
    const tennisMine = () => false;
  `;
  const {followsTeam, inFollowedRace, isMine} = loadFromPage(
    ["followsTeam", "inFollowedRace", "isMine"], preamble);
  const game = {home:{id:"race"}, away:{id:"other"}};
  assert.equal(followsTeam(game.home), true);
  assert.equal(isMine(game), true);
  assert.equal(inFollowedRace(game), true);
});

test("live, upcoming, and final games are ordered into stable groups", () => {
  const preamble = `
    const TENNIS_SETTLED = {final:1, retired:1, walkover:1, canceled:1, postponed:1};
    const TENNIS_STATE = {final:{text:"Final"},unknown:{text:"Status unavailable"}};
    const stateOf = g => ({status:g.testState});
    const timeState = () => ({state:"set"});
    const fmtTime = ms => String(ms);
  `;
  const {railFinished, railState, railTime, railCompare, railStateLabel} = loadFromPage(
    ["railFinished", "railState", "railTime", "railCompare", "railStateLabel"], preamble);
  const games = [
    {id:"old-final", start:100, testState:"final"},
    {id:"later", start:500, testState:"scheduled"},
    {id:"live", start:300, testState:"live"},
    {id:"new-final", start:200, testState:"final"},
    {id:"sooner", start:400, testState:"scheduled"}
  ];
  games.sort((a,b)=>railCompare(a,b,350));
  assert.deepEqual(games.map(g=>g.id), ["live", "sooner", "later", "new-final", "old-final"]);
  assert.equal(railStateLabel(games[0],350), "Live");
  assert.equal(railStateLabel(games.at(-1),350), "Final");
  assert.equal(railFinished(games.at(-1),350), true);
  assert.equal(railState(games[1],350), "upcoming");
  assert.equal(railTime(games[1],350), "400");
});

test("every full schedule row carries a focusable jump destination", () => {
  const renderers = ["eventRow", "rugbyRow", "tennisRow", "gameRow"];
  for(const name of renderers){
    const at = SRC.indexOf("function "+name);
    const end = SRC.indexOf("\nfunction ", at + 10);
    const body = SRC.slice(at, end < 0 ? undefined : end);
    assert.match(body, /data-game-id=/, name+" must expose its destination");
    assert.match(body, /tabindex="-1"/, name+" must accept shortcut focus");
  }
});

test("tapping a matchup switches to the list and highlights its row", () => {
  const at = SRC.indexOf("function jumpToGame");
  const body = SRC.slice(at, SRC.indexOf('document.getElementById("rail").addEventListener', at));
  assert.match(body, /view!=="list"/);
  assert.match(body, /scrollIntoView/);
  assert.match(body, /rail-jump/);
  assert.match(body, /hiddenComps\.delete/,
    "a personal event hidden from the full schedule must be revealed before the jump");
});

test("the collapsed agenda only claims an empty day after a successful schedule load", () => {
  const now = Date.now();
  for (const live of [null, false, true]) {
    railUpdate(now, live ? now : 0, {live});
    const {railTitle, railCount, rail} = globalThis.__rail;
    assert.equal(railTitle.textContent, live ? "No games today" : "What’s on");
    assert.equal(railCount.textContent, live === false ? "Offline" : "");
    assert.match(rail.innerHTML, live ? /Nothing on today/ : live === false ? /Can't reach/ : /Loading/);
  }
});

test("loading placeholders are silent and yield to retry or the verified empty schedule", () => {
  const render = live => loadFromPage(["emptyState"],
    `const selected = new Set(["van-nhl"]), liveMode = ${live};`).emptyState();
  const pending = render(null);
  assert.match(pending, /role="status".*Loading schedule/);
  assert.equal(pending.match(/aria-hidden="true"/g)?.length, 3);
  assert.doesNotMatch(pending, /Nothing scheduled|emptyRetry/);
  assert.match(render(false), /id="emptyRetry"/);
  assert.match(render(true), /Nothing scheduled/);
});

// Run the rail with no games. Its freshness label belongs to the schedule,
// not the number of scores or the time of the most recent score poll.
function railUpdate(now, generated, {source="site", live=true, age=generated} = {}){
  const {renderRail} = loadFromPage(["renderRail", "scheduleUpdateLabel", "STALE_AFTER", "localKey", "pad", "ymd"], `
    const staticAt = ${generated}, dataAge = ${age}, liveMode = ${live};
    const staticSource = ${JSON.stringify(source)}, dataStale = false;
    const whatsOnGames = () => [], myGames = () => [];
    const elements = globalThis.__rail = {};
    const document = {getElementById(id){ return elements[id] ||= {setAttribute(){}}; }};
  `);
  renderRail(now);
  return globalThis.__rail.railUpdated.textContent;
}

test("Today's schedule label shows its generation time in the viewer's time zone", () => {
  assert.match(SRC, /<section class="whats-on"[^>]*>[^]*?id="railUpdated"/);
  const made = new Date(2026, 11, 25, 10, 15).getTime();
  const clock = new Intl.DateTimeFormat(undefined, {hour:"numeric",minute:"2-digit",timeZoneName:"short"});
  assert.equal(railUpdate(made + 60000, made), "Updated " + clock.format(made));
  assert.match(railUpdate(made + 60000, made, {source:"cache"}), /^Saved schedule/);
  assert.match(railUpdate(made + 60000, made, {source:"bundle"}), /^Saved schedule/);
});

test("last night's time needs a date and a twelve-hour-old schedule is labelled as old", () => {
  const made = new Date(2026, 11, 31, 23, 55).getTime();
  const stamp = new Intl.DateTimeFormat(undefined,
    {month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"});
  assert.equal(railUpdate(made + 10*60000, made), "Updated " + stamp.format(made));
  assert.equal(railUpdate(made + 12*3600000, made), "Older schedule · updated " + stamp.format(made));
});

test("a missing or future schedule and direct ESPN fallback never get an invented update time", () => {
  const now = Date.now();
  assert.equal(railUpdate(now, 0, {live:null}), "");
  for(const at of [0, NaN, now + 60000])
    assert.equal(railUpdate(now, at), "Schedule update time unavailable");
  assert.equal(railUpdate(now, now - 60000, {live:false}), "Schedule update time unavailable");
  assert.equal(railUpdate(now, now - 86400000, {age:now}), "Schedule update time unavailable");
});
