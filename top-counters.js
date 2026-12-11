"use strict";
// Top lane counter sheet. Reads top-counters.json (pipeline/export_top_counters.py): pick the enemy
// top laner, get every top ranked by its edge into it. With no enemy picked it ranks blind picks.
// Shares the counter sheet's helpers (plotSvg, axisSvg, formatSigned, ...) from index.html.
(() => {
  const STORAGE_KEY = "top-counters-state-v1";
  const PAGE_TITLE = "Top Counters";
  const PAGE_DEK = "Which top laner to pick into an enemy top. Every number is adjusted for all ten champions' strength, autofill, champion experience and side, and comes with an honest interval.";
  const ANY_ENEMY = "any";

  const topState = { metric: "win", enemy: ANY_ENEMY, sortKey: "edge", search: "" };
  let topData = null;
  let loadPromise = null;

  const pageRoot = () => document.getElementById("top-counters");
  const pageButton = document.getElementById("top-switch");
  const counterSections = () => ["filters", "app", "method", "status-line"].map((id) => document.getElementById(id));

  function restoreState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved) Object.assign(topState, saved, { search: "" });
    } catch (error) { /* unreadable saved state: start from the defaults */ }
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(topState)); } catch (error) { /* storage unavailable */ }
  }

  function loadData() {
    if (!loadPromise) {
      loadPromise = fetch("top-counters.json?v=2026-12-11a").then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }).then((json) => { topData = json; });
    }
    return loadPromise;
  }

  const championNameOf = (championId) => (topData.champions[championId] || { name: `Champion ${championId}` }).name;
  const currentModel = () => topData.models[topState.metric] || topData.models.win;
  const enemyIndex = () => (topState.enemy === ANY_ENEMY ? -1 : topData.tops.indexOf(Number(topState.enemy)));

  // One row per top laner: its edge into the picked enemy (or as a blind pick), with the raw numbers beside it.
  function sheetRows() {
    const model = currentModel();
    const enemy = enemyIndex();
    return topData.tops.map((championId, pickIndex) => {
      if (enemy < 0) {
        const totalGames = model.raw_games.reduce((total, enemyRow) => total + enemyRow[pickIndex], 0);
        return { championId, edge: model.tables.blind.point[pickIndex], edgeLow: model.tables.blind.low[pickIndex],
          edgeHigh: model.tables.blind.high[pickIndex], counter: null, games: totalGames, rawMean: null };
      }
      return { championId, edge: model.tables.edge.point[enemy][pickIndex], edgeLow: model.tables.edge.low[enemy][pickIndex],
        edgeHigh: model.tables.edge.high[enemy][pickIndex], counter: model.tables.counter.point[enemy][pickIndex],
        counterLow: model.tables.counter.low[enemy][pickIndex], counterHigh: model.tables.counter.high[enemy][pickIndex],
        games: model.raw_games[enemy][pickIndex], rawMean: model.raw_mean[enemy][pickIndex] };
    }).filter((row) => row.edge !== null);
  }

  function renderSheet() {
    const sheet = document.getElementById("top-sheet");
    const model = currentModel();
    const enemy = enemyIndex();
    const hasEnemy = enemy >= 0;
    const decimals = model.decimals;
    const units = model.unit === "pp" ? "pp" : model.unit;
    const rows = sheetRows();
    const sorters = {
      edge: (first, second) => second.edge - first.edge,
      counter: (first, second) => second.counter - first.counter,
      games: (first, second) => second.games - first.games,
    };
    if (!hasEnemy && topState.sortKey === "counter") topState.sortKey = "edge";
    rows.sort(sorters[topState.sortKey] || sorters.edge);
    const limit = niceLimit(Math.max(...rows.map((row) => Math.max(Math.abs(row.edgeLow), Math.abs(row.edgeHigh)))));
    const sortButton = (key, label) => `<button type="button" data-sort="${key}" class="${topState.sortKey === key ? "sorted" : ""}">${label}</button>`;
    const enemyName = hasEnemy ? championNameOf(topData.tops[enemy]) : "";
    const rawHeader = topState.metric === "win" ? "Raw<br>WR" : `Raw<br>${escapeHtml(units)}`;

    const bodyHtml = rows.map((row, rowIndex) => {
      const lowData = hasEnemy && row.games < topData.low_data_games;
      const rawText = row.rawMean === null || row.rawMean === undefined ? "—"
        : topState.metric === "win" ? formatPercent(row.rawMean) : formatSigned(row.rawMean, decimals);
      return `<tr>
        <td class="rank">${rowIndex + 1}</td>
        <td><span class="support-cell"><img src="${iconPath(row.championId)}" alt="" width="28" height="28" loading="lazy">${escapeHtml(championNameOf(row.championId))}</span></td>
        <td class="plot-cell">${plotSvg(row, limit, "edge")}</td>
        <td class="numeric"><span class="edge-value">${formatSigned(row.edge, decimals)}</span><span class="interval-text">${formatSigned(row.edgeLow, decimals)} to ${formatSigned(row.edgeHigh, decimals)}</span></td>
        ${hasEnemy ? `<td class="numeric optional">${formatSigned(row.counter, decimals)}<span class="interval-text">±${(Math.abs(row.counterHigh - row.counterLow) / 2).toFixed(decimals)}</span></td>
        <td class="numeric optional">${rawText}</td>` : ""}
        <td class="numeric ${lowData ? "low-data" : ""}">${formatInteger(row.games)}${lowData ? '<span class="low-data-tag">low</span>' : ""}</td>
      </tr>`;
    }).join("");

    const headHtml = hasEnemy
      ? `<div class="sheet-head"><img src="${iconPath(topData.tops[enemy])}" alt="" width="60" height="60"><div>
          <h2>Top picks into ${escapeHtml(enemyName)}</h2>
          <p class="sheet-meta">Each top laner's own strength plus its matchup into ${escapeHtml(enemyName)}, against the average top pick. "Counter only" is the matchup alone: a top that is simply strong scores zero there.</p>
        </div></div>`
      : `<div class="sheet-head"><div>
          <h2>Blind top picks</h2>
          <p class="sheet-meta">No enemy top picked: each top laner's strength plus its average matchup, weighted by how often each enemy top is played. Pick an enemy on the left for its counters.</p>
        </div></div>`;

    sheet.innerHTML = `${headHtml}
      <div class="legend" aria-label="Legend">
        <span class="legend-item"><svg width="30" height="12" aria-hidden="true"><line x1="2" x2="28" y1="6" y2="6" stroke="var(--good)" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="6" r="4" fill="var(--good)"/></svg>Better, 90% interval above zero</span>
        <span class="legend-item"><svg width="30" height="12" aria-hidden="true"><line x1="2" x2="28" y1="6" y2="6" stroke="var(--bad)" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="6" r="4" fill="var(--bad)"/></svg>Worse, interval below zero</span>
        <span class="legend-item"><svg width="30" height="12" aria-hidden="true"><line x1="2" x2="28" y1="6" y2="6" stroke="var(--unclear)" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="6" r="4" fill="var(--panel)" stroke="var(--unclear)" stroke-width="2"/></svg>Can't tell yet</span>
        <span class="legend-item">Units: ${model.unit === "pp" ? "win-rate points" : escapeHtml(model.unit)} vs the average top pick</span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr>
          <th>#</th><th>Top</th>
          <th class="axis-head" aria-label="Edge chart">${axisSvg(limit, decimals > 0 ? 1 : 0)}</th>
          <th class="numeric">${sortButton("edge", `Edge vs<br>average pick (${escapeHtml(units)})`)}</th>
          ${hasEnemy ? `<th class="numeric optional">${sortButton("counter", "Counter<br>only")}</th><th class="numeric optional">${rawHeader}<br>vs ${escapeHtml(enemyName)}</th>` : ""}
          <th class="numeric">${sortButton("games", hasEnemy ? `Games<br>vs ${escapeHtml(enemyName)}` : "Games")}</th>
        </tr></thead>
        <tbody>${bodyHtml}</tbody>
      </table></div>
      <p class="sheet-foot">One fit on ${formatInteger(model.game_count)} Diamond+ games (patches ${escapeHtml(topData.patches.join(", "))}; NA, EUW and KR pooled). Controls: all ten champions' strength by role, blue side, and each top laner's role assignment, off-role swap, champion mastery band and account level. Rare matchups are shrunk toward the two champions' overall strength. No Champion Groups for top lane yet. Updated ${escapeHtml(topData.generated_at)} UTC.</p>`;
  }

  function renderRail() {
    document.getElementById("top-metrics").innerHTML = Object.entries(topData.models).map(([metric, model]) =>
      `<input type="radio" name="top-metric" id="top-metric-${metric}" value="${metric}"${metric === topState.metric ? " checked" : ""}><label for="top-metric-${metric}">${escapeHtml(model.label)}</label>`).join("");
    const searchText = topState.search.trim().toLowerCase();
    const shownTops = topData.tops.filter((championId) => championNameOf(championId).toLowerCase().includes(searchText))
      .sort((first, second) => championNameOf(first).localeCompare(championNameOf(second)));
    document.getElementById("top-count").textContent = `${topData.tops.length} champions`;
    const anyButton = searchText ? "" : `<button type="button" class="champion-button" data-enemy="${ANY_ENEMY}" aria-pressed="${topState.enemy === ANY_ENEMY}">
        <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true"><rect width="44" height="44" rx="6" fill="var(--chip)"/><text x="22" y="29" text-anchor="middle" font-size="22" font-weight="700" fill="var(--muted)">?</text></svg><span>Any</span></button>`;
    document.getElementById("top-grid").innerHTML = anyButton + shownTops.map((championId) =>
      `<button type="button" class="champion-button" data-enemy="${championId}" aria-pressed="${String(championId) === String(topState.enemy)}">
        <img src="${iconPath(championId)}" alt="" width="44" height="44" loading="lazy"><span>${escapeHtml(championNameOf(championId))}</span></button>`).join("");
  }

  function renderPage() {
    if (topState.enemy !== ANY_ENEMY && enemyIndex() < 0) topState.enemy = ANY_ENEMY;
    renderRail();
    renderSheet();
    saveState();
  }

  function wireEvents() {
    const root = pageRoot();
    root.addEventListener("change", (event) => {
      if (event.target.name !== "top-metric") return;
      topState.metric = event.target.value;
      renderPage();
    });
    root.addEventListener("click", (event) => {
      const enemyButton = event.target.closest("button[data-enemy]");
      const sortControl = event.target.closest("button[data-sort]");
      if (enemyButton) topState.enemy = enemyButton.dataset.enemy;
      else if (sortControl) topState.sortKey = sortControl.dataset.sort;
      else return;
      renderPage();
    });
    document.getElementById("top-search").addEventListener("input", (event) => {
      topState.search = event.target.value;
      renderRail();
    });
  }

  async function openTopCounters() {
    document.dispatchEvent(new CustomEvent("page-open", { detail: "top-counters" }));
    counterSections().forEach((element) => { if (element) element.hidden = true; });
    pageRoot().hidden = false;
    document.getElementById("sheet-dek").textContent = PAGE_DEK;
    document.title = PAGE_TITLE;
    document.dispatchEvent(new Event("page-changed"));
    if (location.hash !== "#top") history.replaceState(null, "", "#top");
    try {
      await loadData();
    } catch (error) {
      document.getElementById("top-sheet").innerHTML = `<p class="loading">Couldn't load the top lane data (${escapeHtml(error.message)}). Reload the page to try again.</p>`;
      return;
    }
    renderPage();
  }

  function closeTopCounters() {
    counterSections().forEach((element) => { if (element) element.hidden = false; });
    pageRoot().hidden = true;
    if (location.hash === "#top") history.replaceState(null, "", location.pathname + location.search);
    // The bot-lane sheet's own sync restores its title, dek and pressed button.
    if (typeof syncFilterInputs === "function") syncFilterInputs();
    document.dispatchEvent(new Event("page-changed"));
  }

  restoreState();
  wireEvents();
  pageButton.addEventListener("click", () => { if (pageRoot().hidden) openTopCounters(); });
  document.addEventListener("page-open", (event) => { if (event.detail !== "top-counters" && !pageRoot().hidden) closeTopCounters(); });
  if (location.hash === "#top") openTopCounters();
})();
