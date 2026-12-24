// A new copy asks for a password, and the menu can sign this device out.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines } from "./reader-harness.mjs";

const PASSWORD = "correct horse";
let first = true;
// What the app keeps for opening without a server, and what it hasn't sent.
const kept = (page) => page.evaluate(() => new Promise((resolve) => {
  const open = indexedDB.open("honlib-journal", 1);
  open.onsuccess = () => {
    const db = open.result;
    const read = (value) => { db.close(); resolve({ journals: !!value, places: localStorage.getItem("ebook-library.lastProgress"), unsent: localStorage.getItem("ebook-library.pendingPlaces") }); };
    if (!db.objectStoreNames.contains("snapshot")) { read(null); return; }
    const get = db.transaction("snapshot").objectStore("snapshot").get("docs");
    get.onsuccess = () => read(get.result);
  };
}));
async function until(check, what) {
  for (let i = 0; i < 50; i += 1) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)); }
  assert.fail(what);
}
async function signIn(page) {
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.locator("#library .series-card").first().waitFor();
}
for (const [name, engine] of engines({ chromium, webkit })) {
  const browser = await engine.launch({ headless: true });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(baseURL);
    if (first) {
      await page.getByPlaceholder("New password", { exact: true }).fill(PASSWORD);
      await page.getByPlaceholder("New password again").fill(PASSWORD);
      await page.getByRole("button", { name: "Save password" }).click();
    } else {
      await page.getByPlaceholder("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
    }
    first = false;
    await page.locator("#library .series-card").first().waitFor();
    await page.locator("#open-menu").click();
    assert.equal(await page.locator("#change-password").isVisible(), true);
    await page.locator("#sign-out").click();
    await page.getByPlaceholder("Password").waitFor();
    assert.equal((await page.request.get(`${baseURL}/api/library`)).status(), 401);

    // Signed out by its own button, or by the session ending elsewhere: either
    // way only what was never sent stays on the device.
    const emptied = async () => { const now = await kept(page); return !now.journals && !now.places; };
    await until(emptied, `${name}: signing out left a copy`);
    await signIn(page);
    await until(async () => { const now = await kept(page); return now.journals && now.places; }, `${name}: nothing was kept to begin with`);
    await page.route("**/api/progress", (route) => (route.request().method() === "POST" ? route.abort() : route.fallback()));
    await page.evaluate(() => localStorage.setItem("ebook-library.pendingPlaces", JSON.stringify({ unsent: { cfi: "epubcfi(/6/2)", percent: 0.5, base: null } })));
    await page.context().clearCookies();
    await page.goto(baseURL);
    await page.getByPlaceholder("Password").waitFor();
    await until(emptied, `${name}: an ended session left a copy`);
    assert.match((await kept(page)).unsent, /unsent/);
    console.log(`${name}: a password is asked for, signing out ends the session and leaves no copy`);
  } finally {
    await browser.close();
  }
}
