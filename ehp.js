"use strict";
// Effective HP mode of the Build Calculator: the damage calculator turned around. How much damage, in
// a chosen physical / magic mix, a build can take against no pen, Black Cleaver / Cryptbloom, and Lord Dominik's / Void Staff.
// Reads ehp-data.json (pipeline/export_ehp_data.py): every champion and item, from Data Dragon.
// calculator.js owns the page and the mode buttons, and calls window.effectiveHp.show(championName) / hide().
// Shares escapeHtml from index.html and the calculator's styles.
(() => {
  // ---------------------------------------------------------------- the numbers to tune
  // The physical part of the damage meets the armor item, the magic part the magic item. armorKept and
  // magicKept: the share of total armor and MR left. maxGiantSlayer: Lord Dominik's bonus physical damage,
  // rising with the target's bonus health up to GIANT_SLAYER_FULL_HEALTH.
  const ENEMIES = [
    { key: "none", armorKept: 1, magicKept: 1, maxGiantSlayer: 0 },
    { key: "cleaver", armorKept: 0.70, magicKept: 0.70, maxGiantSlayer: 0,
      physical: { itemId: 3071, label: "Black Cleaver (5 stacks)", short: "Cleaver" }, magic: { itemId: 3137, label: "Cryptbloom", short: "Crypt" } },
    { key: "lordDoms", armorKept: 0.65, magicKept: 0.60, maxGiantSlayer: 0.15,
      physical: { itemId: 3036, label: "Lord Dominik's", short: "Lord Dom" }, magic: { itemId: 3135, label: "Void Staff", short: "Void" } },
  ];
  const PHYSICAL_COLOR = "#ee9c05";
  const MAGIC_COLOR = "#7a6dff";
  const COMPARED_GOLD = 500;   // the hover and the dashed line ask what this much more gold buys
  const GIANT_SLAYER_FULL_HEALTH = 1500;
  const WARMOGS = 3083, HEARTSTEEL = 3084, JAKSHO = 6665, ROD_OF_AGES = 6657, FORCE_OF_NATURE = 4401;
  const WARMOGS_ITEM_HEALTH_SHARE = 0.12;
  const JAKSHO_BONUS_RESIST_AMP = 0.30;
  const ROD_OF_AGES_HEALTH_PER_STACK = 10;
  const FORCE_OF_NATURE_STACKED_MR = 70;
  const FLAT_HEALTH_SHARD = 65;
  const SCALING_HEALTH_SHARD = [10, 180];         // level 1 to 18
  const CONDITIONING = { flat: 8, amp: 0.03 };    // from 12 minutes
  const OVERGROWTH = { flat: 45, amp: 0.035 };    // 120 minions absorbed: 3 per 8, then +3.5% max health
  const AFTERSHOCK = { flat: 45, bonusResistShare: 0.75, cap: [80, 150] };

  const MODE_BUILDS = "builds";
  const MODE_NEXT = "next";
  const MAX_LEVEL = 18;
  const DEFAULT_LEVEL = 11;
  const BUILD_SLOTS = 6;
  const OPTION_SLOTS = 2;
  const SHARED_LISTS = ["buildA", "buildB", "core", "options"];
  const DEFAULT_CHAMPION = "Malphite";
  const SERIES_COLORS = ["#2a78d6", "#eb6834"];
  const STORAGE_KEY = "effectiveHp.v1";
  const SAVED_KEY = "effectiveHp.savedComparisons";
  const DATA_VERSION = "2026-12-27c";
  const ARMOR_ICON = "item-icons/1029.png";
  const MAGIC_RESIST_ICON = "item-icons/1033.png";

  const state = {
    champion: null,   // champion key
    level: DEFAULT_LEVEL,
    mode: MODE_BUILDS,
    enemy: "none",    // whose pen the map is drawn for
    physicalShare: 100,   // percent of the damage taken that is physical; the rest is magic
    controlForGold: false,
    buildA: Array(BUILD_SLOTS).fill(""), buildB: Array(BUILD_SLOTS).fill(""),   // item ids; slot 1 is boots
    core: Array(BUILD_SLOTS).fill(""), options: Array(OPTION_SLOTS).fill(""),
    flatHealthShard: false, scalingHealthShard: true, conditioning: false, overgrowth: false, aftershock: false,
    jakshoStacked: true, forceOfNatureStacked: true, rodOfAgesStacks: 10, heartsteelHealth: 200,
    extraHealth: 0, extraArmor: 0,
  };
  let data = null;
  let loadPromise = null;
  let isShown = false;
  let savedMenuOpen = false;

  const element = (id) => document.getElementById(id);
  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
  const formatNumber = (value) => Math.round(value).toLocaleString("en-US");
  const formatChange = (fraction) => `${fraction >= 0 ? "+" : "−"}${Math.abs(fraction * 100).toFixed(0)}%`;
  const byLevel = ([atLevel1, atLevel18], level) => atLevel1 + (atLevel18 - atLevel1) * (level - 1) / (MAX_LEVEL - 1);
  const champion = () => data.champions[state.champion];
  const itemOf = (itemId) => data.items[itemId];
  const heldItems = (itemIds) => itemIds.filter(Boolean);

  // ---------------------------------------------------------------- the math
  // A champion stat at a level, on Riot's stat growth curve.
  function statAtLevel(baseValue, growthPerLevel, level) {
    const levelsGained = level - 1;
    return baseValue + growthPerLevel * levelsGained * (0.7025 + 0.0175 * levelsGained);
  }

  // Everything defensive about the champion holding these items, with the rail's settings.
  function defenses(itemIds) {
    const stats = champion();
    const level = state.level;
    const held = heldItems(itemIds);
    const has = (itemId) => held.includes(itemId);
    const sum = (stat) => held.reduce((total, itemId) => total + itemOf(itemId)[stat], 0);

    const baseHealth = statAtLevel(stats.hp, stats.hp_per_level, level);
    const itemHealth = sum("hp") + (has(ROD_OF_AGES) ? ROD_OF_AGES_HEALTH_PER_STACK * state.rodOfAgesStacks : 0);
    let health = baseHealth + itemHealth + state.extraHealth;
    if (has(WARMOGS)) health += WARMOGS_ITEM_HEALTH_SHARE * itemHealth;
    if (has(HEARTSTEEL)) health += state.heartsteelHealth;
    if (state.flatHealthShard) health += FLAT_HEALTH_SHARD;
    if (state.scalingHealthShard) health += byLevel(SCALING_HEALTH_SHARD, level);
    if (state.overgrowth) health = (health + OVERGROWTH.flat) * (1 + OVERGROWTH.amp);

    function resist(baseResist, bonusFromItems) {
      let bonusResist = bonusFromItems + (state.conditioning ? CONDITIONING.flat : 0);
      if (has(JAKSHO) && state.jakshoStacked) bonusResist *= 1 + JAKSHO_BONUS_RESIST_AMP;
      let total = (baseResist + bonusResist) * (state.conditioning ? 1 + CONDITIONING.amp : 1);
      if (state.aftershock) {
        total += Math.min(AFTERSHOCK.flat + AFTERSHOCK.bonusResistShare * (total - baseResist), byLevel(AFTERSHOCK.cap, level));
      }
      return total;
    }
    const armor = resist(statAtLevel(stats.armor, stats.armor_per_level, level), sum("armor") + state.extraArmor);
    const magicResist = resist(statAtLevel(stats.mr, stats.mr_per_level, level),
      sum("mr") + (has(FORCE_OF_NATURE) && state.forceOfNatureStacked ? FORCE_OF_NATURE_STACKED_MR : 0));
    const flatSpeed = held.reduce((total, itemId) => total + itemOf(itemId).speed[0], 0);
    const percentSpeed = held.reduce((total, itemId) => total + itemOf(itemId).speed[1], 0);
    return { health, baseHealth, bonusHealth: health - baseHealth, armor, magicResist, price: sum("price"), haste: sum("haste"),
      moveSpeed: softCappedMoveSpeed((stats.speed + flatSpeed) * (1 + percentSpeed)) };
  }
  function softCappedMoveSpeed(rawSpeed) {
    if (rawSpeed > 490) return 475 + (rawSpeed - 490) * 0.5;
    return rawSpeed > 415 ? 415 + (rawSpeed - 415) * 0.8 : rawSpeed;
  }

  const giantSlayerAmp = (enemy, bonusHealth) => 1 + enemy.maxGiantSlayer * clamp(bonusHealth / GIANT_SLAYER_FULL_HEALTH, 0, 1);
  const physicalPart = () => state.physicalShare / 100;
  // What reaches the health bar out of 1 damage dealt, by type, after armor, MR, pen and Giant Slayer.
  // build: anything with health, armor, magicResist and bonusHealth.
  function damageTaken(enemy, build) {
    const physical = physicalPart() * giantSlayerAmp(enemy, build.bonusHealth) * 100 / (100 + build.armor * enemy.armorKept);
    const magic = (1 - physicalPart()) * 100 / (100 + build.magicResist * enemy.magicKept);
    return { physical, magic, total: physical + magic };
  }
  // Damage, before armor and MR, it takes to kill, dealt in the chosen physical / magic mix.
  const effectiveHealth = (enemy, build) => build.health / damageTaken(enemy, build).total;
  const pureEffectiveHealth = (health, resist) => health * (100 + resist) / 100;

  // The map has one resist axis. All physical it is armor, all magic it is MR; in between, a build sits at
  // the even armor and MR that would give it the same effective health, so color and lines stay exact.
  const evenBuild = (health, resist, baseHealth) => ({ health, armor: resist, magicResist: resist, bonusHealth: health - baseHealth });
  function resistWhere(isEnough) {   // the lowest resist passing a test that stays passed as resist grows
    let low = -90, high = 4000;
    if (!isEnough(high)) return NaN;
    if (isEnough(low)) return -Infinity;
    for (let step = 0; step < 40; step++) {
      const middle = (low + high) / 2;
      if (isEnough(middle)) high = middle; else low = middle;
    }
    return high;
  }
  const resistForEffectiveHealth = (enemy, target, health, baseHealth) =>
    resistWhere((resist) => effectiveHealth(enemy, evenBuild(health, resist, baseHealth)) >= target);
  function evenResist(enemy, build) {
    if (state.physicalShare === 100) return build.armor;
    if (state.physicalShare === 0) return build.magicResist;
    return resistForEffectiveHealth(enemy, effectiveHealth(enemy, build), build.health, build.health - build.bonusHealth);
  }

  // What COMPARED_GOLD more buys from here in each stat, at the basic components' prices: [[name, effective HP gained]].
  function goldGains(enemy, build) {
    const now = effectiveHealth(enemy, build);
    const bought = (stat) => COMPARED_GOLD / data.gold_per_stat[stat];
    const gains = [["Health", effectiveHealth(enemy, { ...build, health: build.health + bought("hp"), bonusHealth: build.bonusHealth + bought("hp") }) - now]];
    if (state.physicalShare > 0) gains.push(["Armor", effectiveHealth(enemy, { ...build, armor: build.armor + bought("armor") }) - now]);
    if (state.physicalShare < 100) gains.push(["Magic resist", effectiveHealth(enemy, { ...build, magicResist: build.magicResist + bought("mr") }) - now]);
    return gains;
  }
  // The resist at which health and the better resist buy the same. More resist than this: health is the
  // better buy. Less: resist is.
  const balancedResist = (enemy, health, baseHealth) => resistWhere((resist) => {
    const [[, healthGain], ...resistGains] = goldGains(enemy, evenBuild(health, resist, baseHealth));
    return healthGain >= Math.max(...resistGains.map(([, gain]) => gain));
  });

  const enemyItems = (enemy) => [state.physicalShare > 0 && enemy.physical, state.physicalShare < 100 && enemy.magic].filter(Boolean);
  const enemyLabel = (enemy) => enemyItems(enemy).map((item) => item.label).join(" + ") || "No pen";
  const enemyShortLabels = (enemy) => (enemyItems(enemy).length ? enemyItems(enemy).map((item) => item.short) : ["No pen"]);
  const mixText = () => (state.physicalShare === 100 ? "physical" : state.physicalShare === 0 ? "magic" : `${state.physicalShare}% physical`);

  // Buying an item uses up its components, as in the shop: each part is taken from the held items if there,
  // otherwise that part's own parts are looked for. Slots are blanked, so slot 1 stays the boots slot.
  function consumeComponents(heldIds, itemId, consumed) {
    for (const partId of itemOf(itemId)?.from || []) {
      const slot = heldIds.indexOf(partId);
      if (slot >= 0) { heldIds[slot] = ""; consumed.push(partId); } else consumeComponents(heldIds, partId, consumed);
    }
  }
  function coreWithOption(optionId) {
    const itemIds = [...state.core];
    const consumed = [];
    if (optionId) { consumeComponents(itemIds, optionId, consumed); itemIds.push(optionId); }
    return { itemIds, consumed };
  }

  // The two compared builds and what they are measured against.
  function comparison() {
    if (state.mode === MODE_BUILDS) {
      return { baseline: { label: "no items", itemIds: [], ...defenses([]) },
        builds: [["Build A", state.buildA], ["Build B", state.buildB]].map(([label, itemIds], index) =>
          ({ label, itemIds, mark: "AB"[index], color: SERIES_COLORS[index], ...defenses(itemIds) })) };
    }
    return { baseline: { label: "core build", itemIds: state.core, ...defenses(state.core) },
      builds: state.options.map((optionId, index) => {
        const { itemIds } = coreWithOption(optionId);
        return { label: optionId ? itemOf(optionId).name : "(No item)", itemIds, optionId, mark: String(index + 1), color: SERIES_COLORS[index], ...defenses(itemIds) };
      }) };
  }

  // Where a build goes on the map, one point per item in slot order: [{itemId, resist, ...defenses}].
  const mapPoint = (enemy, itemId, build) => ({ itemId, ...build, resist: evenResist(enemy, build) });
  function buildPath(enemy, itemIds) {
    const points = [mapPoint(enemy, null, defenses([]))];
    const soFar = [];
    for (const itemId of heldItems(itemIds)) {
      soFar.push(itemId);
      const next = mapPoint(enemy, itemId, defenses(soFar));
      const previous = points.at(-1);
      if (next.health !== previous.health || Math.abs(next.resist - previous.resist) > 0.01) points.push(next);
    }
    return points;
  }

  // ---------------------------------------------------------------- saved state
  function restoreState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved) for (const key of Object.keys(state)) if (key in saved) state[key] = saved[key];
      return Boolean(saved?.champion);
    } catch (error) { return false; }
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (error) { /* storage unavailable */ }
  }
  function loadSaved() {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVED_KEY) || "[]");
      return Array.isArray(saved) ? saved : [];
    } catch (error) { return []; }
  }
  function storeSaved(savedComparisons) {
    try { localStorage.setItem(SAVED_KEY, JSON.stringify(savedComparisons)); } catch (error) { /* storage unavailable */ }
  }
  // Items gone from the game since the state was saved are dropped.
  function dropUnknownItems() {
    for (const listName of SHARED_LISTS) state[listName] = state[listName].map((itemId) => (itemOf(itemId) ? itemId : ""));
  }

  function applyChampionDefaults(championKey) {
    state.champion = championKey;
    const defaults = data.champions[championKey].default_items;
    for (const listName of ["buildA", "buildB", "core"]) state[listName] = [...defaults];
    state.options = state.options.map(() => "");   // the last champion's next-item options don't carry over
  }

  function changeMode(newMode) {
    if (newMode === state.mode) return;
    if (newMode === MODE_NEXT) state.core = [...state.buildA];   // Build A becomes the core
    else { state.buildA = [...state.core]; state.buildB = [...state.core]; }
    state.mode = newMode;
  }

  // ---------------------------------------------------------------- rail
  const toggleSwitch = (label, stateKey, title = "") =>
    `<label class="toggle"${title ? ` title="${escapeHtml(title)}"` : ""}><input type="checkbox" role="switch" data-ehp-toggle="${stateKey}"${state[stateKey] ? " checked" : ""}>`
    + `<span class="toggle-track" aria-hidden="true"></span><span>${escapeHtml(label)}</span></label>`;
  const slider = (label, stateKey, min, max, step) =>
    `<label class="calc-field"><span class="eyebrow">${escapeHtml(label)}: <output>${state[stateKey]}</output></span>`
    + `<input type="range" min="${min}" max="${max}" step="${step}" value="${state[stateKey]}" data-ehp-slider="${stateKey}"></label>`;

  function renderRail() {
    const selected = new Set((state.mode === MODE_BUILDS ? [...state.buildA, ...state.buildB] : [...state.core, ...state.options]).filter(Boolean));
    const itemControls = [];
    if (selected.has(HEARTSTEEL)) itemControls.push(slider("Heartsteel health gained", "heartsteelHealth", 0, 1000, 10));
    if (selected.has(ROD_OF_AGES)) itemControls.push(slider("Rod of Ages stacks", "rodOfAgesStacks", 0, 10, 1));
    if (selected.has(JAKSHO)) itemControls.push(toggleSwitch("Jak'Sho stacked (+30% bonus armor/MR)", "jakshoStacked"));
    if (selected.has(FORCE_OF_NATURE)) itemControls.push(toggleSwitch("Force of Nature stacked (+70 MR)", "forceOfNatureStacked"));
    const championOptions = Object.entries(data.champions).sort((first, second) => first[1].name.localeCompare(second[1].name))
      .map(([championKey, entry]) => `<option value="${championKey}"${championKey === String(state.champion) ? " selected" : ""}>${escapeHtml(entry.name)}</option>`).join("");
    element("ehp-rail").innerHTML = `
      <label class="calc-field"><span class="eyebrow">Champion</span><select id="ehp-champion">${championOptions}</select></label>
      ${slider("Champion level", "level", 1, MAX_LEVEL, 1)}
      ${itemControls.length ? `<h3 class="calc-group-title">Items</h3>${itemControls.join("")}` : ""}
      <h3 class="calc-group-title">Runes</h3>
      ${toggleSwitch("Health shard (+65)", "flatHealthShard")}
      ${toggleSwitch("Scaling health shard (+10 to 180)", "scalingHealthShard")}
      ${toggleSwitch("Conditioning", "conditioning", "+8 armor and MR, then +3% of both. Active from 12 minutes.")}
      ${toggleSwitch("Overgrowth, 120 minions", "overgrowth", "+45 health, then +3.5% max health.")}
      ${toggleSwitch("Aftershock active", "aftershock", "+45 armor and MR plus 75% of bonus, capped at 80 to 150 by level, for 2.5 s.")}
      <h3 class="calc-group-title">Anything else</h3>
      ${slider("Extra health", "extraHealth", 0, 3000, 50)}
      ${slider("Extra bonus armor", "extraArmor", 0, 300, 5)}
      <span class="calc-hint">For what isn't modelled: champion passives and stacks, buffs, elixirs.</span>`;
  }

  // ---------------------------------------------------------------- builds
  const itemIcon = (itemId) => (itemId ? `<img class="item-icon" src="item-icons/${itemId}.png" alt="" loading="lazy">` : "");
  const statIcon = (path) => `<img class="calc-stat-icon" src="${path}" alt="" aria-hidden="true">`;
  const isBootsSlot = (listName, slot) => listName !== "options" && slot === 0;

  const itemSelect = (listName, slot, itemId) => `<div class="item-picker">
    <button type="button" class="item-clear-button" data-ehp-clear="${listName}" data-slot="${slot}" aria-label="Clear ${listName} item ${slot + 1}" title="Clear slot"${itemId ? "" : " disabled"}><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2L8 8M8 2L2 8"/></svg></button>
    <button type="button" class="item-picker-button" data-ehp-list="${listName}" data-slot="${slot}" aria-haspopup="listbox" aria-expanded="false" aria-label="${listName} item ${slot + 1}">${itemIcon(itemId)}${escapeHtml(itemId ? itemOf(itemId).name : isBootsSlot(listName, slot) ? "(boots slot)" : "—")}</button></div>`;

  function goldComparison(price) {
    const typicalGold = champion().gold_by_level[state.level - 1];
    if (!price || typicalGold === null) return "";
    const difference = price - typicalGold;
    const tooltip = `Build price ${formatNumber(price)} gold vs ${formatNumber(typicalGold)} gold earned by a typical ${champion().name} (${champion().position.toLowerCase()}) on reaching level ${state.level}, the median of ${champion().games} recent Diamond+ games.`;
    return `<span class="calc-gold-warning ${difference > 0 ? "is-over" : "is-under"} tabular" title="${escapeHtml(tooltip)}">${difference > 0 ? "▲" : "▼"} ${formatNumber(Math.abs(difference))} gold ${difference > 0 ? "above" : "below"} a typical lvl ${state.level} ${escapeHtml(champion().name)}</span>`;
  }

  function statBox(build) {
    const stat = (iconPath, text, title) => `<span class="calc-stat" title="${escapeHtml(title)}">${iconPath ? statIcon(iconPath) : ""}${text}</span>`;
    return `<div class="calc-stat-box tabular">
      <div class="calc-stat-line">${stat("stat-icons/health.webp", `${formatNumber(build.health)} HP`, `Health at level ${state.level} (base + items + runes)`)}${stat(ARMOR_ICON, `${build.armor.toFixed(0)} armor`, "Total armor")}${stat(MAGIC_RESIST_ICON, `${build.magicResist.toFixed(0)} MR`, "Total magic resist")}</div>
      <div class="calc-stat-line">${stat("", `<strong>${formatNumber(pureEffectiveHealth(build.health, build.armor))}</strong> EHP physical`, "Effective HP against physical damage with no armor pen")}${stat("", `<strong>${formatNumber(pureEffectiveHealth(build.health, build.magicResist))}</strong> magic`, "Effective HP against magic damage with no magic pen")}</div>
      <div class="calc-stat-line">${stat("stat-icons/ability_haste.webp", `${build.haste} AH`, "Ability haste from items")}${stat("stat-icons/movement_speed.webp", `${build.moveSpeed.toFixed(0)} MS`, "Move speed")}</div>
      <div class="calc-stat-line calc-gold-line">${stat("stat-icons/gold.svg", formatNumber(build.price), "Build price")}${goldComparison(build.price)}</div></div>`;
  }

  function renderBuilds({ baseline, builds }) {
    const slots = (listName) => state[listName].map((itemId, slot) => itemSelect(listName, slot, itemId)).join("");
    if (state.mode === MODE_BUILDS) {
      element("ehp-builds").innerHTML = builds.map((build, index) => {
        const listName = index ? "buildB" : "buildA";
        const otherLetter = index ? "A" : "B";
        return `<div class="calc-build" style="--series:${build.color}"><h3>${build.label} <button type="button" class="calc-text-button" data-ehp-copy="${listName}">(copy over build ${otherLetter})</button></h3>
          <div class="calc-slots">${slots(listName)}</div>${statBox(build)}</div>`;
      }).join("");
      return;
    }
    // Under the lists, one box per option: the core with that item bought. Neither picked yet: just the core.
    const optionBox = (build) => {
      const { consumed } = coreWithOption(build.optionId);
      const detail = build.optionId ? `${formatNumber(itemOf(build.optionId).price)} gold${consumed.length ? ` · replaces ${consumed.map((itemId) => escapeHtml(itemOf(itemId).name)).join(", ")}` : ""}` : "core build as it is";
      return `<div class="calc-build calc-option-summary" style="--series:${build.color}"><h4>${itemIcon(build.optionId)}${escapeHtml(build.label)} <span class="calc-hint tabular">${detail}</span></h4>${statBox(build)}</div>`;
    };
    element("ehp-builds").innerHTML = `<div class="calc-build"><h3>Core build</h3><div class="calc-slots">${slots("core")}</div></div>
      <div class="calc-build"><h3>Next item options</h3><div class="calc-slots">${state.options.map((itemId, slot) =>
        `<div class="calc-option" style="--series:${SERIES_COLORS[slot]}">${itemSelect("options", slot, itemId)}</div>`).join("")}</div></div>
      ${state.options.some(Boolean) ? builds.map(optionBox).join("") : `<div class="calc-build calc-option-summary"><h4>Core build</h4>${statBox(baseline)}</div>`}`;
  }

  // ---------------------------------------------------------------- item list
  // Boots for slot 1; otherwise armor items, then health and MR items, then the rest, components first.
  function pickerColumns(bootsOnly) {
    const entries = Object.entries(data.items).filter(([, item]) => item.boots === bootsOnly)
      .sort((first, second) => (first[1].tier === "final") - (second[1].tier === "final") || first[1].name.localeCompare(second[1].name));
    if (bootsOnly) return [["Boots", entries]];
    return [
      ["Armor", entries.filter(([, item]) => item.armor)],
      ["Health / MR", entries.filter(([, item]) => !item.armor && (item.hp || item.mr))],
      ["No defenses", entries.filter(([, item]) => !item.armor && !item.hp && !item.mr)],
    ];
  }
  function pickerTable(currentId, bootsOnly) {
    const columns = pickerColumns(bootsOnly);
    const statText = (item) => [item.hp && `${item.hp} HP`, item.armor && `${item.armor} armor`, item.mr && `${item.mr} MR`].filter(Boolean).join(", ");
    const cell = (entry) => (entry
      ? `<td class="tier-${entry[1].tier}"><button type="button" role="option" data-ehp-pick="${entry[0]}" aria-selected="${entry[0] === String(currentId)}" title="${escapeHtml(entry[1].name)}: ${statText(entry[1]) || "no defensive stats"} · ${entry[1].price} gold">${itemIcon(entry[0])}${escapeHtml(entry[1].name)}</button></td>`
      : `<td aria-hidden="true"></td>`);
    const rowCount = Math.max(...columns.map(([, entries]) => entries.length));
    return `<div class="item-picker-list ${bootsOnly ? "single-column" : "ehp-picker-list"}" role="listbox"><table>
      <thead><tr>${columns.map(([title]) => `<th>${title}</th>`).join("")}</tr></thead>
      <tbody><tr><td colspan="${columns.length}"><button type="button" role="option" data-ehp-pick="" aria-selected="${!currentId}">— (empty slot)</button></td></tr>
      ${Array.from({ length: rowCount }, (_, rowIndex) => `<tr>${columns.map(([, entries]) => cell(entries[rowIndex])).join("")}</tr>`).join("")}</tbody></table></div>`;
  }
  function closePicker() {
    element("ehp-sheet").querySelectorAll(".item-picker-list").forEach((list) => list.remove());
    element("ehp-sheet").querySelectorAll('.item-picker-button[aria-expanded="true"]').forEach((button) => button.setAttribute("aria-expanded", "false"));
  }
  function openPicker(button) {
    closePicker();
    const { ehpList: listName, slot } = button.dataset;
    button.insertAdjacentHTML("afterend", pickerTable(state[listName][Number(slot)], isBootsSlot(listName, Number(slot))));
    button.setAttribute("aria-expanded", "true");
    const list = button.nextElementSibling;
    if (button.parentElement.getBoundingClientRect().left + list.offsetWidth > document.documentElement.clientWidth - 8) list.classList.add("align-right");
    (list.querySelector('[aria-selected="true"]') || list.querySelector("button")).focus();
  }

  // ---------------------------------------------------------------- saved comparisons
  // Each side's icon: its priciest item the other side lacks, else its priciest item.
  function savedIcons(savedState) {
    const lists = savedState.mode === MODE_BUILDS ? [savedState.buildA, savedState.buildB] : savedState.options.map((optionId) => [optionId]);
    const priciest = (itemIds) => [...itemIds].filter((itemId) => itemOf(itemId)).sort((first, second) => itemOf(second).price - itemOf(first).price)[0] || "";
    return lists.map((itemIds, index) => priciest(itemIds.filter((itemId) => !lists[1 - index].includes(itemId))) || priciest(itemIds));
  }
  function renderSaved() {
    // Only the selected champion's; the index stays the one in the whole list.
    const rows = loadSaved().map((savedState, index) => {
      if (String(savedState.champion) !== String(state.champion)) return "";
      const [firstIcon, secondIcon] = savedIcons(savedState);
      return `<div class="calc-saved-row"><button type="button" role="menuitem" class="ehp-saved-load" data-ehp-load="${index}">${itemIcon(firstIcon)}<span class="calc-saved-versus">vs</span>${itemIcon(secondIcon)}<span>${escapeHtml(data.champions[savedState.champion]?.name || "?")} · lvl ${savedState.level}</span></button>
        <button type="button" class="calc-saved-delete" data-ehp-delete="${index}" aria-label="Delete this saved comparison" title="Delete">×</button></div>`;
    }).join("");
    element("ehp-saved").innerHTML = `<button type="button" class="calc-saved-toggle" id="ehp-saved-toggle" aria-haspopup="menu" aria-expanded="${savedMenuOpen}">Saved comparisons ▾</button>`
      + (savedMenuOpen ? `<div class="calc-saved-menu" role="menu"><button type="button" role="menuitem" class="ehp-saved-save" data-ehp-save>+ Save this comparison</button>${rows || `<p class="calc-saved-empty">Nothing saved for ${escapeHtml(champion().name)} yet.</p>`}</div>` : "");
  }

  // ---------------------------------------------------------------- chart
  const CHART = { width: 820, height: 440, top: 34, bottom: 58, left: 70, mapRight: 590, barsLeft: 612 };
  const CONTOUR_COUNT = 7;
  function niceStep(range, count) {
    const rough = range / count;
    const magnitude = 10 ** Math.floor(Math.log10(rough || 1));
    const scaled = rough / magnitude;
    return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10) * magnitude;
  }

  // Gold control: the cheapest build stays as it is; a dearer one keeps only its gain over the baseline
  // scaled down by how much more it costs.
  function goldScales({ baseline, builds }) {
    const extraGold = builds.map((build) => build.price - baseline.price);
    const cheapestGold = Math.min(...extraGold.filter((gold) => gold > 0));
    if (!state.controlForGold || !Number.isFinite(cheapestGold)) return { scales: builds.map(() => 1), cheapestGold: null };
    return { scales: extraGold.map((gold) => (gold > cheapestGold ? cheapestGold / gold : 1)), cheapestGold };
  }

  // The map's color: one hue, clear at the lowest effective HP and strongest at the highest.
  function heatImage(enemy, xRange, yRange, baseHealth, lowest, highest) {
    const columns = 120, rows = 90;
    const canvas = document.createElement("canvas");
    canvas.width = columns;
    canvas.height = rows;
    const context = canvas.getContext("2d");
    const pixels = context.createImageData(columns, rows);
    for (let row = 0; row < rows; row++) {
      const resist = yRange[1] - (row + 0.5) / rows * (yRange[1] - yRange[0]);
      for (let column = 0; column < columns; column++) {
        const health = xRange[0] + (column + 0.5) / columns * (xRange[1] - xRange[0]);
        const share = (effectiveHealth(enemy, evenBuild(health, resist, baseHealth)) - lowest) / (highest - lowest);
        pixels.data.set([27, 175, 122, Math.round(255 * (0.04 + 0.62 * clamp(share, 0, 1)))], (row * columns + column) * 4);
      }
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL();
  }

  function renderChart(compared) {
    const { baseline, builds } = compared;
    const enemy = ENEMIES.find((candidate) => candidate.key === state.enemy) || ENEMIES[0];
    const { width, height, top, bottom, left, mapRight, barsLeft } = CHART;
    const plotBottom = height - bottom;
    const plotHeight = plotBottom - top;
    const mapWidth = mapRight - left;

    // ---- the map: health across, armor (or MR, or both) up, effective HP as color
    const corePath = state.mode === MODE_NEXT ? buildPath(enemy, state.core) : null;
    const paths = builds.map((build) => (corePath
      ? [corePath.at(-1), ...(build.optionId ? [mapPoint(enemy, build.optionId, defenses(build.itemIds))] : [])] : buildPath(enemy, build.itemIds)));
    const allPoints = [...paths.flat(), ...(corePath || [])];
    const padded = (values, smallestSpan, step) => {
      const low = Math.min(...values), high = Math.max(...values);
      const span = Math.max(high - low, smallestSpan);
      return [Math.max(0, Math.floor((low - span * 0.12) / step) * step), Math.ceil((low + span * 1.2) / step) * step];
    };
    const xRange = padded(allPoints.map((point) => point.health), 800, 100);
    const yRange = padded(allPoints.map((point) => point.resist), 60, 10);
    const xScale = (health) => left + (health - xRange[0]) / (xRange[1] - xRange[0]) * mapWidth;
    const yScale = (resist) => plotBottom - (resist - yRange[0]) / (yRange[1] - yRange[0]) * plotHeight;
    const baseHealth = baseline.baseHealth;
    const mapValue = (health, resist) => effectiveHealth(enemy, evenBuild(health, resist, baseHealth));
    const lowest = mapValue(xRange[0], yRange[0]);
    const highest = mapValue(xRange[1], yRange[1]);

    let axes = "";
    const xStep = niceStep(xRange[1] - xRange[0], 6), yStep = niceStep(yRange[1] - yRange[0], 6);
    for (let health = Math.ceil(xRange[0] / xStep) * xStep; health <= xRange[1]; health += xStep) {
      if (xScale(health) > mapRight - 12) break;   // would run into the bars' labels
      axes += `<text x="${xScale(health).toFixed(1)}" y="${plotBottom + 18}" text-anchor="middle" class="calc-tick">${formatNumber(health)}</text>`;
    }
    for (let armor = Math.ceil(yRange[0] / yStep) * yStep; armor <= yRange[1]; armor += yStep) {
      axes += `<text x="${left - 8}" y="${(yScale(armor) + 4).toFixed(1)}" text-anchor="end" class="calc-tick">${armor}</text>`;
    }

    // Lines of equal effective HP, each labelled where it leaves the map.
    const curve = (armorAtHealth) => Array.from({ length: 81 }, (_, index) => xRange[0] + index / 80 * (xRange[1] - xRange[0]))
      .map((health) => [health, armorAtHealth(health)]).filter(([, armor]) => Number.isFinite(armor) && armor > yRange[0] - 400 && armor < yRange[1] + 400);
    const curvePoints = (points) => points.map(([health, armor]) => `${xScale(health).toFixed(1)},${yScale(armor).toFixed(1)}`).join(" ");
    let contours = "";
    const contourStep = niceStep(highest - lowest, CONTOUR_COUNT);
    for (let value = Math.ceil(lowest / contourStep) * contourStep; value < highest; value += contourStep) {
      const points = curve((health) => resistForEffectiveHealth(enemy, value, health, baseHealth));
      const inside = points.filter(([, armor]) => armor >= yRange[0] && armor <= yRange[1]);
      if (inside.length < 2) continue;
      contours += `<polyline points="${curvePoints(points)}" class="ehp-contour"/>`;
      const [labelHealth, labelArmor] = inside.at(-1);
      const atRightEdge = labelHealth > xRange[1] - (xRange[1] - xRange[0]) * 0.02;
      contours += atRightEdge
        ? `<text x="${mapRight - 5}" y="${clamp(yScale(labelArmor) - 4, top + 12, plotBottom - 4).toFixed(1)}" text-anchor="end" class="ehp-contour-label">${formatNumber(value)}</text>`
        : `<text x="${(xScale(labelHealth) - 4).toFixed(1)}" y="${plotBottom - 5}" text-anchor="end" class="ehp-contour-label">${formatNumber(value)}</text>`;
    }
    // Against Lord Dominik's the line really jumps where Giant Slayer starts and stops growing with bonus
    // health, so it is drawn as separate pieces.
    const slayerStretch = (health) => (enemy.maxGiantSlayer && state.physicalShare ?(health - baseHealth > 0) + (health - baseHealth >= GIANT_SLAYER_FULL_HEALTH) : 0);
    const balancedPoints = curve((health) => balancedResist(enemy, health, baseHealth));
    const balancedLine = [0, 1, 2].map((stretch) => balancedPoints.filter(([health]) => slayerStretch(health) === stretch))
      .filter((points) => points.length > 1).map((points) => `<polyline points="${curvePoints(points)}" class="ehp-balanced"/>`).join("");

    // Build paths: a dot per item, the finished build as a lettered marker. Builds on the same spot sit side by side.
    const finals = paths.map((path) => ({ x: xScale(path.at(-1).health), y: yScale(path.at(-1).resist) }));
    if (Math.hypot(finals[0].x - finals[1].x, finals[0].y - finals[1].y) < 20) {
      const middleX = (finals[0].x + finals[1].x) / 2, middleY = (finals[0].y + finals[1].y) / 2;
      const isFirstLeft = finals[0].x <= finals[1].x;
      finals.forEach((final, index) => { final.x = middleX + ((index === 0) === isFirstLeft ? -10 : 10); final.y = middleY; });
    }
    const pathLine = (path, color, lineWidth) => `<polyline points="${path.map((point) => `${xScale(point.health).toFixed(1)},${yScale(point.resist).toFixed(1)}`).join(" ")}" fill="none" stroke="${color}" stroke-width="${lineWidth}" stroke-linejoin="round"/>`;
    const stepDots = (path, color) => path.slice(1, -1).map((point) => `<circle cx="${xScale(point.health).toFixed(1)}" cy="${yScale(point.resist).toFixed(1)}" r="4" fill="${color}" class="ehp-ring"/>`).join("");
    const start = (corePath || paths[0])[0];
    let marks = corePath ? pathLine(corePath, "var(--ink-2)", 2) + stepDots(corePath, "var(--ink-2)") : "";
    marks += paths.map((path, index) => pathLine(path, builds[index].color, index ? 2 : 3)).join("");   // the first a little wider, so shared stretches show both
    marks += paths.map((path, index) => stepDots(path, builds[index].color)).join("");
    marks += `<circle cx="${xScale(start.health).toFixed(1)}" cy="${yScale(start.resist).toFixed(1)}" r="5" fill="var(--ink-2)" class="ehp-ring"/>`;
    if (corePath) {
      const core = corePath.at(-1);
      marks += `<rect x="${(xScale(core.health) - 6).toFixed(1)}" y="${(yScale(core.resist) - 6).toFixed(1)}" width="12" height="12" rx="2" fill="var(--ink-2)" class="ehp-ring"/>`;
    }
    marks += finals.map((final, index) => `<circle cx="${final.x.toFixed(1)}" cy="${final.y.toFixed(1)}" r="10" fill="${builds[index].color}" class="ehp-ring"/>
      <text x="${final.x.toFixed(1)}" y="${(final.y + 4).toFixed(1)}" text-anchor="middle" class="ehp-mark-letter">${builds[index].mark}</text>`).join("");

    // ---- the bars: each build against the three enemies. Health at the bottom in the build's color, then
    // what armor and MR add, split by how much of the killing damage each one blocked.
    const { scales, cheapestGold } = goldScales(compared);
    const barParts = (barEnemy, build) => {
      const total = effectiveHealth(barEnemy, build);
      const taken = damageTaken(barEnemy, build);
      const blocked = { armor: Math.max(0, total * (physicalPart() - taken.physical)), magic: Math.max(0, total * (1 - physicalPart() - taken.magic)) };
      const healthPart = Math.min(total, build.health);
      const armorShare = blocked.armor + blocked.magic > 0 ? blocked.armor / (blocked.armor + blocked.magic) : 0;
      return { total, healthPart, armorPart: (total - healthPart) * armorShare, magicPart: (total - healthPart) * (1 - armorShare) };
    };
    const groups = ENEMIES.map((barEnemy) => {
      const baselineParts = barParts(barEnemy, baseline);
      return { enemy: barEnemy, baselineValue: baselineParts.total, bars: builds.map((build, index) => {
        const buildParts = barParts(barEnemy, build);
        return { build, ...Object.fromEntries(Object.keys(buildParts).map((part) => [part, baselineParts[part] + (buildParts[part] - baselineParts[part]) * scales[index]])) };
      }) };
    });
    const highestBar = Math.max(...groups.flatMap((group) => [group.baselineValue, ...group.bars.map((bar) => bar.total)]));
    const barScale = (plotHeight - 16) / highestBar;
    const groupGap = 12, barGap = 2;
    const groupWidth = (width - barsLeft - groupGap * (groups.length - 1)) / groups.length;
    const barWidth = (groupWidth - barGap) / 2;
    const barZones = [];
    // Left-aligned: the damage mix control sits right of it (see buildSheetMarkup).
    let bars = `<text x="${barsLeft}" y="${top - 16}" class="calc-bar-title">Effective HP against</text>
      <line x1="${barsLeft - 11}" x2="${barsLeft - 11}" y1="${top}" y2="${plotBottom}" class="calc-bars-divider"/>`;
    groups.forEach((group, groupIndex) => {
      const groupLeft = barsLeft + groupIndex * (groupWidth + groupGap);
      const groupCenter = groupLeft + groupWidth / 2;
      const baselineY = plotBottom - group.baselineValue * barScale;
      group.bars.forEach((bar, barIndex) => {
        const barLeft = groupLeft + barIndex * (barWidth + barGap);
        const barTop = plotBottom - bar.total * barScale;
        const healthTop = plotBottom - bar.healthPart * barScale;
        const armorTop = healthTop - bar.armorPart * barScale;
        const segment = (segmentTop, segmentBottom, fill, label) => (segmentBottom - segmentTop < 1 ? "" :
          `<rect x="${barLeft.toFixed(1)}" y="${segmentTop.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${(segmentBottom - segmentTop).toFixed(1)}" style="fill:${fill}"/>`
          + (segmentBottom - segmentTop >= 13 && Math.abs((segmentTop + segmentBottom) / 2 - baselineY) > 7 ? `<text x="${(barLeft + barWidth / 2).toFixed(1)}" y="${((segmentTop + segmentBottom) / 2 + 3).toFixed(1)}" text-anchor="middle" class="calc-bar-segment-label">${label}</text>` : ""));
        bars += segment(healthTop, plotBottom, bar.build.color, "HP") + segment(armorTop, healthTop - 1, PHYSICAL_COLOR, "Armor") + segment(barTop, armorTop - 1, MAGIC_COLOR, "MR")
          + `<text x="${(barLeft + barWidth / 2).toFixed(1)}" y="${(barTop - 4).toFixed(1)}" text-anchor="middle" class="calc-bar-percent">${formatNumber(bar.total)}</text>`;
        barZones.push({ left: barLeft, right: barLeft + barWidth + barGap, group, bar });
      });
      bars += `<line x1="${groupLeft.toFixed(1)}" x2="${(groupLeft + groupWidth).toFixed(1)}" y1="${baselineY.toFixed(1)}" y2="${baselineY.toFixed(1)}" class="ehp-baseline"/>`
        + enemyItems(group.enemy).map((item, itemIndex, items) =>
          `<image href="item-icons/${item.itemId}.png" x="${(groupCenter - 12 * items.length - (items.length - 1) + itemIndex * 26).toFixed(1)}" y="${plotBottom + 6}" width="24" height="24"/>`).join("")
        + enemyShortLabels(group.enemy).map((shortLabel, line) =>   // one line per item: side by side they don't fit
          `<text x="${groupCenter.toFixed(1)}" y="${plotBottom + (enemyItems(group.enemy).length ? 42 : 22) + line * 12}" text-anchor="middle" class="calc-bar-percent">${shortLabel}</text>`).join("");
    });

    const resistName = state.physicalShare === 100 ? "Armor" : state.physicalShare === 0 ? "Magic resist" : "Armor and MR, evened out";
    const [firstValue, secondValue] = builds.map((build) => effectiveHealth(enemy, build));
    const title = `${champion().name} level ${state.level}: ${builds[0].label} ${formatNumber(firstValue)} EHP, ${builds[1].label} ${formatNumber(secondValue)} (${formatChange(secondValue / firstValue - 1)})`;
    const legendLine = (attributes, text) => `<span class="legend-item"><svg width="22" height="8" aria-hidden="true"><line x1="1" x2="21" y1="4" y2="4" ${attributes}/></svg>${text}</span>`;
    element("ehp-chart-head").innerHTML = `
      <h3 class="calc-chart-title">${escapeHtml(title)}</h3>
      ${cheapestGold ? `<p class="calc-hint">Bars normalised to ${formatNumber(cheapestGold)} gold: the pricier build's gain over ${baseline.label} is scaled down by how much more it costs. The map shows the real builds.</p>` : ""}
      <fieldset class="filter-group ehp-enemy-group"><legend class="eyebrow">Map drawn against</legend><div class="segmented">${ENEMIES.map((candidate) =>
        `<input type="radio" name="ehp-enemy" id="ehp-enemy-${candidate.key}" value="${candidate.key}"${candidate === enemy ? " checked" : ""}><label for="ehp-enemy-${candidate.key}">${enemyLabel(candidate)}</label>`).join("")}</div></fieldset>
      <div class="legend">
        ${builds.map((build) => `<span class="legend-item"><svg width="18" height="4"><rect width="18" height="4" rx="2" fill="${build.color}"/></svg>${escapeHtml(build.label)}</span>`).join("")}
        <span class="legend-item"><svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5" fill="var(--ink-2)"/></svg>No items</span>
        ${legendLine('class="ehp-contour"', "Equal effective HP")}
        ${legendLine('class="ehp-balanced"', `Above: buy HP. Below: buy ${state.physicalShare === 100 ? "armor" : state.physicalShare === 0 ? "MR" : "armor or MR"}.`)}
        ${legendLine('class="ehp-baseline"', `Bars: ${baseline.label}`)}
      </div>`;
    element("ehp-tooltip").hidden = true;
    element("ehp-chart-svg").innerHTML = `
        <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}">
          <defs><clipPath id="ehp-map-clip"><rect x="${left}" y="${top}" width="${mapWidth}" height="${plotHeight}"/></clipPath></defs>
          <image href="${heatImage(enemy, xRange, yRange, baseHealth, lowest, highest)}" x="${left}" y="${top}" width="${mapWidth}" height="${plotHeight}" preserveAspectRatio="none"/>
          <g clip-path="url(#ehp-map-clip)">${contours}${balancedLine}</g>
          <rect x="${left}" y="${top}" width="${mapWidth}" height="${plotHeight}" class="ehp-map-border"/>
          ${axes}
          <text x="${left + mapWidth / 2}" y="${height - 14}" text-anchor="middle" class="calc-axis-label">Health</text>
          <text transform="translate(16, ${top + plotHeight / 2}) rotate(-90)" text-anchor="middle" class="calc-axis-label">${resistName}</text>
          <text x="${left}" y="${top - 16}" class="calc-bar-title">Color and lines: effective HP vs ${mixText()} damage, ${escapeHtml(enemyLabel(enemy))}</text>
          ${marks}
          ${bars}
          <rect x="${left}" y="${top}" width="${width - left}" height="${plotHeight + 48}" fill="transparent" id="ehp-hover-target"/>
        </svg>`;
    wireHover({ baseline, builds, enemy, paths, corePath, finals, barZones, xScale, yScale, xRange, yRange, resistName, mapWidth, plotHeight, plotBottom });
  }

  // Hovering a bar: that build against that enemy. A dot: what that item added. Anywhere else on the map:
  // the health, armor and effective HP there.
  function wireHover({ baseline, builds, enemy, paths, corePath, finals, barZones, xScale, yScale, xRange, yRange, resistName, mapWidth, plotHeight, plotBottom }) {
    const svg = element("ehp-chart-svg").querySelector("svg");
    const tooltip = element("ehp-tooltip");
    const target = element("ehp-hover-target");
    const HOVER_DISTANCE = 13;
    const statLines = (point) => `<p>${formatNumber(point.health)} HP${state.physicalShare > 0 ? ` · ${point.armor.toFixed(0)} armor` : ""}${state.physicalShare < 100 ? ` · ${point.magicResist.toFixed(0)} MR` : ""}</p>`;
    // What the next COMPARED_GOLD buys from here, best first.
    const gainLines = (build) => {
      const now = effectiveHealth(enemy, build);
      return `<p class="calc-hint">Next ${COMPARED_GOLD} gold vs ${escapeHtml(enemyLabel(enemy))}:</p><dl>${goldGains(enemy, build).sort((first, second) => second[1] - first[1])
        .map(([name, gain]) => `<dt>${name}</dt><dd>+${formatNumber(gain)} EHP (${(gain / now * 100).toFixed(1)}%)</dd>`).join("")}</dl>`;
    };
    const spots = [];
    const addPath = (path, label, color, isFinal, finalSpot) => path.forEach((point, index) => {
      const isLast = index === path.length - 1;
      const spot = isLast && isFinal ? finalSpot : { x: xScale(point.health), y: yScale(point.resist) };
      const previous = path[index - 1];
      const value = effectiveHealth(enemy, point);
      let html = `<h4>${color ? `<span style="color:${color}">●</span> ` : ""}${escapeHtml(isLast && isFinal ? label : point.itemId ? itemOf(point.itemId).name : "No items")}</h4>${statLines(point)}`;
      if (previous && point.itemId) {
        const gains = [[point.health - previous.health, "HP"], [point.armor - previous.armor, "armor"], [point.magicResist - previous.magicResist, "MR"]].filter(([gain]) => Math.abs(gain) >= 0.5)
          .map(([gain, unit]) => `${gain > 0 ? "+" : "−"}${formatNumber(Math.abs(gain))} ${unit}`).join(", ");
        const gain = value - effectiveHealth(enemy, previous);
        html += `<p class="calc-hint">${escapeHtml(itemOf(point.itemId).name)}: ${gains}, ${gain >= 0 ? "+" : "−"}${formatNumber(Math.abs(gain))} EHP for ${formatNumber(itemOf(point.itemId).price)} gold</p>`;
      }
      spots.push({ ...spot, reach: isLast && isFinal ? 16 : HOVER_DISTANCE, priority: isLast && isFinal ? 0 : 1,
        html: `${html}<dl>${ENEMIES.map((candidate) => `<dt>vs ${enemyLabel(candidate)}</dt><dd>${formatNumber(effectiveHealth(candidate, point))}</dd>`).join("")}</dl>${isLast && isFinal ? gainLines(point) : ""}` });
    });
    if (corePath) addPath(corePath, "Core build", "", true, { x: xScale(corePath.at(-1).health), y: yScale(corePath.at(-1).resist) });
    paths.forEach((path, index) => addPath(corePath ? path.slice(-1).map((point) => point) : path, builds[index].label, builds[index].color, true, finals[index]));

    const place = (event) => {
      tooltip.hidden = false;
      const frame = tooltip.parentElement.getBoundingClientRect();
      tooltip.style.left = `${clamp(event.clientX - frame.left + 14, 4, Math.max(4, frame.width - tooltip.offsetWidth - 4))}px`;
      tooltip.style.top = `${event.clientY - frame.top + 14}px`;
    };
    target.addEventListener("mousemove", (event) => {
      const box = svg.getBoundingClientRect();
      const svgX = (event.clientX - box.left) / box.width * CHART.width;
      const svgY = (event.clientY - box.top) / box.height * CHART.height;
      if (svgX > CHART.mapRight) {
        const zone = barZones.find((candidate) => svgX >= candidate.left && svgX < candidate.right);
        if (!zone) { tooltip.hidden = true; return; }
        const { group, bar } = zone;
        const slayer = giantSlayerAmp(group.enemy, bar.build.bonusHealth) - 1;
        const resistLine = (name, color, left) => `<dt><span style="color:${color}">●</span> ${name} left</dt><dd>${left.toFixed(0)} (${(left / (100 + left) * 100).toFixed(0)}% less damage)</dd>`;
        const value = effectiveHealth(group.enemy, bar.build);
        tooltip.innerHTML = `<h4><span style="color:${bar.build.color}">●</span> ${escapeHtml(bar.build.label)} vs ${escapeHtml(enemyLabel(group.enemy))}</h4>${statLines(bar.build)}
          <dl>${state.physicalShare > 0 ? resistLine("Armor", PHYSICAL_COLOR, bar.build.armor * group.enemy.armorKept) : ""}
          ${state.physicalShare < 100 ? resistLine("MR", MAGIC_COLOR, bar.build.magicResist * group.enemy.magicKept) : ""}
          ${group.enemy.maxGiantSlayer && state.physicalShare > 0 ? `<dt>Giant Slayer</dt><dd>+${(slayer * 100).toFixed(1)}% physical damage</dd>` : ""}
          <dt>Effective HP</dt><dd>${formatNumber(value)}</dd>
          <dt>vs ${escapeHtml(baseline.label)}</dt><dd>${formatChange(value / group.baselineValue - 1)}</dd>
          ${state.controlForGold ? `<dt>Gold-controlled</dt><dd>${formatNumber(bar.total)}</dd>` : ""}</dl>`;
        place(event);
        return;
      }
      if (svgY > plotBottom) { tooltip.hidden = true; return; }
      const nearest = spots.map((spot) => ({ spot, distance: Math.hypot(spot.x - svgX, spot.y - svgY) }))
        .filter(({ spot, distance }) => distance <= spot.reach).sort((first, second) => first.spot.priority - second.spot.priority || first.distance - second.distance)[0];
      if (nearest) tooltip.innerHTML = nearest.spot.html;
      else {
        const health = xRange[0] + (svgX - CHART.left) / mapWidth * (xRange[1] - xRange[0]);
        const resist = yRange[0] + (plotBottom - svgY) / plotHeight * (yRange[1] - yRange[0]);
        const spot = evenBuild(health, resist, baseline.baseHealth);
        tooltip.innerHTML = `<h4>${formatNumber(effectiveHealth(enemy, spot))} EHP</h4><p>${formatNumber(health)} HP · ${resist.toFixed(0)} ${resistName === "Armor and MR, evened out" ? "armor and MR" : resistName.toLowerCase()}</p>${gainLines(spot)}`;
      }
      place(event);
    });
    target.addEventListener("mouseleave", () => { tooltip.hidden = true; });
  }

  // ---------------------------------------------------------------- page
  // The damage mix: a small button by the bars' title that drops a slider down. It lives outside the
  // redrawn chart, so a drag isn't cut off.
  function renderMix() {
    const share = state.physicalShare;
    element("ehp-mix-button").innerHTML = `<span class="ehp-mix-swatch" style="background:linear-gradient(90deg, ${PHYSICAL_COLOR} ${share}%, ${MAGIC_COLOR} ${share}%)"></span>${share}% ▾`;
    element("ehp-mix-text").innerHTML = `<span style="color:${PHYSICAL_COLOR}">●</span> ${share}% physical <span style="color:${MAGIC_COLOR}">●</span> ${100 - share}% magic`;
    element("ehp-mix-slider").value = share;
    element("ehp-mix-slider").style.setProperty("--physical-share", `${share}%`);
  }
  function setMixOpen(isOpen) {
    element("ehp-mix-panel").hidden = !isOpen;
    element("ehp-mix-button").setAttribute("aria-expanded", String(isOpen));
  }

  function renderSheet() {
    const compared = comparison();
    renderMix();
    element("ehp-sheet").querySelectorAll('input[name="ehp-mode"]').forEach((input) => { input.checked = input.value === state.mode; });
    element("ehp-gold").checked = state.controlForGold;
    renderSaved();
    renderBuilds(compared);
    renderChart(compared);
  }
  function render() {
    renderRail();
    renderSheet();
    saveState();
  }

  function buildSheetMarkup() {
    element("ehp-sheet").innerHTML = `
      <div class="calc-topbar">
        <div class="segmented" role="radiogroup" aria-label="Effective HP mode">
          <input type="radio" name="ehp-mode" id="ehp-mode-builds" value="${MODE_BUILDS}"><label for="ehp-mode-builds">Compare two builds</label>
          <input type="radio" name="ehp-mode" id="ehp-mode-next" value="${MODE_NEXT}"><label for="ehp-mode-next">Compare what item to buy next</label>
        </div>
        <label class="toggle" title="Scale the pricier build's gain down in proportion to how much more it costs, so both are judged at the same gold."><input type="checkbox" id="ehp-gold" role="switch"><span class="toggle-track" aria-hidden="true"></span><span>Control for gold cost</span></label>
        <div class="calc-saved" id="ehp-saved"></div>
      </div>
      <div class="calc-builds" id="ehp-builds"></div>
      <div id="ehp-chart">
        <div id="ehp-chart-head"></div>
        <div class="calc-chart-frame">
          <div id="ehp-chart-svg"></div>
          <div class="ehp-mix">
            <button type="button" id="ehp-mix-button" aria-expanded="false" aria-controls="ehp-mix-panel" title="How much of the damage you take is physical"></button>
            <div class="ehp-mix-panel" id="ehp-mix-panel" hidden><p id="ehp-mix-text"></p><input type="range" id="ehp-mix-slider" min="0" max="100" step="5" aria-label="Percent of damage that is physical"></div>
          </div>
          <div class="tooltip calc-tooltip" id="ehp-tooltip" hidden></div>
        </div>
      </div>
      <p class="sheet-foot">Effective HP is the damage, before armor and MR, it takes to kill you: health × (100 + armor) / 100 for physical, the same with MR for magic, and the two mixed at the share you set. Black Cleaver removes 30% of armor at 5 stacks. Lord Dominik's ignores 35% of armor and deals up to 15% more physical damage as your bonus health reaches ${formatNumber(GIANT_SLAYER_FULL_HEALTH)}. On the magic part, Cryptbloom ignores 30% of MR and Void Staff 40%. In a mix, the map places a build at the even armor and MR that would give it the same effective HP. The dashed line prices health and armor from Ruby Crystal and Cloth Armor. Not counted: shields, healing, Randuin's crit and Steelcaps' attack reductions, Death's Dance, and champion abilities. Item and champion numbers from Riot's patch ${escapeHtml(data.patch)} data.</p>`;
  }

  // Both containers sit inside the damage calculator's section, whose own handlers must not see these events.
  function wireEvents() {
    for (const container of [element("ehp-rail"), element("ehp-sheet")]) {
      container.addEventListener("change", (event) => {
        event.stopPropagation();
        const input = event.target;
        if (input.id === "ehp-champion") { applyChampionDefaults(input.value); selectChampion(champion().name); }
        else if (input.dataset.ehpToggle) state[input.dataset.ehpToggle] = input.checked;
        else if (input.dataset.ehpSlider) state[input.dataset.ehpSlider] = Number(input.value);
        else if (input.name === "ehp-mode") changeMode(input.value);
        else if (input.name === "ehp-enemy") state.enemy = input.value;
        else if (input.id === "ehp-gold") state.controlForGold = input.checked;
        else if (input.id === "ehp-mix-slider") state.physicalShare = Number(input.value);
        else return;
        // A slider's drag already redrew the sheet; redrawing the rail would take the focus off the control.
        if (input.closest("#ehp-rail") && input.id !== "ehp-champion") { renderSheet(); saveState(); } else render();
        if (input.name === "ehp-enemy") element(`ehp-enemy-${state.enemy}`).focus();
      });
      container.addEventListener("input", (event) => {
        event.stopPropagation();
        const input = event.target;
        if (input.id === "ehp-mix-slider") { state.physicalShare = Number(input.value); renderSheet(); return; }
        if (!input.dataset.ehpSlider) return;
        input.previousElementSibling.querySelector("output").textContent = input.value;
        state[input.dataset.ehpSlider] = Number(input.value);
        renderSheet();
      });
    }
    const sheet = element("ehp-sheet");
    sheet.addEventListener("click", (event) => {
      event.stopPropagation();
      const clicked = (selector) => event.target.closest(selector);
      const hadPicker = clicked(".item-picker");
      if (!clicked(".calc-saved") && savedMenuOpen) { savedMenuOpen = false; renderSaved(); }
      if (!hadPicker) closePicker();
      if (clicked("#ehp-mix-button")) { setMixOpen(element("ehp-mix-panel").hidden); return; }
      if (!clicked(".ehp-mix")) setMixOpen(false);
      const loadButton = clicked("[data-ehp-load]"), deleteButton = clicked("[data-ehp-delete]"), copyButton = clicked("[data-ehp-copy]");
      const clearButton = clicked("[data-ehp-clear]"), pick = clicked("[data-ehp-pick]"), pickerButton = clicked(".item-picker-button");
      if (clicked("#ehp-saved-toggle")) { savedMenuOpen = !savedMenuOpen; renderSaved(); } else if (clicked("[data-ehp-save]")) {
        const snapshot = JSON.stringify(state);
        storeSaved([JSON.parse(snapshot), ...loadSaved().filter((savedState) => JSON.stringify(savedState) !== snapshot)]);
        savedMenuOpen = false;
        renderSaved();
      } else if (loadButton) {
        const savedState = loadSaved()[Number(loadButton.dataset.ehpLoad)];
        for (const key of Object.keys(state)) if (key in savedState) state[key] = savedState[key];
        if (state.mode === MODE_BUILDS) state.options = state.options.map(() => "");   // left over when it was saved, unseen
        dropUnknownItems();
        savedMenuOpen = false;
        render();
      } else if (deleteButton) {
        storeSaved(loadSaved().filter((_, index) => index !== Number(deleteButton.dataset.ehpDelete)));
        renderSaved();
      } else if (copyButton) {
        const source = copyButton.dataset.ehpCopy;
        state[source === "buildA" ? "buildB" : "buildA"] = [...state[source]];
        render();
      } else if (clearButton) {
        state[clearButton.dataset.ehpClear][Number(clearButton.dataset.slot)] = "";
        render();
      } else if (pick) {
        const button = pick.closest(".item-picker").querySelector(".item-picker-button");
        const { ehpList: listName, slot } = button.dataset;
        state[listName][Number(slot)] = pick.dataset.ehpPick ? Number(pick.dataset.ehpPick) : "";
        render();
        sheet.querySelector(`.item-picker-button[data-ehp-list="${listName}"][data-slot="${slot}"]`)?.focus();
      } else if (pickerButton) {
        if (pickerButton.getAttribute("aria-expanded") === "true") closePicker(); else openPicker(pickerButton);
      }
    });
    sheet.addEventListener("keydown", (event) => {
      const list = event.target.closest(".item-picker-list");
      if (!list) return;
      event.stopPropagation();
      if (event.key === "Escape") { const button = list.previousElementSibling; closePicker(); button.focus(); return; }
      const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
      if (!move) return;
      event.preventDefault();
      const rows = [...list.querySelectorAll("tbody tr")];
      const cell = event.target.closest("td");
      let rowIndex = rows.indexOf(cell.parentElement), columnIndex = cell.cellIndex;
      for (let attempt = 0; attempt < rows.length; attempt++) {
        rowIndex = clamp(rowIndex + move[0], 0, rows.length - 1);
        columnIndex = clamp(columnIndex + move[1], 0, 2);
        const next = rows[rowIndex].cells[Math.min(columnIndex, rows[rowIndex].cells.length - 1)]?.querySelector("button");
        if (next) { next.focus(); return; }
        if (!move[0]) return;
      }
    });
    document.addEventListener("click", () => {
      if (!isShown) return;
      closePicker();
      setMixOpen(false);
      if (savedMenuOpen) { savedMenuOpen = false; renderSaved(); }
    });
  }

  function loadData() {
    if (!loadPromise) {
      loadPromise = fetch(`ehp-data.json?v=${DATA_VERSION}`).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }).then((json) => {
        data = json;
        buildSheetMarkup();
        dropUnknownItems();
        wireEvents();
      }).catch((error) => { loadPromise = null; throw error; });
    }
    return loadPromise;
  }

  const hadSavedState = restoreState();
  window.effectiveHp = {
    async show(preferredChampionName) {
      if (isShown) return;
      isShown = true;
      element("ehp-sheet").hidden = false;
      if (!data) element("ehp-sheet").innerHTML = `<p class="loading">Loading item data…</p>`;
      try {
        await loadData();
      } catch (error) {
        element("ehp-sheet").innerHTML = `<p class="loading">Couldn't load the item data (${escapeHtml(error.message)}). Reload the page to try again.</p>`;
        isShown = false;
        return;
      }
      if (!data.champions[state.champion]) {
        const keyByName = (name) => Object.keys(data.champions).find((championKey) => data.champions[championKey].name === name);
        applyChampionDefaults((hadSavedState && keyByName(preferredChampionName)) || keyByName(DEFAULT_CHAMPION));
      }
      if (isShown) render();
    },
    hide() { isShown = false; },
    // The damage calculator and this one share the champion, the item lists and which comparison is open.
    // calculator.js moves them across whenever one of the two is left; items travel as Data Dragon ids.
    loadData: () => loadData().then(() => data),
    shared() {
      if (!data?.champions[state.champion]) return null;
      return { championName: champion().name, usualRole: champion().position, mode: state.mode, ...Object.fromEntries(SHARED_LISTS.map((listName) => [listName, [...state[listName]]])) };
    },
    // The role a champion is usually played in, by name.
    positionOf: (name) => Object.values(data?.champions || {}).find((entry) => championNameKey(entry.name) === championNameKey(name))?.position,
    receive(shared) {
      const championKey = data && Object.keys(data.champions).find((key) => championNameKey(data.champions[key].name) === championNameKey(shared.championName));
      if (!championKey) return;
      state.champion = championKey;
      state.mode = shared.mode;
      for (const listName of SHARED_LISTS) state[listName] = [...shared[listName]];
      dropUnknownItems();
      saveState();
    },
    // For checks from the console.
    math: { defenses, effectiveHealth, evenResist, evenBuild, balancedResist, goldGains, ENEMIES, state },
  };
})();
