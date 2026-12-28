// Picking who to read a book with (needs HONLIB_TEST_CLUB=1: Sam and Kim).
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines } from "./reader-harness.mjs";

const post = (path, body) => fetch(baseURL + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const get = (path) => fetch(baseURL + path).then((r) => r.json());

for (const [name, engine] of engines({ chromium, webkit })) {
  if (!engine) throw new Error(`unsupported browser: ${name}`);
  const { books: [mine] } = await get("/api/library");
  const browser = await engine.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 360, height: 800 } })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (d) => d.accept());
    const shot = async (what) => { if (process.env.HONLIB_SHOTS) await page.screenshot({ path: `${process.env.HONLIB_SHOTS}/${what}-${name}.png` }); };
    await page.goto(baseURL, { waitUntil: "networkidle" });
    await page.locator("#library .series-card").first().click();

    // Nobody is picked to begin with, and nobody can't be invited.
    const button = page.locator("#book-action-club"), picker = page.locator("#book-club-picker"), panel = page.locator("#book-club-panel");
    assert.equal(await button.textContent(), "Read with…");
    await button.click();
    assert.equal(await picker.getByRole("checkbox", { checked: true }).count(), 0);
    assert.equal(await picker.getByRole("checkbox").count(), 2);
    assert.equal(await picker.getByRole("button", { name: "Invite" }).isDisabled(), true);
    await picker.getByLabel("Kim").check();
    await shot("club-pick");
    await picker.getByRole("button", { name: "Invite" }).click();

    // Kim shows as invited; Sam, who wasn't picked, isn't in it.
    await panel.getByText("Invited").waitFor();
    assert.deepEqual(await panel.locator(".club-who").allTextContents(), ["You", "Kim"]);
    let [club] = (await get("/api/club")).clubs.filter((c) => c.members.alex.books && Object.keys(c.members.alex.books).length);
    assert.deepEqual(club.books[0].invited, ["kim"]);

    // The invitation can be passed to someone else, or taken back.
    await button.getByText("Change who's invited").waitFor();
    await button.click();
    assert.equal(await picker.getByLabel("Kim").isChecked(), true);
    await picker.getByLabel("Kim").uncheck();
    await picker.getByLabel("Sam").check();
    await picker.getByRole("button", { name: "Save" }).click();
    await panel.locator(".club-who").getByText("Sam").waitFor();
    assert.deepEqual(await panel.locator(".club-who").allTextContents(), ["You", "Sam"]);
    await shot("club-invited");
    await page.getByRole("button", { name: "Leave Book Club" }).click();
    await page.getByRole("button", { name: "Read with…" }).waitFor();
    assert.equal((await get("/api/library")).books.find((b) => b.id === mine.id).club_id, null);
    assert.deepEqual(errors, []);
    console.log(`${name}: picked, changed and took back invitations`);
  } finally {
    await browser.close();
  }
}
