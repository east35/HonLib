// The top bar moves with the page: scrolling up pulls it into view and scrolling
// down pushes it out, with an open shelf's title at its bottom edge. Page
// changes don't move it.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL } from "./reader-harness.mjs";

const browserName = process.env.HONLIB_BROWSER ?? "chromium";
const browserType = { chromium, webkit }[browserName];
if (!browserType) throw new Error(`unsupported browser: ${browserName}`);

const browser = await browserType.launch({ headless: true });
try {
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 600 } });
  await context.addInitScript(() => localStorage.setItem("ebook-library.libview", JSON.stringify({ view: "table", sort: "series", dir: "asc", shelves: "folding" })));
  const page = await context.newPage();
  await page.goto(baseURL, { waitUntil: "networkidle" });
  // Tall enough to scroll, inside the shelf and after it.
  await page.addStyleTag({ content: ".shelf-books{min-height:2000px}main{padding-bottom:3000px}" });
  const shelf = page.locator("#library .shelf").first();
  const title = shelf.locator("summary");
  await title.click();

  const scroll = async (by) => {
    await page.evaluate((dy) => window.scrollBy(0, dy), by);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  const state = () => page.evaluate(() => {
    const bar = document.querySelector(".topbar").getBoundingClientRect();
    const top = document.querySelector("#library .shelf > summary").getBoundingClientRect().top;
    return { barTop: bar.top, barBottom: bar.bottom, top };
  });

  const near = (a, b, message) => assert.ok(Math.abs(a - b) <= 1.1, `${message} (${a}, expected ${b})`);
  const floating = () => page.evaluate(() => document.querySelector(".topbar").classList.contains("floating"));

  const height = (await state()).barBottom;
  assert.ok(height > 40, "bar missing at the top of the page");
  await scroll(30);
  near((await state()).barBottom, height - 30, "bar should leave with the page");
  assert.equal(await floating(), false, "bar has its line while still in place");
  await scroll(500);
  await scroll(300);
  let now = await state();
  near(now.barBottom, 0, "bar should be just off screen");
  near(now.top, 0, "title should stick to the top without the bar");

  for (const [by, shown] of [[-20, 20], [-25, 45], [15, 30], [-10, 40], [-height, height], [10, height - 10], [-10, height]]) {
    await scroll(by);
    now = await state();
    near(now.barBottom, shown, `bar should follow a ${by}px scroll`);
    near(now.top, now.barBottom, "title should stay on the bar's bottom edge");
    assert.equal(await floating(), true, "bar lost its line over the page");
  }
  assert.equal(await shelf.evaluate((el) => el.classList.contains("stuck")), true, "stuck title lost its line");

  // Tapping a button in a half-shown bar: it must not move before the click.
  await scroll(30);
  const before = (await state()).barBottom;
  const box = await page.locator("#open-menu").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 4);
  await page.mouse.down();
  near((await state()).barBottom, before, "pressing a button moved the bar");
  await page.mouse.up();
  assert.equal(await page.locator("#drawer").isVisible(), true, "tap on a half-shown bar was lost");
  const last = page.locator("#drawer .drawer-body a, #drawer .drawer-body button").last();
  assert.equal(await last.getAttribute("href"), "https://github.com/east35/lib-sdk/releases", "the drawer doesn't end with the app's releases");
  await page.locator("#drawer .drawer-head button").click();

  // Closing from the stuck title moves the page, but the reader didn't scroll.
  // With the bar part shown, then fully away.
  for (const hide of [false, true]) {
    if (hide) { await title.click(); await scroll(0); await scroll(400); }
    const bar = (await state()).barBottom;
    await title.click();
    await scroll(0);
    now = await state();
    assert.equal(await shelf.evaluate((el) => el.open), false, "shelf didn't close");
    near(now.barBottom, bar, "closing a shelf moved the bar");
    near(now.top, bar, "closing a shelf lost its place");
  }

  // Reached by keyboard, the whole bar shows.
  for (let i = 0; i < 12 && !(await page.evaluate(() => !!document.activeElement.closest(".topbar"))); i++) await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => !!document.activeElement.closest(".topbar")), true, "couldn't tab to the bar");
  near((await state()).barTop, 0, "tabbing to the bar left it hidden");

  await page.evaluate(() => window.scrollTo(0, 0));
  await scroll(0);
  near((await state()).barTop, 0, "bar missing back at the top");
  assert.equal(await floating(), false, "bar kept its line at the top of the page");
  console.log("ok: top bar");
} finally {
  await browser.close();
}
