// Extracts the NSME Grant How-To (the college's one-page guide, all its content inside its
// script) into one folder per process: the process's document, word for word from the page's own
// data, and its PDFs, decoded from the base64 the page carries. Runs the page's script in Node with
// a stand-in browser, so nothing is scraped by guesswork; the text is what the page shows. Written
// for that page as it was on 2026-10-20; rerun it when the page changes.
//
//   node scripts/extract-how-to.mjs "~/Desktop/NSME Grant How-To.html" "~/Desktop/admin-assistant documentation"

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const [htmlPath, outDir] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const PDFLib = require("pdf-lib");

const README = `# Admin Assistant documentation

Everything in the NSME Grant How-To (the one HTML page the college built), pulled out into one
folder per process. Each folder is what that process's documents in the Admin Assistant would be:
upload the folder's files to the process, and draft it from them.

Made on 2026-10-20 from \`NSME Grant How-To.html\` (3.4 MB). Nothing was retyped or reworded: the
text comes from the page's own data, by running its script, and the PDFs are the ones the page
carries inside it.

## The nine processes

| Folder | Paths | PDFs |
|---|---|---|
| One-Time Pays and Stipends | 3: a CSUB employee, a special consultant, someone not on CSU payroll | One-Time Pay (Authorization for Additional Employment), Special Consultant Timesheet |
| MOU Generator | Stipend, or no payment | NSME Letterhead, a fillable copy of it, and an example MOU the page made |
| Personnel and Hiring | 6: student new (Form 105) or returning (Form 108); Auxiliary recruitment, reappointment, emergency hire, extension | Form 105, Form 108, Auxiliary Hire Authorization |
| Timesheets | 3: Auxiliary non-exempt, exempt, hourly intermittent | All three timesheets |
| Purchases | 4: CSUBUY requisition, CSUBUY Marketplace, ProCard, Direct Payment Form | None in the page |
| Expenses and Direct Pay | 2: paying a vendor, reimbursing an employee | None in the page |
| Hospitality and Meals | 1 | None in the page |
| Travel | 1 (Concur) | None in the page |
| Equipment | 1 | None in the page |

The page also has seven form fillers (Form 105/108, the Auxiliary hire form, the One-Time Pay
form, the Special Consultant timesheet and the three timesheets). Each is written up inside its
process's document: every field, its help text, what it checks and what it attaches.

## What each document holds

1. The questions that pick the path, and for each path: the form, who signs in order, the steps,
   what to watch for, how to name the file, and any calculator the page offers. **Stops it:**
   marks the warnings the page shows in red; "[confirm the current figure]" marks figures the page
   says to check.
2. The form fillers, field by field, with what each one checks before it builds the form.
3. The award details the page asks for once and reuses, and the rules it works out for the person
   (the hiring chartfield, the pay periods, overtime), in its own words.
4. Reference tables the process uses (pay periods, reporting units, leave codes), its links, and
   the page's opening material that holds for every process.
5. An appendix with the page's own code for that process. It's there to check our version
   against the page, not for the Process Assistant to copy.

## PDFs we can't have yet

The page names two forms it doesn't carry, so they're not here: the **Direct Payment Form**
(Purchases, Expenses and Direct Pay) and the **Hospitality Justification Form** (Hospitality and
Meals). Their documents still describe what goes on them. The other forms those processes name are
systems or procedures rather than PDFs: CSUBUY, ProCard, Concur, tagging and inventory.

## Worth knowing

- The hiring chartfield rule (award fund SP505 becomes project SQ505A, fund BKRAE, program R655)
  is described by the page itself as "NSME practice rather than something published".
- The page has two MOU form templates that call functions that don't exist in it, so they would
  fail if used. The page's MOU screen uses its own working code instead, which is what's written
  up here and what made the example MOU.
- File names keep to letters, numbers, spaces, dots and dashes, the characters the Admin
  Assistant keeps as they are when a file is uploaded.

## The goal

Build and publish each of the nine processes from its folder, run each one, and compare it with
the page. When all nine help the same way the page does, the project has done what it set out to.
`;

