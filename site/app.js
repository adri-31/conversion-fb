const BOOKS = {
  winamax_fr: "Winamax",
  betclic_fr: "Betclic",
  unibet_fr: "Unibet",
};
const MAX_SCAN_AGE_MS = 24 * 60 * 60 * 1000;
const MIN_TIME_BEFORE_KICKOFF_MS = 5 * 60 * 1000;
const ISSUES = ["1", "N", "2"].flatMap(a => ["1", "N", "2"].map(b => [a, b]));
const els = {
  status: document.getElementById("dataStatus"),
  results: document.getElementById("results"),
  summary: document.getElementById("summary"),
  button: document.getElementById("calculateBtn"),
  progress: document.getElementById("progress"),
  wina: document.getElementById("balanceWinamax"),
  betclic: document.getElementById("balanceBetclic"),
  unibet: document.getElementById("balanceUnibet"),
};
let dataset = null;
const assignmentCache = new Map();

function money(v) { return `${Number(v).toFixed(2)} €`; }
function pct(v) { return `${Number(v).toFixed(2)} %`; }
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[c]));
}
function saveSettings() {
  try {
    localStorage.setItem("conversion-fb-v2", JSON.stringify({
      wina: els.wina.value,
      betclic: els.betclic.value,
      unibet: els.unibet.value,
    }));
  } catch {
    // Storage can be disabled or full; the page must remain usable.
  }
}
function clearLocalSettings() {
  if (els.button.disabled) return;
  let removed = true;
  try { localStorage.removeItem("conversion-fb-v2"); }
  catch { removed = false; }
  [els.wina, els.betclic, els.unibet].forEach(el => { el.value = "0"; });
  els.results.textContent = "";
  els.progress.textContent = "";
  els.summary.classList.add("hidden");
  const notice = document.getElementById("privacyStatus");
  if (notice) notice.textContent = removed
    ? "Montants et résultats locaux effacés."
    : "Montants affichés effacés. Impossible de confirmer l’effacement du stockage du navigateur.";
}
function restoreSettings() {
  try {
    const s = JSON.parse(localStorage.getItem("conversion-fb-v2") || "null");
    if (!s) return;
    if (s.wina != null) els.wina.value = s.wina;
    if (s.betclic != null) els.betclic.value = s.betclic;
    if (s.unibet != null) els.unibet.value = s.unibet;
  } catch {}
}
function balances() {
  return {
    winamax_fr: Math.max(0, Number(els.wina.value) || 0),
    betclic_fr: Math.max(0, Number(els.betclic.value) || 0),
    unibet_fr: Math.max(0, Number(els.unibet.value) || 0),
  };
}
function activeBooks(bals) { return Object.keys(BOOKS).filter(b => bals[b] > 0); }

function assignmentsFor(n) {
  if (assignmentCache.has(n)) return assignmentCache.get(n);
  const total = Math.pow(n, 9);
  const data = new Uint8Array(total * 9);
  for (let code = 0; code < total; code++) {
    let x = code;
    const base = code * 9;
    for (let j = 0; j < 9; j++) {
      data[base + j] = x % n;
      x = Math.floor(x / n);
    }
  }
  const value = {total, data};
  assignmentCache.set(n, value);
  return value;
}

function utilizationTier(minUtil) {
  if (minUtil >= 0.98 - 1e-9) return 3;
  if (minUtil >= 0.95 - 1e-9) return 2;
  if (minUtil >= 0.90 - 1e-9) return 1;
  return 0;
}
function isBetter(candidate, best) {
  if (!best) return true;
  if (candidate.tier !== best.tier) return candidate.tier > best.tier;
  if (candidate.tier === 0 && Math.abs(candidate.minUtil - best.minUtil) > 1e-9) {
    return candidate.minUtil > best.minUtil;
  }
  if (Math.abs(candidate.conversion - best.conversion) > 1e-9) {
    return candidate.conversion > best.conversion;
  }
  if (Math.abs(candidate.minUtil - best.minUtil) > 1e-9) {
    return candidate.minUtil > best.minUtil;
  }
  if (Math.abs(candidate.totalUtil - best.totalUtil) > 1e-9) {
    return candidate.totalUtil > best.totalUtil;
  }
  return candidate.cash > best.cash;
}

