"use strict";
// Champion kits as data: the rules for turning champion-kits.json (one entry per champion, written in
// champion-kits/<Champion>.json and bundled by pipeline/build_kits.py) into the hits of a combo.
// calculator.js asks for the hits of each typed action and adds items, runes and resistances itself.
// The format is documented in docs/KITS.md. Also loaded by pipeline/check_kits.js in Node.
(() => {
  const SLOTS = ["Q", "W", "E", "R"];
  const ATTACK = "A";
  const MAX_LEVEL = 18;
  // amount field -> the stat it is a percent of
  const STAT_SCALINGS = {
    ap: "ap", ad: "totalAd", bonusAd: "bonusAd", ownMax: "ownMaxHealth", ownBonusHp: "ownBonusHealth", ownArmor: "armor", ownBonusArmor: "bonusArmor",
    ownMr: "magicResist", ownBonusMr: "bonusMagicResist", ownMana: "maxMana", ownBonusMana: "bonusMana",
  };
  // amount field -> the share of the target's health it is a percent of; <field>PerAp etc. add percent per 100 of a stat
  const TARGET_SCALINGS = {
    targetMax: (state) => state.targetMaxHealth,
    targetMissing: (state) => state.targetMaxHealth * state.targetMissingShare,
    targetCurrent: (state) => state.targetMaxHealth * (1 - state.targetMissingShare),
  };
  const PER_HUNDRED = { PerAp: "ap", PerAd: "totalAd", PerBonusAd: "bonusAd", PerOwnBonusHp: "ownBonusHealth",
    PerOwnBonusArmor: "bonusArmor", PerOwnBonusMr: "bonusMagicResist" };
  const PERCENT_EFFECTS = ["damage", "attackDamage", "abilityDamage", "armorPen", "magicPen", "armorShred", "mrShred", "critChance", "critDamage"];
  const FLAT_EFFECTS = ["bonusAd", "ap", "attackSpeed", "bonusArmor", "bonusMr"];
  const usesTarget = (kit, prefix) => JSON.stringify(kit).includes(`"${prefix}`);

  const list = (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);

  // "60/90/120", "13 to 30" (level 1 to 18), a number or a list, at this rank (or level).
  function valueAt(value, rank, level) {
    if (typeof value === "number") return value;
    if (typeof value === "string") {
      const range = value.match(/^\s*(-?[\d.]+)\s+to\s+(-?[\d.]+)\s*$/);
      if (range) return Number(range[1]) + (Number(range[2]) - Number(range[1])) * (level - 1) / (MAX_LEVEL - 1);
      value = value.split("/").map(Number);
    }
    const index = value.length === MAX_LEVEL ? level : rank;
    return value[Math.min(Math.max(index, 1), value.length) - 1];
  }

  // An amount: a plain value, or { base, level, ap, ad, bonusAd, targetMax, targetMaxPerAp, ... }.
  function amountAt(amount, rank, state) {
    if (typeof amount !== "object" || Array.isArray(amount)) return valueAt(amount, rank, state.level);
    let total = 0;
    for (const field of ["base", "level"]) if (amount[field] !== undefined) total += valueAt(amount[field], rank, state.level);
    for (const [field, stat] of Object.entries(STAT_SCALINGS)) {
      if (amount[field] !== undefined) total += valueAt(amount[field], rank, state.level) / 100 * state[stat];
    }
    if (amount.attackSpeed !== undefined) total += valueAt(amount.attackSpeed, rank, state.level) * state.bonusAttackSpeed;
    // Percent of AD per 100% crit chance, and per 100% bonus attack speed (Jhin's passive).
    if (amount.adPerCrit !== undefined) total += valueAt(amount.adPerCrit, rank, state.level) / 100 * state.totalAd * (state.critChance || 0);
    if (amount.adPerAttackSpeed !== undefined) total += valueAt(amount.adPerAttackSpeed, rank, state.level) / 100 * state.totalAd * state.bonusAttackSpeed;
    for (const [field, healthOf] of Object.entries(TARGET_SCALINGS)) {
      let percent = amount[field] === undefined ? 0 : valueAt(amount[field], rank, state.level);
      for (const [suffix, stat] of Object.entries(PER_HUNDRED)) {
        if (amount[field + suffix] !== undefined) percent += valueAt(amount[field + suffix], rank, state.level) * state[stat] / 100;
      }
      if (percent) total += percent / 100 * healthOf(state);
    }
    return total;
  }

  // Which of Q W E R a row's rank follows, or "level".
  const rankSourceOf = (key, row) => row.rank || (SLOTS.includes(key) ? key : "level");
  const rankOf = (source, run) => (source === "level" ? run.level : run.ranks[source] || 0);
  // Q W E R cast by a combo token (a form's own key, "N", counts as the slot its rank follows).
  const slotOf = (kit, token) => (SLOTS.includes(token) ? token : kit.rows[token]?.rank || token);

  // One combo about to be played. values: option id -> number.
  function start(kit, combo, ranks, level, values) {
    return { kit, combo, ranks, level, values };
  }
  const isAttack = (run, position) => run.combo[position] === ATTACK || Boolean(run.kit.rows[rowKeyAt(run, position)]?.attack);
  const isCast = (run, position) => run.combo[position] !== ATTACK && rankOf(slotOf(run.kit, run.combo[position]), run) > 0;
  // names: "A" (any attack hit), "ability" (any ranked cast), or keys: the played key (a form's own key, not the
  // slot it shares, so cannon W and hammer W stay apart) or the row a recast plays.
  function matches(run, position, names) {
    const token = run.combo[position];
    return list(names).some((name) => (name === ATTACK ? isAttack(run, position)
      : isCast(run, position) && (name === "ability" || name === token || name === rowKeyAt(run, position))));
  }
  const countBefore = (run, position, names) => {
    let count = 0;
    for (let earlier = 0; earlier < position; earlier++) if (matches(run, earlier, names)) count += 1;
    return count;
  };

  // The row a cast plays: `recasts` cycles through rows on repeated casts.
  function rowKeyAt(run, position) {
    const token = run.combo[position];
    const cycle = run.kit.recasts?.[token];
    if (!cycle) return token;
    const castIndex = run.combo.slice(0, position).filter((earlierToken) => earlierToken === token).length;
    return cycle[castIndex % cycle.length];
  }

  // An option's value, or a counter's stacks as this action lands (hits before it have added theirs).
  function numberOf(run, reference, position) {
    if (typeof reference === "number") return reference;
    const counter = run.kit.counters?.[reference];
    if (!counter) return run.values[reference] ?? 0;
    // max: a number, values per rank of the counter's `rank` slot, or an option's id.
    const max = typeof counter.max === "string" && !/^[\d./]+$/.test(counter.max) ? numberOf(run, counter.max, position)
      : valueAt(counter.max, counter.rank ? rankOf(counter.rank, run) : run.level, run.level);
    let stacks = counter.start === undefined ? 0 : numberOf(run, counter.start, position);
    for (let earlier = 0; earlier < position; earlier++) {
      if (counter.spentBy && matches(run, earlier, counter.spentBy)) stacks = 0;
      if (matches(run, earlier, counter.on)) stacks = Math.min(stacks + (counter.gain?.[run.combo[earlier]] ?? 1), max);
    }
    return Math.min(stacks, max);
  }
  // "bleed" holds above 0; "bleed>=4" from 4 stacks on.
  function referenceHolds(run, reference, position) {
    const [name, threshold] = String(reference).split(">=");
    const value = numberOf(run, name, position);
    return threshold === undefined ? value > 0 : value >= Number(threshold);
  }
  const conditionHolds = (run, rule, position) => list(rule.if).every((reference) => referenceHolds(run, reference, position))
    && list(rule.unless).every((reference) => !referenceHolds(run, reference, position));

  // ---------------------------------------------------------------- buffs
  function buffIsActive(run, buff, position) {
    if (!conditionHolds(run, buff, position)) return false;
    const from = list(buff.from ?? "start");
    if (from.includes("start")) return true;
    // Active after the cast; "including" also covers the cast itself.
    let lastCast = -1;
    for (let earlier = 0; earlier < position + (buff.including ? 1 : 0); earlier++) if (matches(run, earlier, from)) lastCast = earlier;
    if (lastCast < 0) return false;
    if (buff.attacks === undefined) return true;
    let attacksSince = 0;
    for (let later = lastCast + 1; later < position; later++) if (isAttack(run, later)) attacksSince += 1;
    return attacksSince < buff.attacks;
  }
  // The summed effects of every buff active as this action lands. Percents are fractions; damage amps multiply.
  function buffsAt(run, position, state) {
    const totals = { damage: 1, attackDamage: 1, abilityDamage: 1, damageByKey: {} };
    for (const effect of [...PERCENT_EFFECTS, ...FLAT_EFFECTS]) totals[effect] ??= 0;
    for (const buff of run.kit.buffs || []) {
      if (!buffIsActive(run, buff, position)) continue;
      const source = buff.rank || list(buff.from).find((name) => SLOTS.includes(name)) || "level";
      const rank = rankOf(source, run);
      if (rank <= 0) continue;
      const times = buff.times === undefined ? 1 : numberOf(run, buff.times, position);
      for (const effect of FLAT_EFFECTS) if (buff[effect] !== undefined) totals[effect] += amountAt(buff[effect], rank, state) * times;
      for (const effect of PERCENT_EFFECTS) {
        if (buff[effect] === undefined) continue;
        const share = amountAt(buff[effect], rank, state) * times / 100;
        if (effect === "damage" && buff.only) for (const key of list(buff.only)) totals.damageByKey[key] = (totals.damageByKey[key] ?? 1) * (1 + share);
        else if (["damage", "attackDamage", "abilityDamage"].includes(effect)) totals[effect] *= 1 + share;
        else if (["armorPen", "magicPen", "armorShred", "mrShred"].includes(effect)) totals[effect] = 1 - (1 - totals[effect]) * (1 - share);
        else totals[effect] += share;
      }
    }
    return totals;
  }

  // ---------------------------------------------------------------- hits
  // One row's hit: { key, label, type, damage, count, isAttack } or null when it doesn't apply.
  function rowHit(run, key, position, state, buffs) {
    const row = run.kit.rows[key];
    if (!row || !conditionHolds(run, row, position)) return null;
    const rank = rankOf(rankSourceOf(key, row), run);
    if (rank <= 0) return null;
    const count = row.times === undefined ? 1 : numberOf(run, row.times, position);
    if (!count) return null;
    // atLeast: the minimum one hit deals ("20% of current health, at least 80").
    let damage = Math.max(amountAt(row, rank, state), row.atLeast === undefined ? -Infinity : amountAt(row.atLeast, rank, state)) * count;
    if (!damage) return null;   // a row with no numbers only names a cast (a form's utility ability)
    const notes = [];
    for (const amp of list(row.amp)) {
      // less: steps that don't count ("each hit after the first" is by: hits, less: 1).
      const steps = Math.max(numberOf(run, amp.by, position) - (amp.less || 0), 0);
      if (!steps) continue;
      const multiplier = 1 + amountAt(amp.each, rank, state) * steps / 100;
      damage *= multiplier;
      notes.push(`×${Number(multiplier.toPrecision(4))}`);
    }
    // "up to +X% on low health": grows with missing health until fullAt percent is missing.
    if (row.missingAmp) {
      const share = Math.min(state.targetMissingShare / ((row.missingAmp.fullAt ?? 100) / 100), 1);
      if (share > 0) {
        const multiplier = 1 + amountAt(row.missingAmp.max, rank, state) / 100 * share;
        damage *= multiplier;
        notes.push(`missing health ×${Number(multiplier.toPrecision(4))}`);
      }
    }
    if (row.crits) damage *= 1 + (state.critExpectation - 1) * (row.crits === true ? 1 : row.crits);
    if (row.perCrit) damage *= 1 + amountAt(row.perCrit, rank, state) / 100 * state.critChance;
    damage *= buffs.damage * (buffs.damageByKey[key] ?? 1) * (row.attack ? buffs.attackDamage : buffs.abilityDamage);
    const rankText = rankSourceOf(key, row) === "level" ? "" : ` (rank ${rank})`;
    const countText = count === 1 ? "" : ` ×${Number(count.toPrecision(6))}`;
    return { key, type: row.type, damage, count, attackHits: row.attack === true ? 1 : row.attack || 0,
      label: `${row.label || key}${rankText}${countText}${notes.length ? ` (${notes.join(", ")})` : ""}` };
  }

  function triggerFires(run, trigger, position) {
    const trigger_with = trigger.with ?? ATTACK;
    if (!matches(run, position, trigger_with) || !conditionHolds(run, trigger, position)) return false;
    if (trigger.after) {
      // The latest enabling cast, and how many matching hits have already used it.
      let lastCast = -1;
      for (let earlier = 0; earlier < position; earlier++) if (matches(run, earlier, trigger.after)) lastCast = earlier;
      if (lastCast < 0) return false;
      let used = 0;
      for (let later = lastCast + 1; later < position; later++) if (matches(run, later, trigger_with)) used += 1;
      if (used >= (trigger.uses === "all" ? Infinity : trigger.uses ?? 1)) return false;
    }
    if (trigger.every) {
      const hitNumber = countBefore(run, position, trigger_with) + 1 + (trigger.head === undefined ? 0 : numberOf(run, trigger.head, position));
      if (hitNumber % trigger.every !== 0) return false;
    }
    if (trigger.first !== undefined && countBefore(run, position, trigger_with) >= numberOf(run, trigger.first, position)) return false;
    return true;
  }

  // The hits of the action at this position, in order. state: see calculator.js kitState.
  const withBuffs = (state, buffs) => ({ ...state, ap: state.ap + buffs.ap, bonusAd: state.bonusAd + buffs.bonusAd, totalAd: state.totalAd + buffs.bonusAd,
    bonusAttackSpeed: state.bonusAttackSpeed + buffs.attackSpeed / 100, bonusArmor: state.bonusArmor + buffs.bonusArmor, armor: state.armor + buffs.bonusArmor,
    bonusMagicResist: state.bonusMagicResist + buffs.bonusMr, magicResist: state.magicResist + buffs.bonusMr });
  function hitsAt(run, position, state) {
    const buffs = buffsAt(run, position, state);
    const buffed = withBuffs(state, buffs);
    const attackRule = run.kit.attack || {};
    const critChance = Math.min((state.critChance + buffs.critChance) * (attackRule.critChanceTimes ?? 1), 1);
    buffed.critChance = critChance;
    buffed.critExpectation = 1 + critChance * ((state.critMultiplier + buffs.critDamage) * (attackRule.critDamageTimes ?? 1) - 1);
    const hits = [];
    if (run.combo[position] === ATTACK) {
      const attackDamage = (attackRule.amount ? amountAt(attackRule.amount, run.level, buffed) : buffed.totalAd)
        * (attackRule.neverCrits ? 1 : buffed.critExpectation) * buffs.damage * buffs.attackDamage;
      const magicShare = (attackRule.magicPercent || 0) / 100;
      if (magicShare < 1) hits.push({ key: ATTACK, label: "Basic attack", type: "physical", damage: attackDamage * (1 - magicShare), count: 1, attackHits: 1 });
      if (magicShare > 0) hits.push({ key: ATTACK, label: "Basic attack (magic)", type: "magic", damage: attackDamage * magicShare, count: 1, attackHits: magicShare < 1 ? 0 : 1 });
    } else {
      const hit = rowHit(run, rowKeyAt(run, position), position, buffed, buffs);
      if (hit) hits.push(hit);
    }
    for (const trigger of run.kit.triggers || []) {
      if (trigger.at === "end" || !triggerFires(run, trigger, position)) continue;
      const hit = rowHit(run, trigger.row, position, buffed, buffs);
      if (hit) hits.push({ ...hit, attackHits: run.kit.rows[trigger.row].attack ? hit.attackHits : 0 });
    }
    return hits;
  }
  // Rows that land once, after the combo (bleeds, burns): triggers with at: "end", if `needs` was played.
  function hitsAtEnd(run, state) {
    const end = run.combo.length;
    const buffs = buffsAt(run, end, state);
    const buffed = { ...withBuffs(state, buffs), critExpectation: 1 };
    return (run.kit.triggers || []).filter((trigger) => trigger.at === "end" && conditionHolds(run, trigger, end)
      && (!trigger.needs || countBefore(run, end, trigger.needs) > 0))
      .map((trigger) => rowHit(run, trigger.row, end, buffed, buffs)).filter(Boolean);
  }

  // ---------------------------------------------------------------- setup
  // The typed keys as they are played: `swaps` turn a key into a form's own key. { from, to, if } while an
  // option is on; { from, to, afterCast: "R" } after an odd number of R casts (a form switch).
  function playedCombo(kit, combo, values) {
    const castCounts = {};
    return combo.map((typedToken) => {
      let token = typedToken;
      for (const swap of kit.swaps || []) {
        if (swap.from !== typedToken) continue;
        const isOn = swap.if === undefined || (values[swap.if] ?? 0) > 0;
        const isFlipped = swap.afterCast === undefined || (castCounts[swap.afterCast] || 0) % 2 === (swap.startsFlipped && values[swap.startsFlipped] > 0 ? 0 : 1);
        if (isOn && isFlipped) { token = swap.to; break; }
      }
      castCounts[typedToken] = (castCounts[typedToken] || 0) + 1;
      return token;
    });
  }
  // Every key that does something in a combo.
  function comboKeys(kit) {
    const keys = new Set(SLOTS.filter((slot) => kit.rows[slot] || kit.recasts?.[slot]));
    const addNames = (names) => list(names).forEach((name) => { if (SLOTS.includes(name)) keys.add(name); });
    for (const buff of kit.buffs || []) addNames(buff.from);
    for (const trigger of kit.triggers || []) { addNames(trigger.after); addNames(trigger.with); addNames(trigger.needs); }
    for (const counter of Object.values(kit.counters || {})) { addNames(counter.on); addNames(counter.spentBy); }
    for (const swap of kit.swaps || []) { addNames(swap.from); addNames(swap.afterCast); }
    if ([...(kit.triggers || [])].some((trigger) => list(trigger.after).includes("ability"))) SLOTS.forEach((slot) => { if (kit.usefulCasts?.includes(slot)) keys.add(slot); });
    return keys;
  }
  // Armor and magic resist the target loses, or the champion ignores, during this combo (fractions).
  function penetration(run, state) {
    const buffs = buffsAt(run, run.combo.length, state);
    const combine = (first, second) => 1 - (1 - first) * (1 - second);
    return { armor: combine(buffs.armorPen, buffs.armorShred), magic: combine(buffs.magicPen, buffs.mrShred) };
  }

  // The kit's options as the calculator's controls, plus the target's health when a row needs it.
  function optionsFor(kit) {
    const options = (kit.options || []).map((option) => (option.toggle
      ? { ...option, kind: "kit", choices: { Off: 0, On: 1 }, default: option.default ? "On" : "Off" }
      : { display: option.choices ? "buttons" : "slider", ...option, kind: "kit" }));
    if (usesTarget(kit, "target")) {
      options.push({ kind: "kit", id: "targetMax", label: "Enemy max health", choices: [1500, 2000, 2500, 3000, 3500, 4000], default: 2500, display: "buttons" });
    }
    if (usesTarget(kit, "targetMissing") || usesTarget(kit, "targetCurrent") || usesTarget(kit, "missingAmp")) {
      options.push({ kind: "kit", id: "targetMissing", label: "Enemy missing health (%)", choices: [0, 25, 50, 75], default: kit.defaultMissingHealth ?? 50, display: "buttons" });
    }
    return options;
  }

  let kits = {};
  async function load() {
    const response = await fetch("champion-kits.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`champion-kits.json returned ${response.status}`);
    kits = (await response.json()).kits;
    return kits;
  }

  const api = { SLOTS, load, kitFor: (champ) => kits[champ] || null, start, hitsAt, hitsAtEnd, buffsAt, isAttack, playedCombo, comboKeys, penetration, optionsFor,
    slotOf, rankSourceOf, valueAt, list };
  if (typeof module !== "undefined") module.exports = api;
  else window.championKits = api;
})();
