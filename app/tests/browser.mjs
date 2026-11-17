// Drives the page in headless Chromium the way a person would. First with ?json, the developer view:
// both examples, clicking a box, a typo, broken JSON, reload, discard, zoom, a whole run on the Run
// tab, then the catalog: saving versions, opening an old one, bringing it back, a new process,
// publishing, the AI. Then the page as builders and staff see it: editing a box's text on the
// diagram, and the Processes screen. Not part of
// `npm test`. It never touches AWS: the catalog is a throwaway local file and the AI is scripted.
//
//   npm run browser
//
// Needs a Chromium: CHROME_PATH, or the headless shell Playwright caches
// (npx playwright install chromium-headless-shell). Screenshots go to OUT (default: a temp dir).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.env.OUT || path.join(os.tmpdir(), "admin-assistant-browser");
fs.mkdirSync(OUT, { recursive: true });

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const cache of [path.join(os.homedir(), "Library/Caches/ms-playwright"), path.join(os.homedir(), ".cache/ms-playwright")]) {
    if (!fs.existsSync(cache)) continue;
    for (const dir of fs.readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse()) {
      for (const sub of fs.readdirSync(path.join(cache, dir))) {
        const bin = path.join(cache, dir, sub, "chrome-headless-shell");
        if (fs.existsSync(bin)) return bin;
      }
    }
  }
  throw new Error("No Chromium found. Set CHROME_PATH, or run: npx playwright install chromium-headless-shell");
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.ADMIN_ASSISTANT_OFFLINE = "1";
process.env.ADMIN_ASSISTANT_FAKE_MODEL = "1";
process.env.ADMIN_ASSISTANT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "admin-assistant-data-"));
const server = await createServer({ root: ROOT, logLevel: "error", server: { port: 5199 } });
await server.listen();
const URL = server.resolvedUrls.local[0];

