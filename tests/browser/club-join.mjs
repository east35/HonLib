// Being asked to read along, with a second member's books (needs HONLIB_TEST_CLUB=1).
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines } from "./reader-harness.mjs";

for (const [name, engine] of engines({ chromium, webkit })) {
  if (!engine) throw new Error(`unsupported browser: ${name}`);
  const browser = await engine.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 360, height: 800 } })).newPage();
    const errors = [], asked = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (d) => { asked.push(d.message()); d.accept(); });
    await page.goto(baseURL, { waitUntil: "networkidle" });
    const { books: [mine] } = await page.evaluate(() => fetch("/api/library").then((r) => r.json()));
    const saved = await page.evaluate((id) => fetch("/api/progress", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ book_id: id, cfi: "epubcfi(/6/4!/4/2)", percent: 0.4 }) }).then((r) => r.ok), mine.id);
    assert.ok(saved);

    // The notice asks about one book at a time, and "Not now" is remembered.
    const banner = page.locator("#club-reminder");
    await banner.getByText("Sam wants to read").waitFor();
    assert.match(await page.locator("#club-reminder-message").textContent(), /^Sam wants to read “[^”]+” with you\.$/);
    if (process.env.HONLIB_SHOTS) await page.screenshot({ path: `${process.env.HONLIB_SHOTS}/club-notice-${name}.png` });
    await banner.getByRole("button", { name: "Not now" }).click();
    await banner.getByText("Sam wants to read").waitFor();
    await banner.getByRole("button", { name: "Not now" }).click();
    await banner.waitFor({ state: "hidden" });
    await page.waitForLoadState("networkidle");
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await banner.isVisible(), false);

    // Both are still in the tab.
    await page.locator("#open-download").click();
    await page.locator("#seg-club").click();
    const rows = page.locator("#club-offers .shared-book");
    assert.equal(await rows.count(), 2);
    await page.evaluate(() => { document.querySelector("#seg-staging").textContent = "Staging (12)"; document.querySelector("#seg-shared").classList.remove("hidden"); });
    const right = (selector) => page.locator(selector).first().evaluate((el) => el.getBoundingClientRect().right);
    for (const inside of ["#download-modal .modal-head [data-close-modal]", "#seg-club", "[data-club-join]"]) {
      assert.ok(await right(inside) < await right("#download-modal .modal-card"), `${inside} sticks out on a phone`);
    }
    const left = (selector) => page.locator(selector).evaluate((el) => el.getBoundingClientRect().left);
    assert.ok(await left("#seg-add") >= await left("#pane-club") - 1, "the tabs stick out on a phone");
    if (process.env.HONLIB_SHOTS) await page.screenshot({ path: `${process.env.HONLIB_SHOTS}/club-tab-${name}.png` });

    // A new book arrives; the one we have asks first, and keeps its place.
    await page.getByRole("button", { name: "Join Sam's Pick" }).click();
    await page.waitForFunction(() => document.querySelectorAll("#club-offers .shared-book").length === 1);
    assert.deepEqual(asked, []);
    await page.locator('#inprogress .series-card[title="Sam\'s Pick"]').getByText("0%").waitFor();
    if (process.env.HONLIB_SHOTS) { await page.locator("#download-modal [data-close-modal]").click(); await page.screenshot({ path: `${process.env.HONLIB_SHOTS}/club-joined-${name}.png` }); await page.locator("#open-download").click(); await page.locator("#seg-club").click(); }
    await page.locator("[data-club-join]").click();
    await page.getByText("No invitations.").waitFor();
    assert.equal(asked.length, 1);
    assert.match(asked[0], /Your copy stays as it is, with your place\. The highlights you already made/);
    const [library, progress] = await page.evaluate(() => Promise.all(["/api/library", "/api/progress"].map((u) => fetch(u).then((r) => r.json()))));
    assert.equal(library.books.length, 2);
    assert.ok(library.books.every((b) => b.club_id));
    assert.equal(progress.books[mine.id].cfi, "epubcfi(/6/4!/4/2)");
    await page.locator("#download-modal [data-close-modal]").click();
    await page.locator("#library .club-badge").nth(1).waitFor();

    // Leaving keeps the book and its place, and asks for nothing again.
    await page.locator(`#library .series-card[title="${mine.title}"]`).first().click();
    await page.getByRole("button", { name: "Leave Book Club" }).click();
    await page.getByRole("button", { name: "Read with…" }).waitFor();
    if (process.env.HONLIB_SHOTS) await page.screenshot({ path: `${process.env.HONLIB_SHOTS}/club-left-${name}.png` });
    assert.match(asked[1], /Sam will no longer see your place and highlights/);
    assert.equal(await page.evaluate((id) => fetch("/api/progress").then((r) => r.json()).then((p) => p.books[id].cfi), mine.id), "epubcfi(/6/4!/4/2)");
    assert.equal(await banner.isVisible(), false);
    assert.equal(await page.locator("#club-offers .shared-book").count(), 1);
    // The one never opened opens at its start, and saves from there.
    await page.locator("#book-actions-modal [data-close-book-actions]").click();
    await page.locator('#inprogress .series-card[title="Sam\'s Pick"]').click();
    await page.waitForFunction(() => document.querySelector("#reader-loading").classList.contains("hidden"));
    await page.keyboard.press("ArrowRight");
    const pick = library.books.find((b) => b.id !== mine.id).id;
    await page.waitForFunction((id) => fetch("/api/progress").then((r) => r.json()).then((p) => p.books[id].cfi), pick);
    assert.deepEqual(errors, []);
    console.log(`${name}: asked, put off, joined with a new book and with our own`);
  } finally {
    await browser.close();
  }
}
