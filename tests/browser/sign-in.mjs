// A new copy asks for a password, and the menu can sign this device out.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { baseURL, engines } from "./reader-harness.mjs";

const PASSWORD = "correct horse";
let first = true;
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
    console.log(`${name}: a password is asked for, and signing out ends the session`);
  } finally {
    await browser.close();
  }
}