// ---------- run the HTML's script ----------

const html = fs.readFileSync(htmlPath, "utf8");
let js = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.length > 1000);
js = js.slice(0, js.lastIndexOf("/* Boot.")); // the boot renders into the page; nothing else must run
const formsReturn = "return {\n  view: view,\n  arrive:";
const inner = ["META", "FORM_TEMPLATES", "HELP", "FORM_BY_KEY", "KEEP", "PAY_TYPES", "AWARD_FIELDS", "AWARD_NEEDED", "BUDGET_FIELD", "EXEMPT_CODES", "EXEMPT_MEANING", "LEAVE_CODES", "LEAVE_MEANING", "SIG_NOTE", "TS_ROWS", "AUX_ROWS", "REPORTING_UNIT_OPTS", "REPORTING_UNIT_SHORT", "AUX_PAY_PERIODS", "HOURLY_PAY_PERIODS", "AUX_MONTHS"];
js = js.replace(formsReturn, `globalThis.__inner = {${inner.map((n) => `${n}: typeof ${n} !== "undefined" ? ${n} : undefined`).join(", ")}};\n${formsReturn}`);
const top = ["MONTHS", "SEMI_PERIODS", "HOURLY_PERIODS", "REPORTING_UNITS", "LINKS", "ASK", "GROUND_RULES", "N_STATUS", "TOPICS", "TOPIC", "TOOLS", "MOU_EXAMPLE", "MOU_BLANK"];
js += `\n;globalThis.__top = {${top.map((n) => `${n}: typeof ${n} !== "undefined" ? ${n} : undefined`).join(", ")}};`;

const stub = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => "" : stub()), apply: () => stub(), construct: () => stub() });
const sandbox = {
  console, Math, Date, JSON, Number, String, Array, Object, isNaN, parseFloat, parseInt, RegExp, Error, Map, Set, Promise, Uint8Array, ArrayBuffer, Intl, encodeURIComponent, decodeURIComponent, TextEncoder, TextDecoder,
  atob: (b) => Buffer.from(b, "base64").toString("binary"),
  btoa: (s) => Buffer.from(s, "binary").toString("base64"),
  document: stub(),
  window: new Proxy({}, { get: (t, k) => (k === "PDFLib" ? PDFLib : stub()) }),
  location: { hash: "" },
  localStorage: { getItem: () => null, setItem: () => {} },
  navigator: stub(),
  setTimeout,
  clearTimeout,
};
// pdf-lib checks a line's end points with instanceof Object; objects made inside the sandbox have
// the sandbox's own Object, so they're copied across first. (A browser has one Object; no issue.)
const drawLine = PDFLib.PDFPage.prototype.drawLine;
PDFLib.PDFPage.prototype.drawLine = function (o) {
  return drawLine.call(this, { ...o, start: { ...o.start }, end: { ...o.end } });
};
vm.createContext(sandbox);
vm.runInContext(js, sandbox, { filename: "nsme-grant-how-to.js" });
const T = sandbox.__top;
const I = sandbox.__inner;

// ---------- where everything goes ----------

// Folder and file names keep to letters, numbers, spaces, dots and dashes: the app's documents
// store renames anything else.
const PROCESSES = {
  pay: "One-Time Pays and Stipends",
  mou: "MOU Generator",
  hire: "Personnel and Hiring",
  time: "Timesheets",
  buy: "Purchases",
  expense: "Expenses and Direct Pay",
  food: "Hospitality and Meals",
  travel: "Travel",
  equipment: "Equipment",
};
const PDFS = {
  FORM_PDF_ONE_TIME_PAY: ["pay", "One-Time Pay - Authorization for Additional Employment.pdf"],
  FORM_PDF_SPECIAL_CONSULTANT: ["pay", "Special Consultant Timesheet.pdf"],
  FORM_PDF_STUDENT_HIRE_105: ["hire", "Form 105 - Student Assistant Hiring - new hire.pdf"],
  FORM_PDF_STUDENT_HIRE_108: ["hire", "Form 108 - Student Assistant Hiring - continuing hire.pdf"],
  FORM_PDF_AUX_HIRE: ["hire", "Auxiliary Hire Authorization.pdf"],
  FORM_PDF_AUX_TIMESHEET: ["time", "Auxiliary Non-Exempt Timesheet.pdf"],
  FORM_PDF_HOURLY_TIMESHEET: ["time", "Hourly Intermittent Timesheet.pdf"],
  FORM_PDF_EXEMPT_TIMESHEET: ["time", "Auxiliary Exempt Timesheet.pdf"],
  FORM_PDF_LETTERHEAD: ["mou", "NSME Letterhead.pdf"],
};

