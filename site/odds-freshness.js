let expiryTimer;
let lastPlan;
let lastBalances;

function kickoff(match) {
  return new Date(match.time).toLocaleString("fr-FR", {dateStyle: "short", timeStyle: "short"});
}

function bookmakerUpdateLabel(match, book, now = Date.now()) {
  const raw = match.book_updates?.[book];
  const stamp = Date.parse(raw);
  if (!raw || !Number.isFinite(stamp) || stamp > now) return "Horodatage bookmaker indisponible";
  const date = new Date(stamp).toLocaleString("fr-FR", {dateStyle:"short", timeStyle:"short"});
  return date + " · " + collectionAge(raw, now) + (now - stamp > 30 * 60000 ? " · à vérifier" : "");
}

function bookmakerUpdateCell(match, book) {
  const manual = match.manual_updates?.[book];
  const label = bookmakerUpdateLabel(match, book);
  return "<td>" + escapeHtml(label) + (manual ? "<br><strong>Valeurs modifiées manuellement (non vérifiées par l’API)</strong>" : "") + "</td>";
}

function editableOdd(odd, book, match, outcome) {
  const label = `${BOOKS[book]} ${match} ${outcome}`;
  return `<input type="number" inputmode="decimal" min="1.01" step="0.01" required
    aria-label="${label}" name="${book}:${match}:${outcome}" value="${Number(odd).toFixed(2)}"
    style="width:5.5rem;padding:.4rem">`;
}

function manualOddsVerificationTable(r) {
  const usedBooks = Object.keys(r.spend).filter(book => r.spend[book] > 0);
  const rows = [];
  for (const book of usedBooks) {
    for (const [label, match] of [["Match 1", r.m1], ["Match 2", r.m2]]) {
      const odds = match.books?.[book] || {};
      rows.push(`<tr>
        <td><strong>${BOOKS[book]}</strong></td>
        <td>${label} · ${escapeHtml(match.title)}</td>
        ${bookmakerUpdateCell(match, book)}
        <td class="odd">${editableOdd(odds["1"], book, label, "1")}</td>
        <td class="odd">${editableOdd(odds["N"], book, label, "N")}</td>
        <td class="odd">${editableOdd(odds["2"], book, label, "2")}</td>
      </tr>`);
    }
  }
  return `<div style="overflow:auto"><table>
    <thead><tr><th>Book</th><th>Match</th><th>Dernière mise à jour API</th><th>1</th><th>N</th><th>2</th></tr></thead>
    <tbody>${rows.join("")}</tbody>
  </table></div>`;
}

