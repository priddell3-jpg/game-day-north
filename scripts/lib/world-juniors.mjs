/* The IIHF World Junior Championship, read from its Wikipedia article.

   ESPN has no league for it (its hockey list on 2026-12-27 was the NHL,
   the World Cup, the Olympics and US college), so the fixtures and
   results come from the MediaWiki API, the source the cycling already
   uses. Checked on 2026-12-27: the article's 29 dates, times and rinks
   match the schedules Hockey Canada and NHL.com published.

   Each game is one {{Ice hockey box}}. What the article does not state is
   left out or shown as TBD; nothing is worked out on its behalf. */

const DAY = 86400000;

/* The edition is named for the January it ends in. Asked for from
   1 November, when the schedule is out, to the end of January; null for
   the rest of the year, when there is nothing to ask about. */
export function editionFor(now){
  const d = new Date(now), y = d.getUTCFullYear(), m = d.getUTCMonth();
  return m >= 10 ? y + 1 : m === 0 ? y : null;
}
export const articleTitle = year => year + " World Junior Ice Hockey Championships";

/* IOC codes as {{ihj}} writes them. A code not here is shown as the code
   and reported, so a nation promoted for the first time still appears. */
export const NATIONS = {
  AUT:"Austria", BLR:"Belarus", CAN:"Canada", CZE:"Czechia", DEN:"Denmark", FIN:"Finland",
  FRA:"France", GER:"Germany", HUN:"Hungary", ITA:"Italy", JPN:"Japan", KAZ:"Kazakhstan",
  LAT:"Latvia", NOR:"Norway", POL:"Poland", RUS:"Russia", SLO:"Slovenia", SUI:"Switzerland",
  SVK:"Slovakia", SWE:"Sweden", UKR:"Ukraine", USA:"United States"
};

const MONTHS = ["january","february","march","april","may","june","july","august",
  "september","october","november","december"];

/* Comments go first, and that matters: editors keep a game's running
   score inside one while it is being played. */
const uncomment = s => s.replace(/<!--[\s\S]*?-->/g, "").replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>/g, "");
const plain = s => String(s || "").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
  .replace(/<[^>]*>/g, " ").replace(/'{2,}/g, "").replace(/\s+/g, " ").trim();

/* The top division only. The lower divisions follow it on the page. */
function topDivision(text){
  const at = text.search(/^==\s*Top Division\s*==\s*$/mi);
  if(at < 0) return null;
  const rest = text.slice(text.indexOf("\n", at) + 1);
  const end = rest.search(/^==[^=].*==\s*$/m);
  return end < 0 ? rest : rest.slice(0, end);
}

/* The offset the article states for its times. Read, never assumed:
   Alberta's 2027 games are written on UTC-6. */
function statedOffset(text){
  const m = /All times are local[^\n]*?UTC\s*([+\-\u2212\u2013])\s*(\d{1,2})(?::(\d{2}))?/i.exec(text);
  if(!m) return null;
  return (m[1] === "+" ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3] || 0));
}

function kickoff(date, time, offset){
  const d = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/.exec(plain(date));
  const t = /^(\d{1,2}):(\d{2})\s*([ap])\.?m\.?$/i.exec(plain(time));
  const month = d ? MONTHS.indexOf(d[1].toLowerCase()) : -1;
  if(month < 0 || !t) return null;
  const hour = Number(t[1]) % 12 + (t[3].toLowerCase() === "p" ? 12 : 0);
  return Date.UTC(Number(d[3]), month, Number(d[2]), hour, Number(t[2])) - offset * 60000;
}

/* The section a game sits under, as the row should say it. */
function stageOf(heading){
  const h = heading.toLowerCase();
  if(/^group [a-z]$/.test(h)) return "Group " + h.slice(-1).toUpperCase();
  if(/relegation/.test(h)) return "Relegation";
  if(/quarter-?final/.test(h)) return "Quarterfinal";
  if(/semi-?final/.test(h)) return "Semifinal";
  if(/bronze|third place/.test(h)) return "Bronze medal game";
  if(/gold|^final$/.test(h)) return "Gold medal game";
  return "";
}

/* From "{{" to the matching "}}". */
function templateAt(text, open){
  let depth = 0;
  for(let i = open; i < text.length - 1; i++){
    if(text[i] === "{" && text[i+1] === "{"){ depth++; i++; }
    else if(text[i] === "}" && text[i+1] === "}"){ depth--; i++; if(!depth) return text.slice(open, i + 1); }
  }
  return null;
}
function fieldsOf(box){
  const out = {};
  for(const line of box.split("\n")){
    const m = /^\s*\|\s*(\w+)\s*=(.*)$/.exec(line);
    if(m) out[m[1]] = m[2].trim();
  }
  return out;
}

