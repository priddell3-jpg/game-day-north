import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadFromPage } from "./helpers/page.mjs";
import { declarationOf } from "../scripts/lib/page-code.mjs";

const {leagueTable} = loadFromPage(["leagueTable"]);
// This snapshot has a full season-matched table for every supported league, including MLB.
const {tables} = JSON.parse(readFileSync(new URL("./fixtures/data-2026-10-19.json", import.meta.url), "utf8"));
const groups = comp => tables.filter(g => g.comp === comp);

test("the initial standings include every team exactly once, including clubs without a local id", () => {
  const counts = {NHL:32, NBA:30, NFL:32, MLB:30, MLS:30, EPL:20, LALIGA:20, SERIEA:20, BUNDES:18, LIGUE1:18, UCL:36};
  for(const [comp, count] of Object.entries(counts)){
    const source = groups(comp), before = JSON.stringify(source);
    const table = leagueTable(source);
    assert.equal(table.rows.length, count, comp);
    assert.equal(new Set(table.rows.map(r => r.tid)).size, count, comp);
    assert.equal(table.conference, "");
    assert.equal(table.division, "");
    assert.ok(table.rows.every(r => r.value !== "—"), comp);
    assert.equal(JSON.stringify(source), before, "local team records keep the original positions");
  }
});

test("NHL filters narrow the league to a conference, then to a division, with new local positions", () => {
  const nhl = groups("NHL");
  const league = leagueTable(nhl);
  assert.deepEqual(league.conferences, ["Eastern","Western"]);
  assert.deepEqual(league.divisions, ["Atlantic","Metropolitan","Central","Pacific"]);
  for(const [i,row] of league.rows.entries()){
    assert.equal(row.value, 2*row.w + row.otl);
    const prev = league.rows[i-1];
    if(prev) assert.ok(row.value <= prev.value);
    assert.equal(row.pos, prev && prev.value === row.value ? prev.pos : i+1);
  }
  const west = leagueTable(nhl, "Western");
  assert.equal(west.rows.length, 16);
  assert.deepEqual(west.divisions, ["Central","Pacific"]);
  const pacific = leagueTable(nhl, "Western", "Pacific");
  assert.equal(pacific.rows.length, 8);
  assert.deepEqual(pacific.rows.map(r => [r.tid,r.pos]), nhl.find(g => g.group === "pacific-division").rows.map(r => [r.tid,r.pos]));
  assert.deepEqual(leagueTable(nhl, "Western", "Atlantic"), west);
  assert.deepEqual(leagueTable(nhl, "NFC", "NFC North"), league);
});

test("conference names and membership depend on the league, even for divisions with the same name", () => {
  const east = leagueTable(groups("NBA"), "Eastern");
  assert.equal(east.rows.length, 15);
  assert.deepEqual(east.divisions, ["Atlantic","Central","Southeast"]);
  const afc = leagueTable(groups("NFL"), "AFC");
  assert.equal(afc.rows.length, 16);
  assert.deepEqual(afc.divisions, ["AFC East","AFC North","AFC South","AFC West"]);
  assert.equal(leagueTable(groups("NFL"), "", "NFC East").rows.length, 4);
  const nl = leagueTable(groups("MLB"), "National League");
  assert.equal(nl.rows.length, 15);
  assert.deepEqual(nl.divisions, ["NL East","NL Central","NL West"]);
  assert.equal(leagueTable(groups("MLB"), "American League", "AL East").rows.length, 5);
});

test("winning percentage counts ties as half a win and shares true ties without inventing a playoff seed", () => {
  const table = leagueTable([
    {comp:"NFL", scope:"AFC East", kind:"division", rows:[{w:8,l:4,d:0,pos:1},{w:6,l:6,d:0,pos:2}]},
    {comp:"NFL", scope:"AFC North", kind:"division", rows:[{w:7,l:3,d:2,pos:1},{w:2,l:0,d:0,pos:2}]}
  ], "AFC");
  assert.deepEqual(table.rows.map(r => [r.pos,r.value]), [[1,"1.000"],[2,".667"],[2,".667"],[4,".500"]]);
});