function resultHtml(r, bals) {
  lastPlan = r;
  lastBalances = bals;
  clearTimeout(expiryTimer);
  const expires = Math.min(Date.parse(r.m1.time), Date.parse(r.m2.time)) - MIN_TIME_BEFORE_KICKOFF_MS;
  expiryTimer = setTimeout(() => {
    if (lastPlan !== r || !document.getElementById("updateOdds")) return;
    els.results.textContent = "Un des matchs commence bientôt. Relance la recherche pour trouver une autre combinaison.";
  }, Math.max(0, expires - Date.now()));
  const bookRows = activeBooks(bals).map(b => {
    const left = Math.max(0, bals[b] - r.spend[b]);
    return `<div class="book"><strong>${BOOKS[b]}</strong>${money(r.spend[b])} / ${money(bals[b])}<br><span>reste ${money(left)}</span></div>`;
  }).join("");

  const rows = r.rows.map(row => {
    const [a, b] = row.issue;
    const odd1 = Number(r.m1.books?.[row.book]?.[a]);
    const odd2 = Number(r.m2.books?.[row.book]?.[b]);
    return `<tr>
      <td>${escapeHtml(outcomeText(r.m1, a))}<br><span>+ ${escapeHtml(outcomeText(r.m2, b))}</span></td>
      <td>${BOOKS[row.book]}</td>
      <td class="odd">${odd1.toFixed(2)}</td>
      <td class="odd">${odd2.toFixed(2)}</td>
      <td class="odd"><strong>${row.odd.toFixed(2)}</strong></td>
      <td class="amount">${money(row.stake)}</td>
    </tr>`;
  }).join("");

  const useText = r.tier === 3
    ? "Au moins 98 % de chaque solde actif est utilisé."
    : `Meilleure utilisation trouvée : au moins ${pct(100 * r.minUtil)} de chaque solde actif.`;

  return `<article class="result" style="padding:0">
    <div class="content">
      <div class="rank">MEILLEURE CONVERSION</div>
      <h2>${escapeHtml(r.m1.title)}<br>${escapeHtml(r.m2.title)}</h2>
      <p class="muted">Coups d’envoi · ${kickoff(r.m1)} et ${kickoff(r.m2)}</p>
      <div class="result-metrics">
        <div class="metric"><small>Retour minimum théorique</small><strong>${money(r.cash)}</strong></div>
        <div class="metric"><small>Freebets utilisés</small><strong>${money(r.totalFreebets)}</strong></div>
        <div class="metric"><small>Taux de conversion</small><strong>${pct(r.conversion)}</strong></div>
      </div>
      <p>${useText}</p>
      <h3>Répartition</h3><div class="book-spend">${bookRows}</div>

      <form id="updateOdds" class="odds-check">
        <h3>Vérifier les cotes</h3>
        <p>Les horodatages sont ceux transmis par l’API, pas une confirmation en temps réel. Les valeurs saisies manuellement ne sont pas vérifiées par l’API.</p>
        ${manualOddsVerificationTable(r)}
        <button type="submit" class="odds-action odds-ok">Recalculer ces deux matchs</button>
        <p id="oddsEditFeedback" role="status"></p>
      </form>

      <h3>9 paris à placer</h3>
      <div style="overflow:auto"><table>
        <thead><tr><th>Pari</th><th>Book</th><th>Cote match 1</th><th>Cote match 2</th><th>Combiné</th><th>Freebet</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>

    </div>
  </article>`;
}


els.results.addEventListener("submit", event => {
  if (event.target.id !== "updateOdds") return;
  event.preventDefault();
  const form = event.target;
  const feedback = form.querySelector("#oddsEditFeedback");
  const books = activeBooks(lastBalances);
  const matches = structuredClone([lastPlan.m1, lastPlan.m2]);
  const cutoff = Date.now() + MIN_TIME_BEFORE_KICKOFF_MS;
  if (matches.some(match => Date.parse(match.time) <= cutoff)) {
    feedback.textContent = "Un des matchs commence dans cinq minutes ou moins. Relance la recherche.";
    return;
  }
  for (const [key, value] of new FormData(form)) {
    const [book, label, outcome] = key.split(":");
    const match = matches[label === "Match 1" ? 0 : 1];
    if (match.books[book][outcome] !== Number(value)) {
      match.manual_updates ||= {};
      match.manual_updates[book] = true;
    }
    match.books[book][outcome] = Number(value);
  }
  const updated = optimizePair(matches[0], matches[1], lastBalances, books);
  if (!updated) {
    feedback.textContent = "Les cotes saisies ne permettent pas de couvrir les neuf issues avec ces soldes.";
    return;
  }
  els.results.innerHTML = resultHtml(updated, lastBalances);
  document.getElementById("oddsEditFeedback").textContent = "Mises recalculées avec les cotes saisies.";
});

let mode = document.getElementById("conversionMode");
if (!mode) {
  const label = document.createElement("label");
  label.innerHTML = 'Mode <select id="conversionMode"><option value="9">9 paris · 2 matchs</option><option value="21">21 paris · 3 matchs</option></select>';
  els.button.before(label);
  mode = label.querySelector("select");
}
const outcomes = ["1", "N", "2"];

function coverage21(doubleOutcome) {
  return ISSUES.flatMap(([first, second]) =>
    first === doubleOutcome ? [[first, second]] : outcomes.map(third => [first, second, third])
  );
}

function hasOdds21(match, book) {
  return outcomes.every(outcome => Number(match.books?.[book]?.[outcome]) > 1);
}

function ticketPrices(matches, issue, books) {
  return books.map(book => {
    const prices = issue.map((outcome, index) => Number(matches[index].books?.[book]?.[outcome]));
    return prices.every(price => Number.isFinite(price) && price > 1)
      ? Math.min(prices.reduce((product, price) => product * price, 1),
        Number(prices.reduce((product, price) => product * price, 1).toFixed(2)))
      : 0;
  });
}