// ---------- the rules the HTML works out in helper functions ----------

// Helpers whose comments explain a rule (the rest are page mechanics: escaping, drawing, layout).
const RULE_HELPERS = ["hiringChartfield", "academicYear", "parseClock", "hourlyRows", "hourlySheetTotals", "auxRowDate", "auxSheetTotals", "retotalAuxSheet", "deriveSettle", "blanksFor"];
const helperInfo = {};
for (const name of RULE_HELPERS) {
  const m = new RegExp(`/\\*((?:(?!\\*/)[\\s\\S])*)\\*/\\s*\\n\\s*(?:async\\s+)?function\\s+${name}\\b`).exec(js);
  const start = js.search(new RegExp(`(?:async\\s+)?function\\s+${name}\\b`));
  if (start < 0) continue;
  const end = js.indexOf("\n}\n", start);
  helperInfo[name] = { comment: m ? m[1].replace(/\s*\n\s*/g, " ").replace(/^\s*\*\s?/gm, "").trim() : "", code: js.slice(start, end + 2) };
}
// The helpers a piece of code uses, and the ones those use.
function helpersUsed(srcs) {
  const found = new Set();
  let queue = [...srcs];
  while (queue.length) {
    const src = queue.pop();
    for (const name of RULE_HELPERS) if (!found.has(name) && helperInfo[name] && new RegExp(`\\b${name}\\(`).test(src)) {
      found.add(name);
      queue.push(helperInfo[name].code);
    }
  }
  return RULE_HELPERS.filter((n) => found.has(n));
}
// An example award, for showing what a form works out from the award's details.
const EXAMPLE_AWARD = { profile: { businessUnit: "BKSPA", fund: "SP505", deptId: "12345", program: "R123", project: "P4567", projectTitle: "Example award", startDate: "2025-09-01", endDate: "2027-08-31", piName: "Dr. Example", preparer: "Pat Example" } };

// ---------- small helpers ----------

const lines = [];
const clean = (s) => String(s ?? "").replace(/[\u2028\u2029]/g, " ");
const code = (s) => "```js\n" + String(s).trim() + "\n```";
const fnBody = (f) => {
  const s = f.toString();
  return s.replace(/^\s*\(?\s*\w*\s*\)?\s*=>\s*/, "").trim();
};
// The text a check or note puts in front of the person, from the function that makes it: every
// string literal in a `msg:` expression, joined, with what it computes shown as [...].
function messagesOf(src) {
  const out = [];
  const re = /msg\s*:/g;
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length;
    let depth = 0;
    let expr = "";
    let quote = null;
    for (; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        expr += c;
        if (c === "\\") { expr += src[++i]; continue; }
        if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") { quote = c; expr += c; continue; }
      if ("([{".includes(c)) depth++;
      if (")]}".includes(c)) { if (depth === 0) break; depth--; }
      if (c === "," && depth === 0) break;
      expr += c;
    }
    // Rebuild the sentence: literals as they are, anything computed as [...].
    const parts = [];
    const tok = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`|\+|([^"'`+]+)/g;
    let t;
    while ((t = tok.exec(expr))) {
      if (t[1] !== undefined || t[2] !== undefined) parts.push(JSON.parse('"' + (t[1] ?? t[2]).replace(/\\'/g, "'").replace(/"/g, '\\"').replace(/\\\\"/g, '\\"') + '"'));
      else if (t[3] !== undefined) parts.push(t[3].replace(/\$\{[^}]*\}/g, "[...]"));
      else if (t[4] !== undefined && t[4].trim()) parts.push("[...]");
    }
    const text = parts.join("").replace(/(\[\.\.\.\])+/g, "[...]").replace(/\s+/g, " ").trim();
    if (text) out.push(text);
  }
  return out;
}
const levelOf = (src, msgIndex) => (/level\s*:\s*"(\w+)"/.exec(src.slice(Math.max(0, msgIndex - 80), msgIndex)) ?? [])[1];

