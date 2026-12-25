// Adding books from this device, going through staging, and following a job
// that is stopped or cut off.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines } from "./reader-harness.mjs";

const book = async () => {
  const { books } = await fetch(`${baseURL}/api/library`).then((r) => r.json());
  return Buffer.from(await fetch(`${baseURL}/api/book/${books[0].id}/file`).then((r) => r.arrayBuffer()));
};

async function runEngine(name, engine) {
  const buffer = await book();
  const before = (await fetch(`${baseURL}/api/library`).then((r) => r.json())).books.length;
  const browser = await engine.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ serviceWorkers: "block" })).newPage();
    const jobs = new Map();
    await page.route((url) => url.pathname === "/api/irc/search", (route) => route.fulfill({ json: { ok: true, job_id: "job1" } }));
    await page.route((url) => url.pathname === "/api/irc/status", (route) => route.fulfill({ json: { ok: true } }));
    await page.route((url) => url.pathname.startsWith("/api/jobs/"), (route) => {
      const cancel = route.request().url().includes("/cancel");
      if (cancel) { jobs.set("cancelled", true); return route.fulfill({ json: { ok: true } }); }
      jobs.set("asked", (jobs.get("asked") || 0) + 1);
      if (jobs.get("gone")) return route.fulfill({ status: 404, json: { ok: false, error: "Unknown job" } });
      const done = !!jobs.get("cancelled");
      return route.fulfill({ json: { ok: true, done, error: done ? "cancelled" : null, success: done ? false : null, next: 0, lines: [] } });
    });
    await page.goto(baseURL, { waitUntil: "networkidle" });
    await page.locator("#open-download").click();
    assert.equal(await page.locator("#irc-way").isVisible(), false, "the plugin's search shows without the plugin");

    // Stop, and being cut off, each end a job once. Searching with the plugin is what starts one.
    await page.route((url) => url.pathname === "/api/features", (route) => route.fulfill({ json: { irc: true, cant_write: [] } }));
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("#open-download").click();
    const stop = page.locator("#irc-stop"), log = page.locator("#irc-log");
    await page.locator("#irc-query").fill("a book");
    assert.equal(await stop.isVisible(), false);
    await page.locator("#irc-search").click();
    await stop.click();
    await stop.waitFor({ state: "hidden" });
    assert.match(await log.textContent(), /Stopping…\nStopped\.$/);
    jobs.clear(); jobs.set("gone", true);
    await page.locator("#irc-search").click();
    await log.getByText("interrupted").waitFor();
    await page.waitForTimeout(1500);
    assert.equal(jobs.get("asked"), 1, "kept asking after a job that is gone");
    assert.equal(await stop.isVisible(), false);

    // Two books and something that isn't one.
    await page.locator("#upload-files").setInputFiles([
      { name: "One.epub", mimeType: "application/epub+zip", buffer },
      { name: "Two.epub", mimeType: "application/epub+zip", buffer },
      { name: "Bad.epub", mimeType: "application/epub+zip", buffer: Buffer.from("no") },
    ]);
    await page.locator("#upload-status", { hasText: "Bad.epub" }).waitFor();
    await page.locator("#seg-staging").click();
    const items = page.locator(".staging-item");
    assert.equal(await items.count(), 2);
    assert.equal(await items.getByText("Already in your library").count(), 2);

    // What is typed for one book stays while another is thrown away.
    await items.nth(1).getByRole("button", { name: "Details" }).click();
    await items.nth(1).locator('[data-meta="title"]').fill(`Uploaded ${name}`);
    page.once("dialog", (d) => d.dismiss());
    await items.nth(0).getByRole("button", { name: "Discard" }).click();
    assert.equal(await items.count(), 2, "discarded without a yes");
    page.once("dialog", (d) => d.accept());
    await items.nth(0).getByRole("button", { name: "Discard" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".staging-item").length === 1);
    assert.equal(await items.locator('[data-meta="title"]').inputValue(), `Uploaded ${name}`);

    // A second copy only after a yes.
    page.once("dialog", (d) => { assert.match(d.message(), /already in your library/); d.dismiss(); });
    await items.getByRole("button", { name: "Import" }).click();
    await page.waitForFunction(() => !document.querySelector("[data-stage-import]").disabled);
    assert.equal(await items.count(), 1);
    page.once("dialog", (d) => d.accept());
    await items.getByRole("button", { name: "Import" }).click();
    await page.getByText("No staged books.").waitFor();
    const { books } = await fetch(`${baseURL}/api/library`).then((r) => r.json());
    assert.equal(books.length, before + 1);
    const added = books.find((b) => b.title === `Uploaded ${name}`);
    await fetch(`${baseURL}/api/book/${added.id}/delete`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    console.log(`${name}: books are uploaded, listed, discarded and imported; jobs stop and end once`);
  } finally {
    await browser.close();
  }
}

for (const [name, engine] of engines({ chromium, webkit })) {
  if (!engine) throw new Error(`unsupported browser: ${name}`);
  await runEngine(name, engine);
}
