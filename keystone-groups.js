"use strict";
// "When each keystone is taken" on the Runes + Starting Items page: how often a champion's main keystones are picked
// into each group of lane opponents, and the champions each one is taken into most. Reads keystone-groups.json
// (pipeline/keystone_matchups.py); the groups come from the Champion Groups page.
// Shares formatInteger, formatPercent, escapeHtml and iconPath with index.html.
(() => {
  const DATA_URL = "keystone-groups.json?v=2026-12-31a";
  const MEMBER_ICONS = 5;
  const ROW = { id: 0, games: 1, pickRate: 2, direction: 3 };   // columns of a row in keystone-groups.json

  let keystoneData = null;
  let loadPromise = null;

  function load() {
    if (!loadPromise) {
      loadPromise = fetch(DATA_URL).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }).then((json) => { keystoneData = json; }).catch((error) => console.warn("keystone-groups.json didn't load; no keystone matchups", error));
    }
    return loadPromise;
  }

  function rateCell(row) {
    if (!row) return `<td class="numeric keystone-rate" title="Too few games">—</td>`;
    const [className, arrow, meaning] = row[ROW.direction] > 0 ? ["is-more", "▲", "clearly more than usual"]
      : row[ROW.direction] < 0 ? ["is-less", "▼", "clearly less than usual"] : ["", "", "about as usual"];
    return `<td class="numeric keystone-rate ${className}" title="${meaning}, ${formatInteger(row[ROW.games])} games">${formatPercent(row[ROW.pickRate], 0)}<span class="keystone-arrow">${arrow}</span></td>`;
  }

  // names: { runeNameOf, runeIcon, championNameOf } from loadouts.js.
  function sectionHtml(role, championId, { runeNameOf, runeIcon, championNameOf }) {
    const keystones = keystoneData?.positions[role]?.[championId];
    if (keystones === undefined) return "";
    const title = `<h3 class="loadout-section-title">When each keystone is taken</h3>`;
    if (keystones === null) return `<div>${title}<p class="loadout-section-note">Not enough games to split by matchup.</p></div>`;
    if (keystones.length < 2) return `<div>${title}<p class="loadout-section-note">Nearly everyone takes the same keystone here, whoever the opponent is.</p></div>`;
    if (keystones.every((keystone) => !keystone.most_into.length && keystone.groups.every((row) => !row[ROW.direction]))) {
      return `<div>${title}<p class="loadout-section-note">Players don't clearly change keystones here for the lane opponent.</p></div>`;
    }
    const icon = (memberId) => `<img src="${iconPath(memberId)}" alt="" width="22" height="22" loading="lazy">`;
    const groupRows = keystoneData.groups[role].map((group, groupIndex) => {
      const cells = keystones.map((keystone) => keystone.groups.find((row) => row[ROW.id] === groupIndex));
      if (!cells.some(Boolean)) return "";
      const hiddenCount = group.champions.length - MEMBER_ICONS;
      return `<tr>
        <td><span class="keystone-group" title="${escapeHtml(group.champions.map(championNameOf).join(", "))}"><span>${escapeHtml(group.name)}</span>
          <span class="keystone-members">${group.champions.slice(0, MEMBER_ICONS).map(icon).join("")}${hiddenCount > 0 ? `<span>+${hiddenCount}</span>` : ""}</span></span></td>
        ${cells.map(rateCell).join("")}</tr>`;
    }).join("");
    const mostIntoRows = keystones.map((keystone) => `<tr><td><span class="loadout-option">${runeIcon(keystone.id)}${escapeHtml(runeNameOf(keystone.id))}</span></td>
      <td>${keystone.most_into.length ? `<span class="matchup-chips">${keystone.most_into.map((row) =>
        `<span title="${escapeHtml(championNameOf(row[ROW.id]))}, ${formatInteger(row[ROW.games])} games">${icon(row[ROW.id])}${escapeHtml(championNameOf(row[ROW.id]))} ${formatPercent(row[ROW.pickRate], 0)}</span>`).join("")}</span>`
        : `<span class="loadout-section-note">No champion stands out</span>`}</td></tr>`).join("");
    return `<div>${title}<p class="loadout-section-note">How often players pick each keystone into each kind of lane opponent. ▲ clearly more than usual, ▼ clearly less. It shows what people pick, not what wins more: win rates by matchup were too noisy to tell.</p></div>
      <div class="table-wrap"><table class="keystone-table">
        <thead><tr><th>Into</th>${keystones.map((keystone) => `<th class="numeric">${runeIcon(keystone.id)}<br>${escapeHtml(runeNameOf(keystone.id))}</th>`).join("")}</tr></thead>
        <tbody><tr class="keystone-usual"><td>Usual</td>${keystones.map((keystone) => `<td class="numeric keystone-rate">${formatPercent(keystone.usual, 0)}<span class="keystone-arrow"></span></td>`).join("")}</tr>${groupRows}</tbody>
      </table></div>
      <div class="table-wrap"><table class="keystone-most">
        <thead><tr><th>Keystone</th><th>Taken most above usual into</th></tr></thead>
        <tbody>${mostIntoRows}</tbody>
      </table></div>`;
  }

  window.keystoneGroups = { load, sectionHtml };
})();
