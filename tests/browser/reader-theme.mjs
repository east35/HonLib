import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { engines, openBook, settled } from "./reader-harness.mjs";

function headingColors(page) {
  return page.evaluate(() => {
    const [{ doc }] = document.querySelector("foliate-view").renderer.getContents();
    const heading = doc.querySelector(".chapter-heading");
    const style = (element) => doc.defaultView.getComputedStyle(element);
    return {
      heading: style(heading).color,
      text: style(heading.querySelector("span")).color,
      background: style(heading).backgroundColor,
      page: style(doc.body).backgroundColor,
    };
  });
}

const light = {
  heading: "rgb(0, 0, 0)",
  text: "rgb(17, 34, 51)",
  background: "rgb(238, 238, 238)",
  page: "rgb(255, 255, 255)",
};
const dark = {
  heading: "rgb(255, 255, 255)",
  text: "rgb(255, 255, 255)",
  background: "rgba(0, 0, 0, 0)",
  page: "rgb(0, 0, 0)",
};

for (const [name, engine] of engines({ chromium, webkit })) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    await openBook(page, "HonLib Split Chapter Test");
    assert.deepEqual(await headingColors(page), light);

    const spacing = await page.evaluate(() => {
      const [{ doc }] = document.querySelector("foliate-view").renderer.getContents();
      const first = doc.querySelector("p");
      const next = first.nextElementSibling;
      const style = (element) => doc.defaultView.getComputedStyle(element);
      const width = first.getClientRects()[0].width;
      doc.body.style.paddingInline = "2em";
      first.style.cssText = "margin-left:4.5em;text-indent:-2em";
      next.style.cssText = "margin:2em;padding:1em;text-indent:1.5em;word-spacing:1em;letter-spacing:.2em";
      return {
        fullWidth: [first, next].every(p => p.getClientRects()[0].width === width),
        firstIndent: style(first).textIndent,
        nextIndent: style(next).textIndent === style(next).fontSize,
        words: parseFloat(style(next).wordSpacing) || 0,
        letters: parseFloat(style(next).letterSpacing) || 0,
      };
    });
    assert.deepEqual(spacing, {
      fullWidth: true, firstIndent: "0px", nextIndent: true, words: 0, letters: 0,
    });

    const theme = page.getByRole("button", { name: "Toggle reader theme" });
    await theme.click();
    assert.deepEqual(await headingColors(page), dark, "dark mode must override EPUB text colors");

    await page.evaluate(() => document.querySelector("foliate-view").goTo(1));
    await settled(page);
    assert.deepEqual(await headingColors(page), dark, "a newly loaded chapter must use the same theme");

    await theme.click();
    assert.deepEqual(await headingColors(page), light, "light mode must restore the EPUB colors");
    console.log(`${name}: EPUB chapter headings stay readable across reader themes`);
  } finally {
    await browser.close();
  }
}
