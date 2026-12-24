// A book that won't open says why and offers a way on; a place the e-reader
// moved back can be undone; accented words get a definition.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, webkit } from "playwright";
import { baseURL, engines, openBook, readState, settled, turnPage } from "./reader-harness.mjs";

const md5 = (text) => createHash("md5").update(text).digest("hex");
const BOOK = "HonLib Split Chapter Test";
const post = (path, body) => fetch(`${baseURL}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

async function runEngine(name, engine) {
  const { books } = await fetch(`${baseURL}/api/library`).then((r) => r.json());
  const { id } = books.find((b) => b.title === BOOK);
  await post("/api/progress/reset", { book_id: id });
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    let answer = null;
    await page.route((url) => url.pathname.endsWith("/file"), (route) => (answer ? answer(route) : route.fallback()));
    const problem = page.locator(".reader-problem");
    for (const [say, how] of [
      [/file is gone/, (r) => r.fulfill({ status: 404, json: {} })],
      [/damaged/, (r) => r.fulfill({ status: 200, contentType: "application/epub+zip", body: "nope" })],
      [/can't be reached/, (r) => r.abort()],
    ]) {
      answer = how;
      await page.goto(baseURL, { waitUntil: "networkidle" });
      await page.locator(`#library .series-card[title="${BOOK}"]`).click();
      await page.getByRole("button", { name: "Read", exact: true }).click();
      await problem.waitFor();
      assert.match(await problem.textContent(), say);
    }
    answer = null;
    await problem.getByRole("button", { name: "Try again" }).click();
    await page.locator("#reader-loading").waitFor({ state: "hidden" });
    await settled(page);
    answer = (r) => r.abort();
    await page.keyboard.press("Escape");
    await page.locator("#reader").waitFor({ state: "hidden" });
    await page.locator(`.series-card[title="${BOOK}"]`).first().click();
    if (await page.locator("#book-actions-modal").isVisible()) await page.getByRole("button", { name: "Read", exact: true }).click();
    await problem.getByRole("button", { name: "Back to library" }).click();
    await page.locator("#reader").waitFor({ state: "hidden" });
    answer = null;

    // Read on, then have the e-reader put the place back to the start.
    await post("/api/progress/reset", { book_id: id });
    await openBook(page, BOOK);
    await turnPage(page); await turnPage(page);
    const far = await turnPage(page);
    await page.waitForTimeout(400);
    const sent = await fetch(`${baseURL}/syncs/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-auth-user": "reader", "x-auth-key": md5("test-only") },
      body: JSON.stringify({ document: md5("split-chapter-test.epub"), percentage: 0, progress: "/body/DocFragment[1]/body/p[1]/text()[1].0" }),
    });
    assert.equal(sent.status, 200);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const bar = page.locator("#replaced-bar");
    await bar.waitFor();
    assert.match(await bar.textContent(), /Your e-reader moved this book back from \d+%/);
    assert.notDeepEqual(await settled(page), far);
    await page.locator("#replaced-back").click();
    await bar.waitFor({ state: "hidden" });
    await page.waitForTimeout(300);
    const back = await settled(page);
    assert.deepEqual([back.section, back.page], [far.section, far.page], `${name}: didn't go back to the replaced place`);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(`#inprogress .series-card[title="${BOOK}"]`).click();
    await page.locator("#reader-loading").waitFor({ state: "hidden" });
    assert.equal(await bar.isVisible(), false, "asked again after an answer");
    await context.close();
    console.log(`${name}: books that won't open say why, and a jump by the e-reader can be undone`);
  } finally {
    await browser.close();
  }
}

for (const [name, engine] of engines({ chromium, webkit })) {
  if (!engine) throw new Error(`unsupported browser: ${name}`);
  await runEngine(name, engine);
}