// ---------- one process ----------

function paths(t) {
  const finder = t.finder ?? [];
  const out = [];
  const walk = (i, picks, said) => {
    if (i === finder.length) return out.push({ picks, said });
    const q = finder[i];
    if (q.when && !q.when(picks)) return walk(i + 1, picks, said);
    for (const o of q.opts) walk(i + 1, { ...picks, [q.id]: o.v }, [...said, `${q.q} ${o.b}`]);
  };
  walk(0, {}, []);
  return out;
}

function toolSection(id) {
  const tool = T.TOOLS[id];
  if (!tool) return [`(The HTML names a calculator "${id}" it doesn't have.)`];
  const L = [`#### Calculator: ${tool.title}`, "", clean(tool.p), ""];
  for (const f of tool.fields ?? []) {
    const opts = (f.opts ?? []).map((o) => (Array.isArray(o) ? o[1] : o)).join(", ");
    L.push(`- ${f.label}${opts ? `: ${opts}` : ""}${f.hint ? ` (${f.hint})` : ""}${f.def && f.def !== "today" ? `. Example: ${f.def}` : ""}`);
  }
  L.push("", "How it works out its answer (the HTML's code):", "", code(tool.calc.toString()), "");
  return L;
}

function buildSection(t, built, heading) {
  const L = [heading, ""];
  const f = built.form;
  if (f) {
    L.push(`**${clean(f.name)}**${f.rev ? ` (${clean(f.rev)})` : ""}`, "");
    if (f.p) L.push(clean(f.p), "");
    if (f.go) L.push(`The HTML fills this form in for the person: "${clean(f.go.label)}" (its ${I.META[Object.keys(I.META).find((k) => I.META[k].id === f.go.to)]?.name ?? f.go.to}, below).`, "");
  }
  if (built.route) {
    L.push(`#### ${clean(built.route.title)}`, "");
    let n = 0;
    for (const s of built.route.stops) {
      if (s.note) L.push(`   ${clean(s.note)}`);
      else L.push(`${++n}. ${clean(s.b)}${s.s ? `: ${clean(s.s)}` : ""}`);
    }
    L.push("");
  }
  L.push("#### Steps", "");
  built.steps.forEach((s, i) => {
    L.push(`${i + 1}. **${clean(s.t)}**`, `   ${clean(s.d)}`);
    if (s.go) L.push(`   (The HTML links this step to its form generator: "${clean(s.go.label)}".)`);
  });
  L.push("", "#### Watch for", "");
  for (const w of built.watch) L.push(`- ${w.lvl === "bad" ? "**Stops it:** " : ""}${clean(w.t)}${w.confirm ? " [confirm the current figure]" : ""}`);
  L.push("");
  for (const n of built.notes ?? []) {
    L.push(`#### ${clean(n.h)}`, "");
    if (n.pattern) L.push(`\`${clean(n.pattern)}\``, "");
    if (n.p) L.push(clean(n.p), "");
    for (const item of n.items ?? []) L.push(`- ${clean(item)}`);
    if (n.items) L.push("");
  }
  for (const id of built.tools ?? []) L.push(...toolSection(id));
  return L;
}