function pairWeights(m1, m2, books) {
  const n = books.length;
  const combined = new Float64Array(9 * n);
  const weights = new Float64Array(9 * n);
  let upperWeightSum = 0;
  for (let j = 0; j < 9; j++) {
    const [a, b] = ISSUES[j];
    let bestWeight = Infinity;
    for (let bi = 0; bi < n; bi++) {
      const book = books[bi];
      const odd = Number(m1.books[book][a]) * Number(m2.books[book][b]);
      const idx = j * n + bi;
      combined[idx] = odd;
      const weight = odd > 1 ? 1 / (odd - 1) : Infinity;
      weights[idx] = weight;
      if (weight < bestWeight) bestWeight = weight;
    }
    if (!Number.isFinite(bestWeight)) return null;
    upperWeightSum += bestWeight;
  }
  return {combined, weights, upperConversion: 100 / upperWeightSum};
}

function optimizePair(m1, m2, bals, books, precomputed = null) {
  if (!books.every(b => m1.books[b] && m2.books[b])) return null;
  const n = books.length;
  const pw = precomputed || pairWeights(m1, m2, books);
  if (!pw) return null;
  const {combined, weights} = pw;
  const {total, data} = assignmentsFor(n);
  const totalBalance = books.reduce((s, b) => s + bals[b], 0);
  let best = null;

  for (let code = 0; code < total; code++) {
    const totals = new Float64Array(n);
    const base = code * 9;
    let valid = true;
    for (let j = 0; j < 9; j++) {
      const bi = data[base + j];
      const w = weights[j * n + bi];
      if (!Number.isFinite(w)) { valid = false; break; }
      totals[bi] += w;
    }
    if (!valid) continue;

    let cash = Infinity;
    let coefficientSum = 0;
    let everyBookUsed = true;
    for (let bi = 0; bi < n; bi++) {
      if (totals[bi] <= 0) { everyBookUsed = false; break; }
      cash = Math.min(cash, bals[books[bi]] / totals[bi]);
      coefficientSum += totals[bi];
    }
    if (!everyBookUsed || !Number.isFinite(cash) || cash <= 0 || coefficientSum <= 0) continue;

    let minUtil = 1;
    for (let bi = 0; bi < n; bi++) {
      minUtil = Math.min(minUtil, (cash * totals[bi]) / bals[books[bi]]);
    }
    const totalFreebets = cash * coefficientSum;
    const candidate = {
      code,
      cash,
      totalFreebets,
      conversion: 100 / coefficientSum,
      minUtil,
      totalUtil: totalFreebets / totalBalance,
      tier: utilizationTier(minUtil),
    };
    if (isBetter(candidate, best)) best = candidate;
  }

  if (!best) return null;
  const spend = Object.fromEntries(Object.keys(BOOKS).map(b => [b, 0]));
  const rows = [];
  let minimumPayoutCents = Infinity;
  const assignmentData = assignmentsFor(n).data;
  const base = best.code * 9;
  const updates = [];
  for (let j = 0; j < 9; j++) {
    const bi = assignmentData[base + j];
    const book = books[bi];
    const odd = combined[j * n + bi];
    const stakeCents = Math.floor(100 * best.cash / (odd - 1));
    if (stakeCents <= 0) return null;
    const stake = stakeCents / 100;
    const displayedOdd = Number(odd.toFixed(2));
    const payoutCents = Math.floor(stakeCents * (Math.min(odd, displayedOdd) - 1) + 1e-9);
    minimumPayoutCents = Math.min(minimumPayoutCents, payoutCents);
    spend[book] += stakeCents;
    const u1 = m1.book_updates?.[book];
    const u2 = m2.book_updates?.[book];
    if (u1) updates.push(u1);
    if (u2) updates.push(u2);
    rows.push({issue: ISSUES[j], book, odd, stake});
  }
  const oldestUpdate = updates
    .map(x => new Date(x))
    .filter(x => !Number.isNaN(x.valueOf()))
    .sort((a, b) => a - b)[0] || null;
  const totalFreebets = Object.values(spend).reduce((sum, cents) => sum + cents, 0) / 100;
  for (const book of books) spend[book] /= 100;
  const cash = minimumPayoutCents / 100;
  const minUtil = Math.min(...books.map(book => spend[book] / bals[book]));
  return {
    ...best, m1, m2, spend, rows, oldestUpdate, cash, totalFreebets, minUtil,
    conversion: 100 * cash / totalFreebets,
    totalUtil: totalFreebets / totalBalance,
    tier: utilizationTier(minUtil),
  };
}