function sideOf(raw, unknown){
  const m = /\{\{\s*ihj(?:-rt)?\s*\|\s*([A-Z]{3})\b/.exec(raw || "");
  if(!m) return { tbd:true, name:"TBD", abbr:"TBD" };
  const code = m[1];
  if(!NATIONS[code]) unknown.add(code);
  return { code, name: NATIONS[code] || code, abbr: code };
}

/* A result, or null when the article does not yet prove one.

   There is no "final" flag, and an editor may type a score while the game
   is on. Two things have to agree before a score counts: the winner is in
   bold, and three or more period scores add up to it. All 29 games of the
   finished 2026 article pass both. A shootout is written as one more
   period, 1-0, so it adds up too. */
export function resultOf(f){
  const said = /^(\d{1,2})\s*[\u2013\-:]\s*(\d{1,2})(.*)$/.exec(plain(f.score));
  if(!said) return null;
  const home = Number(said[1]), away = Number(said[2]);
  if(home === away) return null;
  const bold = s => /^\s*'''/.test(s || "");
  if(bold(f.team1) === bold(f.team2) || bold(f.team1) !== home > away) return null;
  const periods = [...plain(f.periods).matchAll(/(\d+)\s*[\u2013-]\s*(\d+)/g)];
  if(periods.length < 3) return null;
  const sum = i => periods.reduce((n, p) => n + Number(p[i]), 0);
  if(sum(1) !== home || sum(2) !== away) return null;
  const extra = /GWS|SO\b/i.test(said[3]) ? "/SO" : /OT\b/i.test(said[3]) ? "/OT" : "";
  return { score:[home, away], label:"Final" + extra };
}

/** Every top-division game in the article.
    `problems` says in words what could not be read. */
export function parseWorldJuniors(wikitext, year, now){
  const problems = [], unknown = new Set(), games = [];
  const top = topDivision(uncomment(String(wikitext || "")));
  if(top == null) return { games, problems:["no Top Division section"] };
  const offset = statedOffset(top);
  if(offset == null) return { games, problems:["the article states no UTC offset for its times"] };

  let stage = "";
  const nth = {};
  const marks = /^(=+)\s*(.*?)\s*\1\s*$|\{\{\s*Ice ?hockey ?box\b/gmi;
  let m;
  while((m = marks.exec(top))){
    if(m[1]){ stage = stageOf(plain(m[2])); continue; }
    const box = templateAt(top, m.index);
    if(!box){ problems.push("a game box in " + (stage || "?") + " is not closed"); break; }
    marks.lastIndex = m.index + box.length;
    const f = fieldsOf(box);
    const home = sideOf(f.team1, unknown), away = sideOf(f.team2, unknown);
    const n = nth[stage] = (nth[stage] || 0) + 1;
    const start = kickoff(f.date, f.time, offset);
    if(start == null){
      problems.push((stage || "?") + " game " + n + " has no readable date and time");
      continue;
    }
    /* Two nations meet once in a group, so the pair names the game. A
       knockout game is named by its place, because it is on the page
       before anyone knows who plays in it and must stay the same game
       when they are known. */
    const id = /^Group/.test(stage) && home.code && away.code
      ? [home.code, away.code].sort().join("-")
      : (stage || "game").toLowerCase().replace(/[^a-z]+/g, "-") + "-" + n;
    const [rink, ...city] = plain(f.stadium).split(",").map(s => s.trim());
    const result = now > start && home.code && away.code ? resultOf(f) : null;
    if(now > start + DAY && !result) problems.push(id + " finished over a day ago with no provable result");
    games.push({
      eid: "wjc:" + year + ":" + id, comp:"WJC", start, home, away, stage,
      status: result ? "final" : "scheduled",
      label: result ? result.label : "", score: result ? result.score : null,
      ...(rink ? { venue:{ name:rink, ...(city.length ? { city:city[0] } : {}) } } : {})
    });
  }
  unknown.forEach(c => problems.push("unknown nation code " + c));
  games.sort((a, b) => a.start - b.start);
  return { games, problems };
}

/* The rows to publish. A failed read, or an article that suddenly holds
   fewer games than last time, keeps the previous rows: the schedule did
   not shrink, the page broke. Another edition's rows are never kept. */
export function rowsToKeep(parsed, previous, year){
  const held = (Array.isArray(previous) ? previous : [])
    .filter(g => g && String(g.eid).startsWith("wjc:" + year + ":"));
  return parsed && parsed.games.length && parsed.games.length >= held.length ? parsed.games : held;
}