function formSection(key) {
  const meta = I.META[key];
  const tpl = I.FORM_TEMPLATES.find((x) => x.key === key);
  const L = [`## The form generator: ${clean(meta?.name ?? tpl.short)}`, ""];
  if (meta?.lede) L.push(clean(meta.lede), "");
  const call = (v) => {
    try {
      return typeof v === "function" ? v({}, { profile: {} }, {}, {}) : v;
    } catch {
      return undefined;
    }
  };
  const label = call(tpl.label);
  const rev = call(tpl.rev);
  const routeTo = call(tpl.routeTo);
  if (label || rev) L.push(`Form: ${clean(label ?? tpl.short)}${rev ? ` (${clean(rev)})` : ""}`, "");
  if (typeof tpl.lede === "string") L.push(clean(tpl.lede), "");
  if (routeTo && typeof routeTo === "string") L.push(`Sent to: ${clean(routeTo)}`, "");
  if (tpl.signatureNote) L.push(`Signatures: ${clean(typeof tpl.signatureNote === "function" ? "" : tpl.signatureNote)}`, "");
  L.push("### What it asks for", "");
  for (const sec of tpl.sections ?? []) {
    L.push(`**${clean(sec.label)}**${sec.when ? ` (shown only when: \`${fnBody(sec.when)}\`)` : ""}`, "");
    if (typeof sec.note === "string") L.push(clean(sec.note), "");
    else if (typeof sec.note === "function") {
      let shown;
      try {
        const v = {};
        shown = sec.note(v, EXAMPLE_AWARD, {}, tpl.derive ? tpl.derive(v, EXAMPLE_AWARD, {}) : {});
      } catch {
        shown = undefined;
      }
      if (shown) L.push(`${stripTags(shown)} (as the page shows it for an example award, fund ${EXAMPLE_AWARD.profile.fund})`, "");
    }
    for (const f of sec.fields ?? []) {
      const opts = (f.opts ?? []).map((o) => (Array.isArray(o) ? o[1] ?? o[0] : typeof o === "object" ? o.label ?? o.v : o));
      const bits = [f.type && f.type !== "text" ? f.type : null, f.required ? "required" : null].filter(Boolean).join(", ");
      L.push(`- **${clean(f.label)}**${bits ? ` (${bits})` : ""}${opts.length ? `. Options: ${opts.map(clean).join("; ")}` : ""}`);
      if (f.help) L.push(`  ${clean(f.help)}`);
      const extra = I.HELP[key]?.[f.k];
      if (extra) L.push(`  ${clean(extra)}`);
      if (f.when) L.push(`  Shown only when: \`${fnBody(f.when)}\``);
    }
    L.push("");
  }
  if (tpl.attach) {
    const a = call(tpl.attach);
    L.push("### What travels with it", "", typeof a === "string" ? clean(a) : code(tpl.attach.toString()), "");
  }
  if (tpl.checks) {
    const src = tpl.checks.toString();
    const msgs = messagesOf(src);
    if (msgs.length) {
      L.push("### What it checks before it builds the form", "", "Each message as the HTML shows it ([...] is a figure it fills in):", "");
      let at = 0;
      for (const msg of msgs) {
        at = src.indexOf("msg", at + 1);
        const lvl = levelOf(src, at);
        L.push(`- ${lvl === "bad" ? "**Stops it:** " : lvl === "info" ? "Note: " : ""}${msg}`);
      }
      L.push("");
    }
  }
  if (tpl.filename) {
    L.push("### How it names the file", "", code(tpl.filename.toString()), "");
  }
  return L;
}