test("missing figures and unplayed records stay unranked in a combined table", () => {
  const table = leagueTable([
    {comp:"NBA", scope:"Pacific", kind:"division", rows:[{w:0,l:0},{w:1,l:0}]},
    {comp:"NBA", scope:"Northwest", kind:"division", rows:[{w:1},{w:0,l:1}]}
  ]);
  assert.deepEqual(table.rows.map(r => [r.pos,r.value]), [[1,"1.000"],[2,".000"],["—","—"],["—","—"]]);
  assert.deepEqual(leagueTable([], "Eastern", "Atlantic"), {rows:[], conferences:[], divisions:[], conference:"", division:""});
});

test("MLS combines the conferences on points and retains ESPN's table order within each", () => {
  const mls = groups("MLS"), all = leagueTable(mls);
  assert.deepEqual(all.conferences, ["Eastern","Western"]);
  assert.deepEqual(all.divisions, []);
  assert.ok(all.rows.every((r,i) => r.value === r.pts && (!i || r.value <= all.rows[i-1].value)));
  for(const side of all.conferences){
    const source = mls.find(g => g.scope === side+" Conference");
    assert.deepEqual(leagueTable(mls, side).rows.map(r => [r.tid,r.pos]), source.rows.map(r => [r.tid,r.pos]));
  }
});

test("single soccer tables keep source tiebreaks and offer no conference or division filter", () => {
  for(const comp of ["EPL","LALIGA","SERIEA","BUNDES","LIGUE1","UCL"]){
    const source = groups(comp), table = leagueTable(source, "Western", "Pacific");
    assert.deepEqual(table.conferences, []);
    assert.deepEqual(table.divisions, []);
    assert.deepEqual(table.rows, source[0].rows.map(row => ({...row,value:row.pts})));
  }
});

const {completeLeague} = loadFromPage(["LEAGUE_SIZES","completeLeague"]);

test("only complete league tables are offered, never a race slice or mixed seasons", () => {
  for(const comp of new Set(tables.map(g=>g.comp))) assert.equal(completeLeague(comp,groups(comp)),true,comp);
  const nhl=groups("NHL");
  assert.equal(completeLeague("NHL",nhl.slice(1)),false);
  assert.equal(completeLeague("NHL",[...nhl.slice(0,3),nhl[0]]),false);
  assert.equal(completeLeague("NHL",[...nhl.slice(0,3),{...nhl[3],season:2030}]),false);
  assert.equal(completeLeague("MLB",groups("MLB").map(g=>({...g,rows:g.rows.slice(1)}))),false);
});

test("Champions League appears only while the league phase is in progress", () => {
  const base=groups("UCL")[0];
  const at=(played,scope="League Phase")=>completeLeague("UCL",[{...base,scope,
    rows:base.rows.map((r,i)=>({...r,gp:typeof played==="function"?played(i):played}))}]);
  assert.equal(at(0),false);
  assert.equal(at(1),true);
  assert.equal(at(6),true);
  assert.equal(at(i=>i<2?7:8),true);
  assert.equal(at(8),false);
  assert.equal(at(6,"Knockout Phase"),false);
  assert.equal(at(6,""),false);
  assert.equal(at(i=>i?6:undefined),false);
});

function panel(league, scores=true, pick="van-nhl"){
  const setup = `
    const TABLES=${JSON.stringify(tables)};
    const standingsChoice=${JSON.stringify(league)}, showScores=${scores};
    const selected=new Set([${JSON.stringify(pick)}]);
    const TEAMS={"van-nhl":{home:"NHL",name:"Canucks",city:"Vancouver",logo:"nhl/500/scoreboard/van.png"}};
    let standingsConference="",standingsDivision="";
  `;
  return loadFromPage(["COMPS","SOCCER","fullName","esc","norm","feedKey","logoHtml","REC_ORDER","REC_ORDER_DEFAULT",
    "recordText","leagueTable","LEAGUE_SIZES","completeLeague","standingsSelect","standingsState","renderStandings"],setup);
}

test("the picker includes unfollowed leagues, groups soccer and never uses the Race feed", () => {
  const p=panel("missing"), state=p.standingsState();
  assert.equal(state.comp,"NHL");
  const html=p.renderStandings(state);
  assert.match(html,/data-standings-conference/);
  assert.match(html,/data-standings-division/);
  assert.match(html,/class="following"/);
  assert.match(html,/nhl\/500\/scoreboard\/van\.png/);
  assert.match(html,/32 teams/);
  const soccer=html.split('<optgroup label="Soccer">')[1].split("</optgroup>")[0];
  for(const c of ["MLS","EPL","BUNDES","LALIGA","SERIEA","LIGUE1","UCL"]) assert.ok(soccer.includes('value="'+c+'"'),c);
  const saved=panel("EPL"), chosen=saved.standingsState();
  assert.equal(chosen.comp,"EPL");
  assert.doesNotMatch(saved.renderStandings(chosen),/data-standings-conference|data-standings-division/);
});

