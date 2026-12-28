// "Not reading" takes a started book out of In Progress and keeps its place.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines } from "./reader-harness.mjs";

const CFI = "epubcfi(/6/4!/4/2)";
const place = async (id) => (await fetch(`${baseURL}/api/progress`).then((r) => r.json())).books[id];

for (const [name, engine] of engines({ chromium, webkit })) {
  if (!engine) throw new Error(`unsupported browser: ${name}`);
  const { books: [book] } = await fetch(`${baseURL}/api/library`).then((r) => r.json());
  await fetch(`${baseURL}/api/progress`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ book_id: book.id, cfi: CFI, percent: 0.4 }) });
  const browser = await engine.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 360, height: 800 } })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const shot = async (what) => { if (process.env.HONLIB_SHOTS) await page.screenshot({ path: `${process.env.HONLIB_SHOTS}/${what}-${name}.png` }); };
    await page.goto(baseURL, { waitUntil: "networkidle" });

    const inProgress = page.locator("#inprogress-section"), toggle = page.locator("#book-action-not-reading");
    await inProgress.locator("[data-book-actions]").click();
    assert.equal(await toggle.textContent(), "Not reading");
    await shot("not-reading-menu");
    await toggle.click();
    await inProgress.waitFor({ state: "hidden" });
    let saved = await place(book.id);
    assert.ok(saved.not_reading);
    assert.deepEqual([saved.cfi, saved.percent], [CFI, 0.4]);

    // Search results say so, and the shelf's menu puts it back.
    await page.evaluate((title) => { const s = document.querySelector("#lib-search"); s.value = title; s.dispatchEvent(new Event("input", { bubbles: true })); }, book.title);
    await page.locator("#flat-results .resume-strip").getByText("40% · Not reading").waitFor();
    await shot("not-reading-results");
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await inProgress.isVisible(), false, "it came back after a reload");
    await page.locator("#library .series-card").first().click();
    assert.equal(await toggle.textContent(), "Back to In Progress (40%)");
    await shot("not-reading-back");
    await toggle.click();
    await inProgress.waitFor({ state: "visible" });
    saved = await place(book.id);
    assert.deepEqual([saved.cfi, saved.percent, saved.not_reading], [CFI, 0.4, undefined]);

    // Reading it does too, from where it was left.
    await inProgress.locator("[data-book-actions]").click();
    await toggle.click();
    await inProgress.waitFor({ state: "hidden" });
    await page.locator("#library .series-card").first().click();
    await page.locator("#book-action-reset").click();
    await page.waitForFunction(() => document.querySelector("#reader-loading").classList.contains("hidden"));
    await page.waitForFunction((id) => fetch("/api/progress").then((r) => r.json()).then((p) => !p.books[id].not_reading), book.id);
    assert.ok((await place(book.id)).percent > 0, "opening it lost the place");
    assert.deepEqual(errors, []);
    console.log(`${name}: put aside, put back and read on`);
  } finally {
    await browser.close();
  }
}