// The reference tables a process uses: each one goes in every process whose code names it.
function referenceFor(srcs) {
  const all = srcs.join("\n");
  const L = [];
  const has = (n) => new RegExp(`\\b${n}\\b`).test(all);
  if (has("SEMI_PERIODS") || has("AUX_PAY_PERIODS") || has("AUX_PERIOD_OPTS")) {
    L.push("### Semi-monthly pay periods (2026 Auxiliary Payroll Schedule)", "", "```json", JSON.stringify(T.SEMI_PERIODS, null, 1), "```", "");
  }
  if (has("HOURLY_PERIODS") || has("HOURLY_PAY_PERIODS") || has("HOURLY_PERIOD_OPTS")) {
    L.push("### Hourly pay periods (2026 Auxiliary Payroll Schedule)", "", "```json", JSON.stringify(T.HOURLY_PERIODS, null, 1), "```", "");
  }
  if (has("REPORTING_UNITS") || has("REPORTING_UNIT_OPTS")) {
    L.push("### Reporting units", "", "```json", JSON.stringify(T.REPORTING_UNITS, null, 1), "```", "");
  }
  if (has("EXEMPT_CODES") || has("LEAVE_CODES")) {
    L.push("### Leave codes on the timesheets", "");
    for (const [k, v] of Object.entries({ ...I.LEAVE_MEANING, ...I.EXEMPT_MEANING })) L.push(`- ${k}: ${clean(v)}`);
    L.push("");
  }
  return L;
}

function linksSection(t) {
  if (!t.links?.length) return [];
  return ["## Links the HTML gives", "", ...t.links.map((l) => `- [${clean(l.label)}](${l.href})`), ""];
}

function everyProcess() {
  const L = ["## What applies to every process", "", "From the HTML's opening page. It holds for this process as for every other.", ""];
  for (const r of T.GROUND_RULES) L.push(`- **${clean(r.t)}** ${clean(r.d)}`);
  L.push("", `### ${clean(T.N_STATUS.h)}`, "", ...T.N_STATUS.items.map((x) => `- ${clean(x)}`), "", "### Who to ask", "");
  for (const a of T.ASK) L.push(`- **${clean(a.q)}** ${clean(a.who)}. ${clean(a.a)}${a.link ? ` [${clean(a.link.label)}](${a.link.href})` : ""}`);
  L.push("");
  return L;
}

// ---------- the MOU: the page writes the letter from one function (mouLetter) for its preview,
// its copied text and its PDF, so running those gives its exact wording ----------

const stripTags = (h) => clean(String(h).replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim());

async function mouSection(dir, folder, srcs) {
  const L = [];
  srcs.push(...["mouLetter", "mouChecks", "renderMou"].map((f) => sandbox[f].toString()));
  // The form, from the page's own markup: its headings, choices, labels and hints, in order.
  const page = sandbox.renderMou(T.TOPIC.mou);
  const form = page.slice(page.indexOf('<div class="mou-form">'), page.indexOf('<div class="mou-sheet') > 0 ? page.indexOf('<div class="mou-sheet') : undefined);
  L.push("## What it asks for", "", "The page's own form, in order:", "");
  const re = /<h3>([\s\S]*?)<\/h3>|<button class="opt"[^>]*data-v="([^"]*)"[^>]*><b>([\s\S]*?)<\/b><span>([\s\S]*?)<\/span>|<label for="[^"]*">([\s\S]*?)<\/label>|<span class="hint">([\s\S]*?)<\/span>|<p class="lede[^"]*">([\s\S]*?)<\/p>/g;
  let m;
  while ((m = re.exec(form))) {
    if (m[1]) L.push("", `**${stripTags(m[1])}**`, "");
    else if (m[3]) L.push(`- ${stripTags(m[3])}: ${stripTags(m[4])}`);
    else if (m[5]) L.push(`- ${stripTags(m[5])}`);
    else if (m[6]) L.push(`  ${stripTags(m[6])}`);
    else if (m[7]) L.push(stripTags(m[7]), "");
  }
  L.push("");
  // What it checks.
  const msgs = messagesOf(sandbox.mouChecks.toString());
  if (msgs.length) {
    const src = sandbox.mouChecks.toString();
    let at = 0;
    L.push("### What it checks before it makes the letter", "", "([...] is a figure it fills in)", "");
    for (const msg of msgs) {
      at = src.indexOf("msg", at + 1);
      const lvl = levelOf(src, at);
      L.push(`- ${lvl === "bad" ? "**Stops it:** " : lvl === "info" ? "Note: " : ""}${msg}`);
    }
    L.push("");
  }
  // The letter, both kinds, with the page's example answers.
  for (const [label, values] of [
    ["stipend", { ...T.MOU_EXAMPLE, letterDate: "2026-07-01" }],
    ["plain (not a stipend)", { ...T.MOU_EXAMPLE, type: "Other", letterDate: "2026-07-01" }],
  ]) {
    L.push(`## The ${label} letter it writes, with the page's example answers`, "", "```text", sandbox.mouText(values), "```", "");
    L.push(`File name: \`${sandbox.mouFilename(values)}\``, "");
  }
  L.push("The example answers:", "", "```json", JSON.stringify(T.MOU_EXAMPLE, null, 1), "```", "");
  // The PDF the page makes: the same letter on NSME letterhead.
  try {
    const bytes = await sandbox.mouPdf({ ...T.MOU_EXAMPLE, letterDate: "2026-07-01" });
    const file = "Example stipend MOU - made by the HTML.pdf";
    fs.writeFileSync(path.join(dir, file), bytes);
    report.push(`${folder}/${file}: the page's own MOU PDF, from its example answers`);
    L.push(`The page puts the letter on NSME letterhead as a PDF: "${file}" in this folder is the one it makes from the example.`, "");
  } catch (e) {
    report.push(`MOU PDF: ${e.message}`);
  }
  return L;
}