function scanIsFresh(scan, now = Date.now()) {
  const age = now - Date.parse(scan?.generated_at);
  return !scan?.error && age >= 0 && age <= MAX_SCAN_AGE_MS;
}

function eventIsFresh(event, now = Date.now()) {
  const age = now - Date.parse(event.collected_at || dataset?.generated_at);
  return age >= 0 && age <= MAX_SCAN_AGE_MS;
}

function buildPairs(events, bals) {
  const books = activeBooks(bals);
  const earliestKickoff = Date.now() + MIN_TIME_BEFORE_KICKOFF_MS;
  const validEvents = events.filter(event =>
    eventIsFresh(event) && Date.parse(event.time) > earliestKickoff && books.every(book => event.books?.[book])
  );
  const pairs = [];
  for (let i = 0; i < validEvents.length; i++) {
    for (let j = i + 1; j < validEvents.length; j++) {
      const m1 = validEvents[i], m2 = validEvents[j];
      const pw = pairWeights(m1, m2, books);
      if (pw) pairs.push({m1, m2, pw});
    }
  }
  pairs.sort((a, b) => b.pw.upperConversion - a.pw.upperConversion);
  return {pairs, books, validEvents};
}

function outcomeText(match, code) {
  if (code === "1") return `${match.home} gagne`;
  if (code === "2") return `${match.away} gagne`;
  return `${match.home} - ${match.away} : nul`;
}
function ageText(date) {
  if (!date) return {text: "heure de mise à jour indisponible", cls: "warn"};
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
  if (minutes <= 10) return {text: `cotes utilisées mises à jour il y a ${minutes} min`, cls: "ok"};
  if (minutes <= 30) return {text: `cotes utilisées mises à jour il y a ${minutes} min · vérifie avant de jouer`, cls: "warn"};
  return {text: `cotes utilisées âgées de ${minutes} min · relance le scan avant de jouer`, cls: "warn"};
}

function renderSummary(totalEvents, validEvents, pairCount) {
  els.summary.classList.remove("hidden");
  els.summary.innerHTML = `
    <div class="metric"><small>Matchs disponibles</small><strong>${totalEvents}</strong></div>
    <div class="metric"><small>Matchs avec tous tes books actifs</small><strong>${validEvents}</strong></div>
    <div class="metric"><small>Paires vérifiées</small><strong>${pairCount}</strong></div>`;
}