try {
  const browser = await chromium.launch({ executablePath: findChrome() });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));

  page.on("dialog", (d) => d.accept(dialogAnswer));
  // The Build header: the process menu under the name (this process's actions, then switching),
  // Version history on the clock beside it, and where the open version stands.
  const pick = async (id) => {
    await page.click("#process-button");
    await page.click(`#process-list .menu-item[data-id="${id}"]`);
  };
  const pickVersion = async (n) => {
    await page.click("#history-button");
    await page.click(`#history-list .menu-item[data-version="${n}"]`);
  };
  const processNames = () => page.$$eval("#process-list .menu-title", (o) => o.map((x) => x.textContent));
  const versionNames = () => page.$$eval("#history-list .menu-item", (o) => o.map((x) => x.dataset.label));
  const state = () => page.textContent("#state");
  const openId = () => page.getAttribute("#process-button", "data-id");
  // Publish, always in the same place, opens the choices about what staff see.
  const panel = async () => {
    await page.click("#publish-button");
    const items = await page.$$eval("#publish-menu button", (b) => b.filter((x) => !x.hidden).map((x) => x.textContent));
    await page.keyboard.press("Escape");
    return items.join(" | ");
  };
  const publish = async () => {
    await page.click("#publish-button");
    await page.click("#publish");
    await pause(600);
  };
  const headButtons = () => page.$$eval("#restore, #publish-button", (b) => b.filter((x) => !x.hidden).map((x) => x.textContent).join(" | "));
  let dialogAnswer = "";
  await page.goto(`${URL}?json`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector(".lib-item");
  const tabs = await page.$$eval(".screen-tab", (n) => n.map((x) => x.textContent));
  check("home: a first visit opens on Processes, the first tab", (await page.isVisible("#library")) && tabs.join() === "Processes,Build", tabs.join());
  await page.click('.screen-tab[data-screen="build"]');
  await page.waitForSelector(".node");
  await pick("student-hire");
  await pause(700);

  // Student hire, as loaded.
  const options = await processNames();
  check("both examples in the catalog", JSON.stringify(options) === JSON.stringify(["Food for a department event", "Hire a student assistant"]), options.join(" | "));
  check("the catalog is the local file", (await page.textContent("#catalog-where")) === "Catalog: local file");
  const nodes = await page.$$eval(".node", (n) => n.length);
  check("student hire: 14 blocks plus the title oval", nodes === 15, String(nodes));
  check("student hire: status", (await page.textContent("#status")) === "14 blocks", await page.textContent("#status"));
  const labels = await page.$$eval(".edge .label-text", (t) => t.map((x) => x.textContent));
  check("merged option arrow is labeled", labels.includes("State funds or Foundation"), labels.join(" | "));
  const formulas = await page.$$eval(".edge .formula-text", (t) => t.map((x) => x.textContent));
  check("formulas drawn under labels", formulas.includes("hours_per_week > max_hours"), formulas.join(" | "));
  await page.screenshot({ path: path.join(OUT, "1-student-hire.png") });

  // Click a box: its JSON is selected in the editor.
  const box = await page.$('.node[data-block="3"]');
  const b = await box.boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await pause(200);
  const selected = await page.evaluate(() => document.getSelection().toString());
  check("clicking Question: Funding selects its JSON", selected.includes('"id": "funding"') && selected.includes('"A grant"'), selected.slice(0, 80).replace(/\s+/g, " "));
  const active = await page.$$eval(".node.active", (n) => n.map((x) => x.textContent));
  check("the clicked box is outlined", active.length === 1 && active[0].includes("Funding"), active.join(" | "));
  await page.screenshot({ path: path.join(OUT, "2-clicked.png") });

  // Hospitality.
  await pick("hospitality");
  await pause(700);
  check("hospitality: 13 blocks plus the title oval", (await page.$$eval(".node", (n) => n.length)) === 14);
  check("hospitality: two AI steps", (await page.$$eval(".node.ai", (n) => n.length)) === 2);
  check("hospitality: one fill form", (await page.$$eval(".node.fill", (n) => n.length)) === 1);
  check("hospitality: two ends", (await page.$$eval(".node.end", (n) => n.length)) === 2);
  const shows = await page.$$eval(".node.show", (n) => n.map((x) => x.textContent));
  check("hospitality: a Link box", shows.includes("Link: Hospitality policy"), shows.join(" | "));
  await page.screenshot({ path: path.join(OUT, "3-hospitality.png") });

  // A typo in an arrow: a red Missing box, a red arrow, and the problem listed.
  await page.click(".cm-content");
  await page.keyboard.press("ControlOrMeta+A");
  const text = fs.readFileSync(path.join(ROOT, "examples/hospitality.json"), "utf8");
  const typo = text.replace('"title": "Exception needed",\n      "text": "That\'s over the per-person cap for {{meal}}. An exception needs your dean\'s approval; the request will say so.",\n      "arrows": [{ "to": "draft_purpose" }]', '"title": "Exception needed",\n      "text": "That\'s over the per-person cap for {{meal}}. An exception needs your dean\'s approval; the request will say so.",\n      "arrows": [{ "to": "draft_purpse" }]');
  check("typo made in the test text", typo !== text);
  await page.keyboard.insertText(typo);
  await pause(800);
  const missing = await page.$$eval(".node.missing", (n) => n.map((x) => x.textContent));
  check("typo: a red Missing box", missing.length === 1 && missing[0] === "Missing: draft_purpse", missing.join(" | "));
  check("typo: a red arrow", (await page.$$eval(".edge.error", (n) => n.length)) === 1);
  const listed = await page.$$eval("#problems button", (n) => n.map((x) => x.textContent));
  check("typo: listed under the editor", listed.length === 1 && listed[0].includes('Goes to "draft_purpse"'), listed.join(" | "));
  check("typo: status", (await page.textContent("#status")) === "13 blocks, 1 error", await page.textContent("#status"));
  check("typo: underlined in the editor", (await page.$$eval(".cm-lintRange-error", (n) => n.length)) >= 1);
  await page.screenshot({ path: path.join(OUT, "4-typo.png") });

  // Clicking the problem selects the bad "to".
  await page.click("#problems button");
  await pause(200);
  const sel2 = await page.evaluate(() => document.getSelection().toString());
  check("clicking the problem selects the bad value", sel2 === '"draft_purpse"', sel2);

  // Broken JSON: last diagram stays, faded.
  await page.click(".cm-content");
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(text.replace('"start": "occasion",', '"start": "occasion"'));
  await pause(800);
  check("broken JSON: diagram and run faded", await page.$eval("#app", (a) => a.classList.contains("stale")));
  check("broken JSON: status", (await page.textContent("#status")) === "Broken JSON: fix it to redraw", await page.textContent("#status"));
  check("broken JSON: boxes still there", (await page.$$eval(".node", (n) => n.length)) === 15);
  await page.screenshot({ path: path.join(OUT, "5-broken.png") });

  // Reload: what was typed is kept. Broken JSON can't be saved, so it waits; typing it back as it
  // was leaves nothing to save.
  await page.reload();
  await page.waitForSelector(".cm-content");
  await pause(800);
  check("reload keeps the edit", (await page.textContent("#status")) === "Broken JSON: fix it to redraw", await page.textContent("#status"));
  check("reload keeps the process", (await openId()) === "hospitality");
  check("reload: broken JSON isn't saved, it waits as an edit", (await state()) === "Editing version 1" && (await versionNames()).length === 1, await state());
  await page.click(".cm-content");
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(text);
  await pause(800);
  check("typed back as it was: the example, nothing to save", (await page.textContent("#status")) === "13 blocks" && (await state()) === "Version 1, published", `${await page.textContent("#status")} | ${await state()}`);

  // Zoom with the wheel; the zoom survives a redraw.
  const before = await page.$eval("#viewport", (g) => g.getAttribute("transform"));
  await page.mouse.move(1200, 500);
  await page.mouse.wheel(0, -300);
  await pause(200);
  const after = await page.$eval("#viewport", (g) => g.getAttribute("transform"));
  check("wheel zooms", before !== after, `${before} -> ${after}`);
  await page.click(".cm-content");
  await page.keyboard.press("End");
  await page.keyboard.type(" ");
  await pause(800);
  check("zoom kept across a redraw", (await page.$eval("#viewport", (g) => g.getAttribute("transform"))) === after);
  const level = () => page.textContent("#zoom-level");
  const fitted = await level();
  await page.click("#zoom-in");
  const zoomedIn = await level();
  await page.click("#zoom-out");
  await page.click("#zoom-out");
  const zoomedOut = await level();
  check("the zoom buttons, and the level between them", parseInt(zoomedIn) > parseInt(fitted) && parseInt(zoomedOut) < parseInt(fitted), `${fitted} -> ${zoomedIn} -> ${zoomedOut}`);
  check("how to use the diagram, under the zoom", (await page.textContent(".zoom-hint")) === "Drag to move around. Click a box to change its text.");

  // The corner button opens the diagram large, over the page, which shows dimmed around it. A box
  // opens its editor there; Esc closes that, then the large diagram, back to the view it had.
  await page.click(".cm-content");
  await page.keyboard.press("ControlOrMeta+Z"); // the space typed above
  await pause(500);
  const small = await page.$eval("#viewport", (g) => g.getAttribute("transform"));
  await page.click("#expand");
  await pause(300);
  const large = await page.$eval(".stage", (s) => s.getBoundingClientRect().toJSON());
  check("large: the diagram over most of the window, the page dimmed behind", large.width > 1500 && large.height > 920 && large.x > 30 && (await page.isVisible(".stage-backdrop")), JSON.stringify(large));
  check("large: fitted to the bigger space", (await page.$eval("#viewport", (g) => g.getAttribute("transform"))) !== small);
  await page.screenshot({ path: path.join(OUT, "5b-large.png") });
  await page.click('.node[data-block="2"]');
  await pause(300);
  check("large: a box opens its editor in it", (await page.isVisible("#inspector")) && (await page.$eval("#inspector", (i) => i.closest(".stage.expanded") !== null)));
  await page.keyboard.press("Escape");
  await pause(200);
  check("large: Esc closes the editor first", !(await page.isVisible("#inspector")) && (await page.$eval(".stage", (s) => s.classList.contains("expanded"))));
  await page.keyboard.press("Escape");
  await pause(200);
  check("large: Esc again puts it back, as it was", !(await page.$eval(".stage", (s) => s.classList.contains("expanded"))) && !(await page.isVisible(".stage-backdrop")) && (await page.$eval("#viewport", (g) => g.getAttribute("transform"))) === small);
  check("large: closing a box that wasn't changed saves nothing", (await versionNames()).length === 1 && (await state()) === "Version 1, published", await state());

  // Checks to the same block fold into one arrow, "3 checks". A click lists them with their
  // formulas, over the diagram, moving nothing; a click on one opens it in the box editor;
  // another click on the list's label folds them.
  const edgeCount = await page.$$eval(".edge", (n) => n.length);
  const many = JSON.parse(text);
  many.blocks.find((x) => x.id === "event").arrows.splice(1, 0, { to: "exception", when: "headcount > 50", label: "over 50 people" }, { to: "exception", when: "total > 5000", label: "over $5,000" });
  const typeAll = async (t) => {
    await page.click(".cm-content");
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText(t);
    await pause(800);
  };
  await typeAll(JSON.stringify(many, null, 2));
  const squash = (t) => t.replace(/\s+/g, "");
  check("checks: three checks to the same block are one arrow", JSON.stringify(await page.$$eval(".edge.checks", (n) => n.map((x) => x.textContent))) === JSON.stringify(["3 checks"]) && (await page.$$eval(".edge", (n) => n.length)) === edgeCount, `${await page.$$eval(".edge", (n) => n.length)} arrows`);
  const clickAt = async (sel, dx = 12, dy = 10) => {
    const r = await (await page.$(sel)).boundingBox();
    await page.mouse.click(r.x + dx, r.y + dy);
    await pause(700);
  };
  const boxesAt = () => page.$$eval(".node", (n) => n.map((x) => JSON.stringify(x.getBoundingClientRect())).join());
  const boxesBefore = await boxesAt();
  await page.$$eval(".node, .edge", (n) => n.forEach((x) => (x.kept = true)));
  await clickAt(".edge.checks .label-bg");
  // Not even drawn again: after a zoom, some browsers set new text a little differently.
  check("checks: the list opens over the diagram, and nothing moves or is drawn again", (await boxesAt()) === boxesBefore && (await page.$$eval(".nodes .node, .edges .edge", (n) => n.every((x) => x.kept))) && (await page.$eval("#viewport", (v) => v.lastElementChild?.classList.contains("popouts") && v.lastElementChild.querySelectorAll(".check").length === 3)));
  const checkList = await page.$$eval(".edge.open .check", (n) => n.map((x) => x.textContent));
  check("checks: a click lists them, each with its formula", JSON.stringify(checkList.map(squash)) === JSON.stringify(["overtheper-personcaptotal/headcount>cap[funding][meal]", "over50peopleheadcount>50", "over$5,000total>5000"]), checkList.join(" | "));
  await page.screenshot({ path: path.join(OUT, "5c-checks.png") });
  const second = await (await page.$$(".edge.open .check"))[1].boundingBox();
  await page.mouse.click(second.x + 20, second.y + 6);
  await pause(400);
  // With ?json the click selects the arrow's JSON too, which takes the focus; the box editor shows the check.
  const eventAt = many.blocks.findIndex((x) => x.id === "event");
  const onCheck = await page.$eval(`#inspector [data-path='${JSON.stringify(["blocks", eventAt, "arrows", 1, "label"])}']`, (i) => i.value).catch(() => "");
  check("checks: clicking one opens it in the box editor", (await page.isVisible("#inspector")) && onCheck === "over 50 people", onCheck);
  await clickAt(".edge.open .popout-bg");
  check("checks: another click on the arrow folds them again", (await page.$$(".edge.open")).length === 0 && (await page.$$(".edge.checks")).length === 1);
  await typeAll(text);
  await page.keyboard.press("Escape");
  await pause(300);
  check("checks: back as it was, nothing saved", (await page.$$(".edge.checks")).length === 0 && (await versionNames()).length === 1 && (await state()) === "Version 1, published", await state());

  // The Run tab: a whole hospitality run, the way a person goes through it.
  const where = () => page.textContent("#where");
  const lines = () => page.$$eval(".notebook li", (n) => n.map((x) => x.textContent));
  const replace = async (from, to) => {
    await page.click(".cm-content");
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText(to === undefined ? from : text.replace(from, to));
    await pause(800);
  };
  await page.click('.tab[data-tab="run"]');
  await pause(300);
  check("run: details show under the editor", await page.$eval("#details", (d) => !d.hidden));
  check("run: waits at the first question", (await where()) === "Waiting at Question: Personal occasion?", await where());
  await page.click('.now button.answer:text-is("No")');
  await pause(200);
  check("run: the answer is a notebook line", JSON.stringify(await lines()) === JSON.stringify(['occasion → "no"']), (await lines()).join(" | "));
  await page.click(".now button.primary");
  await pause(200);
  const required = await page.$$eval(".now .msg", (n) => n.map((x) => x.textContent));
  check("run: empty fields are refused", required.length === 2 && required.every((m) => m === "Required"), required.join(" | "));
  check("run: a refused answer adds no line", (await lines()).length === 1);
  check("run: the made-up examples get a small Autofill button", (await page.textContent(".now .demo-fill")) === "Autofill (dev mode only)");
  await page.selectOption("#f-funding", "state");
  await page.selectOption("#f-items", "food");
  await page.click(".now button.primary");
  await pause(200);
  await page.click(".now .demo-fill");
  await pause(300);
  check("run: Autofill picks a made-up receipt, without sending the form", (await page.$eval("#f-receipt", (i) => i.files[0]?.name)) === "receipt.pdf" && (await where()) === "Waiting at Fields: Receipt or quote", await where());
  await page.click(".now button.primary");
  await pause(200);
  // The AI step runs by itself (the scripted model here): the next step opens filled in, marked.
  await page.waitForFunction(() => document.querySelectorAll(".now .tag").length === 3, null, { timeout: 10000 }).catch(() => {});
  const tags = await page.$$eval(".now .tag", (n) => n.length);
  check("run: an AI step runs by itself and fills in the next step, marked", tags === 3 && (await page.inputValue("#f-headcount")) === "1" && (await page.$$("text=You're the model")).length === 0, `${tags} tags, headcount ${await page.inputValue("#f-headcount")}`);
  const drafts = await page.$$eval(".drafts tr", (n) => n.map((x) => x.textContent));
  check("run: drafts shown apart from the answers", drafts.length === 3 && !(await page.$$eval(".answers-now th", (n) => n.map((x) => x.textContent))).includes("total"), drafts.join(" | "));
  // The person checks it and corrects it. The next AI step fails this time (the server's own error
  // line, as when Bedrock is down), and the step after it starts empty for the person.
  const failing = (r) => r.fulfill({ status: 200, contentType: "application/x-ndjson", body: '{"type":"error","message":"Bedrock is down"}\n' });
  await page.route("**/steps/draft_purpose", failing);
  await page.selectOption("#f-meal", "dinner");
  await page.fill("#f-headcount", "10");
  await page.fill("#f-total", "500");
  await page.click(".now button.primary");
  await page.waitForSelector("#f-purpose", { timeout: 10000 }).catch(() => {});
  await pause(300);
  const said = await page.$$eval(".guide .shown", (n) => n.map((x) => x.textContent));
  check("run: over the cap shows the exception, and it stays after the AI step", said.some((t) => t.includes("over the per-person cap for dinner")), said.join(" | "));
  const wrap = await page.$$eval(".guide .g-info p, .now h2", (n) => [...new Set(n.map((x) => getComputedStyle(x).whiteSpace))]);
  check("run: text keeps its line breaks", wrap.length === 1 && wrap[0] === "pre-line", wrap.join(" | "));
  check("run: a failed AI step leaves the next step empty", (await page.inputValue("#f-purpose")) === "");
  // Back goes to the person's last answer, past the AI's. Forward again, and the step runs again.
  await page.unroute("**/steps/draft_purpose", failing);
  await page.click("#back");
  await pause(300);
  check("run: Back from after an AI step goes to the person's last answer", (await page.isVisible("#f-headcount")) && !(await page.isVisible("#f-purpose")), await where());
  await page.selectOption("#f-meal", "dinner");
  await page.fill("#f-headcount", "10");
  await page.fill("#f-total", "500");
  await page.click(".now button.primary");
  await page.waitForFunction(() => document.querySelector("#f-purpose")?.value, null, { timeout: 10000 }).catch(() => {});
  check("run: the AI step drafts the purpose", (await page.inputValue("#f-purpose")) === "Written by the scripted model", await page.inputValue("#f-purpose"));
  await page.fill("#f-purpose", "Dinner for the visiting review panel.");
  await page.click(".now button.primary");
  await page.waitForSelector(".g-fill button.button");
  check("run: done", (await where()) === "Done", await where());
  const [download] = await Promise.all([page.waitForEvent("download"), page.click(".g-fill button.button")]);
  check("run: the filled form downloads under its own name", download.suggestedFilename() === "filled-hospitality-request.pdf", download.suggestedFilename());
  const form = (await PDFDocument.load(fs.readFileSync(await download.path()))).getForm();
  const got = Object.fromEntries(form.getFields().map((f) => [f.getName(), f.getText ? f.getText() : f.getSelected()]));
  check("run: the filled PDF has the answers", got.fund === "state" && got.meal === "dinner" && got.headcount === "10" && got.total === "500" && got.purpose === "Dinner for the visiting review panel.", JSON.stringify(got));
  check("run: seven notebook lines", (await lines()).length === 7, (await lines()).join(" | "));
  await page.screenshot({ path: path.join(OUT, "6-run-done.png") });

  await page.click("#back");
  await pause(200);
  check("run: Back takes off the last line", (await lines()).length === 6 && (await where()) === "Waiting at Fields: Business purpose", await where());

  // Edits mid-run replay the notebook.
  await replace('{ "match": ["state", "dinner"], "value": 35 }', '{ "match": ["state", "dinner"], "value": 60 }');
  const after60 = await page.$$eval(".guide .shown", (n) => n.map((x) => x.textContent));
  check("run: raising the cap replays without the exception", !after60.some((t) => t.includes("over the per-person cap")) && (await where()) === "Waiting at Fields: Business purpose", await where());
  await replace('{ "label": "No", "value": "no", "to": "purchase" }', '{ "label": "No", "value": "nope", "to": "purchase" }');
  const unused = await page.$$eval(".notebook li.unused", (n) => n.length);
  check("run: an answer that no longer fits stops there; later lines go gray", unused === 6 && (await where()) === "Waiting at Question: Personal occasion?", `${unused} gray, ${await where()}`);
  await replace(text);
  check("run: undoing the edit picks the lines back up", (await page.$$eval(".notebook li.unused", (n) => n.length)) === 0 && (await where()) === "Waiting at Fields: Business purpose", await where());
  await replace('"arrows": [{ "to": "fill" }]', '"arrows": [{ "to": "fil" }]');
  await page.fill("#f-purpose", "Dinner for the visiting review panel.");
  await page.click(".now button.primary");
  await pause(300);
  check("run: a broken arrow stops the run, saying why", (await where()) === "Stopped" && (await page.textContent(".now.stopped p")) === 'Goes to "fil", which isn\'t a block', await page.textContent(".now.stopped p"));
  await page.click('.now button:text-is("Show me in the JSON")');
  await pause(200);
  check("run: Show me selects the broken arrow", (await page.evaluate(() => document.getSelection().toString())) === '"fil"');
  await replace(text.replace('{ "field": "fund", "value": "{{funding}}" }', '{ "field": "funds", "value": "{{funding}}" }'));
  const pdfProblem = await page.$$eval("#problems button", (n) => n.map((x) => x.textContent));
  check("files: a map field that isn't in the PDF is caught", pdfProblem.some((m) => m.startsWith('hospitality-request.pdf has no field "funds"')), pdfProblem.join(" | "));
  await replace(text);

  await page.click('.tab[data-tab="diagram"]');
  await pause(400);
  const taken = await page.$$eval(".edge.taken", (n) => n.length);
  const currentBox = await page.$$eval(".node.current", (n) => n.map((x) => x.textContent));
  // By now the purpose has been answered again, so the run is at the end.
  check("diagram: the run's path and where it is", taken >= 8 && currentBox.length === 1 && currentBox[0] === "Info: Done", `${taken} arrows, at ${currentBox.join("")}`);
  await page.screenshot({ path: path.join(OUT, "7-run-path.png") });

  // The catalog: edits save themselves, versions, going back, status, a new process. Nobody saves;
  // Publish is one button that never moves, with the choices in its panel.
  await page.click('.tab[data-tab="diagram"]');
  await replace('"title": "Who approves",', '"title": "Who approves it",');
  check("catalog: an edit shows as being edited, with no Save or Discard", (await state()) === "Editing version 1" && !(await page.$("#save")) && !(await page.$("#discard")) && (await versionNames()).length === 1 && (await headButtons()) === "Publish", `${await state()} | ${await headButtons()}`);
  check("publish: while editing, the panel publishes the changes as the next version, or unpublishes what staff see", (await panel()) === "Publish current version (v2) | Unpublish v1", await panel());
  await pick("student-hire");
  await pause(700);
  await pick("hospitality");
  await pause(700);
  check("catalog: leaving the process saved the edit as v2", JSON.stringify(await versionNames()) === JSON.stringify(["v2 · Saved from the editor", "v1 · published · Hand-written example"]), (await versionNames()).join(" | "));
  const showBoxes = () => page.$$eval(".node.show", (n) => n.map((x) => x.textContent));
  check("catalog: the diagram shows v2", (await showBoxes()).includes("Card: Who approves it"));
  check("publish: the examples start published at v1, and v2 can be", (await panel()) === "Publish current version (v2) | Unpublish v1" && (await state()) === "Version 2, not published, staff see version 1" && (await page.$eval("#publish-button", (b) => b.classList.contains("primary"))), `${await state()} | ${await panel()}`);
  await publish();
  check("publish: v2 is the published one; the panel can take it off", (await versionNames())[0] === "v2 · published · Saved from the editor" && (await versionNames())[1] === "v1 · Hand-written example" && (await state()) === "Version 2, published" && (await panel()) === "Unpublish v2" && !(await page.$eval("#publish-button", (b) => b.classList.contains("primary"))), `${(await versionNames()).join(" | ")} | ${await panel()}`);
  const live = await page.evaluate(() => fetch("/api/published").then((r) => r.json()));
  check("publish: the published list has both examples, this one at v2", JSON.stringify(live.map((p) => [p.published.title, p.published.version])) === JSON.stringify([["Food for a department event", 2], ["Hire a student assistant", 1]]), JSON.stringify(live.map((p) => [p.id, p.published.version])));
  await pickVersion(1);
  await pause(700);
  check("catalog: opening v1 shows v1, with Restore", (await showBoxes()).includes("Card: Who approves") && (await state()) === "Viewing version 1 of 2, staff see version 2" && (await headButtons()) === "Restore v1 | Publish", `${await state()} | ${await headButtons()}`);
  check("publish: an older version can be published from the panel, to go back to it", (await panel()) === "Publish this version (v1) | Unpublish v2", await panel());
  await page.click("#restore");
  await pause(500);
  check("catalog: saving v1 unchanged brings it back as v3", (await versionNames())[0] === "v3 · Brought back v1" && (await showBoxes()).includes("Card: Who approves"), (await versionNames())[0]);
  await replace(text.replace('"title": "Who approves",', '"title": "Approvals",'));
  await pickVersion(2);
  await pause(900);
  check("catalog: switching versions saves the edit first, as v4", (await versionNames())[0] === "v4 · Saved from the editor" && (await showBoxes()).includes("Card: Who approves it") && (await state()) === "Viewing version 2 of 4, published", `${(await versionNames())[0]} | ${await state()}`);
  dialogAnswer = "Travel claim";
  await page.click("#process-button");
  await page.click("#new");
  await pause(900);
  const procs = await processNames();
  check("catalog: a new process", procs.includes("Travel claim") && (await openId()) === "travel-claim" && (await page.textContent("#status")) === "1 blocks", `${procs.join(" | ")}, ${await page.textContent("#status")}`);

  // Demo Autofill on a process with no hand-written answers: made up on the server (the fake here).
  const trip = { id: "travel-claim", title: "Travel claim", start: "trip", blocks: [
    { id: "trip", type: "fields", title: "Trip", text: "The trip", fields: [{ name: "city", label: "City", type: "text" }, { name: "nights", label: "Nights", type: "number" }, { name: "ticket", label: "Plane ticket", type: "file" }], arrows: [{ to: "done" }] },
    { id: "done", type: "info", title: "Done", text: "Done." },
  ] };
  await replace(JSON.stringify(trip, null, 2));
  await page.click('.tab[data-tab="run"]');
  await pause(300);
  await page.click(".now .demo-fill");
  await page.waitForFunction(() => document.querySelector("#f-city")?.value, null, { timeout: 5000 });
  const filledIn = [await page.inputValue("#f-city"), await page.inputValue("#f-nights"), await page.$eval("#f-ticket", (i) => i.files[0]?.name)];
  check("run: Autofill on any other process, with made-up answers", filledIn.join() === "Example city,1,plane-ticket.pdf", filledIn.join(" | "));
  await page.click('.tab[data-tab="diagram"]');

  // The AI tab: this process's documents, a run with the scripted model, the result saved as a draft.
  await pick("hospitality");
  await pause(800);
  await page.click('.left-tab[data-left="ai"]');
  await pause(200);
  const docLines = () => page.$$eval(".docs li", (n) => n.map((x) => x.textContent));
  check("ai: the process's documents, with their fields", (await docLines()).length === 1 && (await docLines())[0].startsWith("hospitality-request.pdf PDF, 5 fields"), (await docLines()).join(" | "));
  check("ai: the editor is hidden", await page.$eval("#editor", (e) => getComputedStyle(e).display === "none"));
  const shown = async (sel) => page.$eval(sel, (e) => getComputedStyle(e).display !== "none");
  check("ai: the right side keeps its tab", (await shown("#diagram")) && !(await shown("#run")) && !(await shown("#back")));
  const notes = path.join(OUT, "notes.md");
  fs.writeFileSync(notes, "# Notes\nMade up for the test.");
  await page.setInputFiles('.ai-panel input[type="file"]', notes);
  await pause(600);
  check("ai: uploading adds a document", (await docLines()).some((l) => l.startsWith("notes.md text")), (await docLines()).join(" | "));
  // Dropping files on the assistant's side adds them too; other kinds are named and left out.
  const dropped = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(["# Dropped"], "dropped.md", { type: "text/markdown" }));
    d.items.add(new File(["x"], "letter.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    return d;
  });
  await page.dispatchEvent(".ai-docs", "dragenter", { dataTransfer: dropped });
  await page.dispatchEvent(".ai-docs", "dragover", { dataTransfer: dropped });
  check("ai: a file dragged over the assistant says where it goes", await page.$eval("#ai", (e) => e.classList.contains("dropping") && getComputedStyle(e, "::after").content.includes("Drop to add")));
  await page.dispatchEvent(".ai-docs", "drop", { dataTransfer: dropped });
  await pause(800);
  check("ai: dropping adds the documents, and names what it can't keep", (await docLines()).some((l) => l.startsWith("dropped.md text")) && (await page.textContent("#notice")) === "Only PDF, text and markdown files. Not added: letter.docx" && !(await page.$eval("#ai", (e) => e.classList.contains("dropping"))), `${(await docLines()).join(" | ")} | ${await page.textContent("#notice")}`);
  await page.click('.docs li:has-text("dropped.md") .doc-remove');
  await pause(500);
  const latestBefore = (await page.$$eval("#history-list .menu-item", (o) => o.map((x) => x.dataset.version)))[0];
  check("ai: before a request, an empty box and the ways to start", (await page.isVisible(".ai-welcome")) && (await page.inputValue("#ai-request")) === "" && (await page.$eval(".ai-send", (b) => b.disabled)) && (await page.$$eval(".ai-suggestion", (n) => n.map((x) => x.textContent))).join() === "Draft it from the documents,Make the help text plainer,Fix the problems");
  await page.click('.ai-suggestion:text-is("Draft it from the documents")');
  check("ai: a way to start fills the box, ready to send", (await page.inputValue("#ai-request")) === "Draft this process from its documents. Keep it to a maximum of 20 blocks; concise and helpful." && !(await page.$eval(".ai-send", (b) => b.disabled)));
  // Send, and look in the same moment: the status stays on the version it started from.
  const stateBefore = await state();
  const during = await page.evaluate(() => {
    document.querySelector(".ai-send").click();
    const shown = [...document.querySelectorAll("#restore")].filter((b) => !b.hidden).length;
    return [document.querySelector("#state").textContent, shown, document.querySelector("#publish-button").disabled];
  });
  check("ai: while it works, the status stays put and Publish waits", during[0] === stateBefore && during[1] === 0 && during[2] === true, `${during[0]} | ${during[1]} buttons | publish off: ${during[2]}`);
  await page.waitForSelector(".ai-outcome", { timeout: 15000 });
  await pause(800);
  const outcome = await page.textContent(".ai-outcome");
  check("ai: one line says how it went", new RegExp(`^Saved as v${Number(latestBefore) + 1} in \\d+s, no problems\\.$`).test(outcome), outcome);
  check("ai: the summary, on its own", (await page.textContent(".ai-summary")) === "A scripted draft for the tests.", await page.textContent(".ai-summary"));
  check("ai: the request shows as sent, and the box is empty for the next", (await page.textContent(".you-said")).startsWith("Draft this process") && (await page.inputValue("#ai-request")) === "" && (await page.$eval(".ai-send", (b) => b.disabled)));
  const folds = await page.$$eval(".ai-more", (n) => n.map((d) => `${d.querySelector("summary").textContent}${d.open ? " (open)" : ""}`));
  check("ai: open questions and steps folded away", folds.length === 2 && folds[0] === "1 open question" && folds[1] === "How it got there: 4 steps", folds.join(" | "));
  check("ai: the steps aren't shown until opened", !(await page.isVisible(".ai-log")));
  await page.click('.ai-more summary:has-text("open question")');
  check("ai: opening shows the questions", (await page.$$eval(".ai-questions li", (n) => n.map((x) => x.textContent))).join() === "Is this a real model? No, a fake.");
  await page.click('.ai-more summary:has-text("How it got there")');
  const log = await page.$$eval(".ai-log li", (n) => n.map((x) => x.textContent));
  check("ai: it drafts, sees the error, fixes it", log.includes("Wrote the page: 1 error") && log.includes("Changed part of the page: no problems"), log.join(" | "));
  check("ai: what it cost", /tokens in .* About \$\d+\.\d\d at list prices\./.test(await page.textContent(".ai-panel p.small")), await page.textContent(".ai-panel p.small"));
  const newest = (await versionNames())[0];
  check("ai: the version list shows it", newest === `v${Number(latestBefore) + 1} · AI: Draft this process from its documents. Keep it to a maximum of 20 bloc...`, newest);
  // The title wraps onto two lines in the oval; SVG text joins them without a space.
  const oval = await page.$$eval('.node[data-node="start"] tspan', (t) => t.map((x) => x.textContent).join(" "));
  check("ai: the diagram shows the AI's page", oval === "Food for a department event (AI draft)", oval);
  check("ai: nothing left to save after", !(await state()).startsWith("Editing"), await state());
  await pause(300);
  await page.screenshot({ path: path.join(OUT, "8-ai-reply.png"), clip: { x: 0, y: 150, width: 640, height: 420 } });

  // A follow-up: it joins the conversation, and what was said before goes with it.
  const sentToAi = [];
  page.on("request", (r) => r.url().endsWith("/ai") && sentToAi.push(r.postDataJSON()));
  await page.fill("#ai-request", "Make the help text plainer.");
  await page.click(".ai-send");
  await page.waitForFunction(() => document.querySelectorAll(".ai-outcome").length === 2, null, { timeout: 15000 });
  await pause(800);
  const asked = await page.$$eval(".you-said", (n) => n.map((x) => x.textContent));
  check("ai: a follow-up joins the conversation", asked.length === 2 && asked[1] === "Make the help text plainer.", asked.join(" | "));
  const history = sentToAi.at(-1)?.history ?? [];
  check("ai: and carries what was said before", history.length === 1 && history[0].request.startsWith("Draft this process") && history[0].reply.startsWith("Summary: A scripted draft"), JSON.stringify(history).slice(0, 200));
  await page.screenshot({ path: path.join(OUT, "8-ai-conversation.png") });
  await page.click(".ai-new");
  check("ai: New conversation starts over", (await page.isVisible(".ai-welcome")) && (await page.$$(".you-said")).length === 0);
  await page.click('.docs li:has-text("notes.md") .doc-remove');
  await pause(500);
  check("ai: removing a document", (await docLines()).length === 1);
  await pick("student-hire");
  await pause(800);
  check("ai: a new process starts the AI fresh", (await page.$$eval(".ai-log li", (n) => n.length)) === 0 && (await page.textContent(".ai-welcome h2")) === "Process Assistant" && (await page.textContent(".ai-welcome p")) === "I can help synthesize information into helpful, repeatable processes." && (await page.inputValue("#ai-request")) === "");
  await page.screenshot({ path: path.join(OUT, "8-ai.png") });
  await page.click('.left-tab[data-left="json"]');

  // The legend's chips line up. Two styles meant for the page (forms, the AI tab) once reached them.
  await page.click('.tab[data-tab="diagram"]');
  await page.click("#key-button");
  const chips = await page.$$eval(".legend .chip:not(.end)", (c) => c.map((x) => x.getBoundingClientRect().height));
  check("the Key opens, its chips all one height", chips.length === 6 && chips[0] > 0 && new Set(chips).size === 1, chips.join(" "));
  await page.keyboard.press("Escape");
  check("Esc closes the Key", !(await page.isVisible("#key-menu")));

  // The page as builders and staff see it: no ?json, so no JSON tab; the AI is the left side.
  await page.goto(URL);
  await page.waitForSelector(".node");
  await pause(500);
  check("page: no JSON tab or editor without ?json", !(await page.isVisible(".left-tabs")) && !(await page.isVisible("#editor")) && (await page.isVisible(".ai-panel")));
  await page.click('.tab[data-tab="run"]');
  check("page: no run status line on the Run tab", !(await page.isVisible("#where")));
  await page.click('.tab[data-tab="diagram"]');
  await pick("student-hire");
  await pause(800);
  const field = (p) => `#inspector [data-path='${JSON.stringify(p)}']`;
  const boxAt = async (sel) => {
    const r = await (typeof sel === "string" ? await page.$(sel) : sel).boundingBox();
    await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    await pause(300);
  };

  // Click a box: its text, ready to change.
  await boxAt('.node[data-block="3"]');
  check("edit: clicking a box opens its editor", (await page.isVisible("#inspector")) && (await page.textContent(".insp-kind")) === "Question" && (await page.inputValue(field(["blocks", 3, "title"]))) === "Funding");
  const answers = await page.$$eval("#inspector .insp-field input", (n) => n.slice(1).map((x) => x.value));
  check("edit: its answers, by label", answers.join() === "State funds,Foundation,A grant", answers.join(" | "));
  check("edit: the box is outlined", (await page.$$eval(".node.active", (n) => n.map((x) => x.textContent))).join() === "Question: Funding");
  await page.fill(field(["blocks", 3, "title"]), "How it's paid for");
  await pause(800);
  const texts = await page.$$eval(".node .box-text", (t) => t.map((x) => x.textContent));
  check("edit: the diagram follows", texts.includes("Question: How it's paid for"), texts.join(" | "));
  check("edit: it's being edited, not saved yet", (await state()) === "Editing version 1" && (await versionNames()).length === 1, await state());
  check("edit: what you typed stays put while the diagram redraws", (await page.inputValue(field(["blocks", 3, "title"]))) === "How it's paid for" && (await page.evaluate(() => document.activeElement?.dataset.path)) === JSON.stringify(["blocks", 3, "title"]));
  await page.fill(field(["blocks", 3, "help"]), "");
  await pause(500);
  check("edit: emptying an optional help takes it out", !(await page.isVisible('.node.error')) && (await page.inputValue(field(["blocks", 3, "help"]))) === "");

  // A form's arrows: labels can change, formulas show but can't.
  await boxAt('.node[data-block="7"]'); // Fields: Department's part
  const hints = await page.$$eval("#inspector .insp-hint", (n) => n.map((x) => x.textContent));
  check("edit: formulas show", hints.some((h) => h.includes("hours_per_week > max_hours")), hints.join(" | "));
  check("edit: but can't be changed here", (await page.$$("#inspector [data-path*='when']")).length === 0);
  check("edit: a form's fields, by label", (await page.inputValue(field(["blocks", 7, "fields", 0, "label"]))) === "Position title");

  // Click an arrow: its block, at that arrow's label.
  await boxAt((await page.evaluateHandle(() => [...document.querySelectorAll(".edge .label-text")].find((t) => t.textContent === "over 20 hours"))).asElement());
  const focused = await page.evaluate(() => [document.activeElement?.dataset.path, document.activeElement?.value]);
  check("edit: clicking an arrow goes to its label", focused[1] === "over 20 hours" && focused[0].endsWith(',"label"]'), focused.join(" | "));
  await page.keyboard.press("Escape");
  await pause(600);
  check("edit: Esc closes it", !(await page.isVisible("#inspector")) && (await page.$$(".node.active")).length === 0);
  const saved = await versionNames();
  check("edit: closing it saves the changes as v2", saved[0] === "v2 · Saved from the editor" && (await state()) === "Version 2, not published, staff see version 1", `${saved.join(" | ")} | ${await state()}`);

  // The title oval: the process's own text.
  await boxAt('.node[data-node="start"]');
  check("edit: the title oval edits the process", (await page.textContent(".insp-kind")) === "Process" && (await page.inputValue(field(["title"]))) === "Hire a student assistant" && (await page.$$(`${field(["examples", 0])}`)).length === 1);
  await page.keyboard.press("Escape");
  await pause(300);
  check("edit: closing a box with nothing changed saves nothing", (await versionNames()).length === 2);

  await publish();
  check("header: published and up to date, just Publish, plain, to unpublish from", (await state()) === "Version 2, published" && (await headButtons()) === "Publish" && (await panel()) === "Unpublish v2", `${await state()} | ${await headButtons()}`);
  await page.click("#process-button");
  const rows = await page.$$eval('[data-view="main"] :is(.menu-head, .menu-row)', (n) => n.map((x) => x.textContent));
  check("menu: this process's actions first, then switching", rows.join(" | ") === "This process | Rename | Delete | Switch to", rows.join(" | "));
  await page.keyboard.press("Escape");
  await page.click("#history-button");
  const meta = await page.$$eval("#history-list .menu-meta", (n) => n.map((x) => x.textContent));
  check("history: the clock beside the name lists each version, who saved it, and when", (await page.textContent("#history-menu .menu-head")) === "Version history: 2 versions, newest first" && meta[0] === "Local user, just now", `${await page.textContent("#history-menu .menu-head")} | ${meta.join(" | ")}`);
  await page.keyboard.press("Escape");
  await page.click("#process-button");
  await page.fill("#process-find", "food");
  // The scripted AI adds "(AI draft)" to the title each run, and it ran twice above.
  check("header: the process menu finds by name", JSON.stringify(await processNames()) === JSON.stringify(["Food for a department event (AI draft) (AI draft)"]), (await processNames()).join(" | "));
  const metas = await page.$$eval("#process-list .menu-meta", (n) => n.map((x) => x.textContent));
  check("header: and says what's published", metas[0] === "Version 2, published", metas.join(" | "));
  await page.keyboard.press("Escape");
  check("header: Esc closes it", !(await page.isVisible("#process-menu")));

  // This process: rename, then delete.
  await page.click("#process-button");
  await page.click("#rename-open");
  check("rename: opens in the menu with the name to change", (await page.isVisible("#rename-input")) && (await page.inputValue("#rename-input")) === "Hire a student assistant", await page.inputValue("#rename-input"));
  await page.fill("#rename-input", "Hire a student worker");
  await page.click("#rename");
  await pause(800);
  check("rename: the new name shows, as a new version", (await page.textContent("#process-title")) === "Hire a student worker" && (await state()) === "Version 3, not published, staff see version 2", `${await page.textContent("#process-title")} | ${await state()}`);
  check("rename: History says so", (await versionNames())[0] === 'v3 · Renamed to "Hire a student worker"', (await versionNames())[0]);
  const staffSee = await page.evaluate(async () => (await (await fetch("/api/published")).json()).map((p) => `${p.published.title} v${p.published.version}`));
  check("rename: staff see the new name straight away, on the version they had", staffSee.includes("Hire a student worker v2"), staffSee.join(" | "));
  await boxAt('.node[data-block="7"]');
  await page.fill(field(["blocks", 7, "title"]), "The department's part");
  await pause(600);
  await page.click("#process-button");
  await page.click("#rename-open");
  check("rename: says what staff see", (await page.textContent("#rename-note")) === "If it's published, staff see the new name straight away.");
  await page.fill("#rename-input", "Hire a student aide");
  await page.click("#rename");
  await pause(1000);
  const renamed = await versionNames();
  check("rename: edits are saved first, so the renamed version has them", renamed[0] === 'v5 · Renamed to "Hire a student aide"' && renamed[1] === "v4 · Saved from the editor" && (await page.$$eval(".node .box-text", (t) => t.map((x) => x.textContent.replace(/\s+/g, "")))).includes("Fields:Thedepartment'spart"), renamed.slice(0, 2).join(" | "));
  await page.keyboard.press("Escape");
  await pickVersion(1);
  await pause(700);
  await page.click("#process-button");
  await page.click("#rename-open");
  await page.fill("#rename-input", "Hire a student helper");
  await page.click("#rename");
  await pause(800);
  const boxTexts = await page.$$eval(".node .box-text", (t) => t.map((x) => x.textContent));
  check("rename: from an older version, renames the newest and keeps its changes", (await page.textContent("#process-title")) === "Hire a student helper" && (await state()) === "Version 6, not published, staff see version 2" && boxTexts.includes("Question: How it's paid for") && boxTexts.some((t) => t.replace(/\s+/g, "") === "Fields:Thedepartment'spart"), `${await state()} | ${boxTexts.join(" | ")}`);

  // Unpublish, from the Publish panel: off the Processes screen, every version kept; then published
  // again for the checks below.
  check("unpublish: in the Publish panel, under publishing what's open", (await panel()) === "Publish current version (v6) | Unpublish v2", await panel());
  await page.click("#publish-button");
  await page.click("#unpublish");
  await pause(700);
  const stillListed = await page.evaluate(async () => (await (await fetch("/api/published")).json()).map((p) => p.id));
  check("unpublish: off the Processes screen; the panel offers Publish only", !stillListed.includes("student-hire") && (await state()) === "Version 6, not published" && (await panel()) === "Publish current version (v6)", `${stillListed.join(" | ")} | ${await state()}`);
  check("unpublish: every version kept", (await versionNames()).length === 6);
  await publish();

  await pick("travel-claim");
  await pause(600);
  await page.click("#process-button");
  await page.click("#delete-process");
  await pause(1000);
  const left = await processNames();
  check("delete: the process is gone, and another one opens", !left.includes("Travel claim") && (await openId()) !== "travel-claim" && left.length === 2, `${left.join(" | ")}, open: ${await openId()}`);
  await page.screenshot({ path: path.join(OUT, "9-edit.png") });

  // The Processes screen: the published ones, a search, and going through one.
  await page.click('.screen-tab[data-screen="processes"]');
  await pause(700);
  const titles = () => page.$$eval(".lib-title", (n) => n.map((x) => x.textContent));
  check("processes: the published ones, under their latest names", JSON.stringify(await titles()) === JSON.stringify(["Food for a department event", "Hire a student helper"]), (await titles()).join(" | "));
  check("processes: Build is hidden", !(await page.isVisible("#app")));
  const view = () => page.$eval(".lib-items", (n) => (n.classList.contains("grid") ? "grid" : "list"));
  check("processes: a list first, a row each with what it's for", (await view()) === "list" && (await page.getAttribute('.lib-views [data-view="list"]', "aria-pressed")) === "true" && (await page.$$eval(".lib-item .lib-desc", (n) => n.length)) === 2);
  await page.click('.lib-views [data-view="grid"]');
  check("processes: or a grid", (await view()) === "grid" && (await page.getAttribute('.lib-views [data-view="grid"]', "aria-pressed")) === "true");
  await page.screenshot({ path: path.join(OUT, "10b-processes-grid.png") });
  await page.reload();
  await page.waitForSelector(".lib-item");
  check("processes: the browser keeps which", (await view()) === "grid");
  await page.click('.lib-views [data-view="list"]');
  await page.screenshot({ path: path.join(OUT, "10-processes.png") });
  await page.fill(".lib-search", "food event");
  check("processes: search", JSON.stringify(await titles()) === JSON.stringify(["Food for a department event"]), (await titles()).join(" | "));
  await page.fill(".lib-search", "parking permit");
  check("processes: nothing matches", (await page.textContent(".lib-empty")) === 'Nothing matches "parking permit".');
  await page.fill(".lib-search", "");
  await page.click('.lib-item[data-id="student-hire"]');
  await pause(500);
  check("processes: it runs the published version, under a heading and where it sits", (await page.textContent(".lib-heading")) === "Hire a student helper" && (await page.textContent(".lib-crumbs")).startsWith("Processes/Hire a student helper") && (await page.textContent(".lib-run .now h2")).length > 0);
  check("processes: no Back or Start over before the first answer", (await page.$$(".lib-run .g-back")).length === 0 && !(await page.isVisible(".lib-restart")));
  await page.click('.lib-run .now .answers button:text-is("New")');
  await pause(300);
  const funding = await page.textContent(".lib-run .now h2");
  check("processes: answering moves on, one step at a time", (await page.textContent(".lib-run .g-answers summary")) === "Your answers so far (1)" && (await page.isVisible(".lib-run .g-back")) && (await page.isVisible(".lib-restart")) && /paid for/.test(await page.textContent(".lib-run .now")), funding);
  check("processes: what's new since the answer shows above the step", (await page.textContent(".lib-run .shown .g-doc-sub")) === "form-105.pdf" && (await page.textContent(".lib-run .now .g-caption")) === "Step 2");
  await page.click(".lib-run .g-back");
  await pause(300);
  check("processes: Back goes to the step before", (await page.$$(".lib-run .g-answers")).length === 0 && (await page.$$('.lib-run .now .answers button:text-is("New")')).length === 1);
  await page.click('.lib-run .now .answers button:text-is("New")');
  await pause(300);
  await page.click('.lib-run .now .answers button:text-is("State funds")');
  await pause(300);
  const signers = await page.$$eval(".lib-run .g-signers ol", (o) => o.map((x) => `${x.className}:${x.getAttribute("start") ?? 1}:${x.children.length}`));
  check("processes: who signs, numbered straight through, the person's part first", signers.length === 2 && signers[0] === "g-steps:1:2" && signers[1] === "g-steps theirs:3:3", signers.join(" | "));
  await pause(200);
  await page.click('.lib-run .now .answers button:text-is("Yes, fill it in")');
  await pause(300);
  check("processes: a form, with no Autofill button (that's for builders)", (await page.$$(".lib-run .now form.fields")).length === 1 && (await page.$$(".lib-run .demo-fill")).length === 0);
  await page.screenshot({ path: path.join(OUT, "11-processes-run.png") });
  await page.click(".lib-run .g-answers summary");
  // "Funding" was renamed above, in the block editor, and published.
  await page.click(`.lib-run .g-answers dt:text-is("How it's paid for") + dd .g-change`);
  await pause(300);
  check("processes: Change goes back to that step", (await page.$$('.lib-run .now .answers button:text-is("State funds")')).length === 1 && (await page.textContent(".lib-run .g-answers summary")) === "Your answers so far (1)", await page.textContent(".lib-run .g-answers summary"));
  await page.click(".lib-crumb");
  await pause(300);
  check("processes: All processes goes back to the list", (await titles()).length === 2);
  await page.click('.lib-item[data-id="student-hire"]');
  await pause(300);
  await page.click('.screen-tab[data-screen="build"]');
  await pause(300);
  await page.click("#home");
  await pause(500);
  check("home: the title goes to the Processes list, from Build, out of a process being gone through", (await page.isVisible("#library")) && (await page.isVisible(".lib-search")) && (await titles()).length === 2);
  await page.click('.screen-tab[data-screen="build"]');
  await pause(300);
  check("page: back on Build", (await page.isVisible("#app")) && !(await page.isVisible("#library")));

  check("no console or page errors", errors.length === 0, errors.join(" | "));

  // Signed in: a second server with the fake sign-in (ADMIN_ASSISTANT_AUTH=fake), the way the deployed app
  // works minus Cognito. Any email signs in; one with "builder" in it is a builder.
  process.env.ADMIN_ASSISTANT_AUTH = "fake";
  process.env.ADMIN_ASSISTANT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "admin-assistant-data-auth-"));
  const authServer = await createServer({ root: ROOT, logLevel: "error", server: { port: 5198 } });
  await authServer.listen();
  const authUrl = authServer.resolvedUrls.local[0];
  const seen = [];
  const page2 = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  page2.on("pageerror", (e) => errors.push(e.message));
  page2.on("request", (r) => r.url().includes("/api/") && seen.push({ url: r.url(), method: r.method(), headers: r.headers() }));
  await page2.goto(authUrl);
  await page2.waitForSelector(".gate-form");
  check("sign in: the page opens on the sign-in screen, nothing else showing", (await page2.isVisible("#gate")) && !(await page2.isVisible(".screens")) && !(await page2.isVisible("#app")));
  await page2.fill('.gate-form input[type="email"]', "nobody@example.edu");
  await page2.fill('.gate-form input[type="password"]', "wrong");
  await page2.click(".gate-form button.primary");
  await pause(300);
  check("sign in: a wrong email or password says so", (await page2.textContent(".gate-note")) === "That email or password isn't right.", await page2.textContent(".gate-note"));
  await page2.screenshot({ path: path.join(OUT, "12-sign-in.png") });
  await page2.fill('.gate-form input[type="email"]', "pat.builder@example.edu");
  await page2.fill('.gate-form input[type="password"]', "temporary");
  await page2.click(".gate-form button.primary");
  await page2.waitForSelector('.gate-form h1:text-is("Choose your password")');
  await page2.fill('.gate-form input[autocomplete="new-password"] >> nth=0', "Abcdefgh1234!");
  await page2.fill('.gate-form input[autocomplete="new-password"] >> nth=1', "Abcdefgh1234?");
  await page2.click(".gate-form button.primary");
  check("sign in: a new password typed twice has to match", (await page2.textContent(".gate-note")) === "The two passwords don't match.");
  await page2.fill('.gate-form input[autocomplete="new-password"] >> nth=1', "Abcdefgh1234!");
  await page2.click(".gate-form button.primary");
  await page2.waitForSelector(".lib-item");
  check("sign in: a builder lands on Processes, the home, with their initials top right", (await page2.isVisible("#library")) && (await page2.textContent("#who")) === "PB", await page2.textContent("#who"));
  await page2.click('.screen-tab[data-screen="build"]');
  await page2.waitForSelector(".node");
  await page2.click("#who");
  const menuBox = await (await page2.$("#who-menu")).boundingBox();
  check("the account menu opens under the initials, on screen, with Sign out", menuBox.x + menuBox.width <= 1500 && (await page2.isVisible("#sign-out")), `right edge at ${menuBox.x + menuBox.width}`);
  await page2.keyboard.press("Escape");
  check("a builder gets Settings next to their initials", await page2.isVisible("#settings"));
  const status = seen.find((r) => r.url.endsWith("/api/status"));
  check("signed in: every call carries the token", !!status && status.headers["x-admin-token"]?.startsWith("fake."), JSON.stringify(status?.headers).slice(0, 120));
  const box0 = await (await page2.$('.node[data-block="0"]')).boundingBox();
  await page2.mouse.click(box0.x + box0.width / 2, box0.y + box0.height / 2);
  await pause(300);
  await page2.fill(`#inspector [data-path='${JSON.stringify(["blocks", 0, "title"])}']`, "New or continuing hire");
  await pause(800);
  await page2.click(".insp-close");
  await pause(800);
  const savedReq = seen.find((r) => r.method === "POST" && r.url.endsWith("/v"));
  check("signed in: a call with a body carries its SHA-256 too", !!savedReq && /^[0-9a-f]{64}$/.test(savedReq.headers["x-amz-content-sha256"] ?? ""), JSON.stringify(savedReq?.headers).slice(0, 160));
  check("signed in: who saved is the signed-in person", (await page2.$$eval("#history-list .menu-meta", (n) => n.map((x) => x.textContent)))[0]?.startsWith("pat.builder@example.edu"), (await page2.$$eval("#history-list .menu-meta", (n) => n.map((x) => x.textContent))).join(" | "));
  const notes2 = path.join(OUT, "notes2.md");
  fs.writeFileSync(notes2, "# Notes\nSigned in.");
  await page2.setInputFiles('.ai-panel input[type="file"]', notes2);
  await pause(800);
  const docs2 = await page2.$$eval(".docs li .doc-name", (n) => n.map((x) => x.textContent));
  const putReq = seen.find((r) => r.method === "PUT" && r.url.endsWith("/bytes"));
  check("signed in: a document uploads in three calls, the bytes with the token", docs2.includes("notes2.md") && !!putReq && !!putReq.headers["x-admin-token"], docs2.join(" | "));
  await page2.click("#settings");
  await pause(400);
  check("settings: People lists who's here, under Home / Settings", (await page2.isVisible("#settings-screen")) && (await page2.textContent(".ppl h1")) === "Settings" && (await page2.textContent(".ppl .lib-crumbs")) === "Home/Settings" && (await page2.$$eval(".ppl-table tbody tr", (n) => n.length)) >= 1);
  await page2.fill(".ppl-invite input[type=email]", "new@example.edu");
  await page2.click(".ppl-invite button.primary");
  await pause(400);
  check("people: inviting locally says there's no sign-in to invite to", (await page2.textContent(".ppl-note")).includes("no sign-in locally"), await page2.textContent(".ppl-note"));
  await page2.screenshot({ path: path.join(OUT, "13-people.png") });
  await page2.click(".ppl .lib-crumb");
  await pause(400);
  check("settings: Home goes to Processes", (await page2.isVisible("#library")) && !(await page2.isVisible("#settings-screen")));
  await page2.click("#who");
  await page2.click("#sign-out");
  await page2.waitForSelector(".gate-form");
  check("sign out: back to the sign-in screen", await page2.isVisible("#gate"));

  // Staff: Processes only, and the API refuses builder calls.
  await page2.fill('.gate-form input[type="email"]', "sam@example.edu");
  await page2.fill('.gate-form input[type="password"]', "whatever");
  await page2.click(".gate-form button.primary");
  await page2.waitForSelector(".lib-item");
  check("staff: land on Processes, with no Build tab and no Settings", (await page2.isVisible("#library")) && !(await page2.isVisible('.screen-tab[data-screen="build"]')) && !(await page2.isVisible("#settings")) && !(await page2.isVisible("#app")));
  const refused = await page2.evaluate(async () => {
    const token = localStorage.getItem("blocks-fake-session");
    const r = await fetch("/api/processes", { headers: { "x-admin-token": token } });
    return [r.status, (await r.json()).error];
  });
  check("staff: the server refuses builder calls, whatever the page shows", refused[0] === 403 && refused[1] === "Builders only", refused.join(" "));
  await page2.click('.lib-item[data-id="hospitality"]');
  await pause(500);
  check("staff: can run a published process", (await page2.textContent(".lib-heading")) === "Food for a department event");
  await page2.screenshot({ path: path.join(OUT, "14-staff.png") });

  // Forgot password: a code by email, then a new password.
  await page2.click("#who");
  await page2.click("#sign-out");
  await page2.waitForSelector(".gate-form");
  await page2.click('.gate-link:text-is("Forgot your password?")');
  await page2.fill('.gate-form input[type="email"]', "sam@example.edu");
  await page2.click(".gate-form button.primary");
  await pause(300);
  check("forgot: asks for the code once the email is sent", (await page2.isVisible('.gate-form input[autocomplete="one-time-code"]')) && (await page2.textContent(".gate-note")).startsWith("If that email has a sign-in"), await page2.textContent(".gate-note"));
  await page2.fill('.gate-form input[autocomplete="one-time-code"]', "111111");
  await page2.fill('.gate-form input[autocomplete="new-password"]', "Abcdefgh1234!");
  await page2.click(".gate-form button.primary");
  await pause(300);
  check("forgot: a wrong code says so", (await page2.textContent(".gate-note")) === "That code isn't right.");
  await page2.fill('.gate-form input[autocomplete="one-time-code"]', "000000");
  await page2.click(".gate-form button.primary");
  await pause(300);
  check("forgot: the new password saves and sign-in is back, with the email filled in", (await page2.textContent(".gate-note")) === "Password saved. Sign in with it." && (await page2.inputValue('.gate-form input[type="email"]')) === "sam@example.edu");
  await authServer.close();

  check("no console or page errors, signed in", errors.length === 0, errors.join(" | "));
  await browser.close();
} catch (e) {
  console.error(e);
  results.push(false);
} finally {
  await server.close();
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed} passed, ${failed} failed. Screenshots in ${OUT}`);
process.exit(failed ? 1 : 0);
