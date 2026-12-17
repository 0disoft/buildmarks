const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const { pathToFileURL } = require("node:url");
const { join } = require("node:path");
const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const root = process.argv[2] || "out/browser-check";
const url = file => pathToFileURL(join(root, file)).href;

async function check(browser) {
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", error => { console.error(error); errors.push(error); });
  for (const file of ["before.html", "buildmarks-report.html", "split/buildmarks-report.html"]) {
    if (file === "before.html" && !existsSync(join(root,file))) continue;
    const samples = [];
    for (let i = 0; i < 3; i++) {
      await page.goto(url(file) + "?run=" + i);
      samples.push(await page.evaluate(() => [document.querySelectorAll("*").length, Math.round(performance.now())]));
    }
    console.log(file, samples);
    if (file === "before.html") continue;
    assert.equal(await page.locator("#checks article").count(),0);
    await page.click("a[href='#projects']");
    await page.fill("[name=query]", "repo-99");
    await page.selectOption("[name=decision]", "unmet");
    await page.reload();
    assert.equal(await page.inputValue("[name=query]"),"repo-99");
    assert.equal(await page.inputValue("[name=decision]"),"unmet");
    assert.equal(await page.locator("#projects tbody tr:visible").count(),1);
    await page.click("#projects tbody tr:visible a");
    await page.waitForSelector("#selected-checks article");
    assert.equal(await page.locator("#selected-checks article").count(),1);
    assert.match(await page.innerText("#selected-checks h3"),/repo-99/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),360);
    await page.click("#selected-checks a");
    await page.click("a[href='#improvements']");
    await page.locator("#improvements tr:visible a").first().click();
    await page.waitForSelector("#selected-checks tr.selected");
  }
  assert.deepEqual(errors,[]);
  const offline = await browser.newPage({ javaScriptEnabled: false });
  await offline.goto(url("buildmarks-report.html"));
  assert.equal(await offline.locator("#checks article").count(),100);
}

(async () => {
  const { importLegacyProfile } = await import("../dist/index.js");
  const { mkdirSync, writeFileSync } = require("node:fs");
  const { execFileSync } = require("node:child_process");
  const fixture = require("../fixtures/example-public-profile.json");
  const snapshot = importLegacyProfile({ ...fixture, repositories: Array.from({ length: 100 }, (_, index) => ({
    ...fixture.repositories[0], name: "repo-" + index, hasCi: false, hasTests: false
  })) });
  mkdirSync(root, { recursive: true });
  const path = join(root, "sample.json");
  writeFileSync(path, JSON.stringify(snapshot));
  for (const split of [false, true]) {
    execFileSync(process.execPath, ["dist/cli/buildmarks.js", "evaluate", path, "--out",
      split ? join(root, "split") : root, ...(split ? ["--split-html"] : [])]);
  }
  const browser = await chromium.launch({channel: "chrome"});
  try { await check(browser); } finally { await browser.close(); }
})();