function plan21(matches, issues, funds, books, minimumConversion = 0) {
  const prices = issues.map(issue => ticketPrices(matches, issue, books));
  if (prices.some(row => row.every(price => price <= 1))) return null;
  const idealWeight = prices.reduce((sum, row) => sum + 1 / (Math.max(...row) - 1), 0);
  if (!Number.isFinite(idealWeight) || idealWeight <= 0 ||
      100 / idealWeight < minimumConversion - 1e-9) return null;
  const target = books.map(book => Math.floor(funds[book] * 100 + 1e-8));
  const totalBalance = target.reduce((sum, cents) => sum + cents, 0);
  let best = null;

  // Try several balances between taking the best price and spreading spend.
  for (const spread of [-2, -1, 0, 0.5, 1, 2, 4, 8]) {
    const usage = target.map(() => 0);
    const assigned = prices.map(row => {
      let selected = -1;
      let lowest = Infinity;
      row.forEach((odd, index) => {
        if (odd <= 1) return;
        const cost = 1 / (odd - 1) / target[index];
        const score = spread < 0
          ? (1 + (spread === -2 ? 0.35 : 0.12) * usage[index] / Math.max(...usage, cost)) / (odd - 1)
          : cost * (1 + spread * usage[index] / Math.max(...usage, cost));
        if (score < lowest) {
          selected = index;
          lowest = score;
        }
      });
      usage[selected] += 1 / (row[selected] - 1) / target[selected];
      return selected;
    });
    const cashLimit = 1 / Math.max(...usage);
    const spent = target.map(() => 0);
    let cash = Infinity;
    const rows = issues.map((issue, index) => {
      const bookIndex = assigned[index];
      const odd = prices[index][bookIndex];
      const cents = Math.floor(cashLimit / (odd - 1));
      spent[bookIndex] += cents;
      cash = Math.min(cash, Math.floor(cents * (odd - 1) + 1e-8));
      return {issue, book: books[bookIndex], odd, stake: cents / 100};
    });
    if (cash <= 0 || spent.some((cents, index) => cents > target[index])) continue;
    const total = spent.reduce((sum, cents) => sum + cents, 0);
    const minUtil = Math.min(...spent.map((cents, index) => cents / target[index]));
    const candidate = {
      matches, issues, rows, cash: cash / 100, totalFreebets: total / 100,
      conversion: 100 * cash / total, minUtil, totalUtil: total / totalBalance,
      tier: utilizationTier(minUtil),
    };
    if (isBetter(candidate, best)) best = candidate;
  }
  return best;
}

let current21;
let expiry21;

function show21(plan, funds, books) {
  current21 = {plan, funds, books};
  clearTimeout(expiry21);
  const cutoff = Math.min(...plan.matches.map(match => Date.parse(match.time))) - MIN_TIME_BEFORE_KICKOFF_MS;
  expiry21 = setTimeout(() => {
    if (document.getElementById("edit21")) els.results.textContent = "Un des matchs commence bientôt. Relance la recherche.";
  }, Math.max(0, cutoff - Date.now()));
  const oddsFields = plan.matches.flatMap((match, index) => books.filter(book => hasOdds21(match, book)).map(book =>
    '<tr><td>' + escapeHtml(match.title) + '</td><td>' + BOOKS[book] + '</td>' + bookmakerUpdateCell(match, book) +
    outcomes.map(outcome => '<td>' + editableOdd(match.books[book][outcome], book, String(index), outcome) + '</td>').join("") + '</tr>'
  )).join("");
  els.results.innerHTML = `<article class="result"><div class="content">
    <h2>Conversion en 21 paris</h2>
    <p>${money(plan.cash)} de retour minimum théorique · ${money(plan.totalFreebets)} de freebets utilisés · ${pct(plan.conversion)}</p>
    <ul>${plan.matches.map(match => `<li>${escapeHtml(match.title)} · ${kickoff(match)}</li>`).join("")}</ul>
    <p>18 triplés et 3 doublés couvrent les 27 scénarios. La recherche examine tous les trios de matchs éligibles et écarte les couvertures dont le taux maximal est trop faible.</p>
    <div style="overflow:auto"><table><thead><tr><th>Pari</th><th>Book</th><th>Cote</th><th>Freebet</th></tr></thead>
    <tbody>${plan.rows.map(row => `<tr><td>${row.issue.map((outcome, index) => escapeHtml(outcomeText(plan.matches[index], outcome))).join("<br>")}</td><td>${BOOKS[row.book]}</td><td>${row.odd.toFixed(2)}</td><td>${money(row.stake)}</td></tr>`).join("")}</tbody></table></div>
    <form id="edit21" class="odds-check"><h3>Vérifier les cotes</h3><p>Les horodatages proviennent de l’API et ne garantissent pas une cote actuelle. Les valeurs manuelles ne sont pas vérifiées par l’API.</p>
    <div style="overflow:auto"><table><thead><tr><th>Match</th><th>Book</th><th>Dernière mise à jour API</th><th>1</th><th>N</th><th>2</th></tr></thead><tbody>${oddsFields}</tbody></table></div>
    <button type="submit" class="odds-action odds-ok">Recalculer ces trois matchs</button><p id="feedback21" role="status"></p></form>
    </div></article>`;
}

