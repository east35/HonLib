// A club book's shared journal, and the library in the order books were added.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines } from "./reader-harness.mjs";

const CLUB = "c".repeat(32);

for (const [name, engine] of engines({ chromium, webkit })) {
  const browser = await engine.launch({ headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const { books } = await fetch(`${baseURL}/api/library`).then((r) => r.json());
    const book = { ...books.find((b) => b.title === "First Volume"), club_id: CLUB };
    const added = { "First Volume": "2025-03-05", "Second Volume": "2026-01-09" };
    await page.route("**/api/library", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      for (const b of data.books) {
        if (b.id === book.id) b.club_id = CLUB;
        b.added_at = added[b.title] ? Date.parse(`${added[b.title]}T12:00:00`) / 1000 : 0;
      }
      await route.fulfill({ response, json: data });
    });
    const id = `club-${CLUB}`;
    let note = "Their note";
    await page.route("**/api/journal/sync*", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      data.club_journal = {
        me: "Alex", own: {},
        journals: [{ id, club_id: CLUB, name: "First Volume · Club Journal", sources: [{ type: "book", book_key: book.key, enabled: true }] }],
        passages: [{ id: "club-entry-1", club_author: "Sam", text: "A shared passage", note, tags: ["theirs"], style: { highlight: "yellow" }, journals: [id],
          created: "2026-01-01T00:00:00Z", updated: "2026-01-01T00:00:00Z",
          source: { club_id: CLUB, book_key: book.key, book_id: book.id, title: book.title, author: book.author, chapter: "One", percent: 0.1 } }],
      };
      await route.fulfill({ response, json: data });
    });
    const sent = [];
    page.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/api/journal/")) sent.push(r.url()); });
    await page.goto(baseURL, { waitUntil: "networkidle" });

    // The other reader's passage is there, named, and can't be changed.
    await page.locator('#journals [title="First Volume · Club Journal"]').click();
    const card = page.locator("#journal-view .passage-card").filter({ hasText: "A shared passage" }).first();
    await card.waitFor();
    assert.match(await card.textContent(), /Sam/);
    assert.match(await card.textContent(), /Their note/);
    assert.equal(await page.locator("#journal-view .passage-edit").count(), 0, `${name}: the other reader's passage can be edited`);
    await page.locator('#journal-view [data-act="menu"]').first().click();
    assert.equal(await page.locator('#journal-view [data-act="delete"]').count(), 0);
    note = "Changed by them";
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.locator("#journal-view", { hasText: "Changed by them" }).waitFor();
    assert.deepEqual(sent, []);

    // Newest first, under its year and month, with undated books last.
    await page.goto(baseURL, { waitUntil: "networkidle" });
    await page.evaluate(() => document.querySelector('#sort-toggle [data-sort="added"]').click());
    const order = () => page.locator("#flat-results .series-card, #flat-results .year-divider").evaluateAll((all) => all.map((e) => e.title || e.textContent));
    assert.deepEqual(await order(), ["2026", "Second Volume", "2025", "First Volume", "Date unknown", "HonLib Split Chapter Test"]);
    await page.evaluate(() => document.querySelector("#sort-dir").click());
    assert.deepEqual(await order(), ["2025", "First Volume", "2026", "Second Volume", "Date unknown", "HonLib Split Chapter Test"]);
    assert.deepEqual(errors, []);
    console.log(`${name}: club journals show the other reader's passages, and books sort by date added`);
  } finally {
    await browser.close();
  }
}