function resultHtml(r, bals) {
  const bookRows = activeBooks(bals).map(b => {
    const left = Math.max(0, bals[b] - r.spend[b]);
    return `<div class="book"><strong>${BOOKS[b]}</strong>${money(r.spend[b])} / ${money(bals[b])}<br><span>reste ${money(left)}</span></div>`;
  }).join("");
  const rows = r.rows.map(row => {
    const [a,b] = row.issue;
    return `<tr><td>${escapeHtml(outcomeText(r.m1, a))}<br><span>+ ${escapeHtml(outcomeText(r.m2, b))}</span></td><td>${BOOKS[row.book]}</td><td class="odd">${row.odd.toFixed(2)}</td><td class="amount">${money(row.stake)}</td></tr>`;
  }).join("");
  const freshness = ageText(r.oldestUpdate);
  const useText = r.tier === 3
    ? "Au moins 98 % de chaque solde actif est utilisé."
    : `Meilleure utilisation trouvée : au moins ${pct(100 * r.minUtil)} de chaque solde actif.`;
  return `<article class="result" style="padding:0">
    <div class="content">
      <div class="rank">MEILLEURE CONVERSION</div>
      <h2>${escapeHtml(r.m1.title)}<br>${escapeHtml(r.m2.title)}</h2>
      <div class="result-metrics">
        <div class="metric"><small>Cash garanti</small><strong>${money(r.cash)}</strong></div>
        <div class="metric"><small>Freebets utilisés</small><strong>${money(r.totalFreebets)}</strong></div>
        <div class="metric"><small>Taux de conversion</small><strong>${pct(r.conversion)}</strong></div>
      </div>
      <p>${useText}</p>
      <div class="status ${freshness.cls}">${freshness.text}</div>
      <h3>Répartition</h3><div class="book-spend">${bookRows}</div>
      <h3>9 paris à placer</h3>
      <div style="overflow:auto"><table><thead><tr><th>Pari</th><th>Book</th><th>Cote combinée</th><th>Freebet</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>
  </article>`;
}

async function calculate() {
  if (!dataset || !Array.isArray(dataset.events)) return;
  els.summary.classList.add("hidden");
  els.progress.textContent = "";
  if (!scanIsFresh(dataset)) {
    els.results.innerHTML = `<div class="message">Le dernier scan a plus de 24 heures ou a échoué. Un nouveau scan est nécessaire pour calculer une conversion.</div>`;
    return;
  }
  saveSettings();
  const bals = balances();
  const books = activeBooks(bals);
  if (!books.length) {
    els.results.innerHTML = `<div class="message">Ajoute au moins un montant supérieur à 0.</div>`;
    return;
  }

  const {pairs, validEvents} = buildPairs(dataset.events, bals);
  renderSummary(dataset.events.length, validEvents.length, pairs.length);
  if (!pairs.length) {
    els.results.innerHTML = `<div class="message">Aucune paire de matchs à venir avec les cotes nécessaires sur tous les bookmakers où tu as un solde.</div>`;
    return;
  }

  els.button.disabled = true;
  els.results.innerHTML = "";
  let best = null;
  let checked = 0;
  try {
    for (let p = 0; p < pairs.length; p++) {
      const pair = pairs[p];
      if (best?.tier === 3 && pair.pw.upperConversion <= best.conversion + 1e-9) break;
      const result = optimizePair(pair.m1, pair.m2, bals, books, pair.pw);
      checked++;
      if (result && isBetter(result, best)) best = result;
      if (checked % 5 === 0 || checked === pairs.length) {
        els.progress.textContent = `Vérification ${checked} / ${pairs.length} paires…`;
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    els.progress.textContent = `${checked} paire(s) calculée(s) exactement${checked < pairs.length ? ` · ${pairs.length - checked} éliminée(s) mathématiquement` : ""}.`;
    const cutoff = Date.now() + MIN_TIME_BEFORE_KICKOFF_MS;
    if (best && [best.m1, best.m2].some(match => Date.parse(match.time) <= cutoff)) {
      els.results.innerHTML = `<div class="message">Un des matchs commence dans cinq minutes ou moins. Relance le calcul pour obtenir une autre combinaison.</div>`;
      return;
    }
    els.results.innerHTML = best ? resultHtml(best, bals) : `<div class="message">Aucune conversion exploitable trouvée.</div>`;
  } finally {
    els.button.disabled = false;
    els.button.textContent = "Trouver la meilleure conversion";
  }
}

function displayDate(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.valueOf())
    ? date.toLocaleString("fr-FR", {dateStyle:"short", timeStyle:"short"}) : "inconnue";
}

function collectionAge(value, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(value)) / 60000);
  if (!Number.isFinite(minutes) || minutes < 0) return "inconnu";
  return minutes < 60 ? minutes + " min" : Math.floor(minutes / 60) + " h " + minutes % 60 + " min";
}