// The letterhead as the Admin Assistant's Fill form needs it. The page's own letterhead has no
// fields, so nothing can be filled in on it; this copy has one blank text field, "MOU text", over
// the letter's area (an inch in from each side, clear of the letterhead and the footer), so a
// process can put the whole letter on it from the answers.
const FILLABLE_LETTERHEAD = "NSME Letterhead - fillable.pdf";
async function fillableLetterhead(bytes) {
  const doc = await PDFLib.PDFDocument.load(bytes);
  const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const field = doc.getForm().createTextField("MOU text");
  field.enableMultiline();
  field.addToPage(doc.getPage(0), { x: 72, y: 85, width: 468, height: 600, font, borderWidth: 0 });
  field.setFontSize(11);
  return doc.save();
}

// ---------- write it all ----------

fs.mkdirSync(outDir, { recursive: true });
const report = [];

// PDFs, straight out of the source.
for (const [name, [topic, file]] of Object.entries(PDFS)) {
  const m = new RegExp(`${name}\\s*=\\s*["']([A-Za-z0-9+/=]+)["']`).exec(html);
  if (!m) {
    report.push(`MISSING ${name}`);
    continue;
  }
  const bytes = Buffer.from(m[1], "base64");
  const dir = path.join(outDir, PROCESSES[topic]);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), bytes);
  const doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
  report.push(`${PROCESSES[topic]}/${file}: ${doc.getPageCount()} pages, ${doc.getForm().getFields().length} fillable fields, ${bytes.length} bytes`);
  if (name === "FORM_PDF_LETTERHEAD") {
    fs.writeFileSync(path.join(dir, FILLABLE_LETTERHEAD), await fillableLetterhead(bytes));
    report.push(`${PROCESSES[topic]}/${FILLABLE_LETTERHEAD}: the letterhead with one blank field, "MOU text", for Fill form`);
  }
}

