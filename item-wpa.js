"use strict";
// Item WPA mode of the Build Calculator. Reads item-wpa/<POSITION>.json (pipeline/export_item_wpa.py)
// and shows, for one champion in one role, what each finished item adds to the win chance; opening an
// item shows the most common build paths that end in it, with the WPA of every step and of the path.
// calculator.js owns the page and the mode buttons, and calls window.itemWpa.follow(championName, usualRole), show() and hide().
// Shares the counter sheet's helpers (plotSvg, axisSvg, formatSigned, ...) from index.html.
(() => {
  const DATA_VERSION = "2026-12-31b";
  const ROLE_LABELS = { TOP: "Top", JUNGLE: "Jungle", MIDDLE: "Mid", BOTTOM: "ADC", UTILITY: "Support" };
  const STORAGE_KEY = "item-wpa-state-v1";
  const SLOT_LABELS = { 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", 5: "5th", 6: "6th" };
  const SHOWN_SLOTS = [1, 2, 3, 4, 5, 6];
  // Columns of the rows in item-wpa/<POSITION>.json.
  const ITEM = { id: 0, games: 1, winRate: 2, edge: 3, minute: 4, slots: 5, paths: 6 };
  const SLOT = { slot: 0, games: 1, edge: 2, low: 3, high: 4 };
  const PATH = { items: 0, games: 1, edge: 2, steps: 3 };
  const BOOTS = { id: 0, games: 1, winRate: 2, edge: 3 };

  const wpaState = { role: "MIDDLE", championByRole: {}, sort: "wpa", search: "" };
  let openItemId = null;
  let isShown = false;
  let followed = null;            // {championName, usualRole} from the calculators, until it is shown
  let missingChampionName = "";   // the calculators' champion, when no role has a page for them
  const dataByRole = {};
  const loadByRole = {};

  const element = (id) => document.getElementById(id);

  function restoreState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved && ROLE_LABELS[saved.role]) Object.assign(wpaState, saved, { search: "" });
      return Boolean(saved);
    } catch (error) { return false; }
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(wpaState)); } catch (error) { /* storage unavailable */ }
  }

  function loadRole(role) {
    if (!loadByRole[role]) {
      loadByRole[role] = fetch(`item-wpa/${role}.json?v=${DATA_VERSION}`).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }).then((json) => { dataByRole[role] = json; }).catch((error) => { delete loadByRole[role]; throw error; });
    }
    return loadByRole[role];
  }

  // ---------------------------------------------------------------- lookups
  const roleData = () => dataByRole[wpaState.role];
  const currentPage = () => roleData().pages.find((page) => page.id === wpaState.championByRole[wpaState.role]) || roleData().pages[0];
  const championNameOf = (championId) => roleData().champions[championId] || `Champion ${championId}`;
  const itemNameOf = (itemId) => roleData().items[itemId] || `Item ${itemId}`;
  const itemIcon = (itemId, size) => `<img src="item-icons/${itemId}.png" alt="${escapeHtml(itemNameOf(itemId))}" title="${escapeHtml(itemNameOf(itemId))}" width="${size}" height="${size}" loading="lazy">`;
  const edgeObject = ([edge, edgeLow, edgeHigh]) => ({ edge, edgeLow, edgeHigh });
  const certaintyClass = (low, high) => (low > 0 ? "is-better" : high < 0 ? "is-worse" : "is-unclear");
  const chartLimit = (edges) => niceLimit(Math.max(1, ...edges.map(([, low, high]) => Math.max(Math.abs(low), Math.abs(high)))));

  // ---------------------------------------------------------------- tables
  const edgeCells = (edge, limit) => `
    <td class="plot-cell">${plotSvg(edgeObject(edge), limit, "edge")}</td>
    <td class="numeric"><span class="edge-value">${formatSigned(edge[0], 1)}</span><span class="interval-text">${formatSigned(edge[1], 1)} to ${formatSigned(edge[2], 1)}</span></td>`;

  // A build path: each item with what that step added under it.
  function pathCell(path) {
    return `<span class="wpa-path">${path[PATH.items].map((itemId, index) => `${index ? `<span class="wpa-arrow" aria-hidden="true">›</span>` : ""}
      <span class="wpa-step">${itemIcon(itemId, 32)}<span class="wpa-step-edge">${formatSigned(path[PATH.steps][index], 1)}</span></span>`).join("")}</span>`;
  }

  function pathTable(paths, header) {
    const limit = chartLimit(paths.map((path) => path[PATH.edge]));
    return `<div class="table-wrap"><table class="wpa-path-table">
      <thead><tr><th>${header}</th><th class="axis-head" aria-label="Whole path chart">${axisSvg(limit, 1)}</th><th class="numeric">Whole path<br>WPA (pp)</th><th class="numeric">Games</th></tr></thead>
      <tbody>${paths.map((path) => `<tr><td>${pathCell(path)}</td>${edgeCells(path[PATH.edge], limit)}<td class="numeric">${formatInteger(path[PATH.games])}</td></tr>`).join("")}</tbody>
    </table></div>`;
  }

  function pathDetails(row) {
    const paths = row[ITEM.paths];
    const itemName = escapeHtml(itemNameOf(row[ITEM.id]));
    if (!paths.length) return `<p class="loadout-section-note">No single path to ${itemName} has ${roleData().thresholds.path_games} games yet.</p>`;
    const coveredShare = paths.reduce((total, path) => total + path[PATH.games], 0) / row[ITEM.games];
    return `<p class="wpa-details-title">Most common paths to ${itemName}</p>
      <p class="loadout-section-note">The number under an item is what that step added, against the champion's other choices from the same earlier items. The steps add up to the whole path. These cover ${formatPercent(coveredShare, 0)} of the games with ${itemName}.</p>
      ${pathTable(paths, "Path, in order bought")}`;
  }

  function itemTable(page) {
    const rows = [...page.items].sort((first, second) => (wpaState.sort === "games"
      ? second[ITEM.games] - first[ITEM.games] : second[ITEM.edge][0] - first[ITEM.edge][0]));
    if (!rows.length) return `<p class="loadout-section-note">Not enough games to compare items.</p>`;
    const limit = chartLimit(rows.map((row) => row[ITEM.edge]));
    const columnCount = 4 + SHOWN_SLOTS.length;
    const slotCell = (row, slot) => {
      const entry = row[ITEM.slots].find((slotRow) => slotRow[SLOT.slot] === slot);
      if (!entry) return `<td class="numeric optional wpa-slot">–</td>`;
      return `<td class="numeric optional wpa-slot ${certaintyClass(entry[SLOT.low], entry[SLOT.high])}" title="${SLOT_LABELS[slot]} item: ${formatSigned(entry[SLOT.low], 1)} to ${formatSigned(entry[SLOT.high], 1)}, ${formatInteger(entry[SLOT.games])} games">${formatSigned(entry[SLOT.edge], 1)}</td>`;
    };
    return `<div class="table-wrap"><table class="wpa-item-table">
      <thead><tr>
        <th>Item</th>
        <th class="axis-head" aria-label="WPA chart">${axisSvg(limit, 1)}</th>
        <th class="numeric">WPA<br>(pp)</th>
        ${SHOWN_SLOTS.map((slot) => `<th class="numeric optional">As<br>${SLOT_LABELS[slot]}</th>`).join("")}
        <th class="numeric">Bought in<br>(games)</th>
      </tr></thead>
      <tbody>${rows.map((row) => {
        const isOpen = row[ITEM.id] === openItemId;
        return `<tr class="wpa-item-row${isOpen ? " is-open" : ""}" data-item="${row[ITEM.id]}">
          <td><button type="button" class="loadout-option wpa-item-button" aria-expanded="${isOpen}">${itemIcon(row[ITEM.id], 26)}<span>${escapeHtml(itemNameOf(row[ITEM.id]))}</span><span class="wpa-chevron" aria-hidden="true">›</span></button></td>
          ${edgeCells(row[ITEM.edge], limit)}
          ${SHOWN_SLOTS.map((slot) => slotCell(row, slot)).join("")}
          <td class="numeric" title="Finished at ${row[ITEM.minute].toFixed(0)} min on average">${formatPercent(row[ITEM.games] / page.games, 0)}<span class="interval-text">${formatInteger(row[ITEM.games])}</span></td>
        </tr>${isOpen ? `<tr class="wpa-details"><td colspan="${columnCount}">${pathDetails(row)}</td></tr>` : ""}`;
      }).join("")}</tbody>
    </table></div>`;
  }

  function bootsTable(page) {
    const rows = [...page.boots].sort((first, second) => second[BOOTS.edge][0] - first[BOOTS.edge][0]);
    if (rows.length < 2) return "";
    const limit = chartLimit(rows.map((row) => row[BOOTS.edge]));
    return `<div><h3 class="loadout-section-title">Boots</h3><p class="loadout-section-note">Compared with each other only. Boots don't count as a step in the paths above.</p></div>
      <div class="table-wrap"><table>
      <thead><tr><th>Boots</th><th class="axis-head" aria-label="WPA chart">${axisSvg(limit, 1)}</th><th class="numeric">WPA<br>(pp)</th><th class="numeric">Games</th></tr></thead>
      <tbody>${rows.map((row) => `<tr><td><span class="loadout-option">${itemIcon(row[BOOTS.id], 26)}${escapeHtml(itemNameOf(row[BOOTS.id]))}</span></td>${edgeCells(row[BOOTS.edge], limit)}<td class="numeric">${formatInteger(row[BOOTS.games])}</td></tr>`).join("")}</tbody>
    </table></div>`;
  }

  // ---------------------------------------------------------------- page
  function renderSheet() {
    const page = currentPage();
    const data = roleData();
    const legendMark = (color, isOpenCircle) => `<svg width="30" height="12" aria-hidden="true"><line x1="2" x2="28" y1="6" y2="6" stroke="var(--${color})" stroke-width="2" stroke-linecap="round"/><circle cx="15" cy="6" r="4" ${isOpenCircle ? `fill="var(--panel)" stroke="var(--${color})" stroke-width="2"` : `fill="var(--${color})"`}/></svg>`;
    element("wpa-sheet").innerHTML = `
      <div class="sheet-head"><span class="duo-icons"><img src="${iconPath(page.id)}" alt="" width="60" height="60"></span><div>
        <h2>${escapeHtml(championNameOf(page.id))} ${ROLE_LABELS[wpaState.role]} items</h2>
        <p class="sheet-meta">${formatInteger(page.games)} Diamond+ games with a timeline · ${formatPercent(page.win_rate)} win rate</p>
      </div></div>
      <div class="legend" aria-label="Legend">
        <span class="legend-item">${legendMark("good")}Better, 90% interval above zero</span>
        <span class="legend-item">${legendMark("bad")}Worse, interval below zero</span>
        <span class="legend-item">${legendMark("unclear", true)}Can't tell yet</span>
      </div>
      <details class="loadout-controls"><summary>What WPA means here</summary><ul>
        <li>WPA is win probability added: how much more often ${escapeHtml(championNameOf(page.id))} wins after finishing the item than the state of the game at that moment predicted.</li>
        <li>The state is the minute, gold and XP lead, the buyer's own gold, kills, towers, dragons, soul, baron, elder, inhibitors, and both drafts. So an item bought mostly when ahead gets no credit for the lead.</li>
        <li>Zero is the average choice this champion makes at the same point, in win-rate points of an even game.</li>
        <li>It can't see why an item was picked. An item bought only into certain enemy teams is measured in those games.</li>
        <li>Small samples are shrunk toward zero, more so with fewer games.</li>
      </ul></details>
      <div><h3 class="loadout-section-title">Items</h3><p class="loadout-section-note">Click an item to see the most common build paths that lead to it. "As 1st" to "As 6th" compare it with the champion's other choices for that item slot, boots not counted. A dash means under 100 games.</p></div>
      ${itemTable(page)}
      ${page.builds.length ? `<div><h3 class="loadout-section-title">Common builds</h3><p class="loadout-section-note">The most common first three items, best first. The number under an item is what that step added.</p></div>
      ${pathTable([...page.builds].sort((first, second) => second[PATH.edge][0] - first[PATH.edge][0]), "First three items")}` : ""}
      ${bootsTable(page)}
      <p class="sheet-foot">${formatInteger(data.game_count)} Diamond+ games with timelines on patches ${escapeHtml(data.patches.join(", "))}. Champions need ${formatInteger(data.thresholds.champion_games)} games in a role, items ${data.thresholds.item_purchases} purchases, and a path ${data.thresholds.path_games} games. Updated ${escapeHtml(data.generated_at)} UTC.</p>`;
  }

  function renderRail() {
    element("wpa-roles").innerHTML = Object.keys(ROLE_LABELS).map((role) =>
      `<input type="radio" name="wpa-role" id="wpa-role-${role}" value="${role}"${role === wpaState.role ? " checked" : ""}><label for="wpa-role-${role}">${ROLE_LABELS[role]}</label>`).join("");
    document.querySelectorAll('input[name="wpa-sort"]').forEach((input) => { input.checked = input.value === wpaState.sort; });
    if (!roleData()) { element("wpa-grid").innerHTML = ""; element("wpa-count").textContent = ""; return; }
    const page = currentPage();
    const searchText = wpaState.search.trim().toLowerCase();
    const shownPages = roleData().pages.filter((rolePage) => championNameOf(rolePage.id).toLowerCase().includes(searchText))
      .sort((first, second) => championNameOf(first.id).localeCompare(championNameOf(second.id)));
    element("wpa-count").textContent = `${roleData().pages.length} champions`;
    element("wpa-grid").innerHTML = shownPages.map((rolePage) =>
      `<button type="button" class="champion-button" data-champion="${rolePage.id}" aria-pressed="${rolePage.id === page.id}" title="${formatInteger(rolePage.games)} games">
        <img src="${iconPath(rolePage.id)}" alt="" width="44" height="44" loading="lazy"><span>${escapeHtml(championNameOf(rolePage.id))}</span></button>`).join("");
  }

  const loadFailed = (error) => { element("wpa-sheet").innerHTML = `<p class="loading">Couldn't load the item data (${escapeHtml(error.message)}). Reload the page to try again.</p>`; };

  // Moves to the champion the calculators are on: in the open role if it already shows them, otherwise in
  // their usual role, otherwise in any role they have a page for.
  async function goToFollowed(target) {
    const pageOf = (role) => dataByRole[role].pages.find((page) => championNameKey(dataByRole[role].champions[page.id]) === championNameKey(target.championName));
    await loadRole(wpaState.role);
    if (followed !== target) return;
    const isAlreadyOpen = championNameOf(currentPage().id) === target.championName;
    const roles = isAlreadyOpen ? [wpaState.role] : [...new Set([target.usualRole, wpaState.role, ...Object.keys(ROLE_LABELS)])].filter((role) => ROLE_LABELS[role]);
    for (const role of roles) {
      await loadRole(role);
      if (followed !== target) return;   // a champion or role was clicked meanwhile
      const page = pageOf(role);
      if (!page) continue;
      if (!isAlreadyOpen) openItemId = null;
      wpaState.role = role;
      wpaState.championByRole[role] = page.id;
      followed = null;
      return;
    }
    followed = null;
    missingChampionName = target.championName;
  }

  // keptChampionId: the champion to stay on after a role change, if that role has a page for them.
  async function renderPage(keptChampionId = null) {
    if (followed) {
      const target = followed;
      element("wpa-sheet").innerHTML = `<p class="loading">Loading item data…</p>`;
      try {
        await goToFollowed(target);
      } catch (error) {
        if (followed === target) loadFailed(error);
        return;
      }
      if (followed || !isShown) return;
    }
    const role = wpaState.role;
    renderRail();
    if (!dataByRole[role]) {
      element("wpa-sheet").innerHTML = `<p class="loading">Loading item data…</p>`;
      try {
        await loadRole(role);
      } catch (error) {
        if (role === wpaState.role) loadFailed(error);
        return;
      }
      if (!isShown || role !== wpaState.role) return;   // left, or switched role, while it loaded
    }
    if (roleData().pages.some((page) => page.id === keptChampionId)) wpaState.championByRole[role] = keptChampionId;
    renderRail();
    renderSheet();
    if (!missingChampionName) selectChampion(championNameOf(currentPage().id));
    if (missingChampionName)element("wpa-sheet").insertAdjacentHTML("afterbegin", `<p class="calc-hint">${escapeHtml(missingChampionName)} has too few games in every role for item WPA, so this is the last champion you looked at.</p>`);
    saveState();
  }

  function wireEvents() {
    const rail = element("wpa-rail");
    rail.addEventListener("change", (event) => {
      const championBefore = roleData() ? currentPage().id : null;
      if (event.target.name === "wpa-role") { wpaState.role = event.target.value; openItemId = null; }
      else if (event.target.name === "wpa-sort") wpaState.sort = event.target.value;
      else return;
      event.stopPropagation();
      if (event.target.name === "wpa-role") { followed = null; missingChampionName = ""; }
      renderPage(championBefore);
    });
    rail.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-champion]");
      if (!button) return;
      wpaState.championByRole[wpaState.role] = Number(button.dataset.champion);
      openItemId = null;
      followed = null;
      missingChampionName = "";
      renderPage();
    });
    element("wpa-search").addEventListener("input", (event) => { wpaState.search = event.target.value; renderRail(); });
    element("wpa-sheet").addEventListener("click", (event) => {
      const row = event.target.closest("tr[data-item]");
      if (!row) return;
      const itemId = Number(row.dataset.item);
      openItemId = openItemId === itemId ? null : itemId;
      renderSheet();
      element("wpa-sheet").querySelector(`tr[data-item="${itemId}"] button`)?.focus({ preventScroll: true });
    });
  }

  restoreState();
  wireEvents();
  window.itemWpa = {
    // Called when the page is opened from a calculator, before show().
    follow(championName, usualRole) {
      followed = { championName, usualRole };
      missingChampionName = "";
    },
    show() {
      if (isShown) return;
      isShown = true;
      renderPage();
    },
    hide() { isShown = false; },
  };
})();