function renderScanHealth() {
  if (!dataset || !dataset.generated_at && !dataset.attempted_at) return;
  const now = Date.now();
  const api = {
    available: "API accessible lors du dernier scan",
    degraded: "API partiellement accessible",
    unavailable: "API indisponible lors du dernier scan",
    quota_unknown: "Quota inconnu · collecte suspendue",
    quota_paused: "Quota épuisé ou insuffisant"
  }[dataset.api_status] || "État API non vérifié";
  const fresh = scanIsFresh(dataset, now);
  const remaining = dataset.quota?.remaining;
  const manualQuota = document.getElementById("manualQuota");
  if (manualQuota) manualQuota.textContent = "Crédits restants au dernier contrôle : " + (remaining ?? "inconnu") + (Number(remaining) === 0 && remaining != null ? " · quota épuisé, attendre son renouvellement." : "");
  const last = displayDate(dataset.generated_at);
  const attempt = displayDate(dataset.attempted_at);
  const next = displayDate(dataset.next_scan_at);
  const eligible = (dataset.events || []).filter(e => eventIsFresh(e, now) &&
    Date.parse(e.time) > now + MIN_TIME_BEFORE_KICKOFF_MS).length;
  els.status.className = "status " + (fresh && dataset.api_status === "available" ? "ok" : "warn");
  els.status.textContent = (fresh ? "Dernier scan réussi : " : "Cotes indisponibles ou périmées · dernier succès : ") + last
    + " (" + collectionAge(dataset.generated_at, now) + ") · " + api;
  const details = document.getElementById("scanDetailsBody");
  if (!details) return;
  const comps = Array.isArray(dataset.competitions) ? dataset.competitions : [];
  const statuses = {refreshed:"Actualisée",failed:"Échec de collecte",cached:"Données conservées",stale:"Périmée",not_scanned:"Non scannée",inactive:"Inactive"};
  const rows = comps.map(comp => {
    const age = now - Date.parse(comp.last_success_at);
    const expired = !Number.isFinite(age) || age < 0 || age > MAX_SCAN_AGE_MS;
    const label = comp.status === "inactive" ? "Inactive" : expired && comp.last_success_at
      ? "Périmée" : statuses[comp.status] || "Inconnue";
    return "<tr><td>" + escapeHtml(comp.label) + "</td><td>" + escapeHtml(label) +
      "</td><td>" + collectionAge(comp.last_success_at, now) + "</td></tr>";
  }).join("");
  const history = (Array.isArray(dataset.scan_history) ? dataset.scan_history : []).slice(-14).reverse();
  const historyRows = history.map(entry => "<tr><td>" + displayDate(entry.attempted_at) +
    "</td><td>" + escapeHtml(entry.api_status || "inconnu") + "</td><td>" +
    Number(entry.succeeded || 0) + "/" + Number(entry.planned || 0) + "</td><td>" +
    Number(entry.errors || 0) + "</td><td>" + escapeHtml(entry.remaining ?? "inconnu") +
    "</td></tr>").join("");
  const overdue = dataset.next_scan_at && now > Date.parse(dataset.next_scan_at);
  details.innerHTML = "<p>Dernière tentative : " + attempt + " · dernier succès : " + last +
    (dataset.next_scan_at ? "<br>Prochain passage prévu : " + next + (overdue ? " (horaire dépassé, recharge la page)" : "") : "<br>Collecte uniquement sur demande.") +
    "<br>Crédits restants : " + escapeHtml(remaining ?? "inconnu") +
    " · compétitions actualisées : " + Number(dataset.sports_scanned || 0) + "/" + Number(dataset.sports_available || 0) +
    " · matchs à venir collectés depuis moins de 24 h : " + eligible + "</p>" +
    "<p>Les âges ci-dessous correspondent aux collectes, pas aux dernières modifications des cotes par les bookmakers. Une collecte ciblée ne couvre pas toutes les compétitions.</p>" +
    (dataset.error ? "<p class='status warn'>" + escapeHtml(dataset.error) + "</p>" : "") +
    (rows ? "<div style='overflow:auto'><table><thead><tr><th>Compétition</th><th>État</th><th>Âge de la collecte</th></tr></thead><tbody>" + rows + "</tbody></table></div>" : "") +
    (historyRows ? "<h3>Historique des 14 dernières tentatives</h3><div style='overflow:auto'><table><thead><tr><th>Date</th><th>État API</th><th>Collectes réussies</th><th>Erreurs</th><th>Crédits restants</th></tr></thead><tbody>" + historyRows + "</tbody></table></div>" : "");
}

