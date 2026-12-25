// A device left on an earlier page must not pull the book back when somebody
// returns to it after reading further on another one.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines, openBook, readState, settled, turnPage } from "./reader-harness.mjs";

const BOOK = "HonLib Split Chapter Test";
const FURTHER = { cfi: "epubcfi(/6/8!/4/4[three-p0],/1:0,/1:1)", percent: 0.76 };
const post = (path, body) => fetch(`${baseURL}${path}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}).then((r) => r.json());
const saved = async (id) => (await fetch(`${baseURL}/api/progress`).then((r) => r.json())).books[id];
const wake = (page) => page.evaluate(() => { window.dispatchEvent(new Event("online")); window.dispatchEvent(new Event("focus")); });

const WAYS = {
  "comes back, connected": async ({ page }) => { await wake(page); },
  "turns a page before it has caught up": async ({ page }) => { await page.evaluate(() => window.ebookTurnPage("next")); },
  "turns pages, one after the other, before it has caught up": async ({ page }) => {
    for (let i = 0; i < 3; i++) { await page.evaluate(() => window.ebookTurnPage("next")); await page.waitForTimeout(1200); }
  },
  "turns pages quickly before it has caught up": async ({ page }) => {
    for (let i = 0; i < 4; i++) { await page.evaluate(() => window.ebookTurnPage("next")); await page.waitForTimeout(120); }
  },
  "comes back without a connection, and only looks": async ({ page, link }) => {
    link.down = true;
    await wake(page);
    await page.setViewportSize({ width: 700, height: 900 });
    await settled(page);
    await page.waitForTimeout(500);
    link.down = false;
    await wake(page);
  },
  "closes the book and opens it without a connection": async ({ page, link }) => {
    link.down = true;
    await page.keyboard.press("Escape");
    await page.locator(`#inprogress .series-card[title="${BOOK}"]`).click();
    await page.waitForFunction(() => { try { return document.querySelector("foliate-view").renderer.pages > 0; } catch { return false; } });
    await page.waitForTimeout(800);
    await page.setViewportSize({ width: 700, height: 900 });
    await page.waitForTimeout(500);
    link.down = false;
    await wake(page);
  },
  "turns a page without a connection": async ({ page, link }) => {
    link.down = true;
    await turnPage(page);
    await page.waitForTimeout(300);
    link.down = false;
    await wake(page);
  },
  "turns a page in the app without a connection": async ({ page, link }) => {
    link.queue = true;
    await turnPage(page);
    await page.waitForTimeout(300);
    link.queue = false;
    await wake(page);
  },
};

for (const [name, engine] of engines({ chromium, webkit })) {
  const { books } = await fetch(`${baseURL}/api/library`).then((r) => r.json());
  const { id } = books.find((b) => b.title === BOOK);
  const browser = await engine.launch({ headless: true });
  const failed = [];
  try {
    for (const [way, act] of Object.entries(WAYS)) {
      await post("/api/progress/reset", { book_id: id });
      const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 900, height: 900 } });
      const link = { down: false, queue: false };
      // What the app does without a connection: it keeps the place, and stamps it.
      await context.route((url) => url.pathname === "/api/progress", (route) => {
        if (!link.queue || route.request().method() !== "POST") return route.fallback();
        const { cfi, percent } = JSON.parse(route.request().postData());
        return route.fulfill({ json: { ok: true, queued: true, synced: false, entry: { cfi, percent, last_opened: new Date(Date.now() + 60000).toISOString().replace("Z", "000001Z") } } });
      });
      await context.route((url) => url.pathname.startsWith("/api/") && !(link.queue && url.pathname === "/api/progress"), (route) =>
        link.down && !route.request().url().endsWith("/file") ? route.abort() : route.fallback());
      const page = await context.newPage();
      await openBook(page, BOOK);
      await turnPage(page);
      await page.waitForTimeout(400);
      const behind = await saved(id);
      await post("/api/progress", { book_id: id, ...FURTHER });
      await page.waitForTimeout(400);
      await act({ page, link });
      await page.waitForTimeout(1500);
      const now = await saved(id), at = await readState(page);
      console.log(`${way}: was ${behind.percent.toFixed(3)}, further ${FURTHER.percent}, now ${now.percent.toFixed(3)}; reader in section ${at.section}${now.replaced ? `; offers ${now.replaced.percent}` : ""}`);
      // Another window size lays the same page out a little differently.
      if (at.section !== 3 || now.percent < FURTHER.percent - 0.005) failed.push(way);
      await context.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    }
    assert.deepEqual(failed, [], `${name}: the device that was behind pulled the book back`);
    console.log(`${name}: a device that was left behind catches up, and never pulls the book back`);
  } finally { await browser.close(); }
}
