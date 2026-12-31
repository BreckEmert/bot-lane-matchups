"use strict";
// Ability order on the Runes + Starting Items page: four tracks (Q W E R) over levels 1-18, with the order that
// adds the most win chance in gold. Reads skill-orders.json (pipeline/export_skills.py). Clicking a skill forces
// that point and redraws the best way on from there.
// Shares formatInteger, formatPercent, formatSigned and escapeHtml with index.html.
(() => {
  const DATA_URL = "skill-orders.json?v=2026-12-30a";
  const SKILLS = ["Q", "W", "E", "R"];
  const MAX_LEVEL = 18;
  const MAX_BASIC_RANK = 5;
  const ULTIMATE_LEVELS = [6, 11, 16];
  const INTERVAL_Z = 1.645;
  // The gold path leaves a well-tested choice for a rarer one only if it is still ahead after taking off half a
  // standard deviation at every step (about 70% sure), so it doesn't chase noise.
  const CAUTION = 0.5;
  // Geometry of the tracks, in the SVG's own units.
  const LABEL_WIDTH = 26;
  const COLUMN_WIDTH = 35;
  const HEADER_HEIGHT = 20;
  const ROW_HEIGHT = 34;
  const CHART_WIDTH = LABEL_WIDTH + MAX_LEVEL * COLUMN_WIDTH;
  const CHART_HEIGHT = HEADER_HEIGHT + SKILLS.length * ROW_HEIGHT;

  let skillData = null;
  let loadPromise = null;
  let shownPage = "";      // which role and champion `forcedOrder` belongs to
  let forcedOrder = "";    // the skills clicked so far, from level 1

  function load() {
    if (!loadPromise) {
      loadPromise = fetch(DATA_URL).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }).then((json) => { skillData = json; }).catch((error) => console.warn("skill-orders.json didn't load; no ability order", error));
    }
    return loadPromise;
  }

  // ---------------------------------------------------------------- paths
  const spotAfter = (order) => SKILLS.map((skill) => skill + [...order].filter((spent) => spent === skill).length).join("");
  const rankIn = (order, skill) => [...order].filter((spent) => spent === skill).length;
  // A choice is [games], or [games, advantage, 90% half-width] where enough players differ to measure it.
  const isMeasured = (choice) => choice.length === 3;
  const mostPicked = (spot) => Object.keys(spot).reduce((best, skill) => (spot[skill][0] > spot[best][0] ? skill : best));

  // Past what the data reaches: the ultimate when it is due, else the basic skill closest to maxed.
  function ruleOfThumb(order) {
    if (ULTIMATE_LEVELS.includes(order.length + 1) && rankIn(order, "R") < ULTIMATE_LEVELS.length) return "R";
    const open = ["Q", "W", "E"].filter((skill) => rankIn(order, skill) < MAX_BASIC_RANK);
    return open.length ? open.reduce((best, skill) => (rankIn(order, skill) > rankIn(order, best) ? skill : best)) : null;
  }

  // The order from `order` on that adds the most, found from the last level backwards:
  // { order, value, variance, score }, value in points of win rate over the usual mix of choices.
  function bestFrom(page, order, memo) {
    if (order.length >= MAX_LEVEL) return { order, value: 0, variance: 0, score: 0 };
    const key = spotAfter(order);
    let best = memo.get(key);
    if (!best) {
      const spot = page.spots[key];
      let candidates;
      if (!spot) candidates = [[ruleOfThumb(order), null]];
      else {
        const measured = Object.entries(spot).filter(([, choice]) => isMeasured(choice));
        candidates = measured.length ? measured : [[mostPicked(spot), null]];
      }
      for (const [skill, choice] of candidates) {
        if (!skill) { best = { rest: "", value: 0, variance: 0, score: 0 }; break; }
        const after = bestFrom(page, order + skill, memo);
        const advantage = choice ? choice[1] : 0;
        const deviation = choice ? choice[2] / INTERVAL_Z : 0;
        const score = advantage - CAUTION * deviation + after.score;
        if (!best || score > best.score) {
          best = { rest: skill + after.order.slice(order.length + 1), value: advantage + after.value, variance: deviation ** 2 + after.variance, score };
        }
      }
      memo.set(key, best);
    }
    return { ...best, order: order + best.rest };
  }

  // What a given order adds: { value, variance }.
  function valueOf(page, order) {
    let value = 0;
    let variance = 0;
    for (let level = 0; level < order.length; level += 1) {
      const choice = (page.spots[spotAfter(order.slice(0, level))] || {})[order[level]];
      if (choice && isMeasured(choice)) { value += choice[1]; variance += (choice[2] / INTERVAL_Z) ** 2; }
    }
    return { value, variance };
  }

  function usualOrder(page) {
    let order = "";
    while (order.length < MAX_LEVEL) {
      const spot = page.spots[spotAfter(order)];
      const skill = spot ? mostPicked(spot) : ruleOfThumb(order);
      if (!skill) break;
      order += skill;
    }
    return order;
  }

  // "Q > W > E": the order the basic skills are maxed in.
  function maxOrder(order) {
    const maxedAt = (skill) => {
      const position = [...order].map((spent, index) => [spent, index]).filter(([spent]) => spent === skill)[MAX_BASIC_RANK - 1];
      return position ? position[1] : MAX_LEVEL + MAX_BASIC_RANK - rankIn(order, skill);
    };
    return ["Q", "W", "E"].sort((first, second) => maxedAt(first) - maxedAt(second)).join(" > ");
  }

  // ---------------------------------------------------------------- drawing
  const columnX = (levelIndex) => LABEL_WIDTH + (levelIndex + 0.5) * COLUMN_WIDTH;
  const rowY = (skill) => HEADER_HEIGHT + (SKILLS.indexOf(skill) + 0.5) * ROW_HEIGHT;

  // A smooth ribbon through the chosen skill at every level: flat at each point, curving in between. An ultimate
  // taken on time (6, 11, 16) stands alone: the ribbon stops before it and starts again after it, and the round
  // line caps make it a circle as wide as the ribbon. Taken at any other level it is part of the ribbon.
  function ribbon(order) {
    const isUltimateOnTime = (levelIndex) => order[levelIndex] === "R" && ULTIMATE_LEVELS.includes(levelIndex + 1);
    return [...order].map((skill, levelIndex) => {
      const x = columnX(levelIndex);
      const y = rowY(skill);
      // "l 0 0" gives a point its own caps, so it is drawn even when nothing joins it.
      if (!levelIndex || isUltimateOnTime(levelIndex) || isUltimateOnTime(levelIndex - 1)) return `M ${x} ${y} l 0 0`;
      const middle = (columnX(levelIndex - 1) + x) / 2;
      return `C ${middle} ${rowY(order[levelIndex - 1])}, ${middle} ${y}, ${x} ${y}`;
    }).join(" ");
  }

  const ordinal = (rank) => ["1st", "2nd", "3rd", "4th", "5th", "6th"][rank - 1] || `${rank}th`;
  const rangeText = (value, variance) => {
    const halfWidth = INTERVAL_Z * Math.sqrt(variance);
    return `${formatSigned(value - halfWidth, 1)} to ${formatSigned(value + halfWidth, 1)}`;
  };

  function cellHtml(page, order, levelIndex, skill) {
    const before = order.slice(0, levelIndex);
    const spot = page.spots[spotAfter(before)] || {};
    const choice = spot[skill];
    const isChosen = order[levelIndex] === skill;
    const style = `left:${100 * (LABEL_WIDTH + levelIndex * COLUMN_WIDTH) / CHART_WIDTH}%;top:${HEADER_HEIGHT + SKILLS.indexOf(skill) * ROW_HEIGHT}px`;
    if (!choice || (!isChosen && choice[0] < skillData.min_choice_games)) {
      return isChosen ? `<span class="skill-cell is-chosen" style="${style}"><i></i></span>` : "";
    }
    const spotGames = Object.values(spot).reduce((total, option) => total + option[0], 0);
    const tip = `${skill} at level ${levelIndex + 1} (${ordinal(rankIn(before, skill) + 1)} point): ${isMeasured(choice)
      ? `${formatSigned(choice[1], 2)} pp win chance against the average choice here (90% range ${formatSigned(choice[1] - choice[2], 1)} to ${formatSigned(choice[1] + choice[2], 1)})`
      : "too few players do anything else to measure"}. Taken in ${formatPercent(choice[0] / spotGames, choice[0] / spotGames < 0.1 ? 1 : 0)} of ${formatInteger(spotGames)} games.`;
    const verdictClass = !isMeasured(choice) ? "" : choice[1] - choice[2] > 0 ? " is-better" : choice[1] + choice[2] < 0 ? " is-worse" : "";
    const text = isMeasured(choice) ? `<span>${formatSigned(choice[1], 1)}</span>` : isChosen ? "<i></i>" : "·";
    return `<button type="button" class="skill-cell${isChosen ? " is-chosen" : ""}${verdictClass}" data-skill-level="${levelIndex}" data-skill="${skill}" style="${style}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}" aria-pressed="${isChosen}">${text}</button>`;
  }

  // The section's HTML, or "" when this champion has no page.
  function sectionHtml(role, championId) {
    const page = skillData && (skillData.positions[role] || {})[championId];
    if (!page) return "";
    if (shownPage !== `${role} ${championId}`) { shownPage = `${role} ${championId}`; forcedOrder = ""; }
    const forced = valueOf(page, forcedOrder);
    const best = bestFrom(page, forcedOrder, new Map());
    const usual = usualOrder(page);
    const usualValue = valueOf(page, usual);
    const total = { value: forced.value + best.value, variance: forced.variance + best.variance };
    const sameAsUsual = best.order === usual;
    const tracks = SKILLS.map((skill) => `<rect x="0" y="${rowY(skill) - ROW_HEIGHT / 2 + 2}" width="${CHART_WIDTH}" height="${ROW_HEIGHT - 4}" rx="6" class="skill-track"/>
      <text x="${LABEL_WIDTH / 2}" y="${rowY(skill) + 5}" class="skill-letter">${skill}</text>`).join("");
    const levels = Array.from({ length: MAX_LEVEL }, (_, levelIndex) => `<text x="${columnX(levelIndex)}" y="13" class="skill-level">${levelIndex + 1}</text>`).join("");
    const cells = Array.from({ length: MAX_LEVEL }, (_, levelIndex) => SKILLS.map((skill) => cellHtml(page, best.order, levelIndex, skill)).join("")).join("");
    const pathName = forcedOrder ? "Your picks, then the best way on" : "Best order";
    return `<div><h3 class="loadout-section-title">Ability order</h3>
        <p class="loadout-section-note">Each number is the win chance (pp) that point adds over the average choice of players at the same level with the same points. Click a skill to force it and see the best way on.</p></div>
      <div class="skill-order">
        <div class="skill-order-summary">
          <span class="legend-item"><svg width="30" height="12" aria-hidden="true"><path d="M 5 6 L 25 6" class="skill-ribbon" style="stroke-width: 10"/></svg><span>${pathName}: <b>${maxOrder(best.order)}</b>, ${formatSigned(total.value, 1)} pp</span> <span class="interval-text">${rangeText(total.value, total.variance)}</span></span>
          ${sameAsUsual ? `<span class="legend-item">Same as the usual order</span>`
    : `<span class="legend-item"><svg width="30" height="12" aria-hidden="true"><path d="M 2 6 L 28 6" class="skill-usual"/></svg><span>Usual order: <b>${maxOrder(usual)}</b>, ${formatSigned(usualValue.value, 1)} pp</span></span>`}
          ${forcedOrder ? `<button type="button" class="skill-reset" data-skill-reset>Reset</button>` : ""}
        </div>
        <div class="skill-scroll"><div class="skill-chart" style="height: ${CHART_HEIGHT}px">
          <svg viewBox="0 0 ${CHART_WIDTH} ${CHART_HEIGHT}" preserveAspectRatio="none" width="100%" height="${CHART_HEIGHT}" aria-hidden="true">
            ${tracks}${levels}
            <path d="${ribbon(best.order)}" class="skill-ribbon"/>
            ${sameAsUsual ? "" : `<path d="${ribbon(usual)}" class="skill-usual"/>`}
          </svg>
          ${cells}
        </div></div>
      </div>
      <p class="loadout-section-note">From ${formatInteger(page.games)} games with a timeline. A dot means nearly everyone agrees, so there is nothing to compare. Blue and red are choices whose 90% range stays above or below zero. Most differences are small, and putting a skill off usually means taking it later, not never. This is always win chance, whichever measure is picked.</p>`;
  }

  // Handles a click inside the page; true when it changed the path.
  function handleClick(target) {
    if (target.closest("[data-skill-reset]")) { forcedOrder = ""; return true; }
    const cell = target.closest("[data-skill-level]");
    if (!cell) return false;
    const [role, championId] = shownPage.split(" ");
    const page = skillData.positions[role][championId];
    const levelIndex = Number(cell.dataset.skillLevel);
    forcedOrder = bestFrom(page, forcedOrder, new Map()).order.slice(0, levelIndex) + cell.dataset.skill;
    return true;
  }

  window.skillOrders = { load, sectionHtml, handleClick };
})();
