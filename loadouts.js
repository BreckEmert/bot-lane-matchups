"use strict";
// Runes + Starting Items page. Reads loadouts.json (pipeline/export_loadouts.py) and shows, for one
// champion in one role, how each keystone, summoner spell pair, minor rune, stat shard and starting-item set moves the
// result against the average choice, with the pipeline's controls held fixed.
// Shares the counter sheet's helpers (plotSvg, axisSvg, formatSigned, ...) from index.html.
(() => {
  const ROLE_LABELS = { TOP: "Top", JUNGLE: "Jungle", MIDDLE: "Mid", BOTTOM: "ADC", UTILITY: "Support" };
  const SHARD_SLOT_LABELS = { shard_offense: "Offense row", shard_flex: "Flex row", shard_defense: "Defense row" };
  const STORAGE_KEY = "loadouts-state-v1";
  const MIN_SHOWN_PICK_SHARE = 0.01;
  const PAGE_TITLE ="Runes + Starting Items";
  const PAGE_DEK = "Runes, starting items, summoner spells, and ability order, champion by champion.";
  // Columns of an option row in loadouts.json.
  const COLUMN = { id: 0, games: 1, winRate: 2, winEdge: 3, winLow: 4, winHigh: 5, goldGames: 6, meanGold: 7, goldEdge: 8, goldLow: 9, goldHigh: 10 };

  const loadoutState = { role: "TOP", championByRole: {}, metric: "win", versus: "any", search: "" };
  let loadoutData = null;
  let loadPromise = null;

  const pageRoot = () => document.getElementById("loadouts");
  const pageButton = document.getElementById("loadouts-switch");
  const sheetSwitchElement = document.getElementById("sheet-switch");
  const counterSections = () => ["filters", "app", "method", "status-line"].map((id) => document.getElementById(id));

  function restoreState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved) Object.assign(loadoutState, saved, { search: "" });
    } catch (error) { /* unreadable saved state: start from the defaults */ }
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(loadoutState)); } catch (error) { /* storage unavailable */ }
  }

  function loadData() {
    if (!loadPromise) {
      loadPromise = fetch("loadouts.json?v=2026-12-31a").then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }).then(async (json) => { await Promise.all([window.skillOrders.load(), window.keystoneGroups.load()]); loadoutData = json; });
    }
    return loadPromise;
  }

  // ---------------------------------------------------------------- lookups
  const rolePages = () => loadoutData.positions[loadoutState.role] || [];
  function currentPage() {
    const pages = rolePages();
    return pages.find((page) => page.id === loadoutState.championByRole[loadoutState.role]) || pages[0];
  }
  const championNameOf = (championId) => (loadoutData.champions[championId] || { name: `Champion ${championId}` }).name;
  const runeNameOf = (runeId) => (loadoutData.runes[runeId] || { name: `Rune ${runeId}` }).name;
  const runeIcon = (runeId) => `<img src="rune-icons/${runeId}.png" alt="" width="26" height="26" loading="lazy">`;

  // A summoner spell pair is "4+12" (spell ids, smaller first); Flash is shown first.
  const FLASH_SPELL_ID = "4";
  function spellPairLabel(spellPair) {
    const spellIds = spellPair.split("+").sort((first, second) => (second === FLASH_SPELL_ID) - (first === FLASH_SPELL_ID));
    const icons = spellIds.map((spellId) => `<img src="spell-icons/${spellId}.png" alt="" width="26" height="26" loading="lazy">`).join("");
    const text = spellIds.map((spellId) => ((loadoutData.spells || {})[spellId] || { name: `Spell ${spellId}` }).name).join(" + ");
    return { icons: `<span class="loadout-item-set">${icons}</span>`, text };
  }

  function startSetLabel(startSet) {
    if (!startSet) return { icons: "", text: "Nothing bought" };
    const countByItem = new Map();
    for (const itemId of startSet.split(",")) countByItem.set(itemId, (countByItem.get(itemId) || 0) + 1);
    const icons = [...countByItem.keys()].map((itemId) => `<img src="item-icons/${itemId}.png" alt="" width="26" height="26" loading="lazy">`).join("");
    const text = [...countByItem.entries()].map(([itemId, count]) => {
      const itemName = (loadoutData.items[itemId] || { name: `Item ${itemId}` }).name;
      return count > 1 ? `${count}× ${itemName}` : itemName;
    }).join(" + ");
    return { icons: `<span class="loadout-item-set">${icons}</span>`, text };
  }

  // ---------------------------------------------------------------- tables
  const isGold = () => loadoutState.metric === "gold";
  const edgeOf = (row) => (isGold()
    ? { edge: row[COLUMN.goldEdge], edgeLow: row[COLUMN.goldLow], edgeHigh: row[COLUMN.goldHigh] }
    : { edge: row[COLUMN.winEdge], edgeLow: row[COLUMN.winLow], edgeHigh: row[COLUMN.winHigh] });
  const gamesOf = (row) => (isGold() ? row[COLUMN.goldGames] : row[COLUMN.games]);
  // The champion's own average (in this matchup, with an opponent picked), which every choice moves up or down:
  // its win rate, or its gold lead at 14 minutes.
  function championAverage(page, versusEntry) {
    // newest_win_rate: as of the newest patch. Absent from data exported before 2027.
    if (!isGold()) return versusEntry ? versusEntry.win_rate : page.newest_win_rate ?? page.win_rate;
    const goldRows = ((versusEntry || page).keystone || (versusEntry || page).spells || []).filter((row) => row[COLUMN.meanGold] !== null);
    return weightedAverage(goldRows.map((row) => ({ value: row[COLUMN.meanGold], weight: row[COLUMN.goldGames] }))) ?? 0;
  }
  // The result with a choice: the champion's average moved by the choice's effect (points of an even game, or gold).
  function resultText(average, effect) {
    if (isGold()) return formatSigned(average + effect, 0);
    const logOdds = (share) => Math.log(share / (1 - share));
    return formatPercent(1 / (1 + Math.exp(-logOdds(average) - logOdds(0.5 + effect / 100))));
  }

  // One table of options. `groups` is [{ title, rows }]; each group is its own comparison set, so
  // pick share is within the group, unless the groups only sort one set (runes by tree): those give
  // `shareOf`, the games pick share is out of. `optionCell(row)` returns the icon + name cell's inner HTML.
  function optionTable(groups, optionCell, optionHeader, average) {
    const shownGroups = groups.map((group) => {
      const fittedRows = group.rows.filter((row) => edgeOf(row).edge !== null);
      const groupGames = group.shareOf || fittedRows.reduce((total, row) => total + gamesOf(row), 0);
      // Fringe options (under 1% of the group's picks) are left out: their rows are all interval.
      const rows = fittedRows.filter((row) => gamesOf(row) / groupGames >= MIN_SHOWN_PICK_SHARE)
        .sort((first, second) => edgeOf(second).edge - edgeOf(first).edge);
      return { title: group.title, rows, groupGames, minRows: group.shareOf ? 1 : 2 };
    }).filter((group) => group.rows.length >= group.minRows);
    const shownRows = shownGroups.flatMap((group) => group.rows);
    if (!shownRows.length) return `<p class="loadout-section-note">Only one choice has enough games to compare.</p>`;
    const largest = Math.max(...shownRows.map((row) => Math.max(Math.abs(edgeOf(row).edgeLow), Math.abs(edgeOf(row).edgeHigh))));
    const limit = niceLimit(largest);
    const bodyHtml = shownGroups.map((group) => {
      const { rows, groupGames } = group;
      const groupRow = group.title ? `<tr class="loadout-group-row"><td colspan="6">${escapeHtml(group.title)}</td></tr>` : "";
      return groupRow + rows.map((row) => {
        const edge = edgeOf(row);
        const rawText = isGold() ? formatSigned(row[COLUMN.meanGold], 0) : formatPercent(row[COLUMN.winRate]);
        return `<tr>
          <td><span class="loadout-option">${optionCell(row)}</span></td>
          <td class="plot-cell">${plotSvg(edge, limit, "edge")}</td>
          <td class="numeric"><span class="edge-value">${resultText(average, edge.edge)}</span><span class="interval-text">${resultText(average, edge.edgeLow)} to ${resultText(average, edge.edgeHigh)}</span></td>
          <td class="numeric optional">${rawText}</td>
          <td class="numeric optional">${formatPercent(gamesOf(row) / groupGames, 0)}</td>
          <td class="numeric">${formatInteger(gamesOf(row))}</td>
        </tr>`;
      }).join("");
    }).join("");
    return `<div class="table-wrap"><table>
      <thead><tr>
        <th>${optionHeader}</th>
        <th class="axis-head" aria-label="${isGold() ? "Gold@14" : "WR"} chart">${axisSvg(limit, 0, (tick) => resultText(average, tick))}</th>
        <th class="numeric">${isGold() ? "Gold@14" : "WR"}</th>
        <th class="numeric optional">${isGold() ? "Raw<br>Gold@14" : "Raw<br>WR"}</th>
        <th class="numeric optional">Pick<br>share</th>
        <th class="numeric">Games</th>
      </tr></thead>
      <tbody>${bodyHtml}</tbody>
    </table></div>`;
  }

  const runeCell = (row) => `${runeIcon(row[COLUMN.id])}${escapeHtml(runeNameOf(row[COLUMN.id]))}`;
  const startCell = (row) => { const label = startSetLabel(row[COLUMN.id]); return `${label.icons}${escapeHtml(label.text)}`; };
  const spellCell = (row) => { const label = spellPairLabel(row[COLUMN.id]); return `${label.icons}${escapeHtml(label.text)}`; };
  const shardCell = (row) => escapeHtml(loadoutData.shards[row[COLUMN.id]] || `Shard ${row[COLUMN.id]}`);
  const treeNameOf = (treeId) => (loadoutData.trees[treeId] || { name: `Tree ${treeId}` }).name;
  const groupGamesOf = (group) => group.rows.reduce((total, row) => total + row[COLUMN.games], 0);

  function section(title, note, tableHtml) {
    return `<div><h3 class="loadout-section-title">${title}</h3>${note ? `<p class="loadout-section-note">${note}</p>` : ""}</div>${tableHtml}`;
  }

  function renderSheet() {
    const sheet = document.getElementById("loadout-sheet");
    const page = currentPage();
    if (!page) { sheet.innerHTML = `<p class="loading">No champions with enough games in this role yet.</p>`; return; }
    const versusEntry = loadoutState.versus === "any" ? null : page.versus[loadoutState.versus];
    const roleLabel = ROLE_LABELS[loadoutState.role];
    const versusText = versusEntry ? ` vs ${escapeHtml(championNameOf(loadoutState.versus))}` : "";
    const headGames = versusEntry ? versusEntry.games : page.games;
    const headWinRate = versusEntry ? versusEntry.win_rate : page.win_rate;
    const versusIcon = versusEntry ? `<img src="${iconPath(loadoutState.versus)}" alt="" width="60" height="60">` : "";
    const timelineNote = `Starting items and lane gold come from the ${formatInteger(page.timeline_games)} of this champion's games with a timeline.`;
    const measureNote = isGold() ? `<span class="legend-item">Gold@14 is the gold lead over the lane opponent at 14 minutes</span>` : "";

    const average = championAverage(page, versusEntry);
    const keystoneRows = versusEntry ? versusEntry.keystone : page.keystone;
    const startRows = versusEntry ? versusEntry.start : page.start;
    const parts = [`<div class="sheet-head"><span class="duo-icons"><img src="${iconPath(page.id)}" alt="" width="60" height="60">${versusIcon}</span><div>
        <h2>${escapeHtml(championNameOf(page.id))} ${roleLabel}${versusText}</h2>
        <p class="sheet-meta">${formatInteger(headGames)} Diamond+ games · ${formatPercent(headWinRate)} win rate</p>
      </div></div>
      <div class="legend" aria-label="Legend">
        <span class="legend-item"><svg width="30" height="12" aria-hidden="true"><line x1="2" x2="28" y1="6" y2="6" stroke="var(--good)" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="6" r="4" fill="var(--good)"/></svg>Better</span>
        <span class="legend-item"><svg width="30" height="12" aria-hidden="true"><line x1="2" x2="28" y1="6" y2="6" stroke="var(--bad)" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="6" r="4" fill="var(--bad)"/></svg>Worse</span>
        <span class="legend-item"><svg width="30" height="12" aria-hidden="true"><line x1="2" x2="28" y1="6" y2="6" stroke="var(--unclear)" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="6" r="4" fill="var(--panel)" stroke="var(--unclear)" stroke-width="2"/></svg>Can't tell yet</span>
        <span class="legend-item">Lines are 90% intervals</span>
        ${measureNote}
      </div>
      <details class="loadout-controls"><summary>What these numbers are controlled for (${loadoutData.controls.length})</summary>
        <ul>${loadoutData.controls.map((control) => `<li>${escapeHtml(control)}</li>`).join("")}</ul>
      </details>`];

    parts.push(section("Keystone", versusEntry
      ? "Keystones with enough games in this matchup. Each carries its tree's usual minor runes."
      : "Each keystone carries its tree's usual minor runes, so keystones from different trees compare fairly.",
    keystoneRows ? optionTable([{ title: "", rows: keystoneRows }], runeCell, "Keystone", average) : `<p class="loadout-section-note">Not enough games in this matchup to compare keystones.</p>`));
    if (!versusEntry) parts.push(window.keystoneGroups.sectionHtml(loadoutState.role, page.id, isGold(), { runeNameOf, runeIcon, championNameOf }));
    const spellRows = versusEntry ? versusEntry.spells : page.spells;
    parts.push(section("Summoner spells", versusEntry
      ? "Summoner spell pairs with enough games in this matchup."
      : "",
    spellRows ? optionTable([{ title: "", rows: spellRows }], spellCell, "Summoner spells", average) : `<p class="loadout-section-note">Not enough games ${versusEntry ? "in this matchup " : ""}to compare summoner spells.</p>`));
    parts.push(section("Starting items", timelineNote,
      startRows ? optionTable([{ title: "", rows: startRows }], startCell, "Starting items", average) : `<p class="loadout-section-note">Not enough timeline games ${versusEntry ? "in this matchup " : ""}to compare starting items.</p>`));

    if (!versusEntry) {
      parts.push(window.skillOrders.sectionHtml(loadoutState.role, page.id));
      // One comparison set, listed by tree, the champion's most used tree first.
      const treeOf = (row) => loadoutData.runes[row[COLUMN.id]].tree;
      const runeGroups = [...new Set(page.runes.map(treeOf))]
        .map((tree) => ({ title: treeNameOf(tree), rows: page.runes.filter((row) => treeOf(row) === tree), shareOf: isGold() ? page.timeline_games : page.games }))
        .sort((first, second) => groupGamesOf(second) - groupGamesOf(first));
      parts.push(section("Runes", "Primary and secondary picks count together. You can compare across trees too.",
        optionTable(runeGroups, runeCell, "Rune", average)));
      const shardGroups = page.shards.map((group) => ({ title: SHARD_SLOT_LABELS[group.slot] || group.slot, rows: group.options }));
      parts.push(section("Stat shards", "Each shard row is its own choice.", optionTable(shardGroups, shardCell, "Shard", average)));
    }
    parts.push(`<p class="sheet-foot">${formatInteger(loadoutData.game_count)} Diamond+ games on patches ${escapeHtml(loadoutData.patches.join(", "))}; ${formatInteger(loadoutData.timeline_game_count)} with timelines. Champions need ${formatInteger(loadoutData.thresholds.champion_games)} games in a role, options ${loadoutData.thresholds.option_games}, and a Versus opponent ${loadoutData.thresholds.versus_games}. With few games, a choice's number leans toward the champion's own average. Updated ${escapeHtml(loadoutData.generated_at)} UTC.</p>`);
    sheet.innerHTML = parts.join("");
  }

  // ---------------------------------------------------------------- rail
  function renderRail() {
    const page = currentPage();
    document.getElementById("loadout-roles").innerHTML = Object.keys(ROLE_LABELS).map((role) =>
      `<input type="radio" name="loadout-role" id="loadout-role-${role}" value="${role}"${role === loadoutState.role ? " checked" : ""}><label for="loadout-role-${role}">${ROLE_LABELS[role]}</label>`).join("");
    document.querySelectorAll('input[name="loadout-metric"]').forEach((input) => { input.checked = input.value === loadoutState.metric; });
    const opponents = page ? Object.entries(page.versus).sort((first, second) => championNameOf(first[0]).localeCompare(championNameOf(second[0]))) : [];
    if (!opponents.some(([championId]) => championId === String(loadoutState.versus))) loadoutState.versus = "any";
    document.getElementById("loadout-versus").innerHTML = `<option value="any">Any lane opponent</option>` + opponents.map(([championId, entry]) =>
      `<option value="${championId}"${championId === String(loadoutState.versus) ? " selected" : ""}>${escapeHtml(championNameOf(championId))} (${formatInteger(entry.games)} games)</option>`).join("");
    const searchText = loadoutState.search.trim().toLowerCase();
    const shownPages = rolePages().filter((rolePage) => championNameOf(rolePage.id).toLowerCase().includes(searchText))
      .sort((first, second) => championNameOf(first.id).localeCompare(championNameOf(second.id)));
    document.getElementById("loadout-count").textContent = `${rolePages().length} champions`;
    document.getElementById("loadout-grid").innerHTML = shownPages.map((rolePage) =>
      `<button type="button" class="champion-button" data-champion="${rolePage.id}" aria-pressed="${page && rolePage.id === page.id}" title="${formatInteger(rolePage.games)} games">
        <img src="${iconPath(rolePage.id)}" alt="" width="44" height="44" loading="lazy"><span>${escapeHtml(championNameOf(rolePage.id))}</span></button>`).join("");
  }

  // Moves to the champion picked on another page, in the role they are played in most.
  function showSelectedChampion() {
    const page = currentPage();
    if (!selectedChampion.name || (page && isSelectedChampion(championNameOf(page.id)))) return;
    const rolesPlayed = Object.entries(loadoutData.positions)
      .map(([role, pages]) => ({ role, page: pages.find((rolePage) => isSelectedChampion(championNameOf(rolePage.id))) }))
      .filter((entry) => entry.page).sort((first, second) => second.page.games - first.page.games);
    if (!rolesPlayed.length) return;
    loadoutState.role = rolesPlayed[0].role;
    loadoutState.championByRole[loadoutState.role] = rolesPlayed[0].page.id;
    loadoutState.versus = "any";
  }

  function renderPage() {
    renderRail();
    renderSheet();
    saveState();
  }

  function wireEvents() {
    const root = pageRoot();
    root.addEventListener("change", (event) => {
      if (event.target.name === "loadout-role") {
        // Stays on the champion when the new role has them.
        const championId = currentPage()?.id;
        loadoutState.role = event.target.value;
        if (rolePages().some((page) => page.id === championId)) loadoutState.championByRole[loadoutState.role] = championId;
        loadoutState.versus = "any";
        if (currentPage()) selectChampion(championNameOf(currentPage().id));
      }
      else if (event.target.name === "loadout-metric") loadoutState.metric = event.target.value;
      else if (event.target.id === "loadout-versus") loadoutState.versus = event.target.value;
      else return;
      renderPage();
    });
    root.addEventListener("click", (event) => {
      if (window.skillOrders.handleClick(event.target)) { renderSheet(); return; }
      const button = event.target.closest("button[data-champion]");
      if (!button) return;
      loadoutState.championByRole[loadoutState.role] = Number(button.dataset.champion);
      selectChampion(championNameOf(Number(button.dataset.champion)));
      loadoutState.versus = "any";
      renderPage();
    });
    document.getElementById("loadout-search").addEventListener("input", (event) => {
      loadoutState.search = event.target.value;
      renderRail();
    });
  }

  // ---------------------------------------------------------------- page switching
  async function openLoadouts() {
    document.dispatchEvent(new CustomEvent("page-open", { detail: "loadouts" }));
    counterSections().forEach((element) => { if (element) element.hidden = true; });
    pageRoot().hidden = false;
    pageButton.setAttribute("aria-pressed", "true");
    sheetSwitchElement.classList.add("is-inactive");
    document.getElementById("sheet-dek").textContent = PAGE_DEK;
    document.title = PAGE_TITLE;
    document.dispatchEvent(new Event("page-changed"));
    if (location.hash !== "#runes") history.replaceState(null, "", "#runes");
    try {
      await loadData();
    } catch (error) {
      document.getElementById("loadout-sheet").innerHTML = `<p class="loading">Couldn't load the rune data (${escapeHtml(error.message)}). Reload the page to try again.</p>`;
      return;
    }
    showSelectedChampion();
    renderPage();
  }

  function closeLoadouts() {
    counterSections().forEach((element) => { if (element) element.hidden = false; });
    pageRoot().hidden = true;
    pageButton.setAttribute("aria-pressed", "false");
    sheetSwitchElement.classList.remove("is-inactive");
    if (location.hash === "#runes") history.replaceState(null, "", location.pathname + location.search);
    // The counter sheet's own sync restores its title, dek and pressed tab.
    if (typeof syncFilterInputs === "function") syncFilterInputs();
    document.dispatchEvent(new Event("page-changed"));
  }

  restoreState();
  wireEvents();
  pageButton.addEventListener("click", () => { if (pageRoot().hidden) openLoadouts(); });
  sheetSwitchElement.addEventListener("click", (event) => { if (event.target.closest("button[data-sheet]") && !pageRoot().hidden) closeLoadouts(); });
  document.addEventListener("page-open", (event) => { if (event.detail !== "loadouts" && !pageRoot().hidden) closeLoadouts(); });
  if (location.hash === "#runes") openLoadouts();
})();