// Validate consumed fields before replacing a known-good dataset.
function validPublishedData(value) {
  const record = x => x !== null && typeof x === "object" && !Array.isArray(x);
  const text = x => typeof x === "string" && x.trim().length > 0;
  const stamp = x => typeof x === "string" && /(?:Z|[+-]\d{2}:\d{2})$/i.test(x) &&
    Number.isFinite(Date.parse(x));
  const optionalStamp = x => x == null || stamp(x);
  const optionalText = x => x == null || typeof x === "string";
  const counter = x => x == null || (Number.isSafeInteger(x) && x >= 0);
  const quotaValue = x => x == null || (typeof x === "string" && /^\d+$/.test(x)) ||
    (Number.isSafeInteger(x) && x >= 0);
  if (!record(value) || !Array.isArray(value.events) ||
      !optionalStamp(value.generated_at) || !optionalStamp(value.attempted_at) ||
      !optionalStamp(value.next_scan_at) || !optionalText(value.error) ||
      !optionalText(value.api_status) || !counter(value.sports_scanned) ||
      !counter(value.sports_available) || !counter(value.sports_planned)) return false;
  if (value.quota != null && (!record(value.quota) ||
      !["remaining","used","last"].every(key => quotaValue(value.quota[key])))) return false;
  if (value.errors != null && (!Array.isArray(value.errors) ||
      !value.errors.every(item => typeof item === "string"))) return false;
  if (value.events.length && !stamp(value.generated_at)) return false;
  const ids = new Set();
  for (const event of value.events) {
    if (!record(event) || !["id","title","home","away"].every(key => text(event[key])) ||
        event.home === event.away || !stamp(event.time) || !optionalStamp(event.collected_at) ||
        !record(event.books) || ids.has(event.id)) return false;
    ids.add(event.id);
    for (const [book, prices] of Object.entries(event.books)) {
      if (!Object.hasOwn(BOOKS, book) || !record(prices) ||
          !["1","N","2"].every(key => typeof prices[key] === "number" &&
            Number.isFinite(prices[key]) && prices[key] > 1)) return false;
    }
    if (event.book_updates != null && (!record(event.book_updates) ||
        !Object.entries(event.book_updates).every(([book, time]) =>
          Object.hasOwn(BOOKS, book) && optionalStamp(time)))) return false;
  }
  if (value.competitions != null && (!Array.isArray(value.competitions) ||
      !value.competitions.every(item => record(item) && text(item.key) &&
        text(item.label) && optionalStamp(item.last_success_at) && optionalText(item.status) &&
        counter(item.matches)))) return false;
  if (value.scan_history != null && (!Array.isArray(value.scan_history) ||
      !value.scan_history.every(item => record(item) && stamp(item.attempted_at) &&
        optionalText(item.api_status) && counter(item.succeeded) && counter(item.planned) &&
        counter(item.errors) && quotaValue(item.remaining)))) return false;
  return true;
}

const MANUAL_API = "https://lay3combi-bot.onrender.com/freebet";
let refreshInProgress = false;
let refreshError = false;

