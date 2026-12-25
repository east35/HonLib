// Nothing read or marked may be lost, or look lost, because the server was out
// of reach or wouldn't take something.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines, openBook, readState, turnPage } from "./reader-harness.mjs";

const BOOK = "HonLib Split Chapter Test";
const post = (path, body) => fetch(`${baseURL}${path}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}).then((r) => r.json());
const saved = async (id) => (await fetch(`${baseURL}/api/progress`).then((r) => r.json())).books[id];
async function until(check, what) {
  for (let i = 0; i < 80; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`timed out: ${what}`);
}

async function runEngine(name, engine) {
  const { books } = await fetch(`${baseURL}/api/library`).then((r) => r.json());
  const { id } = books.find((b) => b.title === BOOK);
  await post("/api/progress/reset", { book_id: id });
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    let down = false, refuse = false, full = false;
    await context.route((url) => url.pathname.startsWith("/api/"), (route) => {
      const path = new URL(route.request().url()).pathname;
      if (down && !path.endsWith("/file")) return route.abort();
      if (refuse && route.request().method() === "POST" && path.startsWith("/api/journal/")) {
        return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ ok: false, error: "document too large" }) });
      }
      // A server that answers but can't write to its folders.
      if (full && path === "/api/features") return route.fulfill({ json: { irc: false, cant_write: ["HonLib can't write to its journal folder."] } });
      if (full && route.request().method() === "POST" && path.startsWith("/api/journal/")) return route.fulfill({ status: 503, json: { ok: false } });
      return route.fallback();
    });
    let page = await context.newPage();
    await openBook(page, BOOK);
    await turnPage(page);
    await until(async () => (await saved(id))?.cfi, "first save");
    const before = await saved(id);
    assert.equal(await page.locator("#reader-unsaved").isVisible(), false);

    // Pages read without a server say so, and survive the app being closed.
    down = true;
    await turnPage(page);
    const there = await turnPage(page);
    await page.locator("#reader-unsaved").waitFor({ state: "visible" });
    assert.equal((await saved(id)).cfi, before.cfi);
    await page.keyboard.press("Escape");
    await page.locator("#sync-notice").waitFor({ state: "visible" });
    await until(async () => /reading places.*Waiting to be sent: 1 reading place\./.test(await page.locator("#sync-notice-message").textContent()), "the notice to say what is missing and waiting");
    await until(() => page.locator(`#inprogress .series-card[title="${BOOK}"]`).count(), "the started book to be shown as started");
    await page.close();
    down = false;
    page = await context.newPage();
    await page.goto(baseURL, { waitUntil: "networkidle" });
    await until(async () => (await saved(id)).cfi !== before.cfi, "the waiting place to be sent");
    await page.locator("#sync-notice").waitFor({ state: "hidden" });
    await page.locator(`#inprogress .series-card[title="${BOOK}"]`).click();
    await page.waitForFunction(() => { try { return document.querySelector("foliate-view").renderer.pages > 0; } catch { return false; } });
    await until(async () => { const s = await readState(page); return s.section === there.section && s.page === there.page; }, "the place read offline to open");

    // A place that failed to load must not let an old one replace a newer one.
    await page.keyboard.press("Escape");
    down = true;
    await page.locator(`#inprogress .series-card[title="${BOOK}"]`).click();
    await page.waitForFunction(() => { try { return document.querySelector("foliate-view").renderer.pages > 0; } catch { return false; } });
    await page.waitForTimeout(800);
    await turnPage(page);
    await page.locator("#reader-unsaved").waitFor({ state: "visible" });
    await page.waitForTimeout(300);
    const newer = (await post("/api/progress", { book_id: id, cfi: before.cfi, percent: 0.9 })).entry;
    down = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.locator("#reader-unsaved").waitFor({ state: "hidden" });
    assert.ok((await saved(id)).last_opened >= newer.last_opened);
    assert.equal((await saved(id)).cfi, before.cfi, `${name}: an old place replaced a newer one`);

    // Read after the other device, but further back: the place further on stays.
    // One that waited and was further on than a later place can be gone back to.
    down = true;
    await turnPage(page);
    await page.locator("#reader-unsaved").waitFor({ state: "visible" });
    const waited = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("ebook-library.pendingPlaces")))[0].percent);
    await page.waitForTimeout(300);
    await post("/api/progress", { book_id: id, cfi: "epubcfi(/6/2!/4/4[one-p0],/1:0,/1:1)", percent: 0.001 });
    down = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.locator("#reader-unsaved").waitFor({ state: "hidden" });
    await page.locator("#replaced-bar").waitFor({ state: "visible" });
    assert.equal((await saved(id)).replaced?.percent, waited, `${name}: the place further on wasn't kept`);
    await page.locator("#replaced-back").click();
    await until(async () => Math.abs((await saved(id)).percent - waited) < 0.02, "going back to the place further on");

    // Journals: the last known ones stay, and a refused change isn't dropped.
    await page.keyboard.press("Escape");
    const jid = `lost-connection-${name}`;
    await post(`/api/journal/journals/${jid}`, { id: jid, name: "Kept", sources: [], updated: new Date().toISOString(), device: "test" });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator('#journals [title="Kept"]').waitFor();
    down = true;
    // The library itself needs a server, but what this device knows is there.
    await page.reload();
    await page.locator("#sync-notice").waitFor({ state: "visible" });
    await until(() => page.locator('#journals [title="Kept"]').count(), "the last known journal");
    down = false;
    refuse = true;
    await page.locator("#sync-notice-retry").click();
    await page.locator("#sync-notice").waitFor({ state: "hidden" });
    page.once("dialog", (d) => d.accept("Refused"));
    await page.locator("#journal-new").click();
    await page.locator("#journal-title", { hasText: "Refused" }).waitFor();
    await until(async () => /1 journal change couldn't be saved/.test(await page.locator("#sync-notice-message").textContent()), "the refusal to be reported");
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator('#journals [title="Refused"]').count(), 1, `${name}: a refused journal was dropped`);
    refuse = false;
    await page.locator("#sync-notice-retry").click();
    await page.locator("#sync-notice").waitFor({ state: "hidden" });

    full = true;
    await page.reload({ waitUntil: "networkidle" });
    page.once("dialog", (d) => d.accept("Refused"));
    await page.locator("#journal-new").click();
    await page.locator("#journal-title", { hasText: "Refused" }).waitFor();
    await until(async () => /can't write to its journal folder.*Waiting to be sent: 1 journal change\./.test(await page.locator("#sync-notice-message").textContent()), "a folder that can't be written to and the change that waits for it");
    full = false;
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("#sync-notice").waitFor({ state: "hidden" });
    const sync = await fetch(`${baseURL}/api/journal/sync`).then((r) => r.json());
    const mine = sync.journals.filter((j) => j.name === "Refused" || j.id === jid);
    assert.ok(mine.some((j) => j.name === "Refused"));
    for (const j of mine) await post(`/api/journal/journals/${j.id}`, { id: j.id, deleted: true, updated: new Date(Date.now() + 1000).toISOString(), device: "test" });
    await context.close();
    console.log(`${name}: places and journals survive a lost connection and a refusal`);
  } finally {
    await browser.close();
  }
}

for (const [name, engine] of engines({ chromium, webkit })) {
  if (!engine) throw new Error(`unsupported browser: ${name}`);
  await runEngine(name, engine);
}
