"use strict";
// Top lane counter sheet. Reads top-counters.json (pipeline/export_top_counters.py): pick the enemy
// top laner, get every top ranked by its edge into it. With no enemy picked it ranks blind picks.
// The Blind & ban view takes your pool of tops and ranks what to ban and which of them to blind.
// Shares the counter sheet's helpers (plotSvg, axisSvg, formatSigned, ...) from index.html.
(() => {
  const STORAGE_KEY = "top-counters-state-v1";
  const PAGE_TITLE = "Top Counters";
  const PAGE_DEK = "Which top laner to pick into an enemy top. Every number is adjusted for all ten champions' strength, autofill, champion experience and side, and comes with an honest interval.";
  const ANY_ENEMY = "any";
  const VIEW_COUNTERS = "counters";
  const VIEW_POOL = "pool";
  // Blind & ban reports the average over a pick's worst lanes too: this share of them, by pick rate.
  const WORST_LANES_SHARE = 0.1;
  const BANS_SHOWN = 10;

  const topState = { metric: "win", enemy: ANY_ENEMY, sortKey: "edge", search: "", view: VIEW_COUNTERS, pool: [] };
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
      loadPromise = fetch("top-counters.json?v=2026-12-14a").then((response) => {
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

  // ---------------------------------------------------------------- blind & ban
  // Your lane as pick P into enemy E, relative to a typical lane (average pick into average enemy = 0):
  // P's strength minus E's strength plus the P-vs-E matchup. From the exported tables that is
  // edge[E][P] (P into E against the average pick into E) minus blind[E] (how good E is as a pick).
  function laneValue(model, enemyTopIndex, pickTopIndex) {
    return model.tables.edge.point[enemyTopIndex][pickTopIndex] - model.tables.blind.point[enemyTopIndex];
  }

  // Every lane a blind pick can land in: one per enemy top, weighted by how often that top is played.
  function lanesForPick(model, pickTopIndex) {
    return topData.tops.map((enemyChampionId, enemyTopIndex) => ({
      enemyChampionId, weight: topData.weights[enemyTopIndex], value: laneValue(model, enemyTopIndex, pickTopIndex),
    })).filter((lane) => lane.enemyChampionId !== topData.tops[pickTopIndex]);
  }

  // The pick's lane into one enemy top: the lane a ban on that top takes away.
  function laneAgainst(lanes, enemyChampionId) {
    return lanes.find((lane) => lane.enemyChampionId === enemyChampionId).value;
  }

  // The pick's average lane and the average of its worst WORST_LANES_SHARE of lanes (by pick rate),
  // with one champion banned. A ban removes the lanes against that champion; you can't blind your own ban.
  function outcomeWithBan(pickChampionId, lanes, bannedChampionId) {
    if (pickChampionId === bannedChampionId) return null;
    const openLanes = lanes.filter((lane) => lane.enemyChampionId !== bannedChampionId);
    const totalWeight = openLanes.reduce((total, lane) => total + lane.weight, 0);
    const average = openLanes.reduce((total, lane) => total + lane.weight * lane.value, 0) / totalWeight;
    let weightLeft = WORST_LANES_SHARE * totalWeight;
    let worstTotal = 0;
    for (const lane of openLanes.slice().sort((first, second) => first.value - second.value)) {
      if (weightLeft <= 0) break;
      const weightUsed = Math.min(lane.weight, weightLeft);
      worstTotal += weightUsed * lane.value;
      weightLeft -= weightUsed;
    }
    return { average, worst: worstTotal / (WORST_LANES_SHARE * totalWeight) };
  }

  // For the pool: each pick's stats with no ban and with its own best ban, and every ban ranked by the
  // average lane of the best pool pick once it is in.
  function poolPlan(model, poolChampionIds) {
    const picks = poolChampionIds.map((pickChampionId) => {
      const lanes = lanesForPick(model, topData.tops.indexOf(pickChampionId));
      return { pickChampionId, lanes };
    });
    const bestPickWithBan = (bannedChampionId) => {
      let bestPick = null;
      for (const pick of picks) {
        const outcome = outcomeWithBan(pick.pickChampionId, pick.lanes, bannedChampionId);
        if (outcome && (!bestPick || outcome.average > bestPick.average)) bestPick = { pickChampionId: pick.pickChampionId, lanes: pick.lanes, ...outcome };
      }
      return bestPick;
    };
    const noBan = bestPickWithBan(null);
    const bans = topData.tops.map((bannedChampionId) => {
      const bestPick = bestPickWithBan(bannedChampionId);
      return bestPick ? { bannedChampionId, ...bestPick, banLane: laneAgainst(bestPick.lanes, bannedChampionId) } : null;
    }).filter(Boolean).sort((first, second) => second.average - first.average);
    const rows = picks.map((pick) => {
      const withoutBan = outcomeWithBan(pick.pickChampionId, pick.lanes, null);
      let bestBan = null;
      for (const bannedChampionId of topData.tops) {
        const outcome = outcomeWithBan(pick.pickChampionId, pick.lanes, bannedChampionId);
        if (outcome && (!bestBan || outcome.average > bestBan.average)) bestBan = { bannedChampionId, ...outcome };
      }
      bestBan.banLane = laneAgainst(pick.lanes, bestBan.bannedChampionId);
      const threats = pick.lanes.slice().sort((first, second) => first.value - second.value).slice(0, 3);
      return { pickChampionId: pick.pickChampionId, ...withoutBan, bestBan, threats };
    }).sort((first, second) => second.bestBan.average - first.bestBan.average);
    return { noBan, bans, rows };
  }

  function renderPoolSheet() {
    const sheet = document.getElementById("top-sheet");
    const model = currentModel();
    const decimals = model.decimals;
    const poolChampionIds = topState.pool.filter((championId) => topData.tops.includes(championId));
    if (!poolChampionIds.length) {
      sheet.innerHTML = `<div class="sheet-head"><div><h2>Blind &amp; ban</h2>
        <p class="sheet-meta">Click the top laners you play in the grid on the left to build your pool.</p></div></div>`;
      return;
    }
    const plan = poolPlan(model, poolChampionIds);
    const unitSuffix = model.unit === "pp" ? " pp" : ` ${model.unit}`;
    const unitName = model.unit === "pp" ? "win-rate points" : model.unit === "CS" ? "lane CS at 10:00" : "top gold at 14:00";
    const worstPercent = Math.round(WORST_LANES_SHARE * 100);
    const formatValue = (value) => formatSigned(value, decimals);
    const valueClass = (value) => (value < 0 ? "value-bad" : "value-good");
    const championCell = (championId, size = 28) => `<span class="support-cell"><img src="${iconPath(championId)}" alt="" width="${size}" height="${size}" loading="lazy">${escapeHtml(championNameOf(championId))}</span>`;
    const beforeAfter = (before, after) => `<span style="white-space: nowrap"><span class="${valueClass(before)}">${formatValue(before)}</span> → <span class="${valueClass(after)}">${formatValue(after)}</span></span>`;
    const threatList = (threats) => `<span class="threat-list">${threats.map((threat) =>
      `<span class="support-cell"><img src="${iconPath(threat.enemyChampionId)}" alt="" width="22" height="22" loading="lazy">${escapeHtml(championNameOf(threat.enemyChampionId))} <span class="${valueClass(threat.value)}">${formatValue(threat.value)}</span><span class="threat-share">/${(100 * threat.weight).toFixed(1)}%</span></span>`).join("")}</span>`;
    const bestBan = plan.bans[0];

    const callHtml = `<div class="blind-call" role="note">
        <div class="blind-call-item"><img src="${iconPath(bestBan.bannedChampionId)}" alt=""><div><span class="eyebrow">Ban</span><strong>${escapeHtml(championNameOf(bestBan.bannedChampionId))}</strong></div></div>
        <div class="blind-call-item"><img src="${iconPath(bestBan.pickChampionId)}" alt=""><div><span class="eyebrow">Blind</span><strong>${escapeHtml(championNameOf(bestBan.pickChampionId))}</strong></div></div>
        <p class="blind-call-note">${escapeHtml(championNameOf(bestBan.pickChampionId))} into ${escapeHtml(championNameOf(bestBan.bannedChampionId))} is <strong class="${valueClass(bestBan.banLane)}">${formatValue(bestBan.banLane)}${unitSuffix}</strong>, the lane this ban removes (your worst ${worstPercent}% of lanes with the ban: <strong class="${valueClass(bestBan.worst)}">${formatValue(bestBan.worst)}${unitSuffix}</strong>). Your average lane is <strong class="${valueClass(bestBan.average)}">${formatValue(bestBan.average)}${unitSuffix}</strong> with this ban, against <strong class="${valueClass(plan.noBan.average)}">${formatValue(plan.noBan.average)}${unitSuffix}</strong> blinding ${escapeHtml(championNameOf(plan.noBan.pickChampionId))} with no ban (a typical lane is 0).</p>
      </div>`;
    const poolBody = plan.rows.map((row) => `<tr>
        <td>${championCell(row.pickChampionId)}</td>
        <td>${championCell(row.bestBan.bannedChampionId, 22)}</td>
        <td class="numeric"><span class="${valueClass(row.bestBan.banLane)}">${formatValue(row.bestBan.banLane)}</span></td>
        <td class="numeric">${beforeAfter(row.average, row.bestBan.average)}</td>
        <td class="numeric">${beforeAfter(row.worst, row.bestBan.worst)}</td>
        <td style="padding-left: 24px">${threatList(row.threats)}</td>
      </tr>`).join("");
    const banBody = plan.bans.slice(0, BANS_SHOWN).map((ban, banIndex) => `<tr>
        <td class="rank">${banIndex + 1}</td>
        <td>${championCell(ban.bannedChampionId)}</td>
        <td>${championCell(ban.pickChampionId)}</td>
        <td class="numeric">${(100 * topData.weights[topData.tops.indexOf(ban.bannedChampionId)]).toFixed(1)}%</td>
        <td class="numeric"><span class="${valueClass(ban.banLane)}">${formatValue(ban.banLane)}</span></td>
        <td class="numeric"><span class="${valueClass(ban.average)}">${formatValue(ban.average)}</span></td>
        <td class="numeric">${formatSigned(ban.average - plan.noBan.average, decimals + 1)}</td>
        <td class="numeric"><span class="${valueClass(ban.worst)}">${formatValue(ban.worst)}</span></td>
        <td class="numeric">${formatSigned(ban.worst - plan.noBan.worst, decimals + 1)}</td>
      </tr>`).join("");

    sheet.innerHTML = `<div class="sheet-head"><div><h2>Blind &amp; ban for your top pool</h2>
        <p class="sheet-meta">Every lane a blind pick can land in, with the enemy top drawn by how often each is played. Each lane is your pick's strength minus the enemy's, plus their matchup, in ${unitName}, relative to a typical lane. The plan maximizes your average lane; your worst ${worstPercent}% of lanes are shown alongside.</p></div></div>
      ${callHtml}
      <h3 class="blind-section-title">Your pool's blind-pick stats <span class="sheet-meta">(values in ${unitName}, relative to a typical lane)</span></h3>
      <div class="table-wrap"><table>
        <thead><tr>
          <th>Top</th><th>Best ban</th>
          <th class="numeric">This<br>lane</th>
          <th class="numeric">Average lane<br>before → after</th>
          <th class="numeric">Worst ${worstPercent}%<br>before → after</th>
          <th style="width: 100%; padding-left: 24px">Worst enemy tops<br>(${escapeHtml(model.unit)} / pick rate)</th>
        </tr></thead>
        <tbody>${poolBody}</tbody>
      </table></div>
      <h3 class="blind-section-title">Best bans for this pool</h3>
      <div class="table-wrap"><table style="min-width: 0">
        <thead><tr>
          <th>#</th><th>Ban</th><th>Then blind</th>
          <th class="numeric">Ban's<br>pick rate</th><th class="numeric">This<br>lane</th>
          <th class="numeric">Average<br>lane</th><th class="numeric">Gain vs<br>no ban</th>
          <th class="numeric">Worst ${worstPercent}%</th><th class="numeric">Worst ${worstPercent}%<br>gain</th>
        </tr></thead>
        <tbody>${banBody}</tbody>
      </table></div>
      <p class="sheet-foot">"This lane" is your pick into the banned top. A ban assumes that player takes another top at the usual pick rates, so it swaps this lane for your average lane: the gain is about the ban's pick rate times (average lane minus this lane). A strong blind pick therefore gains from banning a common top it only goes even with, and a rare hard counter can lose to a common, merely strong pick. These are point estimates without intervals: bans a few tenths apart are effectively tied. Only the top lane matchup is scored; a ban is judged by what it takes from the enemy top, not from the other four roles. Pick order isn't in the data, so a lane counts the same whether you were counterpicked or drew it by chance. One fit on ${formatInteger(model.game_count)} Diamond+ games (patches ${escapeHtml(topData.patches.join(", "))}). Updated ${escapeHtml(topData.generated_at)} UTC.</p>`;
  }

  function renderRail() {
    const poolView = topState.view === VIEW_POOL;
    document.getElementById(`top-view-${topState.view}`).checked = true;
    document.getElementById("top-grid-label").textContent = poolView ? "Your top pool" : "Enemy top";
    document.getElementById("top-metrics").innerHTML = Object.entries(topData.models).map(([metric, model]) =>
      `<input type="radio" name="top-metric" id="top-metric-${metric}" value="${metric}"${metric === topState.metric ? " checked" : ""}><label for="top-metric-${metric}">${escapeHtml(model.label)}</label>`).join("");
    const searchText = topState.search.trim().toLowerCase();
    const shownTops = topData.tops.filter((championId) => championNameOf(championId).toLowerCase().includes(searchText))
      .sort((first, second) => championNameOf(first).localeCompare(championNameOf(second)));
    if (poolView) {
      const poolChampionIds = topState.pool.filter((championId) => topData.tops.includes(championId));
      document.getElementById("top-count").textContent = `${poolChampionIds.length} in pool`;
      document.getElementById("top-grid").innerHTML = shownTops.map((championId) =>
        `<button type="button" class="champion-button" data-pool="${championId}" aria-pressed="${poolChampionIds.includes(championId)}" title="${escapeHtml(championNameOf(championId))} · click to ${poolChampionIds.includes(championId) ? "remove from" : "add to"} your pool">
          <img src="${iconPath(championId)}" alt="" width="44" height="44" loading="lazy"><span>${escapeHtml(championNameOf(championId))}</span></button>`).join("");
      return;
    }
    document.getElementById("top-count").textContent = `${topData.tops.length} champions`;
    const anyButton = searchText ? "" : `<button type="button" class="champion-button" data-enemy="${ANY_ENEMY}" aria-pressed="${topState.enemy === ANY_ENEMY}">
        <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true"><rect width="44" height="44" rx="6" fill="var(--chip)"/><text x="22" y="29" text-anchor="middle" font-size="22" font-weight="700" fill="var(--muted)">?</text></svg><span>Any</span></button>`;
    document.getElementById("top-grid").innerHTML = anyButton + shownTops.map((championId) =>
      `<button type="button" class="champion-button" data-enemy="${championId}" aria-pressed="${String(championId) === String(topState.enemy)}">
        <img src="${iconPath(championId)}" alt="" width="44" height="44" loading="lazy"><span>${escapeHtml(championNameOf(championId))}</span></button>`).join("");
  }

  function renderPage() {
    if (topState.enemy !== ANY_ENEMY && enemyIndex() < 0) topState.enemy = ANY_ENEMY;
    if (topState.view !== VIEW_POOL) topState.view = VIEW_COUNTERS;
    if (!Array.isArray(topState.pool)) topState.pool = [];
    renderRail();
    if (topState.view === VIEW_POOL) renderPoolSheet(); else renderSheet();
    saveState();
  }

  function wireEvents() {
    const root = pageRoot();
    root.addEventListener("change", (event) => {
      if (event.target.name === "top-metric") topState.metric = event.target.value;
      else if (event.target.name === "top-view") topState.view = event.target.value;
      else return;
      renderPage();
    });
    root.addEventListener("click", (event) => {
      const enemyButton = event.target.closest("button[data-enemy]");
      const poolButton = event.target.closest("button[data-pool]");
      const sortControl = event.target.closest("button[data-sort]");
      if (enemyButton) topState.enemy = enemyButton.dataset.enemy;
      else if (poolButton) {
        const championId = Number(poolButton.dataset.pool);
        topState.pool = topState.pool.includes(championId)
          ? topState.pool.filter((poolChampionId) => poolChampionId !== championId)
          : [...topState.pool, championId];
      } else if (sortControl) topState.sortKey = sortControl.dataset.sort;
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
