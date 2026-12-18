/* The page's own code, read from src/page.html, for Node to run.

   The app is one HTML file by design, with no modules to import. When
   Node needs the page's logic (the tests always have, and now the data
   build does for the channel lookup), it pulls the named top-level
   declarations out of the source and evaluates those. The code that
   runs is therefore the code that ships, not a copy that can drift.

   The source is read with the team manifest and the rights document
   inlined exactly as build.js inlines them. */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const { inlineManifest, inlineRights } = require_("./inline.cjs");

const file = rel => readFileSync(new URL(rel, import.meta.url), "utf8");

export const PAGE_SOURCE = inlineRights(
  inlineManifest(file("../../src/page.html"), file("../../data/teams.json")),
  file("../../data/rights.json"));

/** The source text of one top-level declaration in the page. */
export function declarationOf(name, src = PAGE_SOURCE){
  // [async] function NAME(...) { ... }  — closing brace at column 0
  const fn = new RegExp("^(?:async )?function " + name + "\\(", "m").exec(src);
  if(fn){
    const start = fn.index;
    const end = src.indexOf("\n}", start);
    if(end < 0) throw new Error("unterminated function " + name);
    return src.slice(start, end + 2);
  }
  /* const NAME = ...;  — may span lines, so scan to the semicolon that
     closes it rather than assuming one line. */
  const c = new RegExp("^const " + name + "\\s*=", "m").exec(src);
  if(c){
    let depth = 0;
    for(let i = c.index; i < src.length; i++){
      const ch = src[i];
      if(ch === "{" || ch === "[" || ch === "(") depth++;
      else if(ch === "}" || ch === "]" || ch === ")") depth--;
      else if(ch === ";" && depth === 0) return src.slice(c.index, i + 1);
    }
    throw new Error("unterminated declaration " + name);
  }
  throw new Error("could not find a declaration for " + name);
}
