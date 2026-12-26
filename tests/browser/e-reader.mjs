// The E-reader view shows addresses that work, copies them, and never shows the
// password. Inside the Android app it gives the server's address.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines } from "./reader-harness.mjs";

for (const [name, type] of engines({ chromium, webkit })) {
  const browser = await type.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 375, height: 700 } });
    const page = await context.newPage();
    let answer = null;
    await page.route("**/api/e-reader", (route) => answer ? route.fulfill({ json: answer }) : route.continue());
    await page.goto(baseURL, { waitUntil: "networkidle" });
    const modal = page.locator("#e-reader-modal");
    const open = async () => {
      await page.locator("#open-menu").click();
      await page.locator("#open-e-reader").click();
      await modal.locator("p").nth(1).waitFor();
    };

    await open();
    assert.deepEqual(await modal.locator("code").allTextContents(), [`${baseURL}/opds`, baseURL, "reader"], name);
    assert.ok(!(await page.content()).includes("test-only"), `${name}: the password is on the page`);
    const [url] = await modal.locator("code").allTextContents();
    const catalog = await fetch(url, { headers: { Authorization: `Basic ${btoa("reader:test-only")}` } });
    assert.equal(catalog.status, 200, `${name}: the address shown doesn't open the catalog`);

    await page.evaluate(() => {
      window.copied = [];
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.copied.push(t); } } });
    });
    await modal.getByRole("button", { name: "Copy OPDS Server URL" }).click();
    await modal.getByText("Copied").waitFor();
    assert.deepEqual(await page.evaluate(() => window.copied), [url], name);
    if (process.env.HONLIB_SHOT) await page.screenshot({ path: `${process.env.HONLIB_SHOT}-${name}.png` });
    await page.keyboard.press("Escape");
    assert.equal(await modal.isVisible(), false, `${name}: Escape did not close it`);

    answer = { on: true, username: "reader", address: "https://books.example" };
    await open();
    assert.equal(await modal.locator("code").first().textContent(), "https://books.example/opds", name);
    await modal.getByRole("button", { name: "Close" }).click();

    answer = { on: false, username: "", address: baseURL };
    await open();
    assert.match(await modal.textContent(), /It's off/, name);
    assert.equal(await modal.locator("[data-copy]").count(), 0, name);
    console.log(`ok: e-reader (${name})`);
  } finally {
    await browser.close();
  }
}
