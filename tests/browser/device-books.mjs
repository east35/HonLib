// Inside the Android app each book says whether this device keeps it, and can
// be kept or removed. In an ordinary browser none of that shows.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines } from "./reader-harness.mjs";

const BOOK = "HonLib Split Chapter Test";

async function runEngine(name, engine) {
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    const options = async () => {
      await page.locator(`#library .series-card[title="${BOOK}"]`).click();
      await page.locator("#book-actions-modal").waitFor({ state: "visible" });
    };
    await page.goto(baseURL, { waitUntil: "networkidle" });
    await options();
    assert.equal(await page.locator("#book-action-device").isVisible(), false);
    assert.equal(await page.locator("#book-action-delete").textContent(), "Remove");

    let kept = true;
    const asked = [];
    await page.route("**/api/library", async (route) => {
      const res = await route.fetch(), data = await res.json();
      for (const b of data.books) Object.assign(b, { offline: kept, kept });
      return route.fulfill({ json: data });
    });
    await page.route("**/api/device/book/*", (route) => {
      kept = route.request().postDataJSON().keep;
      asked.push(kept);
      return route.fulfill({ json: { ok: true, kept } });
    });
    await page.reload({ waitUntil: "networkidle" });
    for (const [label, next] of [["Remove from this device", false], ["Keep on this device", true]]) {
      await options();
      // Never two buttons that could both be read as "remove".
      assert.equal(await page.locator("#book-action-delete").textContent(), "Delete from HonLib");
      await page.getByRole("button", { name: label, exact: true }).click();
      await page.locator("#book-actions-modal").waitFor({ state: "hidden" });
      assert.equal(asked.at(-1), next);
    }
    const { books } = await fetch(`${baseURL}/api/library`).then((r) => r.json());
    assert.ok(books.some((b) => b.title === BOOK), "the library still has the book");
    await context.close();
    console.log(`${name}: books can be kept on and removed from a device`);
  } finally {
    await browser.close();
  }
}

for (const [name, engine] of engines({ chromium, webkit })) {
  if (!engine) throw new Error(`unsupported browser: ${name}`);
  await runEngine(name, engine);
}