async function refreshPublishedData() {
  if (refreshInProgress || els.button.disabled || document.hidden) return;
  refreshInProgress = true;
  try {
    const res = await fetch(`data/odds.json?t=${Date.now()}`, {cache:"no-store"});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let incoming = await res.json();
    if (location.hostname === "adri-31.github.io") {
      try {
        const live = await fetch(MANUAL_API + "/data", {cache:"no-store", signal:AbortSignal.timeout(6000)});
        if (live.ok) {
          const candidate = await live.json();
          if (validPublishedData(candidate) && Date.parse(candidate.attempted_at || candidate.generated_at) >= (Date.parse(incoming.attempted_at || incoming.generated_at) || 0)) incoming = candidate;
        }
      } catch { /* cached static data remains available */ }
    }
    if (!validPublishedData(incoming)) throw new Error("format de données invalide");
    if (els.button.disabled) return;
    const oldStamp = dataset?.attempted_at || dataset?.generated_at;
    const newStamp = incoming.attempted_at || incoming.generated_at;
    if (oldStamp && (!newStamp || Date.parse(newStamp) < Date.parse(oldStamp))) {
      throw new Error("version publiée plus ancienne que celle chargée");
    }
    const changed = oldStamp && newStamp && oldStamp !== newStamp;
    dataset = incoming;
    refreshError = false;
    if (!dataset.generated_at && !dataset.attempted_at) {
      els.status.className = "status warn";
      els.status.textContent = dataset.error || "En attente du premier scan.";
    } else {
      renderScanHealth();
    }
    const notice = document.getElementById("reloadStatus");
    if (notice) {
      if (changed && els.results.textContent.trim()) {
        notice.textContent = "Nouvelles données publiées. Les résultats déjà affichés n'ont pas été recalculés.";
      } else if (changed || !notice.textContent) {
        notice.textContent = "Données publiées vérifiées automatiquement toutes les 2 minutes.";
      }
    }
  } catch (err) {
    refreshError = true;
    if (!dataset) dataset = {events: []};
    els.status.className = "status warn";
    els.status.textContent = "Impossible de recharger les données publiées : " + err.message +
      (dataset.generated_at ? " · dernière version conservée" : "");
  } finally {
    refreshInProgress = false;
  }
}

async function requestManualRefresh() {
  const button = document.getElementById("manualRefreshBtn");
  const status = document.getElementById("manualRefreshStatus");
  if (!button || !status || button.disabled) return;
  button.disabled = true;
  status.textContent = "Actualisation en cours…";
  try {
    const response = await fetch(MANUAL_API + "/refresh", {
      method:"POST", credentials:"omit", signal:AbortSignal.timeout(95000)
    });
    const result = await response.json();
    if (validPublishedData(result.data)) {
      const currentStamp = Date.parse(dataset?.attempted_at || dataset?.generated_at) || 0;
      const incomingStamp = Date.parse(result.data.attempted_at || result.data.generated_at) || 0;
      if (incomingStamp >= currentStamp) {dataset = result.data; refreshError = false; renderScanHealth();}
    }
    if (response.status === 429 && result.code === "quota_exhausted") {
      status.textContent = "Plus de crédits disponibles. Attends le renouvellement du quota mensuel.";
      const quota = document.getElementById("manualQuota");
      if (quota) quota.textContent = "Crédits restants : 0";
      return;
    }
    if (response.status === 409) {status.textContent = "Actualisation déjà en cours ou récente. Réessaie dans quelques instants.";return;}
    if (!response.ok || !validPublishedData(result.data)) throw new Error("refresh failed");
    status.textContent = "Cotes actualisées." + (Number(result.data.quota?.remaining) === 0 && result.data.quota?.remaining != null ? " Plus de crédits disponibles jusqu'au renouvellement du quota." : "");
    const notice = document.getElementById("reloadStatus");
    if (notice && els.results.textContent.trim()) notice.textContent = "Nouvelles cotes disponibles. Relance le calcul pour mettre à jour tes résultats.";
  } catch {
    status.textContent = "Actualisation indisponible. Les dernières cotes restent accessibles.";
  } finally {button.disabled = false;}
}

async function boot() {
  restoreSettings();
  await refreshPublishedData();
  setInterval(() => { if (!refreshError) renderScanHealth(); }, 60000);
  setInterval(refreshPublishedData, 120000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshPublishedData();
  });
}

document.getElementById("manualRefreshBtn")?.addEventListener("click", requestManualRefresh);
els.button.addEventListener("click", calculate);
document.getElementById("clearLocalSettings")?.addEventListener("click", clearLocalSettings);
[els.wina, els.betclic, els.unibet].forEach(el => el.addEventListener("change", saveSettings));
boot();
