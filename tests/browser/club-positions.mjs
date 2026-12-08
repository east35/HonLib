import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { engines, openBook, turnPage } from "./reader-harness.mjs";

for (const [name, engine] of engines({ chromium, webkit })) {
  const browser = await engine.launch({ headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    await page.route("**/api/library", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      data.books[0].club_id = "test-club-book";
      await route.fulfill({ response, json: data });
    });
    let sharePosition;
    const savedPosition = new Promise((resolve) => { sharePosition = resolve; });
    await page.route("**/api/book/*/club/positions", async (route) => {
      const cfi = await savedPosition;
      await route.fulfill({ json: { positions: [{ name: "Jim", cfi }, { name: "Morgan", cfi }] } });
    });

    await openBook(page, "HonLib Split Chapter Test");
    const marker = page.locator("#club-page-readers");
    const before = await turnPage(page);
    const partnerPage = await turnPage(page);
    assert.equal(partnerPage.section, before.section, "test must distinguish pages within the same section");
    sharePosition(await page.locator("foliate-view").evaluate((view) => view.lastLocation.cfi));
    await marker.waitFor({ state: "visible" });
    assert.equal(await marker.textContent(), "Jim and Morgan are on this page");
    const alignment = await marker.evaluate((label) => {
      const bar = label.getBoundingClientRect();
      const viewer = label.parentElement.getBoundingClientRect();
      const { doc } = document.querySelector("foliate-view").renderer.getContents()[0];
      const frameLeft = doc.defaultView.frameElement.getBoundingClientRect().left;
      const paragraph = [...doc.querySelectorAll("p")].flatMap((p) => [...p.getClientRects()])
        .find((rect) => Math.abs(frameLeft + rect.left + rect.width / 2 - (viewer.left + viewer.width / 2)) < 2);
      const style = getComputedStyle(label);
      return {
        flush: bar.top === viewer.top && bar.width === viewer.width,
        topPadding: style.paddingTop,
        textOffset: Math.abs(bar.left + parseFloat(style.paddingLeft) - frameLeft - paragraph.left),
      };
    });
    assert.ok(alignment.flush);
    assert.equal(alignment.topPadding, "0px");
    assert.ok(alignment.textOffset < 1, "the club label follows the visible text column");

    await turnPage(page, "prev");
    await marker.waitFor({ state: "hidden" });
    await turnPage(page);
    await marker.waitFor({ state: "visible" });
    await turnPage(page);
    await marker.waitFor({ state: "hidden" });
    console.log(`${name}: club progress appears only on the page containing the saved position`);
  } finally {
    await browser.close();
  }
}
