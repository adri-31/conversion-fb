let expiryTimer;
let lastPlan;
let lastBalances;

function kickoff(match) {
  return new Date(match.time).toLocaleString("fr-FR", {dateStyle: "short", timeStyle: "short"});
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
        <td class="odd">${editableOdd(odds["1"], book, label, "1")}</td>
        <td class="odd">${editableOdd(odds["N"], book, label, "N")}</td>
        <td class="odd">${editableOdd(odds["2"], book, label, "2")}</td>
      </tr>`);
    }
  }
  return `<div style="overflow:auto"><table>
    <thead><tr><th>Book</th><th>Match</th><th>1</th><th>N</th><th>2</th></tr></thead>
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
        <div class="metric"><small>Cash garanti</small><strong>${money(r.cash)}</strong></div>
        <div class="metric"><small>Freebets utilisés</small><strong>${money(r.totalFreebets)}</strong></div>
        <div class="metric"><small>Taux de conversion</small><strong>${pct(r.conversion)}</strong></div>
      </div>
      <p>${useText}</p>
      <h3>Répartition</h3><div class="book-spend">${bookRows}</div>

      <form id="updateOdds" class="odds-check">
        <h3>Vérifier les cotes</h3>
        <p>Modifie les cotes qui ont changé pour recalculer les mises sur ces deux matchs.</p>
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