for (const [id, folder] of Object.entries(PROCESSES)) {
  const t = T.TOPIC[id];
  const dir = path.join(outDir, folder);
  fs.mkdirSync(dir, { recursive: true });
  const forms = Object.keys(I.META).filter((k) => I.META[k].parent === id);
  const L = [`# ${clean(t.name)}`, "", `*${clean(t.verb)}.* ${clean(t.line)}`, "", clean(t.lede), ""];
  L.push(`Taken word for word from the NSME Grant How-To, the guide the college built as one HTML page. ${t.has ? `There, this process is: ${clean(t.has)}.` : ""}`, "");
  const srcs = [];

  if (t.build) {
    srcs.push(t.build.toString());
    const all = paths(t);
    if (t.finder?.length) {
      L.push("## The questions that pick the path", "");
      for (const q of t.finder) {
        L.push(`**${clean(q.q)}**${q.when ? ` (asked only when: \`${fnBody(q.when)}\`)` : ""}`, "");
        for (const o of q.opts) L.push(`- ${clean(o.b)}${o.s ? `: ${clean(o.s)}` : ""}`);
        L.push("");
      }
    }
    for (const p of all) {
      const built = t.build(p.picks);
      for (const tool of built.tools ?? []) if (T.TOOLS[tool]) srcs.push(T.TOOLS[tool].calc.toString());
      L.push(...buildSection(t, built, all.length > 1 ? `## Path: ${p.said.join(" / ")}` : "## What to do"));
    }
  } else if (id === "mou") {
    L.push(...await mouSection(dir, folder, srcs));
  }

  for (const key of forms) {
    const tpl = I.FORM_TEMPLATES.find((x) => x.key === key);
    if (!tpl) continue;
    srcs.push(...[tpl.derive, tpl.checks, tpl.map, tpl.build, tpl.pdf].filter(Boolean).map(String));
    for (const s of tpl.sections ?? []) for (const f of s.fields ?? []) if (f.when) srcs.push(String(f.when));
    L.push(...formSection(key));
  }


  if (forms.length) {
    L.push("## The award details the HTML asks for once", "", "The page keeps these for the person's award and fills them into every form above. Example from the page: fund SP505.", "");
    for (const [k, label] of I.AWARD_FIELDS) L.push(`- ${clean(label)}`);
    L.push(`- ${clean(I.BUDGET_FIELD.label)}: ${clean(I.BUDGET_FIELD.help)}`, "");
    const needed = forms.map((k) => [k, I.AWARD_NEEDED?.[k]]).filter(([, n]) => n);
    for (const [k, n] of needed) L.push(`The ${I.META[k]?.name ?? k} needs: ${(Array.isArray(n) ? n : Object.keys(n)).join(", ")}.`, "");
  }
  const rules = helpersUsed(srcs);
  if (rules.length) {
    L.push("## Rules the page works out for the person", "", "From the explanations next to the HTML's own calculations (the code is in the appendix):", "");
    for (const name of rules) L.push(`- **${name}**: ${clean(helperInfo[name].comment)}`);
    L.push("");
  }
  const ref = referenceFor(srcs);
  if (ref.length) L.push("## Reference tables this process uses", "", ...ref);
  L.push(...linksSection(t), ...everyProcess());

  L.push("## Appendix: this process's logic in the HTML, as code", "", "For checking our version against the HTML. The text above is what the person sees; this is how the HTML decides it.", "");
  if (t.build) L.push("### Its steps, by path", "", code(t.build.toString()), "");
  if (id === "mou") for (const f of ["mouLetter", "mouItems", "mouChecks", "mouFilename"]) L.push(`### ${f}`, "", code(sandbox[f].toString()), "");
  for (const name of rules) L.push(`### ${name}`, "", code(helperInfo[name].code), "");
  for (const key of forms) {
    const tpl = I.FORM_TEMPLATES.find((x) => x.key === key);
    if (!tpl) continue;
    for (const part of ["derive", "checks", "map", "settle"]) if (typeof tpl[part] === "function") L.push(`### ${I.META[key]?.name ?? tpl.short}: ${part}`, "", code(tpl[part].toString()), "");
  }

  if (t.build) {
    const named = [...new Set(paths(t).map((p) => t.build(p.picks).form?.name).filter(Boolean))];
    report.push(`FORMS ${folder}: ${named.join(" | ")}`);
  }
  const docName = `${folder}.md`;
  fs.writeFileSync(path.join(dir, docName), L.join("\n").replace(/\n{3,}/g, "\n\n"));
  report.push(`${folder}/${docName}: ${L.length} lines, ${paths(t).length} path(s), ${forms.length} form generator(s)`);
}

fs.writeFileSync(path.join(outDir, "README.md"), README);
console.log(report.join("\n"));
