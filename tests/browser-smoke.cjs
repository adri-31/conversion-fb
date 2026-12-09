const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium, webkit, devices } = require("playwright");

const baseURL = process.env.SMOKE_BASE_URL || "http://127.0.0.1:8765";

function fixture(overrides = {}) {
  const now = new Date();
  return {
    generated_at: now.toISOString(),
    attempted_at: now.toISOString(),
    next_scan_at: new Date(now.getTime() + 3600000).toISOString(),
    api_status: "available",
    sports_scanned: 1,
    sports_available: 1,
    scan_mode: "priority",
    complete_scan: true,
    quota: { remaining: "300" },
    events: [],
    competitions: [{
      key: "test_competition", label: "Compétition de test",
      last_success_at: now.toISOString(), status: "refreshed", matches: 0
    }],
    scan_history: [],
    error: null,
    ...overrides
  };
}

for (const [label, engine, contextOptions] of [
  ["desktop Chromium", chromium, { viewport: { width: 1440, height: 900 } }],
  ["mobile WebKit", webkit, devices["iPhone 13"]]
]) {
  test(label + ": published-data UI and stale-data protection", async () => {
    const browser = await engine.launch({ headless: true });
    try {
      const context = await browser.newContext(contextOptions);
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      let data = fixture();
      let failLoad = false;
      let fetchCount = 0;
      // All data is synthetic; this suite never calls any odds provider.
      await page.route("**/data/odds.json*", async route => {
        fetchCount++;
        if (failLoad) return route.fulfill({ status: 503, body: "test outage" });
        return route.fulfill({ json: data });
      });
      // Keep tests isolated from external services.
      await page.route(/https?:\/\//, route => {
        if (route.request().url().startsWith(baseURL + "/")) return route.fallback();
        return route.abort();
      });
      await page.goto(baseURL + "/");
      const status = page.locator("#dataStatus");
      await status.filter({ hasText: "Dernier scan réussi" }).waitFor();
      assert.match(await status.textContent(), /API accessible/);
      assert.equal(await page.locator("#conversionMode").locator("option").count(), 2);
      await page.locator("summary").click();
      assert.match(await page.locator("#scanDetailsBody").textContent(), /Compétition de test/);
      assert.match(await page.locator("#scanDetailsBody").textContent(), /300/);
      await page.locator("summary").click();

      // A stale snapshot must be identified and rejected in both modes.
      const old = new Date(Date.now() - 25 * 3600000).toISOString();
      data = fixture({ generated_at: old, attempted_at: old });
      await page.reload();
      await status.filter({ hasText: "périmées" }).waitFor();
      await page.locator("#balanceWinamax").fill("10");
      await page.locator("#conversionMode").selectOption("9");
      await page.locator("#calculateBtn").click();
      assert.match(await page.locator("#results").textContent(), /24 heures/);
      await page.locator("#conversionMode").selectOption("21");
      await page.locator("#calculateBtn").click();
      assert.match(await page.locator("#results").textContent(), /24 heures/);

      // A failed collection must not be reported as a successful refresh.
      data = fixture({ api_status: "unavailable", error: "Collecte de test indisponible" });
      await page.reload();
      await status.filter({ hasText: "API indisponible" }).waitFor();
      await page.locator("summary").click();
      assert.match(await page.locator("#scanDetailsBody").textContent(), /Collecte de test indisponible/);

      // A temporary publication failure on an already loaded page must
      // retain the previous dataset and expose the failure.
      failLoad = true;
      const before = fetchCount;
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await status.filter({ hasText: "dernière version conservée" }).waitFor();
      assert.ok(fetchCount > before);

      // No JavaScript crash across the tested states.
      assert.deepEqual(pageErrors, []);
      await context.close();
    } finally {
      await browser.close();
    }
  });
}
