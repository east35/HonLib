// The Shared tab, with a second person's books (needs HONLIB_TEST_SHARED=1).
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines } from "./reader-harness.mjs";

async function runEngine(name, engine) {
  const browser = await engine.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 375, height: 800 } })).newPage();
    page.on("dialog", (d) => d.accept());
    await page.goto(baseURL, { waitUntil: "networkidle" });

    // Something to keep private, chosen before anything is shown.
    await page.locator("#library .series-card").first().click();
    await page.getByRole("button", { name: "Keep private", exact: true }).click();
    await page.locator("#book-actions-modal").waitFor({ state: "hidden" });

    await page.locator("#open-download").click();
    await page.locator("#seg-shared").click();
    await page.getByRole("button", { name: "Turn on Shared" }).click();
    const rows = page.locator(".shared-book");
    await rows.nth(1).waitFor();
    assert.equal(await rows.count(), 2, "a private book shows, or Sam's don't");
    assert.equal(await rows.getByText("Requested by Sam").count(), 2);
    assert.equal(await rows.getByText("Writer, Bea").count(), 2);
    await page.evaluate(() => { document.querySelector("#seg-staging").textContent = "Staging (12)"; });
    const right = (selector) => page.locator(selector).first().evaluate((el) => el.getBoundingClientRect().right);
    for (const inside of ["#download-modal .modal-head [data-close-modal]", "[data-shared-add]", "#shared-search"]) {
      assert.ok(await right(inside) < await right("#download-modal .modal-card"), `${inside} sticks out on a phone`);
    }
    if (process.env.HONLIB_SHOTS) await page.screenshot({ path: `${process.env.HONLIB_SHOTS}/shared-${name}.png` });

    await page.locator("#shared-search").fill("sam second");
    assert.equal(await rows.count(), 1);
    await page.getByRole("button", { name: "Add Sam's Second" }).click();
    await rows.getByText("Added", { exact: true }).waitFor();
    // Gone the next time, because it is on the shelves.
    await page.locator("#seg-add").click();
    await page.locator("#seg-shared").click();
    await page.locator("#shared-search").fill("");
    await page.waitForFunction(() => document.querySelectorAll(".shared-book").length === 1);
    assert.equal(await rows.getByText("Sam's First").count(), 1);
    await page.locator("#download-modal [data-close-modal]").click();
    await page.locator(`#library .series-card[title="Sam's Second"]`).waitFor();

    // Back as it was, for the next browser.
    const { books } = await page.evaluate(() => fetch("/api/library").then((r) => r.json()));
    for (const b of books) {
      if (b.title === "Sam's Second") await page.evaluate((id) => fetch(`/api/book/${id}/delete`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), b.id);
      else await page.evaluate((id) => fetch(`/api/book/${id}/private`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"book":false}' }), b.id);
    }
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("#open-download").click();
    await page.locator("#seg-shared").click();
    await page.getByRole("button", { name: "Turn off Shared" }).click();
    await page.getByRole("button", { name: "Turn on Shared" }).waitFor();
    console.log(`${name}: shared books are shown, requested and added`);
  } finally {
    await browser.close();
  }
}

for (const [name, engine] of engines({ chromium, webkit })) {
  if (!engine) throw new Error(`unsupported browser: ${name}`);
  await runEngine(name, engine);
}