const calculate9 = calculate;
calculate = async function () {
  if (mode.value === "9") return calculate9();
  clearTimeout(expiry21);
  els.summary.classList.add("hidden");
  els.progress.textContent = "";
  const funds = balances();
  const books = activeBooks(funds).filter(book => funds[book] >= 0.01);
  if (!books.length || !scanIsFresh(dataset)) {
    els.results.textContent = books.length ? "Un scan de moins de 24 heures est nécessaire." : "Ajoute un solde de freebets.";
    return;
  }
  saveSettings();
  const cutoff = Date.now() + MIN_TIME_BEFORE_KICKOFF_MS;
  const events = dataset.events.filter(match => eventIsFresh(match) && Date.parse(match.time) > cutoff &&
    books.some(book => hasOdds21(match, book))
  );
  const score = match => Math.max(...books.filter(book => hasOdds21(match, book)).map(book =>
    1 / outcomes.reduce((sum, outcome) => sum + 1 / match.books[book][outcome], 0)
  ));
  const byMargin = [...events].sort((a, b) => score(b) - score(a));
  const balanceScore = match => Math.max(...books.filter(book => hasOdds21(match, book)).map(book => {
    const prices = outcomes.map(outcome => Number(match.books[book][outcome]));
    return 1 / (prices.reduce((sum, odd) => sum + 1 / odd, 0)
      * Math.pow(Math.max(...prices) / Math.min(...prices), 0.15));
  }));
  const byBalance = [...events].sort((a, b) => balanceScore(b) - balanceScore(a));
  const seed = [...new Set([...byMargin.slice(0, 16), ...byBalance.slice(0, 16)])].slice(0, 24);

  const optimisticOdds = match => outcomes.map(outcome =>
    Math.max(...books.filter(book => hasOdds21(match, book)).map(book => Number(match.books[book][outcome])))
  );
  const ranked = events.map(match => {
    const odds = optimisticOdds(match);
    const bookMask = books.reduce((mask, book, i) => mask | (hasOdds21(match, book) ? 1 << i : 0), 0);
    return {match, odds, bookMask, margin: odds.reduce((sum, odd) => sum + 1 / odd, 0)};
  }).sort((a, b) => a.margin - b.margin);
  const pairTotals = ranked.map((first, i) => ranked.map((second, j) =>
    i === j ? null : first.odds.map(odd =>
      second.odds.reduce((sum, other) => sum + 1 / (odd * other - 1), 0)
    )
  ));
  const tripleSlices = new Float64Array(9);

  els.button.disabled = true;
  mode.disabled = true;
  els.results.textContent = "";
  let best = null;
  try {
    for (let i = 0; i < seed.length - 2; i++) {
      els.progress.textContent = "Calcul d’une première référence…";
      await new Promise(resolve => setTimeout(resolve, 0));
      for (let j = i + 1; j < seed.length - 1; j++) {
        for (let k = j + 1; k < seed.length; k++) {
          const trio = [seed[i], seed[j], seed[k]];
          for (const pivot of trio) {
            const [a, b] = trio.filter(match => match !== pivot);
            for (const matches of [[pivot, a, b], [pivot, b, a]]) {
              for (const outcome of outcomes) {
                const candidate = plan21(matches, coverage21(outcome), funds, books,
                  best?.tier === 3 ? best.conversion : 0);
                if (candidate && isBetter(candidate, best)) best = candidate;
              }
            }
          }
        }
      }
    }
    const n = ranked.length;
    const totalTrios = n * (n - 1) * (n - 2) / 6;
    let checked = 0;
    let planned = 0;
    for (let i = 0; i < n - 2; i++) {
      const first = ranked[i];
      for (let j = i + 1; j < n - 1; j++) {
        const second = ranked[j];
        const products = first.odds.flatMap(a => second.odds.map(b => a * b));
        for (let k = j + 1; k < n; k++) {
          const third = ranked[k];
          const trio = [first.match, second.match, third.match];
          const indices = [i, j, k];
          if (first.bookMask & second.bookMask & third.bookMask) {
            let total = 0;
            tripleSlices.fill(0);
            for (let a = 0; a < 3; a++) {
              for (let b = 0; b < 3; b++) {
                const product = products[a * 3 + b];
                for (let c = 0; c < 3; c++) {
                  const weight = 1 / (product * third.odds[c] - 1);
                  total += weight;
                  tripleSlices[a] += weight;
                  tripleSlices[3 + b] += weight;
                  tripleSlices[6 + c] += weight;
                }
              }
            }
            for (let pivot = 0; pivot < 3; pivot++) {
              for (let secondMatch = 0; secondMatch < 3; secondMatch++) {
                if (secondMatch === pivot) continue;
                const doubles = pairTotals[indices[pivot]][indices[secondMatch]];
                for (let issue = 0; issue < 3; issue++) {
                  // Best odds independently for each leg give an upper bound,
                  // even when no single bookmaker offers all those prices.
                  const upper = 100 / (total - tripleSlices[3 * pivot + issue] + doubles[issue]);
                  if (best?.tier === 3 && upper < best.conversion - 1e-9) continue;
                  const matches = [trio[pivot], trio[secondMatch], trio[3 - pivot - secondMatch]];
                  const plan = plan21(matches, coverage21(outcomes[issue]), funds, books,
                    best?.tier === 3 ? best.conversion : 0);
                  planned++;
                  if (plan && isBetter(plan, best)) best = plan;
                }
              }
            }
          }
          checked++;
          if (checked % 1024 === 0 || checked === totalTrios) {
            els.progress.textContent = `${checked.toLocaleString("fr-FR")} / ${totalTrios.toLocaleString("fr-FR")} trios examinés · ${planned.toLocaleString("fr-FR")} couvertures examinées en détail`;
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        }
      }
    }
    if (best && best.matches.every(match => Date.parse(match.time) > Date.now() + MIN_TIME_BEFORE_KICKOFF_MS)) {
      show21(best, funds, books);
    } else {
      els.results.textContent = "Aucune conversion à 21 paris disponible. Vérifie les soldes ou relance le calcul.";
    }
  } finally {
    els.button.disabled = false;
    mode.disabled = false;
  }
};

els.button.removeEventListener("click", calculate9);
els.button.addEventListener("click", calculate);
mode.addEventListener("change", () => {
  els.results.textContent = "";
  els.summary.classList.add("hidden");
});

els.results.addEventListener("submit", event => {
  if (event.target.id !== "edit21") return;
  event.preventDefault();
  const {plan, funds, books} = current21;
  const matches = structuredClone(plan.matches);
  if (matches.some(match => Date.parse(match.time) <= Date.now() + MIN_TIME_BEFORE_KICKOFF_MS)) {
    document.getElementById("feedback21").textContent = "Un des matchs commence dans cinq minutes ou moins.";
    return;
  }
  for (const [key, value] of new FormData(event.target)) {
    const [book, index, outcome] = key.split(":");
    const match = matches[Number(index)];
    if (match.books[book][outcome] !== Number(value)) {
      match.manual_updates ||= {};
      match.manual_updates[book] = true;
    }
    match.books[book][outcome] = Number(value);
  }
  const updated = plan21(matches, plan.issues, funds, books);
  if (updated) show21(updated, funds, books);
  document.getElementById("feedback21").textContent = updated
    ? "Mises recalculées avec les cotes saisies."
    : "Les cotes saisies ne permettent pas de couvrir les 27 scénarios avec ces soldes.";
});
