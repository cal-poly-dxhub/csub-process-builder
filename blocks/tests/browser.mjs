// Drives the demo page in headless Chromium the way a person would: both examples, clicking a
// box, a typo, broken JSON, reload, reset, zoom. Not part of `npm test`.
//
//   npm run browser
//
// Needs a Chromium: CHROME_PATH, or the headless shell Playwright caches
// (npx playwright install chromium-headless-shell). Screenshots go to OUT (default: a temp dir).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.env.OUT || path.join(os.tmpdir(), "blocks-browser");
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

const server = await createServer({ root: ROOT, logLevel: "error", server: { port: 5199 } });
await server.listen();
const URL = server.resolvedUrls.local[0];

try {
  const browser = await chromium.launch({ executablePath: findChrome() });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(URL);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector(".node");
  await pause(400);

  // Student hire, as loaded.
  const options = await page.$$eval("#example option", (o) => o.map((x) => x.textContent));
  check("two examples in the picker", options.length === 2, options.join(" | "));
  const nodes = await page.$$eval(".node", (n) => n.length);
  check("student hire: 14 blocks plus the title oval", nodes === 15, String(nodes));
  check("student hire: status", (await page.textContent("#status")) === "14 blocks", await page.textContent("#status"));
  const labels = await page.$$eval(".edge .label-text", (t) => t.map((x) => x.textContent));
  check("merged option arrow is labeled", labels.includes("State funds or Foundation"), labels.join(" | "));
  const formulas = await page.$$eval(".edge .formula-text", (t) => t.map((x) => x.textContent));
  check("formulas drawn under labels", formulas.includes("hours_per_week > 20"), formulas.join(" | "));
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
  await page.selectOption("#example", "hospitality");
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
  await page.keyboard.press("Meta+A");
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
  await page.keyboard.press("Meta+A");
  await page.keyboard.insertText(text.replace('"start": "occasion",', '"start": "occasion"'));
  await pause(800);
  check("broken JSON: diagram faded", await page.$eval("#diagram", (s) => s.classList.contains("stale")));
  check("broken JSON: status", (await page.textContent("#status")) === "Broken JSON: fix it to redraw", await page.textContent("#status"));
  check("broken JSON: boxes still there", (await page.$$eval(".node", (n) => n.length)) === 15);
  await page.screenshot({ path: path.join(OUT, "5-broken.png") });

  // Reload: what was typed is kept. Reset puts the example back.
  await page.reload();
  await page.waitForSelector(".cm-content");
  await pause(800);
  check("reload keeps the edit", (await page.textContent("#status")) === "Broken JSON: fix it to redraw", await page.textContent("#status"));
  check("reload keeps the example", (await page.$eval("#example", (s) => s.value)) === "hospitality");
  await page.click("#reset");
  await pause(800);
  check("reset puts the example back", (await page.textContent("#status")) === "13 blocks", await page.textContent("#status"));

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

  check("no console or page errors", errors.length === 0, errors.join(" | "));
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
