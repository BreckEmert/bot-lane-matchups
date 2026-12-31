"use strict";
// Top and Mid counter sheets, one page per lane built by the same code. Each reads its own JSON
// (pipeline/export_lane_counters.py): pick the enemy laner, get every laner's win rate and Gold@14 into it.
// With no enemy picked it ranks blind picks. The Blind & ban view takes your pool of laners and ranks
// what to ban and which of them to blind.
// Shares the counter sheet's helpers (plotSvg, axisSvg, formatSigned, ...) from index.html.
(() => {
  const DATA_VERSION = "2026-12-31a";
  const METRIC_LABELS = { win: "Win rate", gold_at_14: "Gold@14" };
  const ANY_ENEMY = "any";
  const VIEW_COUNTERS = "counters";
  const VIEW_POOL = "pool";
  const VIEW_BEST = "best";
  // Blind & ban reports the average over a pick's worst lanes too: this share of them, by pick rate.
  const WORST_LANES_SHARE = 0.1;
  const BANS_SHOWN = 10;
  // Whose results your own pick shows (EXPERIENCE_CHOICES in pipeline/export_lane_counters.py). Enemies are always
  // the players who really pick them, newcomers to a hot pick included.
  const EXPERIENCE_LABELS = { regular: "Regular", new: "New to it", everyone: "Everyone" };
  const EXPERIENCE_NOTES = {
    regular: "Your picks are as played by someone with 11 or more earlier games on them in this role.",
    new: "Your picks are as played by someone in their first three games on them in this role.",
    everyone: "Your picks are as played by everyone who really picks them.",
  };
  const MANY_NEWCOMERS_SHARE = 0.5;   // picks with more of their games from newer players are tagged

  const LANE_PAGES = [
    { lane: "top", laneTitle: "Top", position: "TOP" },
    { lane: "mid", laneTitle: "Mid", position: "MIDDLE" },
  ];

  const counterSections = () => ["filters", "app", "method", "status-line"].map((id) => document.getElementById(id));

  function createLanePage({ lane, laneTitle, position }) {
    const pageId = `${lane}-counters`;
    const pageHash = `#${lane}`;
    const storageKey = `${lane}-counters-state-v1`;
    const pageTitle = `${laneTitle} Counters`;
    const pageDek = `Which ${lane} laner to pick into an enemy ${lane}. Every number is adjusted for all ten champions' strength, autofill, champion experience and side.`;

    const laneState = { metric: "win", experience: "regular", enemy: ANY_ENEMY, sortKey: null, bestSortKey: null, search: "", view: VIEW_COUNTERS, pool: [] };
    let laneData = null;
    let loadPromise = null;

    const pageRoot = () => document.getElementById(pageId);
    const pageButton = document.getElementById(`${lane}-switch`);
    const laneElement = (name) => document.getElementById(`${lane}-${name}`);

    pageRoot().innerHTML = `
      <aside class="rail" aria-label="Enemy ${lane} laner">
        <div class="loadout-rail-controls">
          <fieldset class="filter-group">
            <legend class="eyebrow">View</legend>
            <div class="segmented lane-views">
              <input type="radio" name="${lane}-view" id="${lane}-view-${VIEW_COUNTERS}" value="${VIEW_COUNTERS}" checked><label for="${lane}-view-${VIEW_COUNTERS}">Counters</label>
              <input type="radio" name="${lane}-view" id="${lane}-view-${VIEW_POOL}" value="${VIEW_POOL}"><label for="${lane}-view-${VIEW_POOL}">Blind &amp; ban</label>
              <input type="radio" name="${lane}-view" id="${lane}-view-${VIEW_BEST}" value="${VIEW_BEST}"><label for="${lane}-view-${VIEW_BEST}">Best picks</label>
            </div>
          </fieldset>
          <fieldset class="filter-group">
            <legend class="eyebrow">Measure</legend>
            <div class="segmented" id="${lane}-metrics"></div>
          </fieldset>
          <fieldset class="filter-group">
            <legend class="eyebrow">Your experience on the pick</legend>
            <div class="segmented" id="${lane}-experiences"></div>
          </fieldset>
        </div>
        <div id="${lane}-picker">
          <div class="rail-head">
            <label class="eyebrow" for="${lane}-search" id="${lane}-grid-label">Enemy ${lane}</label>
            <span class="eyebrow" id="${lane}-count"></span>
          </div>
          <input class="search" id="${lane}-search" type="search" placeholder="Search champions" autocomplete="off">
          <div class="champion-grid" id="${lane}-grid" role="group" aria-label="Enemy ${lane} laner" style="margin-top: 10px;"></div>
        </div>
      </aside>
      <section class="sheet" id="${lane}-sheet" aria-live="polite">
        <p class="loading">Loading ${lane} lane data…</p>
      </section>`;

    // A champion picked on another page becomes the enemy here, once per pick, if they play this lane.
    let seenSelection = -1;
    function showSelectedChampion() {
      if (seenSelection === selectedChampion.version) return;
      seenSelection = selectedChampion.version;
      const championId = laneData.laners.find((lanerId) => isSelectedChampion(championNameOf(lanerId)));
      if (championId !== undefined) laneState.enemy = String(championId);
    }

    function restoreState() {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
        if (saved) Object.assign(laneState, saved, { search: "" });
        if (!EXPERIENCE_LABELS[laneState.experience]) laneState.experience = "regular";
        if (!METRIC_LABELS[laneState.metric]) laneState.metric = "win";   // saved on CS@10, removed 2026-12-28
      } catch (error) { /* unreadable saved state: start from the defaults */ }
    }
    function saveState() {
      try { localStorage.setItem(storageKey, JSON.stringify(laneState)); } catch (error) { /* storage unavailable */ }
    }

    function loadData() {
      if (!loadPromise) {
        loadPromise = fetch(`${pageId}.json?v=${DATA_VERSION}`).then((response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        }).then(async (json) => { await loadMatchupRates(); laneData = json; });
      }
      return loadPromise;
    }

    const championNameOf = (championId) => (laneData.champions[championId] || { name: `Champion ${championId}` }).name;
    // A tag for picks played mostly by people new to them: the enemy one is often weaker than the pick itself.
    function newcomerTag(championId) {
      const [newcomerShare, newWinRate, regularWinRate] = laneData.experience_mix[laneData.laners.indexOf(championId)];
      if (newcomerShare <= MANY_NEWCOMERS_SHARE) return "";
      const winRates = newWinRate !== null && regularWinRate !== null
        ? ` They win ${formatPercent(newWinRate)}; players with 11 or more win ${formatPercent(regularWinRate)}.` : "";
      return `<span class="low-data-tag" title="${formatPercent(newcomerShare, 0)} of its games are by players with at most two earlier ones on it in this role.${winRates}">many new</span>`;
    }
    const currentModel = () => laneData.models[laneState.metric] || laneData.models.win;
    const enemyIndex = () => (laneState.enemy === ANY_ENEMY ? -1 : laneData.laners.indexOf(Number(laneState.enemy)));

    // One pick's estimate on one measure, into the picked enemy or averaged over every enemy (the same average as
    // Best picks): { point, low, high }, win rate in points from 50%, gold as the lead at 14 minutes.
    function measureEstimate(model, enemy, pickIndex) {
      const values = model.tables[laneState.experience];
      if (enemy < 0) {
        const point = weightedAverage(lanesForPick(model, pickIndex));
        return { point, low: point + values.average_low[pickIndex], high: point + values.average_high[pickIndex] };
      }
      const point = values.point[enemy][pickIndex];
      return point === null ? null : { point, low: values.low[enemy][pickIndex], high: values.high[enemy][pickIndex] };
    }

    // One row per laner: both measures' estimates, with the raw win rate and its games beside them.
    function sheetRows() {
      const winModel = laneData.models.win;
      const enemy = enemyIndex();
      return laneData.laners.map((championId, pickIndex) => {
        const enemyIndices = enemy < 0 ? laneData.laners.map((_, laneIndex) => laneIndex) : [enemy];
        const rawByEnemy = enemyIndices.map((laneIndex) => ({ value: winModel.raw_mean[laneIndex][pickIndex], weight: winModel.raw_games[laneIndex][pickIndex] }))
          .filter((matchup) => matchup.value !== null);
        return { championId, win: measureEstimate(winModel, enemy, pickIndex), gold: measureEstimate(laneData.models.gold_at_14, enemy, pickIndex),
          rawWinRate: weightedAverage(rawByEnemy), games: rawByEnemy.reduce((total, matchup) => total + matchup.weight, 0) };
      }).filter((row) => row.win && row.gold);
    }

    function renderSheet() {
      const model = currentModel();
      const enemy = enemyIndex();
      const hasEnemy = enemy >= 0;
      const isWinRate = model.unit === "pp";
      const charted = isWinRate ? "win" : "gold";   // the measure picked on the left: the chart and the usual sort
      const rows = sheetRows();
      const sortValues = { win: (row) => row.win.point, gold: (row) => row.gold.point, rawWinRate: (row) => row.rawWinRate ?? -Infinity, games: (row) => row.games };
      const sortKey = sortValues[laneState.sortKey] ? laneState.sortKey : charted;
      rows.sort((first, second) => sortValues[sortKey](second) - sortValues[sortKey](first));
      const limit = niceLimit(Math.max(...rows.map((row) => Math.max(Math.abs(row[charted].low), Math.abs(row[charted].high)))));
      const sortButton = (key, label) => `<button type="button" data-sort="${key}" class="${sortKey === key ? "sorted" : ""}">${label}</button>`;
      const enemyName = hasEnemy ? championNameOf(laneData.laners[enemy]) : "";
      const winText = (value) => formatPercent(0.5 + value / 100);
      const goldText = (value) => formatSigned(value, 0);
      // The 90% range is the chart's line, and a hover tip here.
      const estimateCell = (row, measure, valueText) => `<td class="numeric" title="${valueText(row[measure].low)} to ${valueText(row[measure].high)}"><span class="edge-value">${valueText(row[measure].point)}</span></td>`;

      const bodyHtml = rows.map((row, rowIndex) => {
        const lowData = hasEnemy && row.games < laneData.low_data_games;
        return `<tr>
          <td class="rank">${rowIndex + 1}</td>
          <td><span class="support-cell"><img src="${iconPath(row.championId)}" alt="" width="28" height="28" loading="lazy">${escapeHtml(championNameOf(row.championId))}${newcomerTag(row.championId)}</span></td>
          <td class="plot-cell" style="min-width: 140px">${plotSvg({ edge: row[charted].point, edgeLow: row[charted].low, edgeHigh: row[charted].high }, limit, "edge")}</td>
          ${estimateCell(row, "win", winText)}
          ${estimateCell(row, "gold", goldText)}
          <td class="numeric optional">${row.rawWinRate === null ? "—" : formatPercent(row.rawWinRate)}</td>
          <td class="numeric ${lowData ? "low-data" : ""}">${formatInteger(row.games)}${lowData ? '<span class="low-data-tag">low</span>' : ""}</td>
        </tr>`;
      }).join("");

      const headHtml = hasEnemy
        ? `<div class="sheet-head"><img src="${iconPath(laneData.laners[enemy])}" alt="" width="60" height="60"><div>
            <h2>${laneTitle} picks into ${escapeHtml(enemyName)}</h2>
            <p class="sheet-meta">WR is each pick's estimated win rate in this matchup. ${EXPERIENCE_NOTES[laneState.experience]} The ${escapeHtml(enemyName)} is the one you really meet. Raw WR is the plain win rate over the games, which jumps around when there are few.</p>
          </div></div>`
        : `<div class="sheet-head"><div>
            <h2>Blind ${lane} picks</h2>
            <p class="sheet-meta">No enemy ${lane} picked: each pick's average over every enemy ${lane}, by how often it meets them. ${EXPERIENCE_NOTES[laneState.experience]} Pick an enemy on the left for its counters.</p>
          </div></div>`;

      laneElement("sheet").innerHTML = `${headHtml}
        <div class="legend" aria-label="Legend">
          <span class="legend-item"><svg width="30" height="12" aria-hidden="true"><line x1="2" x2="28" y1="6" y2="6" stroke="var(--good)" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="6" r="4" fill="var(--good)"/></svg>${isWinRate ? "Wins more than it loses" : "Ahead at 14"}</span>
          <span class="legend-item"><svg width="30" height="12" aria-hidden="true"><line x1="2" x2="28" y1="6" y2="6" stroke="var(--bad)" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="6" r="4" fill="var(--bad)"/></svg>${isWinRate ? "Loses more than it wins" : "Behind at 14"}</span>
          <span class="legend-item"><svg width="30" height="12" aria-hidden="true"><line x1="2" x2="28" y1="6" y2="6" stroke="var(--unclear)" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="6" r="4" fill="var(--panel)" stroke="var(--unclear)" stroke-width="2"/></svg>Can't tell yet</span>
          <span class="legend-item">Lines are 90% intervals</span>
        </div>
        <div class="table-wrap"><table style="min-width: 0">
          <thead><tr>
            <th>#</th><th>${laneTitle}</th>
            <th class="axis-head" aria-label="${isWinRate ? "WR" : "Gold@14"} chart">${isWinRate ? axisSvg(limit, 1, (tick) => `${Number((50 + tick).toFixed(1))}%`) : axisSvg(limit, 0)}</th>
            <th class="numeric">${sortButton("win", "WR")}</th>
            <th class="numeric">${sortButton("gold", "Gold@14")}</th>
            <th class="numeric optional">${sortButton("rawWinRate", "Raw WR")}</th>
            <th class="numeric">${sortButton("games", "Games")}</th>
          </tr></thead>
          <tbody>${bodyHtml}</tbody>
        </table></div>
        <p class="sheet-foot">One fit on ${formatInteger(model.game_count)} Diamond+ games (patches ${escapeHtml(laneData.patches.join(", "))}; NA, EUW and KR pooled). Controls: all ten champions' strength by role, blue side, and each ${lane} laner's role assignment, off-role swap, champion mastery band, earlier games on the champion in this role, and account level. Regulars are partly the players a champion suits, so switching to it won't make you one by itself. Rare matchups are shrunk toward the two champions' overall strength. No Champion Groups for ${lane} lane yet. Updated ${escapeHtml(laneData.generated_at)} UTC.</p>`;
    }

    // ---------------------------------------------------------------- blind & ban
    // Your lane as pick P into enemy E: points of win rate from 50%, or your gold lead at 14 minutes.
    function laneValue(model, enemyLanerIndex, pickLanerIndex) {
      return model.tables[laneState.experience].point[enemyLanerIndex][pickLanerIndex];
    }

    // Every lane a blind pick can land in: one per enemy laner, weighted by how often this pick would meet
    // that laner if you ban nobody. The weights add up to 1.
    function lanesForPick(model, pickLanerIndex) {
      const pickChampionId = laneData.laners[pickLanerIndex];
      const lanes = laneData.laners.map((enemyChampionId, enemyLanerIndex) => ({
        enemyChampionId, value: laneValue(model, enemyLanerIndex, pickLanerIndex),
        weight: laneData.weights[enemyLanerIndex] * matchupRate("exposure", position, position, pickChampionId, enemyChampionId),
      })).filter((lanePairing) => lanePairing.enemyChampionId !== pickChampionId);
      const weights = normalizeWeights(lanes.map((lanePairing) => lanePairing.weight));
      return lanes.map((lanePairing, laneIndex) => ({ ...lanePairing, weight: weights[laneIndex] }));
    }

    // The pick's lane into one enemy, { value, weight }: the lane a ban on that enemy takes away.
    function laneAgainst(lanes, enemyChampionId) {
      return lanes.find((lanePairing) => lanePairing.enemyChampionId === enemyChampionId);
    }

    // The pick's average lane and the average of its worst WORST_LANES_SHARE of lanes (by pick rate),
    // with one champion banned. A ban removes the lanes against that champion; you can't blind your own ban.
    function outcomeWithBan(pickChampionId, lanes, bannedChampionId) {
      if (pickChampionId === bannedChampionId) return null;
      const openLanes = lanes.filter((lanePairing) => lanePairing.enemyChampionId !== bannedChampionId);
      const totalWeight = openLanes.reduce((total, lanePairing) => total + lanePairing.weight, 0);
      const average = openLanes.reduce((total, lanePairing) => total + lanePairing.weight * lanePairing.value, 0) / totalWeight;
      let weightLeft = WORST_LANES_SHARE * totalWeight;
      let worstTotal = 0;
      for (const lanePairing of openLanes.slice().sort((first, second) => first.value - second.value)) {
        if (weightLeft <= 0) break;
        const weightUsed = Math.min(lanePairing.weight, weightLeft);
        worstTotal += weightUsed * lanePairing.value;
        weightLeft -= weightUsed;
      }
      return { average, worst: worstTotal / (WORST_LANES_SHARE * totalWeight) };
    }

    // For the pool: each pick's stats with no ban and with its own best ban, and every ban ranked by the best
    // pool pick's total once it is in: its average lane plus what the ban does in the enemy's other roles.
    function poolPlan(model, poolChampionIds) {
      const outcomeWithTotal = (pick, bannedChampionId) => {
        const outcome = outcomeWithBan(pick.pickChampionId, pick.lanes, bannedChampionId);
        if (!outcome) return null;
        const otherGain = bannedChampionId !== null && countsOtherRoles(model) ? otherRolesGain(position, pick.pickChampionId, bannedChampionId) : 0;
        return { ...outcome, otherGain, total: outcome.average + otherGain };
      };
      const picks = poolChampionIds.map((pickChampionId) => {
        const lanes = lanesForPick(model, laneData.laners.indexOf(pickChampionId));
        return { pickChampionId, lanes };
      });
      const bestPickWithBan = (bannedChampionId) => {
        let bestPick = null;
        for (const pick of picks) {
          const outcome = outcomeWithTotal(pick, bannedChampionId);
          if (outcome && (!bestPick || outcome.total > bestPick.total)) bestPick = { pickChampionId: pick.pickChampionId, lanes: pick.lanes, ...outcome };
        }
        return bestPick;
      };
      const noBan = bestPickWithBan(null);
      const bans = laneData.laners.map((bannedChampionId) => {
        const bestPick = bestPickWithBan(bannedChampionId);
        if (!bestPick) return null;
        const bannedLane = laneAgainst(bestPick.lanes, bannedChampionId);
        return { bannedChampionId, ...bestPick, banLane: bannedLane.value, facedShare: bannedLane.weight };
      }).filter(Boolean).sort((first, second) => second.total - first.total);
      const rows = picks.map((pick) => {
        const withoutBan = outcomeWithBan(pick.pickChampionId, pick.lanes, null);
        let bestBan = null;
        for (const bannedChampionId of laneData.laners) {
          const outcome = outcomeWithTotal(pick, bannedChampionId);
          if (outcome && (!bestBan || outcome.total > bestBan.total)) bestBan = { bannedChampionId, ...outcome };
        }
        bestBan.banLane = laneAgainst(pick.lanes, bestBan.bannedChampionId).value;
        const threats = pick.lanes.slice().sort((first, second) => first.value - second.value).slice(0, 3);
        return { pickChampionId: pick.pickChampionId, ...withoutBan, bestBan, threats };
      }).sort((first, second) => second.bestBan.average - first.bestBan.average);
      return { noBan, bans, rows };
    }

    function renderPoolSheet() {
      const sheet = laneElement("sheet");
      const model = currentModel();
      const decimals = model.decimals;
      const poolChampionIds = laneState.pool.filter((championId) => laneData.laners.includes(championId));
      if (!poolChampionIds.length) {
        sheet.innerHTML = `<div class="sheet-head"><div><h2>Blind &amp; ban</h2>
          <p class="sheet-meta">Click the ${lane} laners you play in the grid on the left to build your pool.</p></div></div>`;
        return;
      }
      const plan = poolPlan(model, poolChampionIds);
      const unitSuffix = model.unit === "pp" ? " pp" : ` ${model.unit}`;
      const unitName = model.unit === "pp" ? "win-rate points" : `${lane} Gold@14`;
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
          <p class="blind-call-note">${escapeHtml(championNameOf(bestBan.pickChampionId))} into ${escapeHtml(championNameOf(bestBan.bannedChampionId))} is <strong class="${valueClass(bestBan.banLane)}">${formatValue(bestBan.banLane)}${unitSuffix}</strong>, the lane this ban removes (your worst ${worstPercent}% of lanes with the ban: <strong class="${valueClass(bestBan.worst)}">${formatValue(bestBan.worst)}${unitSuffix}</strong>). Your average lane is <strong class="${valueClass(bestBan.average)}">${formatValue(bestBan.average)}${unitSuffix}</strong> with this ban, against <strong class="${valueClass(plan.noBan.average)}">${formatValue(plan.noBan.average)}${unitSuffix}</strong> blinding ${escapeHtml(championNameOf(plan.noBan.pickChampionId))} with no ban (0 is an even lane).${banTotalSentence(model, bestBan.average - plan.noBan.average, bestBan.otherGain)}</p>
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
          ${countsOtherRoles(model) ? banGainCells(ban.average - plan.noBan.average, ban.otherGain, decimals + 1)
    : `<td class="numeric">${formatSigned(ban.average - plan.noBan.average, decimals + 1)}</td>`}
          <td class="numeric">${formatPercent(ban.facedShare)}</td>
          <td class="numeric">${banRateText(ban.bannedChampionId)}</td>
          <td class="numeric"><span class="${valueClass(ban.banLane)}">${formatValue(ban.banLane)}</span></td>
          <td class="numeric"><span class="${valueClass(ban.average)}">${formatValue(ban.average)}</span></td>
          <td class="numeric"><span class="${valueClass(ban.worst)}">${formatValue(ban.worst)}</span></td>
          <td class="numeric">${formatSigned(ban.worst - plan.noBan.worst, decimals + 1)}</td>
        </tr>`).join("");

      sheet.innerHTML = `<div class="sheet-head"><div><h2>Blind &amp; ban for your ${lane} pool</h2>
          <p class="sheet-meta">Every lane a blind pick can land in, with the enemy ${lane} drawn by how often that pick really meets them. Each lane is in ${unitName}, with 0 an even one. ${EXPERIENCE_NOTES[laneState.experience]} The plan maximizes your average lane; your worst ${worstPercent}% of lanes are shown alongside.</p></div></div>
        ${callHtml}
        <h3 class="blind-section-title">Your pool's blind-pick stats <span class="sheet-meta">(values in ${unitName}, 0 is even)</span></h3>
        <div class="table-wrap"><table>
          <thead><tr>
            <th>${laneTitle}</th><th>Best ban</th>
            <th class="numeric">This<br>lane</th>
            <th class="numeric">Average lane<br>before → after</th>
            <th class="numeric">Worst ${worstPercent}%<br>before → after</th>
            <th style="width: 100%; padding-left: 24px">Worst enemy ${lane}s<br>(${escapeHtml(model.unit)} / pick rate)</th>
          </tr></thead>
          <tbody>${poolBody}</tbody>
        </table></div>
        <h3 class="blind-section-title">Best bans for this pool</h3>
        <div class="table-wrap best-picks"><table style="min-width: 0">
          <thead><tr>
            <th>#</th><th>Ban</th><th>Then blind</th>
            ${countsOtherRoles(model) ? BAN_GAIN_HEADERS : `<th class="numeric">Gain vs<br>no ban</th>`}
            <th class="numeric">You'd<br>face it</th><th class="numeric">Ban<br>rate</th><th class="numeric">This<br>lane</th>
            <th class="numeric">Average<br>lane</th>
            <th class="numeric">Worst ${worstPercent}%</th><th class="numeric">Worst ${worstPercent}%<br>gain</th>
          </tr></thead>
          <tbody>${banBody}</tbody>
        </table></div>
        <div class="out-of-lane-bans"></div>
        <p class="sheet-foot">"This lane" is your pick into the banned ${lane}. "You'd face it" is how often that pick meets the champion when you don't ban it yourself: it counts people picking it into you on purpose, and the games your own bans kept it out of. "Ban rate" is the share of all games where either team bans it. A ban assumes that player takes one of your other usual opponents, so it swaps this lane for your average lane: the lane gain is about how often you'd face it times (average lane minus this lane). A strong blind pick therefore gains from banning a common ${lane} it only goes even with, and a rare hard counter can lose to a common, merely strong pick. These are point estimates without intervals: bans a few tenths apart are effectively tied. ${countsOtherRoles(model) ? OTHER_ROLES_NOTE : `Only the ${lane} lane matchup is scored on this measure, not the enemy's other four roles.`} Pick order isn't in the data, so how often you meet each enemy mixes games where you picked first with games where you countered them. One fit on ${formatInteger(model.game_count)} Diamond+ games (patches ${escapeHtml(laneData.patches.join(", "))}). Updated ${escapeHtml(laneData.generated_at)} UTC.</p>`;
      fillOutOfLaneBans(sheet.querySelector(".out-of-lane-bans"), [position], laneData.laners);
    }

    // ---------------------------------------------------------------- best picks
    function renderBestPicksSheet() {
      const model = currentModel();
      const winModel = laneData.models.win;   // both measures' averages and the raw win rate always show
      const isWinRate = model.unit === "pp";
      const rows = laneData.laners.map((championId, pickLanerIndex) => {
        const winLanes = lanesForPick(winModel, pickLanerIndex);
        const goldLanes = lanesForPick(laneData.models.gold_at_14, pickLanerIndex);
        const lanes = isWinRate ? winLanes : goldLanes;
        const rawByEnemy = laneData.laners.map((enemyChampionId, enemyLanerIndex) => ({
          value: winModel.raw_mean[enemyLanerIndex][pickLanerIndex], weight: winModel.raw_games[enemyLanerIndex][pickLanerIndex],
        })).filter((matchup) => matchup.value !== null);
        return { championId, opponents: lanes.map((lanePairing) => ({ championId: lanePairing.enemyChampionId, value: lanePairing.value })),
          winRate: weightedAverage(winLanes), gold: weightedAverage(goldLanes), rawWinRate: weightedAverage(rawByEnemy), games: rawByEnemy.reduce((total, matchup) => total + matchup.weight, 0) };
      });
      laneElement("sheet").innerHTML = `<div class="sheet-head"><div><h2>Best ${lane} picks</h2>
          <p class="sheet-meta">Every ${lane} laner, averaged across every enemy ${lane} by how often that pick meets it. ${EXPERIENCE_NOTES[laneState.experience]} Click a column to sort by it.</p></div></div>
        ${bestPicksTable(rows, { pickTitle: laneTitle, opponentTitle: `enemy ${lane}`, isWinRate, sortKey: laneState.bestSortKey, nameOf: championNameOf,
          iconOf: (championId, size) => `<img src="${iconPath(championId)}" alt="" width="${size}" height="${size}" loading="lazy">` })}
        <p class="sheet-foot">${BEST_PICKS_NOTE} One fit on ${formatInteger(winModel.game_count)} Diamond+ games. Updated ${escapeHtml(laneData.generated_at)} UTC.</p>`;
    }

    function renderRail() {
      const poolView = laneState.view === VIEW_POOL;
      laneElement("picker").hidden = laneState.view === VIEW_BEST;   // nothing to pick there
      laneElement(`view-${laneState.view}`).checked = true;
      laneElement("grid-label").textContent = poolView ? `Your ${lane} pool` : `Enemy ${lane}`;
      laneElement("metrics").innerHTML = Object.entries(METRIC_LABELS).map(([metric, label]) =>
        `<input type="radio" name="${lane}-metric" id="${lane}-metric-${metric}" value="${metric}"${metric === laneState.metric ? " checked" : ""}><label for="${lane}-metric-${metric}">${label}</label>`).join("");
      laneElement("experiences").innerHTML = Object.entries(EXPERIENCE_LABELS).map(([experience, label]) =>
        `<input type="radio" name="${lane}-experience" id="${lane}-experience-${experience}" value="${experience}"${experience === laneState.experience ? " checked" : ""}><label for="${lane}-experience-${experience}" title="${EXPERIENCE_NOTES[experience]}">${label}</label>`).join("");
      const searchText = laneState.search.trim().toLowerCase();
      const shownLaners = laneData.laners.filter((championId) => championNameOf(championId).toLowerCase().includes(searchText))
        .sort((first, second) => championNameOf(first).localeCompare(championNameOf(second)));
      if (poolView) {
        const poolChampionIds = laneState.pool.filter((championId) => laneData.laners.includes(championId));
        laneElement("count").textContent = `${poolChampionIds.length} in pool`;
        laneElement("grid").innerHTML = shownLaners.map((championId) =>
          `<button type="button" class="champion-button" data-pool="${championId}" aria-pressed="${poolChampionIds.includes(championId)}" title="${escapeHtml(championNameOf(championId))} · click to ${poolChampionIds.includes(championId) ? "remove from" : "add to"} your pool">
            <img src="${iconPath(championId)}" alt="" width="44" height="44" loading="lazy"><span>${escapeHtml(championNameOf(championId))}</span></button>`).join("");
        return;
      }
      laneElement("count").textContent = `${laneData.laners.length} champions`;
      const anyButton = searchText ? "" : `<button type="button" class="champion-button" data-enemy="${ANY_ENEMY}" aria-pressed="${laneState.enemy === ANY_ENEMY}">
          <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true"><rect width="44" height="44" rx="6" fill="var(--chip)"/><text x="22" y="29" text-anchor="middle" font-size="22" font-weight="700" fill="var(--muted)">?</text></svg><span>Any</span></button>`;
      laneElement("grid").innerHTML = anyButton + shownLaners.map((championId) =>
        `<button type="button" class="champion-button" data-enemy="${championId}" aria-pressed="${String(championId) === String(laneState.enemy)}">
          <img src="${iconPath(championId)}" alt="" width="44" height="44" loading="lazy"><span>${escapeHtml(championNameOf(championId))}</span></button>`).join("");
    }

    function renderPage() {
      if (laneState.enemy !== ANY_ENEMY && enemyIndex() < 0) laneState.enemy = ANY_ENEMY;
      if (![VIEW_POOL, VIEW_BEST].includes(laneState.view)) laneState.view = VIEW_COUNTERS;
      if (!Array.isArray(laneState.pool)) laneState.pool = [];
      renderRail();
      if (laneState.view === VIEW_POOL) renderPoolSheet();
      else if (laneState.view === VIEW_BEST) renderBestPicksSheet();
      else renderSheet();
      saveState();
    }

    // The controls are on screen before the data is, so every handler waits for it.
    function wireEvents() {
      const root = pageRoot();
      root.addEventListener("change", (event) => {
        if (event.target.name === `${lane}-metric`) { laneState.metric = event.target.value; laneState.sortKey = null; laneState.bestSortKey = null; }
        else if (event.target.name === `${lane}-experience`) laneState.experience = event.target.value;
        else if (event.target.name === `${lane}-view`) laneState.view = event.target.value;
        else return;
        if (laneData) renderPage();
      });
      root.addEventListener("click", (event) => {
        const enemyButton = event.target.closest("button[data-enemy]");
        const poolButton = event.target.closest("button[data-pool]");
        const sortControl = event.target.closest("button[data-sort]");
        if (enemyButton) laneState.enemy = enemyButton.dataset.enemy;
        else if (poolButton) {
          const championId = Number(poolButton.dataset.pool);
          laneState.pool = laneState.pool.includes(championId)
            ? laneState.pool.filter((poolChampionId) => poolChampionId !== championId)
            : [...laneState.pool, championId];
        } else if (sortControl) laneState.sortKey = sortControl.dataset.sort;
        else if (event.target.closest("button[data-best-sort]")) laneState.bestSortKey = event.target.closest("button[data-best-sort]").dataset.bestSort;
        else return;
        renderPage();
      });
      laneElement("search").addEventListener("input", (event) => {
        laneState.search = event.target.value;
        if (laneData) renderRail();
      });
    }

    async function openPage() {
      document.dispatchEvent(new CustomEvent("page-open", { detail: pageId }));
      counterSections().forEach((element) => { if (element) element.hidden = true; });
      pageRoot().hidden = false;
      document.getElementById("sheet-dek").textContent = pageDek;
      document.title = pageTitle;
      document.dispatchEvent(new Event("page-changed"));
      if (location.hash !== pageHash) history.replaceState(null, "", pageHash);
      try {
        await loadData();
      } catch (error) {
        laneElement("sheet").innerHTML = `<p class="loading">Couldn't load the ${lane} lane data (${escapeHtml(error.message)}). Reload the page to try again.</p>`;
        return;
      }
      showSelectedChampion();
      renderPage();
    }

    function closePage() {
      counterSections().forEach((element) => { if (element) element.hidden = false; });
      pageRoot().hidden = true;
      if (location.hash === pageHash) history.replaceState(null, "", location.pathname + location.search);
      // The bot-lane sheet's own sync restores its title, dek and pressed button.
      if (typeof syncFilterInputs === "function") syncFilterInputs();
      document.dispatchEvent(new Event("page-changed"));
    }

    restoreState();
    wireEvents();
    pageButton.addEventListener("click", () => { if (pageRoot().hidden) openPage(); });
    document.addEventListener("page-open", (event) => { if (event.detail !== pageId && !pageRoot().hidden) closePage(); });
    if (location.hash === pageHash) openPage();
  }

  LANE_PAGES.forEach(createLanePage);
})();
