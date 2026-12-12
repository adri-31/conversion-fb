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
      await page.locator("details.panel > summary").click();
      assert.match(await page.locator("#scanDetailsBody").textContent(), /Compétition de test/);
      assert.match(await page.locator("#scanDetailsBody").textContent(), /300/);
      await page.locator("details.panel > summary").click();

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
      await page.locator("details.panel > summary").click();
      assert.match(await page.locator("#scanDetailsBody").textContent(), /Collecte de test indisponible/);

      // A temporary publication failure on an already loaded page must
      // retain the previous dataset and expose the failure.
      failLoad = true;
      const before = fetchCount;
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await status.filter({ hasText: "dernière version conservée" }).waitFor();
      assert.ok(fetchCount > before);

      // Treat externally supplied text as untrusted input.
      failLoad = false;
      const hostile = '<img src=x onerror="window.__injected=1">';
      data = fixture({
        competitions: [{
          key: "test_competition", label: hostile,
          last_success_at: new Date().toISOString(), status: "refreshed", matches: 0
        }]
      });
      await page.reload();
      await status.filter({ hasText: "Dernier scan réussi" }).waitFor();
      await page.locator("details.panel > summary").click();
      assert.ok((await page.locator("#scanDetailsBody").textContent()).includes(hostile));
      assert.equal(await page.locator("#scanDetailsBody img").count(), 0);
      assert.equal(await page.evaluate(() => window.__injected), undefined);

      // Invalid data must not replace the previously loaded data.
      data = { events: "not-an-array" };
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await status.filter({ hasText: "format de données invalide" }).waitFor();
      assert.match(await status.textContent(), /dernière version conservée/);
      assert.ok((await page.locator("#scanDetailsBody").textContent()).includes(hostile));

      // Reject malformed nested entries and preserve the previous accepted version.
      for (const invalid of [
        {events: [null]},
        {competitions: [null]},
        {scan_history: [null]},
        {events: [{id:"bad", title:"Bad", home:"A", away:"B", time:new Date().toISOString(),
          books:{winamax_fr:{"1":3,"N":"NaN","2":3}}}]},
        {attempted_at:"invalid-date"}
      ]) {
        data = fixture(invalid);
        const requestsBefore = fetchCount;
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await page.waitForFunction(() => document.querySelector("#dataStatus").textContent.includes("format de données invalide"));
        // Wait for this specific request, not the previous error message.
        await new Promise(resolve => {
          const poll = setInterval(() => { if (fetchCount > requestsBefore) { clearInterval(poll); resolve(); } }, 20);
          setTimeout(() => { clearInterval(poll); resolve(); }, 5000);
        });
        assert.ok(fetchCount > requestsBefore);
        await page.waitForTimeout(100);
        assert.match(await status.textContent(), /dernière version conservée/);
        assert.ok((await page.locator("#scanDetailsBody").textContent()).includes(hostile));
      }

      // CSP prevents execution of dynamically inserted inline scripts.
      const inlineBlocked = await page.evaluate(() => {
        const script = document.createElement("script");
        script.textContent = "window.__cspProbe = true";
        document.head.appendChild(script);
        script.remove();
        return window.__cspProbe !== true;
      });
      assert.equal(inlineBlocked, true);

      // Verify persistence and user-directed deletion of local values.
      await page.locator("#balanceWinamax").fill("10");
      await page.locator("#balanceWinamax").dispatchEvent("change");
      assert.ok(await page.evaluate(() => localStorage.getItem("conversion-fb-v2")));
      await page.locator("details").filter({hasText:"Confidentialité sur cet appareil"}).locator("summary").click();
      await page.locator("#clearLocalSettings").click();
      assert.equal(await page.locator("#balanceWinamax").inputValue(), "0");
      assert.equal(await page.evaluate(() => localStorage.getItem("conversion-fb-v2")), null);
      assert.match(await page.locator("#privacyStatus").textContent(), /effacés/);

      // Mathematical invariants on synthetic symmetric fixtures only.
      const checks = await page.evaluate(() => {
        const book = "winamax_fr";
        const matches = ["A","B","C"].map((id, i) => ({
          id, home: id + "1", away: id + "2", title: id,
          time: new Date(Date.now() + (i + 1) * 3600000).toISOString(),
          books: {[book]: {"1":3, "N":3, "2":3}},
          book_updates: {[book]: new Date().toISOString()}
        }));
        const a = optimizePair(matches[0], matches[1], {[book]:90}, [book]);
        const scenarios = ["1","N","2"].flatMap(x => ["1","N","2"].flatMap(y =>
          ["1","N","2"].map(z => [x,y,z])));
        const partitions = ["1","N","2"].map(outcome => {
          const issues = coverage21(outcome);
          const hits = scenarios.map(s => issues.filter(issue => issue.every((x,i) => x === s[i])).length);
          return {count:issues.length, doubles:issues.filter(x => x.length === 2).length,
            triples:issues.filter(x => x.length === 3).length, hits};
        });
        const b = plan21(matches, coverage21("1"), {[book]:100}, [book]);
        const verify = (plan, budget, scenarios) => {
          if (!plan) return null;
          const spent = plan.rows.reduce((sum,row) => sum + Math.round(row.stake*100),0);
          const payouts = scenarios.map(s => plan.rows.filter(row =>
            row.issue.every((x,i) => x === s[i])).reduce((sum,row) =>
              sum + Math.floor(Math.round(row.stake * 100) *
                (Number(row.odd.toFixed(2)) - 1) + 1e-8),0));
          return {
            validMoney: plan.rows.every(row => Number.isSafeInteger(Math.round(row.stake*100)) &&
              row.stake > 0 && Math.abs(row.stake*100 - Math.round(row.stake*100)) < 1e-7),
            withinBudget: spent <= budget*100,
            sumMatches: spent === Math.round(plan.totalFreebets*100),
            noOverstatement: Math.round(plan.cash*100) <= Math.min(...payouts),
            returnMatches: Math.abs(plan.conversion - 100*plan.cash/plan.totalFreebets) < 1e-7
          };
        };
        return {
          pair: a && {count:a.rows.length, unique:new Set(a.rows.map(r => r.issue.join("-"))).size,
            cash:a.cash, invariants:verify(a,90,scenarios)},
          partitions, triple:b && {count:b.rows.length, invariants:verify(b,100,scenarios)}
        };
      });
      assert.equal(checks.pair.count, 9);
      assert.equal(checks.pair.unique, 9);
      assert.equal(checks.pair.cash, 80);
      assert.ok(Object.values(checks.pair.invariants).every(Boolean));
      for (const partition of checks.partitions) {
        assert.equal(partition.count, 21);
        assert.equal(partition.doubles, 3);
        assert.equal(partition.triples, 18);
        assert.equal(partition.hits.length, 27);
        assert.ok(partition.hits.every(hits => hits === 1));
      }
      assert.equal(checks.triple.count, 21);
      assert.ok(Object.values(checks.triple.invariants).every(Boolean));

      // Measure published-data rendering with realistic and larger synthetic datasets.
      for (const count of [350, 1000]) {
        const stamp = new Date().toISOString();
        const startedAt = Date.now();
        data = fixture({
          events: Array.from({length: count}, (_, i) => ({
            id: "fixture-" + i, title: "Test " + i, home: "A" + i, away: "B" + i,
            time: new Date(Date.now() + 3600000).toISOString(),
            collected_at: stamp, books: {}
          })),
          competitions: Array.from({length: 40}, (_, i) => ({
            key: "fixture-" + i, label: "Compétition fictive " + i,
            last_success_at: stamp, status: "refreshed", matches: 0
          })),
          scan_history: Array.from({length: 70}, () => ({
            attempted_at: stamp, api_status: "available", succeeded: 5, planned: 5,
            errors: 0, remaining: "300"
          }))
        });
        await page.reload();
        await status.filter({hasText: "Dernier scan réussi"}).waitFor();
        await page.locator("details.panel > summary").click();
        const details = page.locator("#scanDetailsBody");
        assert.match(await details.textContent(), new RegExp("moins de 24 h : " + count));
        assert.equal(await details.locator("tbody tr").count(), 54);
        const elapsed = Date.now() - startedAt;
        console.log(label + " · " + count + " fixture records: " + elapsed + " ms (reload and render)");
        assert.ok(elapsed < 15000, "Synthetic dataset rendering exceeded smoke-test budget");
      }

      // No JavaScript crash across the tested states.
      assert.deepEqual(pageErrors, []);
      await context.close();
    } finally {
      await browser.close();
    }
  });
}

 test("manual refresh: no code, zero quota message", async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage();
    let calls=0;
    await page.route("**/data/odds.json*", route=>route.fulfill({json:fixture()}));
    await page.route("https://lay3combi-bot.onrender.com/freebet/refresh", route=>{
      calls++;
      assert.equal(route.request().method(),"POST");
      return route.fulfill({status:429,headers:{"access-control-allow-origin":"*"},json:{code:"quota_exhausted"}});
    });
    await page.goto(baseURL+"/");
    await page.locator("#dataStatus").filter({hasText:"Dernier scan réussi"}).waitFor();
    assert.equal(calls,0);
    assert.equal(await page.locator("#manualCode").count(),0);
    await page.locator("#manualRefreshBtn").click();
    await page.locator("#manualRefreshStatus").filter({hasText:"Plus de crédits disponibles"}).waitFor();
    assert.equal(calls,1);
  } finally {await browser.close();}
});
