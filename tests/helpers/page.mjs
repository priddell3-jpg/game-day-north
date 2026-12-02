import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

/* The app is one HTML file by design — no bundler, no modules, nothing to
   import. To test its logic without changing that, pull the named
   top-level declarations out of the source and evaluate just those. The
   test therefore runs the code that actually ships, rather than a copy
   that can drift from it. */
/* The manifest is inlined here exactly as build.js inlines it, so these
   tests evaluate the page that ships rather than one whose manifest is
   still the empty placeholder. */
const require_ = createRequire(import.meta.url);
const { inlineManifest, inlineRights } = require_("../../scripts/lib/inline.cjs");
const SRC = inlineRights(inlineManifest(
  readFileSync(new URL("../../src/page.html", import.meta.url), "utf8"),
  readFileSync(new URL("../../data/teams.json", import.meta.url), "utf8")),
  readFileSync(new URL("../../data/rights.json", import.meta.url), "utf8"));

function declarationOf(name){
  // [async] function NAME(...) { ... }  — closing brace at column 0
  const fn = new RegExp("^(?:async )?function " + name + "\\(", "m").exec(SRC);
  if(fn){
    const start = fn.index;
    const end = SRC.indexOf("\n}", start);
    if(end < 0) throw new Error("unterminated function " + name);
    return SRC.slice(start, end + 2);
  }
  /* const NAME = ...;  — may span lines, so scan to the semicolon that
     closes it rather than assuming one line. */
  const c = new RegExp("^const " + name + "\\s*=", "m").exec(SRC);
  if(c){
    let depth = 0;
    for(let i = c.index; i < SRC.length; i++){
      const ch = SRC[i];
      if(ch === "{" || ch === "[" || ch === "(") depth++;
      else if(ch === "}" || ch === "]" || ch === ")") depth--;
      else if(ch === ";" && depth === 0) return SRC.slice(c.index, i + 1);
    }
    throw new Error("unterminated declaration " + name);
  }
  throw new Error("could not find a declaration for " + name);
}

/** Evaluate the named page declarations and hand them back.
    `preamble` supplies whatever they close over. */
/* The manifest underpins the team declarations now, so it is always in
   scope — the same way it is always in scope in the built page, where
   build.js has inlined it. Without this, asking for anything that reads
   it would fail on a name the shipped page has and this evaluation does
   not. */
const MANIFEST_DECL = declarationOf("TEAM_MANIFEST");

/* The rights tables are built from the inlined rights document when the
   page starts, so asking for any of them brings in what builds them, in
   the order the page declares it. */
const RIGHTS_BASE = ["RIGHTS_BUNDLED", "compileRights", "RIGHTS_STATE"];
const RIGHTS_FAMILY = new Set(["SERVICES", "CARRIER_SERVICE", "SRC", "RIGHTS", "CHECKED", "adoptRights", "resolveRights"]);

/* loadStatic hands data.json's rights to adoptRights, which refills the
   tables in place, so evaluating it needs all of them. */
const RIGHTS_TABLES = ["SERVICES", "CARRIER_SERVICE", "SRC", "RIGHTS", "CHECKED", "adoptRights"];
/* resolveRights reads every game on the Eastern clock (rightsClock), so
   it brings the zone helpers that clock is built from. */
const RIGHTS_CLOCK = ["ZONE_IANA", "_zoneFmt", "zoneParts", "listingDay", "rightsClock"];

/* A matchup row writes its names, separator and middle score through
   these, and the tables file a club with no id of ours under feedKey. */
const MATCHUP_HELPERS = ["teamNameHtml", "midScore", "matchupLabel"];
const NEEDS_MATCHUP = new Set(["gameRow", "rugbyRow", "matchupLabel"]);
/* Anything that makes a team from a feed notes its logo, and anything
   that draws a team's name may draw the logo beside it. */
const LOGO_HELPERS = ["LOGO_BASE", "LOGO_SIZED", "BAD_LOGOS", "LOGOS", "logoPath", "noteLogo", "logoHtml", "logoPair"];
const NEEDS_LOGOS = new Set(["gameRow", "gameDetail", "staticTeam", "espnTeamObj", "loadStatic", "logoHtml", "noteLogo"]);
const FEED_KEY = ["norm", "feedKey"];
const NEEDS_FEED_KEY = new Set(["attachTables", "staticTeam"]);

export function loadFromPage(names, preamble = ""){
  const needsRights = names.some(n => RIGHTS_FAMILY.has(n) || RIGHTS_BASE.includes(n)) || names.includes("loadStatic");
  const base = [...(!needsRights ? [] : [...RIGHTS_BASE, ...(names.includes("loadStatic") ? RIGHTS_TABLES : []),
    ...(names.includes("resolveRights") ? RIGHTS_CLOCK : [])]),
    ...(names.some(n => NEEDS_FEED_KEY.has(n)) ? FEED_KEY : []),
    ...(names.some(n => NEEDS_LOGOS.has(n)) ? LOGO_HELPERS : []),
    ...(names.some(n => NEEDS_MATCHUP.has(n)) ? MATCHUP_HELPERS : [])]
    /* Not what the caller asked for by name, nor what its preamble already
       declares for itself. */
    .filter(n => !names.includes(n) && !new RegExp("\\b(?:const|let|var|function)\\s+" + n + "\\b").test(preamble));
  const wanted = [...base, ...names.filter(n => n !== "TEAM_MANIFEST")];
  const body = wanted.map(declarationOf).join("\n\n");
  const factory = new Function(preamble + "\n" + MANIFEST_DECL + "\n" + body
    + "\nreturn {" + names.join(",") + "};");
  return factory();
}

/** The page's stylesheet text, for asserting layout invariants.
    There is no browser in this project's test environment, so these
    assertions check the rules that are shipped rather than the pixels
    they produce. That catches a regression — someone reinstating
    white-space:nowrap — without claiming to have rendered anything. */
export function styleText(){
  const open = SRC.indexOf("<style>");
  const close = SRC.lastIndexOf("</style>");
  if(open < 0 || close < 0) throw new Error("no <style> block found");
  return SRC.slice(open + "<style>".length, close);
}

/** The body of the first @media block whose query contains `needle`. */
export function mediaBlock(needle){
  const css = styleText();
  const at = css.indexOf("@media " + needle);
  if(at < 0) return null;
  const open = css.indexOf("{", at);
  let depth = 0;
  for(let i = open; i < css.length; i++){
    if(css[i] === "{") depth++;
    else if(css[i] === "}"){ depth--; if(depth === 0) return css.slice(open + 1, i); }
  }
  return null;
}

/** Every declaration for a selector, concatenated. A selector is often
    written more than once — a base rule and a later override — and
    taking only the first would assert against half the truth. */
export function ruleFor(css, selector){
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp("(?:^|[},])\\s*" + esc + "\\s*\\{([^}]*)\\}", "gm");
  const found = [];
  let m;
  while((m = re.exec(css))) found.push(m[1].trim());
  return found.length ? found.join(";") : null;
}