function pick(kind, value, {native=false, coarse=false, input}={}){
  const handlers={}, main={events:[],addEventListener:(type,fn)=>handlers[type]=fn};
  const install=new Function("main","window",`
    let standingsChoice="NHL", standingsConference="Western", standingsDivision="Central";
    const STANDINGS_LEAGUE_KEY="gdn.standings.league";
    const LS={set:(k,v)=>main[k]=v};
    function render(){
      main.events.push("render");
      main.filters=[standingsChoice,standingsConference,standingsDivision];
    }
    ${declarationOf("resetStandingsFilters")}
    ${declarationOf("bindStandingsPickers")}
    bindStandingsPickers(main);
  `);
  install(main,{GDNNative:{isNative:native},matchMedia:()=>({matches:coarse})});
  const target={
    value, blur:()=>main.events.push("blur"),
    matches:s=>kind!=="other" && (s===".standings-picker select" || s==="[data-standings-"+kind+"]")
  };
  if(input==="keyboard") handlers.keydown({target,key:"ArrowDown"});
  else if(input) handlers.pointerdown({target,pointerType:input});
  handlers.change({target});
  return main;
}

test("touch selections dismiss the iPhone picker before render can restore focus", () => {
  const league=pick("league","NBA",{native:true,input:"touch"});
  assert.deepEqual(league.events,["blur","render"]);
  assert.equal(league["gdn.standings.league"],"NBA");
  assert.deepEqual(league.filters,["NBA","",""]);
  const conference=pick("conference","Eastern",{input:"touch"});
  assert.deepEqual(conference.events,["blur","render"]);
  assert.deepEqual(conference.filters,["NHL","Eastern",""]);
  const division=pick("division","Pacific",{input:"pen"});
  assert.deepEqual(division.events,["blur","render"]);
  assert.deepEqual(division.filters,["NHL","Western","Pacific"]);
});

test("native changes without pointer events dismiss, while keyboard focus is preserved", () => {
  for(const device of [{native:true},{coarse:true}]){
    assert.deepEqual(pick("league","EPL",device).events,["blur","render"]);
    assert.deepEqual(pick("league","EPL",{...device,input:"keyboard"}).events,["render"]);
  }
  assert.deepEqual(pick("league","EPL",{}).events,["render"]);
  assert.deepEqual(pick("other","",{native:true,input:"touch"}).events,[]);
});

test("a hidden score cannot leak through a standing, including team order", () => {
  const p=panel("NHL",false);
  const state=p.standingsState();
  assert.equal(state.text,"Scores hidden");
  const html=p.renderStandings(state);
  assert.match(html,/Turn on scores/);
  assert.doesNotMatch(html,/<table|<select|<img|Canucks|Western|Eastern|32 teams/);
});

test("All results includes filtered sports only for followed games and leaves the schedule alone", () => {
  const setup=`
    const GAMES=[{id:1},{id:2},{id:3}];
    const isMine=g=>g.id!==3;
    const myGames=()=>GAMES.slice(0,1);
    let allResultSports=true,resultsOpen=true,standingsOpen=false,newsOpen=false,racesOpen=false;
    let standingsConference="Eastern",standingsDivision="Atlantic";
    const LS={set(){}}, RACES_OPEN_KEY="", RESULTS_OPEN_KEY="";
    const filters=()=>[standingsConference,standingsDivision];
  `;
  const p=loadFromPage(["resultGames","toggleHomeTool","resetStandingsFilters"],setup+'globalThis.__leagueFilters=filters;');
  try{
    assert.deepEqual(p.resultGames().map(g=>g.id),[1,2]);
    p.toggleHomeTool("standings");
    assert.deepEqual(globalThis.__leagueFilters(),["",""]);
    p.toggleHomeTool("results");
    assert.deepEqual(p.resultGames().map(g=>g.id),[1]);
  }finally{ delete globalThis.__leagueFilters; }
});
