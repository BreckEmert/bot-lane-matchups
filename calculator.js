"use strict";
// Build Calculator: the damage engine and its UI. It began as a port of the Streamlit app
// league_items/league_app.py, which was retired on 2026-11-29; this file is now the only copy of the math.
// Data: calculator-data.json (league_items/export_calculator_data.py, from LeagueData.xlsx) and
// expected-gold.json (pipeline/export_expected_gold.py: gold by level, defaults, recipes, icons).
(() => {
  // ---------------------------------------------------------------- config
  const RESIST_VALUES = Array.from({ length: 126 }, (_, index) => 25 + index);
  // The chart's lines stop here when the HP bars are drawn; the bars fill the rest of the width.
  const HP_BAR_START_RESIST = 125;
  const BREAKDOWN_DEFAULT_RESIST = 30;
  const ABILITY_MAX_RANKS = { Q: 5, W: 5, E: 5, R: 3 };
  const MAX_CHAMPION_LEVEL = 18;
  const PASSIVE_ABILITY = "P";
  const ATTACK_TOKEN = "A";
  const DAMAGE_TYPES = ["physical", "magic", "true"];
  const SERIES_COLORS = ["#2a78d6", "#eb6834"];

  const ON_HIT_PASSIVES = {
    "Lucian": { ability: "P", requiresPrecedingAbility: true },
    "Akali": { ability: "P", requiresPrecedingAbility: true },
    "Orianna": { ability: "P", requiresPrecedingAbility: false },
    "Mel": { ability: "P", requiresPrecedingAbility: false },
    // Headshot comes free on an attack against a trapped (W) or netted (E) target.
    "Caitlyn": { ability: "P", requiresPrecedingAbility: true, triggeringAbilities: ["W", "E"] },
    // Ricochet's bounce (B) rides on every attack typed anywhere after W.
    "Sivir": { ability: "B", requiresEarlierAbility: "W" },
    // Illumination: every ability leaves a mark (one at a time) that the next attack sets off, or her R (below).
    "Lux": { ability: "P", requiresPrecedingAbility: true },
  };
  // Abilities that set off the champion's on-hit passive like an attack does. Lux's R uses up the mark from
  // the ability before it, then leaves a fresh one for the next attack.
  const ABILITIES_TRIGGERING_ON_HIT = new Set(["Lux|R"]);
  // Whether the attack at this combo position carries the champion's on-hit passive.
  function onHitApplies(onHit, combo, position) {
    if (!onHit) return false;
    if (onHit.requiresEarlierAbility) return combo.slice(0, position).includes(onHit.requiresEarlierAbility);
    if (!onHit.requiresPrecedingAbility) return true;
    const previousToken = position > 0 ? combo[position - 1] : ATTACK_TOKEN;
    if (previousToken === ATTACK_TOKEN) return false;
    return !onHit.triggeringAbilities || onHit.triggeringAbilities.includes(previousToken);
  }
  // On-hit passives that are a separate attack of their own (Lucian's second Lightslinger shot),
  // so they count as a hit toward Press the Attack's three.
  const PASSIVE_SHOTS_COUNT_AS_ATTACKS = new Set(["Lucian"]);
  // Abilities with no damage row that still trigger the on-hit passive, so they stay in the combo (Lucian's E dash).
  const DAMAGELESS_PASSIVE_TRIGGERS = { "Lucian": ["E"] };
  // Attack hits in the combo for Press the Attack: typed attacks plus any passive second shots and abilities
  // that are attacks (ATTACK_HITS_BY_ABILITY, defined below).
  function attackHitCount(champ, combo) {
    const kit = window.championKits.kitFor(champ);
    if (kit) return combo.reduce((total, token) => total + (token === ATTACK_TOKEN ? 1 : Number(kit.rows[token]?.attack || 0)), 0);
    const onHit = ON_HIT_PASSIVES[champ];
    let hitCount = 0;
    const castCountByAbility = {};
    combo.forEach((token, position) => {
      if (token !== ATTACK_TOKEN) {
        const cast = castCountByAbility[token] || 0;
        castCountByAbility[token] = cast + 1;
        hitCount += ATTACK_HITS_BY_ABILITY[`${champ}|${castRowAbility(champ, token, cast)}`] || 0;
        return;
      }
      hitCount += 1;
      if (PASSIVE_SHOTS_COUNT_AS_ATTACKS.has(champ) && onHitApplies(onHit, combo, position)) hitCount += 1;
    });
    return hitCount;
  }
  // Breakdown names for rows that stand in for a real key (D is Aurelion Sol's R when empowered).
  const ABILITY_DISPLAY_NAMES = {
    "Aurelion Sol|D": "R: The Skies Descend", "Sivir|B": "W: Ricochet bounce",
    "Fizz|U": "Q physical (100% AD)", "Fizz|V": "W empowered attack", "Fizz|O": "W on-hit",
    "Zaahen|Q": "Q: Darkin Glaive attack (2 strikes)", "Zaahen|K": "Q recast: knock-up attack",
    "Zaahen|E": "E outer edge", "Zaahen|N": "E inner circle",
    "Lux|P": "Passive: Illumination mark",
  };
  const RANK_ALIASES = {
    "Mel": { S: "R", F: "E" },
    "Twitch": { X: "E", Y: "E" },
    "Aurelion Sol": { B: "Q", D: "R" },
    "Sivir": { B: "W" },
    "Fizz": { U: "Q", V: "W", O: "W" },
    "Zaahen": { K: "Q", N: "E" },
  };
  // Added to the combo box's hint for champions whose combo typing needs a note.
  const COMBO_HINTS = { "Zaahen": "(Zaahen Q counts as the auto, A not needed)" };
  // Abilities whose every second cast in a combo is a recast with its own row (Zaahen's Q: the knock-up attack).
  // castRowAbility (below) picks the row for a cast.
  const RECAST_ROWS = { "Zaahen|Q": "K" };
  // A second row that lands with every cast, for an ability that deals two damage types (Fizz's Q:
  // magic plus 100% AD physical).
  const COMPANION_HITS = { "Fizz|Q": "U" };
  // An ability that empowers the next attack (row `empowered`), then adds on-hit damage to the attacks
  // after it (row `onHit`), until it is cast again. Fizz's W: the 5 s on-hit window is assumed to cover them.
  const EMPOWERED_ATTACKS = { "Fizz": { ability: "W", empowered: "V", onHit: "O" } };
  // The row the attack at this combo position gets from an earlier empowering cast, or null.
  function empoweredAttackRow(champ, combo, position) {
    const empowering = EMPOWERED_ATTACKS[champ];
    if (!empowering || position === 0) return null;
    const castPosition = combo.lastIndexOf(empowering.ability, position - 1);
    if (castPosition < 0) return null;
    const attacksSinceCast = combo.slice(castPosition + 1, position).filter((token) => token === ATTACK_TOKEN).length;
    return attacksSinceCast === 0 ? empowering.empowered : empowering.onHit;
  }
  // Damage that grows with crit chance without critting. The wiki gives a range, "increased by 0% − 80%
  // (+ 0% − 24% with Infinity Edge) based on critical strike chance", read here as linear in crit chance.
  const INFINITY_EDGE = "Infinity Edge";
  // Added to the hit's AD ratio (Headshot: 60-80% AD, plus up to 80% (104% with IE) more).
  // Zaahen's Q: each of its two strikes "can critically strike for (50% + 15%) AD bonus physical damage",
  // so the expected extra is crit chance × 2 × 50% (+ 2 × 15% with IE) of AD.
  const CRIT_CHANCE_AD_RATIO = {
    "Caitlyn|P": { perCritChance: 0.80, withInfinityEdge: 0.24 },
    "Zaahen|Q": { perCritChance: 1.00, withInfinityEdge: 0.30 },
  };
  // Abilities that are basic attacks: how many attack hits they land (Zaahen's Q strikes twice, its recast
  // once). They count toward Press the Attack and Hail of Blades, stack Conqueror like attacks, and a plain
  // attack part (ATTACK_PART_CRITS: the recast's 100% AD) crits like any attack.
  const ATTACK_HITS_BY_ABILITY = { "Zaahen|Q": 2, "Zaahen|K": 1 };
  const ATTACK_PART_CRITS = new Set(["Zaahen|K"]);
  // The row a cast plays: every second cast of a recast ability uses the recast's row.
  const castRowAbility = (champ, token, cast) => {
    const recastAbility = RECAST_ROWS[`${champ}|${token}`];
    return recastAbility && cast % 2 === 1 ? recastAbility : token;
  };
  // Multiplies the whole hit.
  const CRIT_CHANCE_DAMAGE_INCREASE = {
    "Caitlyn|R": { perCritChance: 0.30, withInfinityEdge: 0.09 },
    "Tristana|E": { perCritChance: 0.40, withInfinityEdge: 0.12 },
    "Sivir|Q": { perCritChance: 0.40, withInfinityEdge: 0.12 },
    "Smolder|Q": { perCritChance: 0.75, withInfinityEdge: 0.225 },
  };
  // Smolder's Dragon Practice: each basic ability adds magic damage worth a share of his stacks
  // (Q 25-60% and E bolts 8-14% grow with crit chance, read as linear like the rest).
  const DRAGON_PRACTICE_BONUS = {
    Q: { label: "Q Dragon Practice", fraction: 0.25, critScaling: { perCritChance: 0.35, withInfinityEdge: 0.105 } },
    W: { label: "W Dragon Practice", fraction: 0.55 },
    E: { label: "E bolt Dragon Practice", fraction: 0.08, critScaling: { perCritChance: 0.06, withInfinityEdge: 0.018 } },
  };
  const DRAGON_PRACTICE_BASE_BOLTS = 5;
  const DRAGON_PRACTICE_BURN_STACKS = 225;
  const critChanceScaling = (scaling, build) =>
    build.critChance * (scaling.perCritChance + (build.hasInfinityEdge ? scaling.withInfinityEdge : 0));
  // Explosive Charge: "Each basic attack or ability on the target adds a stack" worth 25% of the initial
  // explosion, up to 4, and it detonates at once when full. Here it counts the attacks and damaging
  // abilities typed after E, and lands when full or at the end of the combo (its 4 s timer is not checked).
  const STACKING_CHARGES = {
    "Tristana": { ability: "E", perStack: 0.25, maxStacks: 4, stackingAbilities: ["W", "R"] },
  };
  // Ults that deal no damage but give bonus AD to everything after them in the combo (Spray and Pray, 6 s).
  const ULT_BONUS_AD_BY_RANK = { "Twitch": [30, 45, 60] };
  const ultBonusAd = (champ, ranks) => (ranks.R > 0 ? ULT_BONUS_AD_BY_RANK[champ]?.[ranks.R - 1] || 0 : 0);
  // Stardust: Breath of Light's burst adds "(3.1% Stardust)% of the target's maximum health", i.e. 0.031%
  // of max health per Stardust.
  const STARDUST_MAX_HEALTH_FRACTION = 0.031 / 100;
  // Passives that give bonus AD per stack, a stack per attack or ability hit (Zaahen's Determination: "1.5% –
  // 2.95% (based on level) AD" per stack, up to 12, doubled at 12). Each hit lands with the stacks before it.
  const STACKING_AD_PASSIVES = {
    "Zaahen": { name: "Determination", perStackAtLevel1: 0.015, perStackAtLevel18: 0.0295, maxStacks: 12, fullStacksMultiplier: 2 },
  };
  // Ults whose passive gives % armor pen (Zaahen's Grim Deliverance: 10/20/30%).
  const ULT_PERCENT_ARMOR_PEN_BY_RANK = { "Zaahen": [0.10, 0.20, 0.30] };
  // Abilities that also deal a share of the target's max health as magic damage (Zaahen's E outer edge:
  // 4/4.5/5/5.5/6%). Uses the champion's "Enemy max health" option.
  const MAX_HEALTH_MAGIC_HITS = { "Zaahen|E": { percentByRank: [4, 4.5, 5, 5.5, 6], label: "E outer edge magic" } };

  // A champion option's saved value, or its default; a slider's value is kept within its range.
  function championOptionValue(option, savedValue) {
    const value = savedValue ?? option.default;
    return option.display === "slider" ? Math.min(Math.max(Number(value), option.min), option.max) : value;
  }

  // A per-cast option (Aurelion Sol's seconds of Q) saves one value per cast of the ability in the combo;
  // casts without a saved value (or an older single saved value) take the default.
  function perCastValues(option, savedValue, castCount) {
    return Array.from({ length: castCount }, (_, cast) => (Array.isArray(savedValue) ? savedValue[cast] : savedValue) ?? option.default);
  }

  // Bloodletter's Curse, Vile Decay: magic damage from a champion ability adds a stack (6 s) of 7.5% MR
  // reduction, up to 4 (30%). The wiki notes the hit that applies a stack doesn't benefit from it.
  const BLOODLETTERS_CURSE = "Bloodletter's Curse";
  const VILE_DECAY_MR_REDUCTION_PER_STACK = 0.075;
  const VILE_DECAY_MAX_STACKS = 4;
  // Black Cleaver, Carve: physical damage to a champion adds a stack (6 s) of 6% armor reduction, up to 5 (30%).
  // Treated like Vile Decay: each hit lands at the stacks from earlier hits.
  const BLACK_CLEAVER = "Black Cleaver";
  const CARVE_ARMOR_REDUCTION_PER_STACK = 0.06;
  const CARVE_MAX_STACKS = 5;

  // The combo a champion starts with when picked. Champions not listed keep what was typed, unless that is another
  // champion's default. Add a line here to give a champion one.
  const DEFAULT_COMBOS = {
    "Annie": "RQWA", "Syndra": "EQWR", "Sylas": "EEAWAQA", "Orianna": "QWREA", "Lucian": "EWAQAR", "Zaahen": "EAQWAQ", "Fizz": "REAWQA",
  };
  const GENERAL_COMBO = "QEWAR";
  function defaultComboFor(champ, typedCombo) {
    if (DEFAULT_COMBOS[champ]) return DEFAULT_COMBOS[champ];
    return Object.values(DEFAULT_COMBOS).includes(typedCombo) ? GENERAL_COMBO : typedCombo;
  }

  const CHAMPION_SPECIAL_OPTIONS = {
    // The Culling's stream is long and easy to walk out of.
    "Lucian": [{ kind: "hit_share", ability: "R", label: "R bullets that hit (%)", min: 0, max: 100, tickStep: 20, default: 60, display: "slider", showValue: true }],
    "Syndra": [
      { kind: "scale", ability: "R", label: "Ult spheres", choices: [3, 4, 5, 6, 7], default: 5, display: "buttons" },
      // Transcendent: "At 120 Splinters of Wrath, Syndra achieves Transcendence, increasing her ability power by 15%."
      // Shown as an on/off switch: "Off" is off, the other choice is on.
      { kind: "ap_amp", label: "120 Splinters: +15% AP", choices: { "Off": 1, "On": 1.15 }, default: "Off" },
    ],
    "Karthus": [{ kind: "scale", ability: "E", label: "Seconds in E (Defile)", choices: [1, 2, 3, 4, 5], default: 3 }],
    "Amumu": [{ kind: "scale", ability: "W", label: "Seconds in W (Despair)", choices: [1, 2, 3, 4, 5], default: 3 }],
    "Fizz": [{ kind: "scale", ability: "W", label: "Seconds of W (Seastone Trident)", choices: [1, 2, 3, 4, 5], default: 3 }],
    "Mel": [
      // Radiant Barrage fires 6/7/8/9/10 bolts by rank: the first hit deals 60 + 25% AP, each later one
      // 6/11/16/21/26 + 9% AP (all ten at rank 5 = 294 + 106% AP, the sheet's Q row). Choices run 1 to the
      // rank's bolt count; the default is about 60% of them.
      {
        kind: "bolts_hit", ability: "Q", label: "Q bolts hit", choices: [], boltsByRank: [6, 7, 8, 9, 10], defaultShare: 0.6,
        firstBoltBase: 60, firstBoltApRatio: 25, laterBoltBaseByRank: [6, 11, 16, 21, 26], laterBoltApRatio: 9,
      },
      { kind: "stacks", ability: "S", label: "Ult Overwhelm stacks", choices: [0, 5, 10, 15, 20, 25, 26, 30, 40, 50], default: 10 },
      { kind: "stacks", ability: "F", label: "Seconds in E field", choices: [0, 1, 2, 3, 4], default: 0 },
    ],
    "Kai'Sa": [{ kind: "scale", ability: "P", label: "Passive (Plasma) procs", choices: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], default: 5 }],
    // Venom stacks drive the passive (each stack's full 6 s of true damage) and, when E is in the combo,
    // Contaminate's per-stack physical (X) and magic (Y) parts.
    "Twitch": [{
      kind: "stacks", label: "Venom stacks", choices: [0, 1, 2, 3, 4, 5, 6], default: 6, display: "buttons",
      abilities: { P: "Deadly Venom (6 s per stack)", X: "E per stack (physical)", Y: "E per stack (magic)" },
      requiresComboAbility: { X: "E", Y: "E" },
    }],
    // Breath of Light deals its damage per second; the burst (B) lands once per full second on the target.
    // Stardust adds a %-max-health part to every burst, so it needs the enemy's max health.
    // Flying (Astral Flight) raises the beam's damage by 8-12% with W's rank; the burst is left out.
    // The Skies Descend is the empowered R, ready after 75 Stardust since the last one.
    "Aurelion Sol": [
      {
        kind: "scale", ability: "Q", perCast: true, label: "Seconds of Q", choices: [0, 1, 2, 3, 4, 5, 6, 7], default: 3,
        display: "buttons", burstAbility: "B", burstLabel: "Q burst",
      },
      { kind: "stardust", label: "Stardust", min: 0, max: 600, tickStep: 100, default: 50, display: "slider" },
      { kind: "enemy_health", label: "Enemy max health", choices: [1500, 2000, 2500, 3000, 3500, 4000], default: 2500, display: "buttons" },
      {
        // Per cast: a small switch beside each Q's seconds slider.
        kind: "ability_amp", toggle: true, perCast: true, ability: "Q", rankedBy: "W", ampByRank: [1.08, 1.09, 1.10, 1.11, 1.12],
        label: "Flying", choices: { "Off": 0, "On": 1 }, default: "Off", note: "flying",
      },
      {
        kind: "replace_ability", toggle: true, from: "R", to: "D", label: "Upgraded R",
        choices: { "Off": 0, "On": 1 }, default: "Off",
      },
    ],
    // Tormented Shadow: per second, raised 0-100% by the target's missing health. Soul Shackles hits
    // again when the tether holds 3 s.
    "Morgana": [
      { kind: "scale", ability: "W", label: "Seconds of W (Tormented Shadow)", choices: [0, 1, 2, 3, 4, 5], default: 3, display: "buttons" },
      {
        kind: "ability_amp", ability: "W", label: "Target missing health (W +0–100%)",
        choices: { "0%": 1, "25%": 1.25, "50%": 1.5, "75%": 1.75 }, default: "0%", note: "missing health",
      },
      { kind: "scale", ability: "R", label: "Soul Shackles hits (2 = tether held)", choices: [1, 2], default: 2, display: "buttons" },
    ],
    "Sivir": [
      { kind: "scale", ability: "Q", label: "Q passes", choices: [1, 2], default: 2, display: "buttons" },
      { kind: "scale", ability: "B", label: "W bounces", choices: [0, 1], default: 1, display: "buttons" },
    ],
    "Smolder": [
      { kind: "dragon_practice", label: "Dragon Practice stacks", min: 0, max: 500, tickStep: 100, default: 100, display: "slider" },
      { kind: "enemy_health", label: "Enemy max health (Q burn at 225+ stacks)", choices: [1500, 2000, 2500, 3000, 3500, 4000], default: 2500, display: "buttons" },
      { kind: "ability_amp", toggle: true, ability: "R", label: "R centre hit (+50%)", choices: { "Off": 1, "On": 1.5 }, default: "Off", note: "centre" },
    ],
    "Evelynn": [{
      kind: "shred", label: "W (Allure) MR shred",
      choices: { "Off": 0, "On – W1 (−35%)": 0.35, "On – W2 (−37.5%)": 0.375, "On – W3 (−40%)": 0.40, "On – W4 (−42.5%)": 0.425, "On – W5 (−45%)": 0.45 },
      default: "On – W5 (−45%)", tickLabels: ["Off", "W1", "W2", "W3", "W4", "W5"],
    }],
    // Determination: stacks held when the combo starts; every attack and ability in the combo adds one.
    "Zaahen": [
      { kind: "passive_stacks", label: "Determination stacks at combo start", choices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], default: 0 },
      { kind: "replace_ability", toggle: true, from: "E", to: "N", label: "E inner circle only", choices: { "Off": 0, "On": 1 }, default: "Off" },
      { kind: "enemy_health", label: "Enemy max health (E outer edge)", choices: [1500, 2000, 2500, 3000, 3500, 4000], default: 2500, display: "buttons" },
    ],
  };

  const ITEM_SPECIAL_OPTIONS = {
    // Echo: 75 (+5% AP) to the target, then 5 more stacks. Each stack with no other enemy nearby to bolt hits
    // the target again for 15 (+1% AP): all 5 = 150 (+10% AP) on an isolated target. 12 s cooldown, so 0-2 per
    // fight. The stacks slider is saved under its own stateKey, apart from the procs count.
    "Luden's Echo": [
      { kind: "item_scale", label: "Luden's Echo procs", choices: [0, 1, 2], default: 1, display: "buttons" },
      { kind: "item_stacks", stateKey: "Luden's Echo stacks", label: "Luden's extra stacks on target", choices: [0, 1, 2, 3, 4, 5], default: 2,
        extraBaseFlat: 75, extraBaseApPercent: 5, extraFlatPerStack: 15, extraApPercentPerStack: 1 },
    ],
    // Baleful Blaze: 10 (+1% AP) every 0.5 s for 3 s; the sheet stores one second, 20 (+2% AP). Any combo lands
    // at least one full burn, so the choices start at 3; more ability hits refresh it.
    "Blackfire Torch": [{ kind: "item_scale", label: "Blackfire burn (seconds)", choices: [3, 4, 5, 6, 7, 8, 9], default: 3, display: "buttons" }],
    // Supersonic (the active): 135 (+15% AP) magic damage, once.
    "Hextech Rocketbelt": [{ kind: "item_stacks", toggle: true, label: "Rocketbelt active", default: 1,
      extraBaseFlat: 0, extraBaseApPercent: 0, extraFlatPerStack: 135, extraApPercentPerStack: 15 }],
    "Lich Bane": [{ kind: "item_scale", label: "Lich Bane procs", choices: [1, 2, 3, 4, 5, 6], default: 1 }],
    "Essence Reaver": [{ kind: "item_scale", label: "Essence Reaver procs", choices: [1, 2, 3, 4, 5, 6], default: 1 }],
    "Sheen": [{ kind: "item_scale", label: "Sheen procs", choices: [1, 2, 3, 4, 5, 6], default: 1 }],
    "Mejai's Soulstealer": [{ kind: "item_stacks", label: "Mejai's stacks", apPerStack: 5, min: 0, max: 25, default: 25 }],
    "Dark Seal": [{ kind: "item_stacks", label: "Dark Seal stacks", apPerStack: 4, min: 0, max: 10, default: 2 }],
    // Practice Makes Lethal: each attack grants 0.2% crit (ranged), up to 125 stacks = 25%.
    "Yun Tal Wildarrows": [{ kind: "item_stacks", label: "Yun Tal stacks", critPerStack: 0.2, min: 0, max: 125, tickStep: 25, default: 125 }],
    // Giant Slayer: 1% more damage per 100 of the target's BONUS health, up to 15% at 1500.
    "Lord Dominik's Regards": [{
      kind: "item_stacks", label: "Enemy bonus health", damageAmpPerStack: 0.0001, maxDamageAmp: 0.15,
      min: 0, max: 2000, tickStep: 500, default: 0,
    }],
    // Manaflow Band: +250 bonus mana once stacked. Awe turns bonus mana into AP: 1% on Archangel's, 2% on
    // Seraph's (the sheet's 85 and 108 AP fit those rates). The switch sits in the item's build slot; one
    // setting, shared by both items and builds.
    "Archangel's Staff": [{ kind: "item_stacks", toggle: true, inSlot: true, stateKey: "Manaflow Band", slotLabel: "Manaflow",
      label: "Manaflow Band (+250 mana)", apPerStack: 2.5, default: 0 }],
    "Seraph's Embrace": [{ kind: "item_stacks", toggle: true, inSlot: true, stateKey: "Manaflow Band", slotLabel: "Manaflow",
      label: "Manaflow Band (+250 mana)", apPerStack: 5, default: 0 }],
  };
  // Hexoptics' Magnification: +1% basic damage per 50 units to the target, up to 10% at 500. An ADC
  // attacking from max range (500+) always gets the full 10%, so it is applied flat to basic attacks.
  const HEXOPTICS = "Hexoptics C44";
  const HEXOPTICS_BASIC_DAMAGE_AMP = 0.10;
  // Items whose AP amp needs a burning target (Blackfire: +4% AP per burning enemy). The first ability cast
  // of the combo lights the burn, so the amp applies from the second ability onward.
  const ITEMS_WITH_BURN_AP_AMP = new Set(["Blackfire Torch"]);
  const ITEM_AP_PER_STACK = {};
  const ITEM_CRIT_PER_STACK = {};
  const ITEM_DAMAGE_AMP_PER_STACK = {};   // item -> [amp per stack, max amp]
  const ITEM_EXTRA_DAMAGE_BY_STACKS = {};   // item -> option whose stacks set its proc's flat and AP ratio (Luden's)
  for (const [itemName, options] of Object.entries(ITEM_SPECIAL_OPTIONS)) {
    for (const option of options) {
      if (option.kind !== "item_stacks") continue;
      if (option.extraFlatPerStack) ITEM_EXTRA_DAMAGE_BY_STACKS[itemName] = option;
      if (option.apPerStack) ITEM_AP_PER_STACK[itemName] = option.apPerStack;
      if (option.critPerStack) ITEM_CRIT_PER_STACK[itemName] = option.critPerStack;
      if (option.damageAmpPerStack) ITEM_DAMAGE_AMP_PER_STACK[itemName] = [option.damageAmpPerStack, option.maxDamageAmp];
    }
  }

  const BASE_AD_AT_ZERO_GOLD = 52.0;
  const BASE_AD_AT_FULL_BUILD = 115.0;
  const FULL_BUILD_GOLD = 15000.0;
  const ITEM_BASE_AD_SCALING = { "Lich Bane": 0.75, "Essence Reaver": 1.25, "Sheen": 1.00 };
  const ITEM_CRIT_SCALED_FLAT = { "Essence Reaver": 50 };
  const ITEM_EXTRA_DAMAGE_TYPE = { "Essence Reaver": "physical", "Sheen": "physical" };
  const CRIT_SCALED_SHOTS = { "Lucian": { R: 22 } };
  const SHOTS_FROM_FULL_CRIT_DAMAGE = 6;
  const BASE_CRIT_MULTIPLIER = 2.0;
  const ABILITIES_THAT_CRIT = new Set(["Lucian|P", "Sivir|B"]);
  const MID_LANE_QUEST_AP_MULT = 1.08;
  const ITEM_LEVEL_SCALED_EXTRA = { "Hextech Gunblade": [175, 253] };
  const ARCANE_COMET = "Arcane Comet";
  const PRESS_THE_ATTACK = "Press the Attack";
  const DEATHFIRE_TOUCH = "Deathfire Touch";
  // One spell's hit burns for 4 s; the default for champions who mostly take the rune.
  const DEATHFIRE_DEFAULT_SECONDS = 4;
  const ELECTROCUTE = "Electrocute";
  const SUMMON_AERY = "Summon Aery";
  const DARK_HARVEST = "Dark Harvest";
  const HAIL_OF_BLADES = "Hail of Blades";
  const LETHAL_TEMPO = "Lethal Tempo";
  const GRASP_OF_THE_UNDYING = "Grasp of the Undying";
  const AFTERSHOCK = "Aftershock";
  const FIRST_STRIKE = "First Strike";
  const CONQUEROR = "Conqueror";
  // Keystone damage from the League wiki (2026-12, endpoints by level, interpolated linearly like PTA).
  // Each counts procs from its control unless noted; ratios are percents; "adaptive" follows the build's
  // larger stat (AP on a tie). Comet is priced at max travel distance (30-220 + 20% bonus AD + 10% AP).
  // Deathfire counts seconds of burn, priced per second (two 0.5 s ticks: 1.5-6.53 by level + 3.5% bonus AD
  // + 1.25% AP each, magic); after 3 s of burn it deals 75% more.
  const RUNE_OPTIONS = {
    [ARCANE_COMET]: {
      label: "Comet activations", damageAtLevel1: 30, damageAtLevel18: 220, apRatio: 10, bonusAdRatio: 20, damageType: "adaptive",
      choices: [0, 1, 2, 3], default: 1, display: "buttons",
    },
    [DEATHFIRE_TOUCH]: {
      label: "Seconds of Deathfire burn", damageAtLevel1: 3, damageAtLevel18: 13.06, apRatio: 2.5, bonusAdRatio: 7, damageType: "magic",
      choices: [0, 1, 2, 3, 4, 5, 6, 7, 8], default: DEATHFIRE_DEFAULT_SECONDS, burnRampSeconds: 3, burnRampAmp: 0.75,
    },
    [ELECTROCUTE]: {
      label: "Electrocute procs", damageAtLevel1: 70, damageAtLevel18: 260, apRatio: 5, bonusAdRatio: 10, damageType: "adaptive",
      choices: [0, 1], default: 1, display: "buttons",
    },
    [SUMMON_AERY]: {
      label: "Aery hits", damageAtLevel1: 10, damageAtLevel18: 54.71, apRatio: 5, bonusAdRatio: 10, damageType: "adaptive",
      choices: [0, 1, 2, 3], default: 1, display: "buttons",
    },
    // One reap on a target below 50% health: 30 + 11 per soul. The control counts souls, not procs.
    [DARK_HARVEST]: {
      label: "Dark Harvest souls", flatDamage: 30, damagePerSoul: 11, apRatio: 5, bonusAdRatio: 10, damageType: "adaptive",
      choices: [0, 5, 10, 15, 20, 25, 30, 40, 50], default: 10,
    },
    // Bonus true damage on the first two attacks of the combo (no control).
    [HAIL_OF_BLADES]: { damageAtLevel1: 2, damageAtLevel18: 22.12, apRatio: 10, bonusAdRatio: 12, damageType: "true", empoweredAttacks: 2 },
    // A bolt per attack at 6 stacks: base by level (melee / ranged), +1% per 1% bonus attack speed, which
    // includes the rune's own full stacks (melee 36%, ranged 28.8%).
    [LETHAL_TEMPO]: {
      label: "Attacks at full stacks", damageAtLevel1: 9, damageAtLevel18: 32.47, rangedDamageAtLevel1: 6, rangedDamageAtLevel18: 21.66,
      fullStackAttackSpeed: 0.36, rangedFullStackAttackSpeed: 0.288, damageType: "adaptive",
      choices: [0, 1, 2, 3, 4, 5, 6], default: 2,
    },
    // 3.5% (melee) or 1.4% (ranged) of own max health, magic.
    [GRASP_OF_THE_UNDYING]: { label: "Grasp procs", maxHealthPercent: 3.5, rangedMaxHealthPercent: 1.4, damageType: "magic", choices: [0, 1], default: 1, display: "buttons" },
    [AFTERSHOCK]: { label: "Aftershock procs", damageAtLevel1: 25, damageAtLevel18: 120, bonusHealthPercent: 8, damageType: "magic", choices: [0, 1], default: 1, display: "buttons" },
    // No damage of its own: each stack gives 1.08-2.56 bonus AD or 1.8-4.26 AP (adaptive), up to 12. An attack
    // adds 2 stacks (1 ranged), an ability 2. The control sets the stacks held when the combo starts; the
    // combo then builds them hit by hit, each hit landing with the stacks before it.
    [CONQUEROR]: {
      label: "Conqueror stacks at combo start", choices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], default: 0,
      stackingAdaptive: { adAtLevel1: 1.08, adAtLevel18: 2.56, apAtLevel1: 1.8, apAtLevel18: 4.26, maxStacks: 12,
        stacksPerAttack: 2, rangedStacksPerAttack: 1, stacksPerAbility: 2 },
    },
  };
  // Timing the combo "as fast as possible" for the Comet / Aery proc estimate. Each typed action takes
  // COMBO_SECONDS_PER_ACTION; channels and long casts take longer and land their damage partway (wiki cast
  // times, 2026-12). An ability typed again waits out its cooldown, shortened by the build's ability haste.
  const COMBO_SECONDS_PER_ACTION = 0.4;
  const ACTION_SECONDS = {   // "champ|ability": [seconds the action takes, seconds until its first damage]
    "Karthus|R": [3.25, 3.25], "Miss Fortune|R": [3, 0.25], "Lucian|R": [3, 0.1], "Morgana|R": [3.35, 0.35],
    "Caitlyn|R": [1.375, 1.375], "Mel|R": [0.75, 0.75], "Mel|Q": [0.85, 0.5], "Veigar|R": [0.4, 0.4],
    "Lux|R": [1, 1],
  };
  // Abilities typed twice for one use, where only the second press deals damage.
  const PRESSES_PER_CAST = { "Sylas|E": 2 };
  // Comet recharges in 20-6.59 s by level, not shortened by haste; ability hits no longer cut it (V26.09).
  const COMET_COOLDOWN_AT_LEVEL_1 = 20;
  const COMET_COOLDOWN_AT_LEVEL_18 = 6.59;
  // Aery pounces (0.45 s), lingers 2 s, then flies back before she can go again; about 3 s in a close fight.
  const AERY_SECONDS_UNTIL_READY = 3;
  // First Strike: every hit adds 7% of its post-mitigation damage as bonus true damage (no control).
  const FIRST_STRIKE_DAMAGE_AMP = 0.07;
  // Attack range above this is ranged (Grasp and Lethal Tempo use their ranged values).
  const MELEE_MAX_ATTACK_RANGE = 300;
  // Only one keystone can be taken. "None" stands for keystones that neither deal damage nor speed you up
  // (Glacial Augment, Guardian...).
  const NO_KEYSTONE = "None";
  const DAMAGING_KEYSTONES = [ARCANE_COMET, DEATHFIRE_TOUCH, PRESS_THE_ATTACK, ELECTROCUTE, SUMMON_AERY, DARK_HARVEST,
    HAIL_OF_BLADES, LETHAL_TEMPO, CONQUEROR, FIRST_STRIKE, GRASP_OF_THE_UNDYING, AFTERSHOCK];
  // Keystones that deal no damage but speed you up during the combo (wiki, 2026-12): Fleet Footwork's
  // energized attack +20% melee / 15% ranged for 1 s (needs an attack in the combo); Stormraider's Surge
  // (Phase Rush's replacement) +48% melee / 36% ranged for 4 s once you deal 25% of the target's max health
  // within 3 s, assumed reached by the combo.
  const FLEET_FOOTWORK = "Fleet Footwork";
  const STORMRAIDERS_SURGE = "Stormraider's Surge";
  const KEYSTONE_MOVE_SPEED = {
    [FLEET_FOOTWORK]: { melee: 0.20, ranged: 0.15, needsAttack: true },
    [STORMRAIDERS_SURGE]: { melee: 0.48, ranged: 0.36, needsAttack: false },
  };
  const PICKABLE_KEYSTONES = [...DAMAGING_KEYSTONES, FLEET_FOOTWORK, STORMRAIDERS_SURGE];
  const KEYSTONE_CHOICES = [...PICKABLE_KEYSTONES, NO_KEYSTONE];
  // The picker shows two rows of four: this champion's most taken damaging keystones, then None.
  const KEYSTONE_PICKER_SLOTS = 8;
  const PTA_ATTACKS_REQUIRED = 3;
  const PTA_DAMAGE_AT_LEVEL_1 = 40;
  const PTA_DAMAGE_AT_LEVEL_18 = 174.12;
  const PTA_DAMAGE_AMP = 0.08;

  const MODE_BUILDS = "builds";
  const MODE_NEXT = "next";
  // Drawn by item-wpa.js and ehp.js; the calculator only makes room for them.
  const MODE_WPA = "wpa";
  const MODE_EHP = "ehp";
  const isGuestMode = (mode) => mode === MODE_WPA || mode === MODE_EHP;
  // v3: build slot 1 became boots-only and builds default to each champion's level-11 build,
  // so settings saved under earlier keys are dropped.
  const STORAGE_KEY = "buildCalculator.v3";
  const DEFAULT_CHAMPION = "Syndra";

  // ---------------------------------------------------------------- engine
  let abilityRowsByChampion = {};   // champ -> [{ability, rank, base, apRatio, adRatio, bonusAdRatio, damageType}]
  let itemByName = {};              // item name -> item row
  let itemNamesByKind = { ad: [], ap: [], boots: [] };   // A-Z. Build slot 1 lists boots; the rest list AD | AP.
  const FALLBACK_BOOTS = ["Sorcerer's Shoes", "Spellslinger's Shoes"];
  const PLAIN_BOOTS = "Boots";
  const BUILD_LISTS = new Set(["buildA", "buildB", "core"]);
  const isBootsSlot = (listName, slot) => BUILD_LISTS.has(listName) && slot === 0;
  // The mid lane quest is per build, read from its boots slot: upgraded boots (Spellslinger's, Swiftmarch,
  // ...) only come from a role quest, and the pseudo-item below stands for "quest done, no boots bought"
  // (no stats, no gold). Bot laners' quest upgrades boots too, so for a bot champion upgraded boots don't
  // add the mid quest's AP.
  const QUEST_WITHOUT_BOOTS = "Quest complete but no boots";
  const OLD_QUEST_WITHOUT_BOOTS = "Quest complete (no boots)";   // its earlier name, in saved settings
  const FALLBACK_QUEST_BOOTS = ["Spellslinger's Shoes"];
  const BOT_POSITION = "BOTTOM";
  function questApBonusFor(buildNames) {
    const bootsName = buildNames[0];
    if (bootsName === QUEST_WITHOUT_BOOTS) return MID_LANE_QUEST_AP_MULT - 1;
    const upgradedBoots = expectedGold?.quest_boots || FALLBACK_QUEST_BOOTS;
    const isBotChampion = expectedGold?.champions?.[calcState.champ]?.position === BOT_POSITION;
    return upgradedBoots.includes(bootsName) && !isBotChampion ? MID_LANE_QUEST_AP_MULT - 1 : 0;
  }

  // Move speed: (base + flat) × (1 + % bonuses), then the soft caps (80% of speed above 415, 50% above 490).
  const MOVE_SPEED_FIRST_CAP = 415;
  const MOVE_SPEED_SECOND_CAP = 490;
  const MOVE_SPEED_FIRST_CAP_RATIO = 0.8;
  const MOVE_SPEED_SECOND_CAP_RATIO = 0.5;
  // Speed that starts once the first ability has hit (Cosmic Drive's Spelldance).
  const ITEM_MOVE_SPEED_AFTER_FIRST_ABILITY = { "Cosmic Drive": 20 };
  // Black Cleaver's Fervor: dealing physical damage gives 20 (melee) / 10 (ranged) move speed for 2 s. Counted
  // with the speed after the first ability, as the combo's first hit sets it off.
  const ITEM_FLAT_MOVE_SPEED_AFTER_PHYSICAL_HIT = { "Black Cleaver": { melee: 20, ranged: 10 } };
  const MEJAIS = "Mejai's Soulstealer";
  const MEJAIS_SPEED_STACKS = 10;
  const MEJAIS_SPEED_PERCENT = 0.10;
  // Percent speed for 4 s after a damaging ability (Crimson Lucidity's Noxian Haste: 10% melee, 8% ranged).
  const ITEM_PERCENT_MOVE_SPEED_AFTER_FIRST_ABILITY = { "Crimson Lucidity": { melee: 0.10, ranged: 0.08 } };
  // Swiftmarch's Noxian Fervor: "Gain 5% of your Move Speed as Adaptive Force". 1 adaptive force = 1 AP or 0.6 AD.
  const SWIFTMARCH = "Swiftmarch";
  const SWIFTMARCH_FORCE_PER_MOVE_SPEED = 0.05;
  const BONUS_AD_PER_ADAPTIVE_FORCE = 0.6;
  // Endless Hunger's Famine: "Gain 5 (+ 13% melee / 10% ranged bonus AD) ability haste" (V26.09), its own 65 AD
  // included. Data Dragon's text gives no number ("based on your Bonus AD"), so the export finds no haste for it.
  const ENDLESS_HUNGER = "Endless Hunger";
  const FAMINE_FLAT_HASTE = 5;
  const FAMINE_HASTE_PER_BONUS_AD = { melee: 0.13, ranged: 0.10 };
  function famineAbilityHaste(items, bonusAd, isRanged) {
    if (!items.some((item) => item.Item === ENDLESS_HUNGER)) return 0;
    return FAMINE_FLAT_HASTE + (isRanged ? FAMINE_HASTE_PER_BONUS_AD.ranged : FAMINE_HASTE_PER_BONUS_AD.melee) * bonusAd;
  }
  // Ability haste from the items' listed stats plus Famine, which scales with the build's bonus AD.
  function itemsAbilityHaste(items, bonusAd, isRanged) {
    const listedHaste = items.reduce((total, item) => total + (expectedGold?.item_ability_haste?.[item.Item] || 0), 0);
    return Math.round(listedHaste + famineAbilityHaste(items, bonusAd, isRanged));
  }
  function softCappedMoveSpeed(rawSpeed) {
    if (rawSpeed <= MOVE_SPEED_FIRST_CAP) return rawSpeed;
    const firstBand = Math.min(rawSpeed, MOVE_SPEED_SECOND_CAP) - MOVE_SPEED_FIRST_CAP;
    const secondBand = Math.max(rawSpeed - MOVE_SPEED_SECOND_CAP, 0);
    return MOVE_SPEED_FIRST_CAP + firstBand * MOVE_SPEED_FIRST_CAP_RATIO + secondBand * MOVE_SPEED_SECOND_CAP_RATIO;
  }
  let expectedGold = null;          // expected-gold.json: typical gold earned on reaching each level

  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
  const estimateBaseAd = (buildCost) =>
    BASE_AD_AT_ZERO_GOLD + (BASE_AD_AT_FULL_BUILD - BASE_AD_AT_ZERO_GOLD) * clamp(buildCost / FULL_BUILD_GOLD, 0, 1);
  // Champions from champion-kits.json (window.championKits) have their real base AD at the level; the ones
  // written by hand in this file still use the gold-based estimate.
  const kitFor = (champ) => window.championKits.kitFor(champ);
  const baseAdFor = (champ, championLevel, buildCost) => {
    const kit = kitFor(champ);
    return kit ? statAtLevel(kit.stats.ad, kit.stats.adPerLevel, championLevel) : estimateBaseAd(buildCost);
  };
  // Q W E R max ranks (Udyr has six of each); ranks an ability has without a skill point (Karma's R) are left out.
  const maxRanksFor = (champ) => kitFor(champ)?.maxRanks || ABILITY_MAX_RANKS;
  // What a kit's formulas can scale with, for one hit.
  function kitState(setup, build, apTotal, totalAd, bonusAd) {
    const { stats } = setup.kit;
    const level = setup.championLevel;
    return {
      level, ap: apTotal, totalAd, bonusAd, critChance: build.critChance, critMultiplier: BASE_CRIT_MULTIPLIER + build.critDamage,
      bonusAttackSpeed: build.bonusAttackSpeed, ownBonusHealth: build.bonusHealth, ownMaxHealth: statAtLevel(stats.hp, stats.hpPerLevel, level) + build.bonusHealth,
      bonusArmor: build.bonusArmor || 0, armor: statAtLevel(stats.armor, stats.armorPerLevel, level) + (build.bonusArmor || 0),
      bonusMagicResist: build.bonusMagicResist || 0, magicResist: statAtLevel(stats.mr, stats.mrPerLevel, level) + (build.bonusMagicResist || 0),
      bonusMana: build.bonusMana || 0, maxMana: statAtLevel(stats.mana, stats.manaPerLevel, level) + (build.bonusMana || 0),
      targetMaxHealth: setup.kitValues.targetMax ?? 0, targetMissingShare: (setup.kitValues.targetMissing ?? 0) / 100,
    };
  }
  const interpolateByLevel = (valueAtLevel1, valueAtLevel18, championLevel) =>
    valueAtLevel1 + (valueAtLevel18 - valueAtLevel1) * ((clamp(championLevel, 1, MAX_CHAMPION_LEVEL) - 1) / 17);
  const rankFor = (ability, ranks, championLevel) =>
    ability === PASSIVE_ABILITY ? Math.max(1, championLevel) : (ranks[ability] ?? 0);
  const combinePercent = (first, second) => 1 - (1 - first) * (1 - second);
  const emptyExtras = () => Object.fromEntries(DAMAGE_TYPES.map((damageType) =>
    [damageType, { flat: 0, apRatio: 0, baseAdRatio: 0, critFlat: 0 }]));

  // Rows an option rewrites for the current setup (Mel's Q for the bolts that hit), keyed "champ|ability|rank".
  // currentSetup refills it on every call, so every damage path sees the same rows.
  let abilityRowOverrides = {};
  function getAbilityRow(champ, ability, rank) {
    return abilityRowOverrides[`${champ}|${ability}|${rank}`]
      || (abilityRowsByChampion[champ] || []).find((row) => row.ability === ability && row.rank === rank) || null;
  }
  // Bolts a "bolts_hit" option counts at this rank: the saved number, else defaultShare of the rank's bolts.
  function boltsHitAtRank(option, savedValue, rank) {
    const boltCount = option.boltsByRank[clamp(rank, 1, option.boltsByRank.length) - 1];
    const chosenBolts = savedValue ?? Math.round(boltCount * option.defaultShare);
    return { boltCount, boltsHit: clamp(Number(chosenBolts), 1, boltCount) };
  }
  const abilityDamage = (row, apTotal, totalAd, bonusAd) =>
    row.base + row.apRatio * apTotal + row.adRatio * totalAd + row.bonusAdRatio * bonusAd;

  // Move speed before the combo, and once it connects (Cosmic Drive and Crimson Lucidity after the first
  // ability, the keystone's burst): (base + flat) × (1 + summed %), then the wiki's soft caps (×0.8 from
  // 415 to 490, ×0.5 above). Every % bonus here is additive; out-of-combat speed (Symbiotic Soles, Forever
  // Forward) is left out.
  function buildMoveSpeed(items, baseMoveSpeed, isRanged = false, itemStackCounts = {}, keystoneSpeedPercent = 0) {
    let flatSpeed = 0;
    let percentSpeed = 0;
    let speedAfterFirstAbility = 0;
    let percentSpeedAfterFirstAbility = keystoneSpeedPercent;
    for (const item of items) {
      const [itemFlatSpeed, itemPercentSpeed] = expectedGold?.item_move_speed?.[item.Item] || [0, 0];
      flatSpeed += itemFlatSpeed;
      percentSpeed += itemPercentSpeed;
      // Mejai's Soulstealer: +10% at 10 or more Glory.
      if (item.Item === MEJAIS && (itemStackCounts[item.Item] || 0) >= MEJAIS_SPEED_STACKS) percentSpeed += MEJAIS_SPEED_PERCENT;
      speedAfterFirstAbility += ITEM_MOVE_SPEED_AFTER_FIRST_ABILITY[item.Item] || 0;
      const percentAfterAbility = ITEM_PERCENT_MOVE_SPEED_AFTER_FIRST_ABILITY[item.Item];
      if (percentAfterAbility) percentSpeedAfterFirstAbility += isRanged ? percentAfterAbility.ranged : percentAfterAbility.melee;
      const flatAfterPhysicalHit = ITEM_FLAT_MOVE_SPEED_AFTER_PHYSICAL_HIT[item.Item];
      if (flatAfterPhysicalHit) speedAfterFirstAbility += isRanged ? flatAfterPhysicalHit.ranged : flatAfterPhysicalHit.melee;
    }
    return {
      before: softCappedMoveSpeed((baseMoveSpeed + flatSpeed) * (1 + percentSpeed)),
      after: softCappedMoveSpeed((baseMoveSpeed + flatSpeed + speedAfterFirstAbility) * (1 + percentSpeed + percentSpeedAfterFirstAbility)),
    };
  }

  // bonusApAmp: AP amps from outside the items (mid lane quest, Syndra's Transcendent) as a fraction, 0.08 = +8%.
  // ap is the AP once the first ability has landed; apBeforeFirstAbility differs only by Swiftmarch's force
  // from the speed Cosmic Drive adds then.
  function summarizeBuild(items, itemMultipliers = {}, itemStackCounts = {}, championLevel = MAX_CHAMPION_LEVEL, bonusApAmp = 0,
    baseMoveSpeed = 0, isRanged = false, keystoneSpeedPercent = 0) {
    if (!items.length) {
      return { ap: 0, apBeforeFirstAbility: 0, flatPen: 0, percentPen: 0, apMult: 1, apMultBeforeBurn: 1, dmgMult: 1, basicDamageMult: 1, bonusAd: 0,
        critChance: 0, critDamage: 0, hasInfinityEdge: false, hasBloodletter: false, hasBlackCleaver: false, flatArmorPen: 0, percentArmorPen: 0, extras: emptyExtras(), cost: 0,
        moveSpeed: baseMoveSpeed, moveSpeedBeforeFirstAbility: baseMoveSpeed, swiftmarchForce: 0, swiftmarchAdaptive: "",
        bonusHealth: 0, bonusAttackSpeed: 0, abilityHaste: 0 };
    }
    const sum = (field) => items.reduce((total, item) => total + (Number(item[field]) || 0), 0);
    let ap = sum("AP");
    // Stacking passives add real AP, so they land before apMult and Rabadon's amplifies them.
    for (const item of items) {
      const apPerStack = ITEM_AP_PER_STACK[item.Item];
      if (apPerStack) ap += apPerStack * (itemStackCounts[item.Item] || 0);
    }
    let stackedCritChance = 0;   // percent, like the sheet's CritChance
    for (const item of items) stackedCritChance += (ITEM_CRIT_PER_STACK[item.Item] || 0) * (itemStackCounts[item.Item] || 0);
    let percentFactor = 1;
    let armorFactor = 1;
    // AP amps add together, as the wiki states ("stacks additively with other ability power multipliers"):
    // Rabadon's 30% + quest 8% + Transcendent 15% = ×1.53, not 1.30 × 1.08 × 1.15.
    let apMult = 1 + bonusApAmp;
    let burnApAmp = 0;
    let dmgMult = 1;
    for (const item of items) {
      percentFactor *= 1 - (Number(item.PercentPen) || 0) / 100;
      armorFactor *= 1 - (Number(item.PercentArmorPen) || 0) / 100;
      const itemApAmp = (Number(item.APMult) || 1) - 1;
      apMult += itemApAmp;
      if (ITEMS_WITH_BURN_AP_AMP.has(item.Item)) burnApAmp += itemApAmp;
      dmgMult *= Number(item.DamageMult) || 1;
      const damageAmpPerStack = ITEM_DAMAGE_AMP_PER_STACK[item.Item];
      if (damageAmpPerStack) {
        const [ampPerStack, maxAmp] = damageAmpPerStack;
        dmgMult *= 1 + Math.min(ampPerStack * (itemStackCounts[item.Item] || 0), maxAmp);
      }
    }
    const basicDamageMult = items.some((item) => item.Item === HEXOPTICS) ? 1 + HEXOPTICS_BASIC_DAMAGE_AMP : 1;
    const extras = emptyExtras();
    for (const item of items) {
      const count = itemMultipliers[item.Item] ?? 1;
      const pool = extras[ITEM_EXTRA_DAMAGE_TYPE[item.Item] || "magic"];
      let flat = Number(item.ExtraDamage) || 0;
      const levelRange = ITEM_LEVEL_SCALED_EXTRA[item.Item];
      if (levelRange) flat = interpolateByLevel(levelRange[0], levelRange[1], championLevel);
      let apPercent = Number(item.ExtraAPScaling) || 0;
      const stackDamage = ITEM_EXTRA_DAMAGE_BY_STACKS[item.Item];
      if (stackDamage) {
        const stacks = itemStackCounts[item.Item] ?? stackDamage.default;
        flat = stackDamage.extraBaseFlat + stackDamage.extraFlatPerStack * stacks;
        apPercent = stackDamage.extraBaseApPercent + stackDamage.extraApPercentPerStack * stacks;
      }
      pool.flat += flat * count;
      pool.apRatio += apPercent / 100 * count;
      pool.baseAdRatio += (ITEM_BASE_AD_SCALING[item.Item] || 0) * count;
      pool.critFlat += (ITEM_CRIT_SCALED_FLAT[item.Item] || 0) * count;
    }
    const moveSpeed = buildMoveSpeed(items, baseMoveSpeed, isRanged, itemStackCounts, keystoneSpeedPercent);
    // Swiftmarch's adaptive force is bonus AP (so AP amps multiply it), or bonus AD when that is the larger stat.
    let bonusAd = sum("AD");
    let apBeforeFirstAbility = ap;
    let swiftmarchForce = 0;
    let swiftmarchAdaptive = "";
    if (items.some((item) => item.Item === SWIFTMARCH)) {
      swiftmarchForce = SWIFTMARCH_FORCE_PER_MOVE_SPEED * moveSpeed.after;
      if (bonusAd > ap * apMult) {
        swiftmarchAdaptive = "AD";
        bonusAd += BONUS_AD_PER_ADAPTIVE_FORCE * swiftmarchForce;
      } else {
        swiftmarchAdaptive = "AP";
        apBeforeFirstAbility = ap + SWIFTMARCH_FORCE_PER_MOVE_SPEED * moveSpeed.before;
        ap += swiftmarchForce;
      }
    }
    return {
      hasInfinityEdge: items.some((item) => item.Item === INFINITY_EDGE),
      hasBloodletter: items.some((item) => item.Item === BLOODLETTERS_CURSE),
      hasBlackCleaver: items.some((item) => item.Item === BLACK_CLEAVER),
      ap, apBeforeFirstAbility, flatPen: sum("FlatPen"), percentPen: 1 - percentFactor, apMult, apMultBeforeBurn: apMult - burnApAmp,
      dmgMult, basicDamageMult, bonusAd, critChance: Math.min(sum("CritChance") + stackedCritChance, 100) / 100, critDamage: sum("CritDamage") / 100,
      flatArmorPen: sum("FlatArmorPen"), percentArmorPen: 1 - armorFactor, extras, cost: sum("Cost"),
      moveSpeed: moveSpeed.after, moveSpeedBeforeFirstAbility: moveSpeed.before, swiftmarchForce, swiftmarchAdaptive,
      // From Data Dragon (the sheet has neither): Grasp and Aftershock scale with health, Lethal Tempo with attack speed.
      bonusHealth: items.reduce((total, item) => total + (expectedGold?.item_health?.[item.Item] || 0), 0),
      bonusAttackSpeed: items.reduce((total, item) => total + (expectedGold?.item_attack_speed?.[item.Item] || 0), 0),
      abilityHaste: itemsAbilityHaste(items, bonusAd, isRanged),
      // For kits that scale with them (Malphite's armor, Ryze's mana).
      bonusArmor: items.reduce((total, item) => total + (expectedGold?.item_armor?.[item.Item] || 0), 0),
      bonusMagicResist: items.reduce((total, item) => total + (expectedGold?.item_mr?.[item.Item] || 0), 0),
      bonusMana: items.reduce((total, item) => total + (expectedGold?.item_mana?.[item.Item] || 0), 0),
    };
  }

  function applyResist(damage, resist, flatPen, percentPen) {
    const effective = resist * (1 - percentPen) - flatPen;
    return damage * (effective >= 0 ? 100 / (100 + effective) : 2 - 100 / (100 - effective));
  }
  const critExpectation = (build) => 1 + build.critChance * (BASE_CRIT_MULTIPLIER - 1 + build.critDamage);

  // cast: which cast of this ability in the combo (0 = first), for per-cast options.
  function abilityCount(champ, ability, abilityMultipliers, build, cast = 0) {
    const shotsAtZeroCrit = CRIT_SCALED_SHOTS[champ]?.[ability];
    if (shotsAtZeroCrit) {
      const shots = shotsAtZeroCrit * (1 + build.critChance) + SHOTS_FROM_FULL_CRIT_DAMAGE * Math.min(build.critDamage, 1);
      return shots * (abilityMultipliers[ability] ?? 1);   // the share that hits
    }
    const multiplier = abilityMultipliers[ability];
    if (Array.isArray(multiplier)) return multiplier[cast] ?? 1;
    return multiplier ?? 1;
  }
  // Physical when bonus AD is the larger stat, magic when AP is. On a tie (no items) the champion's own
  // adaptive type decides, read here as physical when most of its ability rows deal physical damage.
  function adaptiveDamageType(build, champ) {
    const apTotal = build.ap * build.apMult;
    if (build.bonusAd !== apTotal) return build.bonusAd > apTotal ? "physical" : "magic";
    const rows = abilityRowsByChampion[champ] || [];
    const physicalRows = rows.filter((row) => row.damageType === "physical").length;
    return physicalRows * 2 > rows.length ? "physical" : "magic";
  }
  const formatCount = (count) => String(Number(count.toPrecision(6)));

  // Each hit of the combo in order: [label, damageType, damage, shredParts].
  // abilityAmps: ability -> [multiplier, note] from champion options (Morgana's missing health, Aurelion Sol's flight).
  // shredParts: [[damage, shred stacks on the target when it lands], ...] — Vile Decay stacks on magic rows,
  // Carve stacks on physical rows.
  // comboState receives vileDecayStacks and carveStacks, the stacks left once the combo ends.
  // stackingStarts: { passiveStacksAtStart, stackingKeystone } — stacks of a STACKING_AD_PASSIVES passive held
  // when the combo begins, and Conqueror ({ ...stackingAdaptive, stacksAtStart, isRanged }) when taken.
  function* walkCombo(champ, combo, ranks, championLevel, build, abilityMultipliers, pressTheAttack, abilityAmps = {}, comboState = {},
    stackingStarts = {}) {
    let bonusAd = build.bonusAd;
    let totalAd = baseAdFor(champ, championLevel, build.cost) + bonusAd;
    // A champion from champion-kits.json: its hits come from champion-kits.js.
    const kit = stackingStarts.kit;
    const kitRun = kit ? window.championKits.start(kit, combo, ranks, championLevel, stackingStarts.kitValues) : null;
    // Conqueror: adaptive AD or AP per stack; attacks and abilities add stacks as they land.
    const conqueror = stackingStarts.stackingKeystone;
    let conquerorStacks = conqueror ? Math.min(conqueror.stacksAtStart, conqueror.maxStacks) : 0;
    const conquerorGivesAd = conqueror && adaptiveDamageType(build, champ) === "physical";
    const conquerorStat = () => (conqueror && conquerorStacks ? conquerorStacks * (conquerorGivesAd
      ? interpolateByLevel(conqueror.adAtLevel1, conqueror.adAtLevel18, championLevel)
      : interpolateByLevel(conqueror.apAtLevel1, conqueror.apAtLevel18, championLevel)) : 0);
    const addConquerorStacks = (attackHits) => {
      if (!conqueror) return;
      const gained = attackHits
        ? attackHits * (conqueror.isRanged ? conqueror.rangedStacksPerAttack : conqueror.stacksPerAttack) : conqueror.stacksPerAbility;
      conquerorStacks = Math.min(conquerorStacks + gained, conqueror.maxStacks);
    };
    // Determination-style passives: bonus AD from the stacks held, a stack added after each attack or ability.
    const stackingAd = STACKING_AD_PASSIVES[champ];
    let passiveStacks = stackingAd ? Math.min(stackingStarts.passiveStacksAtStart || 0, stackingAd.maxStacks) : 0;
    // adBeforePassive: the hit's AD with Conqueror's, which the % AD passive scales from.
    const passiveBonusAd = (adBeforePassive) => {
      if (!stackingAd || !passiveStacks) return 0;
      const perStack = interpolateByLevel(stackingAd.perStackAtLevel1, stackingAd.perStackAtLevel18, championLevel);
      const multiplier = passiveStacks >= stackingAd.maxStacks ? stackingAd.fullStacksMultiplier : 1;
      return adBeforePassive * perStack * passiveStacks * multiplier;
    };
    const passiveNote = () => (stackingAd ? ` (${stackingAd.name} ${passiveStacks})` : "")
      + (conqueror ? ` (Conqueror ${conquerorStacks})` : "");
    // After each attack or ability: the passive's stack, and Conqueror's (attackHits 0 for a plain ability).
    const addPassiveStack = (attackHits = 0) => {
      if (stackingAd) passiveStacks = Math.min(passiveStacks + 1, stackingAd.maxStacks);
      addConquerorStacks(attackHits);
    };
    const onHit = ON_HIT_PASSIVES[champ];
    let attacksSoFar = 0;
    let pressTheAttackProcced = false;
    let amp = 1;
    // Procs once the combo reaches its third attack hit, then amplifies everything after it.
    function* pressTheAttackProc() {
      if (!pressTheAttack || pressTheAttackProcced || attacksSoFar < PTA_ATTACKS_REQUIRED) return;
      pressTheAttackProcced = true;
      yield hitRow("Press the Attack", adaptiveDamageType(build, champ),
        interpolateByLevel(PTA_DAMAGE_AT_LEVEL_1, PTA_DAMAGE_AT_LEVEL_18, championLevel), 1, false);
      amp = 1 + PTA_DAMAGE_AMP;
    }
    const castCountByAbility = {};
    // Resist shred that builds during the combo: Bloodletter's Vile Decay on magic ability hits, Black Cleaver's
    // Carve on physical hits. Each hit lands at the stacks from earlier hits, then adds one. A row with a count
    // (seconds of a channel, ult spheres) counts as that many hits.
    const shredByDamageType = {
      magic: { name: "Vile Decay", active: build.hasBloodletter, stacks: 0, maxStacks: VILE_DECAY_MAX_STACKS },
      physical: { name: "Carve", active: build.hasBlackCleaver, stacks: 0, maxStacks: CARVE_MAX_STACKS },
    };
    const splitByShred = (damage, damageType, hitCount, appliesStacks) => {
      const shred = shredByDamageType[damageType];
      if (!shred) return undefined;
      if (!shred.active || !appliesStacks || damage <= 0) return [[damage, shred.stacks]];
      const instanceCount = Math.max(1, Math.ceil(hitCount));
      const parts = [];
      for (let instance = 0; instance < instanceCount; instance++) {
        const share = hitCount > 1 ? Math.min(1, hitCount - instance) / hitCount : 1;
        parts.push([damage * share, shred.stacks]);
        shred.stacks = Math.min(shred.stacks + 1, shred.maxStacks);
      }
      return parts;
    };
    const shredNote = (parts, damageType) => {
      const shred = shredByDamageType[damageType];
      if (!shred?.active || !parts) return "";
      const firstStacks = parts[0][1];
      const lastStacks = parts[parts.length - 1][1];
      const stackText = firstStacks === lastStacks ? `${firstStacks}` : `${firstStacks}–${lastStacks}`;
      return ` (${shred.name} ${stackText} stack${lastStacks === 1 ? "" : "s"})`;
    };
    // A magic or physical row with its shred parts and note; true damage as it is.
    const hitRow = (label, damageType, damage, hitCount, appliesStacks) => {
      const parts = splitByShred(damage, damageType, hitCount, appliesStacks);
      return [label + shredNote(parts, damageType), damageType, damage, parts];
    };
    // Until an ability has hit: no Blackfire burn (its AP amp) and no Cosmic Drive speed (Swiftmarch's force).
    let abilityHasHit = false;
    // A planted charge (Tristana's E) waits for stacks and lands when full or when the combo ends.
    const charge = STACKING_CHARGES[champ];
    let pendingCharge = null;   // { label, damageType, hit, stacks }
    const detonateCharge = () => {
      const multiplier = 1 + charge.perStack * pendingCharge.stacks;
      const detonation = hitRow(`${pendingCharge.label} (${pendingCharge.stacks} stack${pendingCharge.stacks === 1 ? "" : "s"} ×${formatCount(multiplier)})`,
        pendingCharge.damageType, pendingCharge.hit * multiplier * amp, 1, true);
      pendingCharge = null;
      return detonation;
    };
    // Adds a stack for a hit on the charged target; returns the detonation once the charge is full.
    const stackCharge = () => {
      if (!pendingCharge) return null;
      pendingCharge.stacks += 1;
      return pendingCharge.stacks >= charge.maxStacks ? detonateCharge() : null;
    };
    for (let position = 0; position < combo.length; position++) {
      const token = combo[position];
      // This hit's AP and AD, with Conqueror and the stacking passive at the stacks held as it lands.
      const conquerorAp = conquerorGivesAd ? 0 : conquerorStat();
      const conquerorAd = conquerorGivesAd ? conquerorStat() : 0;
      const apTotal = (abilityHasHit ? build.ap * build.apMult : build.apBeforeFirstAbility * build.apMultBeforeBurn)
        + conquerorAp * (abilityHasHit ? build.apMult : build.apMultBeforeBurn);
      const passiveAd = passiveBonusAd(totalAd + conquerorAd);
      const hitTotalAd = totalAd + conquerorAd + passiveAd;
      const hitBonusAd = bonusAd + conquerorAd + passiveAd;
      if (kitRun) {
        const isAttack = window.championKits.isAttack(kitRun, position);
        const hits = window.championKits.hitsAt(kitRun, position, kitState(stackingStarts, build, apTotal, hitTotalAd, hitBonusAd));
        let attackHits = 0;
        // A typed attack that the kit plays as its own row (Azir's soldiers) is still an attack to items and runes.
        const typedAttack = stackingStarts.typedCombo[position] === ATTACK_TOKEN;
        for (const hit of hits) {
          const basicAmp = hit.attackHits ? build.basicDamageMult : 1;
          yield hitRow((basicAmp !== 1 ? `${hit.label} (Hexoptics ×${formatCount(basicAmp)})` : hit.label) + (attackHits || hit !== hits[0] ? "" : passiveNote()),
            hit.type, hit.damage * basicAmp * amp, hit.count, true);
          attackHits += hit.attackHits;
        }
        if (!typedAttack && hits.length) abilityHasHit = true;
        if (hits.length) addPassiveStack(isAttack ? Math.max(attackHits, 1) : 0);
        attacksSoFar += attackHits;
        yield* pressTheAttackProc();
        continue;
      }
      if (token === ATTACK_TOKEN) {
        attacksSoFar += 1;
        yield hitRow((build.basicDamageMult !== 1 ? `Basic attack (Hexoptics ×${formatCount(build.basicDamageMult)})` : "Basic attack") + passiveNote(),
          "physical", hitTotalAd * critExpectation(build) * build.basicDamageMult * amp, 1, true);
        if (onHitApplies(onHit, combo, position)) {
          if (PASSIVE_SHOTS_COUNT_AS_ATTACKS.has(champ)) {
            // The second shot lands after the first: if the first was the third hit, the shot already gets +8%.
            yield* pressTheAttackProc();
            attacksSoFar += 1;
          }
          const row = getAbilityRow(champ, onHit.ability, rankFor(onHit.ability, ranks, championLevel));
          // An option can set the hits per attack (Sivir's bounces: 0 with no second enemy nearby).
          const onHitCount = abilityCount(champ, onHit.ability, abilityMultipliers, build);
          if (row && onHitCount > 0) {
            let hit = abilityDamage(row, apTotal, hitTotalAd, hitBonusAd) * onHitCount;
            const critAdRatio = CRIT_CHANCE_AD_RATIO[`${champ}|${onHit.ability}`];
            if (critAdRatio) hit += critChanceScaling(critAdRatio, build) * hitTotalAd * onHitCount;
            if (ABILITIES_THAT_CRIT.has(`${champ}|${onHit.ability}`)) hit *= critExpectation(build);
            const onHitLabel = ABILITY_DISPLAY_NAMES[`${champ}|${onHit.ability}`] || `Passive (${onHit.ability})`;
            yield hitRow(onHitCount === 1 ? onHitLabel : `${onHitLabel} ×${formatCount(onHitCount)}`, row.damageType, hit * amp, onHitCount, true);
          }
        }
        const empoweredAbility = empoweredAttackRow(champ, combo, position);
        if (empoweredAbility) {
          const rank = rankFor(empoweredAbility, ranks, championLevel);
          const row = rank > 0 ? getAbilityRow(champ, empoweredAbility, rank) : null;
          if (row) {
            yield hitRow(`${ABILITY_DISPLAY_NAMES[`${champ}|${empoweredAbility}`] || empoweredAbility} (rank ${rank})`,
              row.damageType, abilityDamage(row, apTotal, hitTotalAd, hitBonusAd) * amp, 1, true);
          }
        }
        yield* pressTheAttackProc();
        const detonation = stackCharge();
        if (detonation) yield detonation;
        addPassiveStack(1);
        continue;
      }
      const rank = rankFor(token, ranks, championLevel);
      if (rank <= 0) continue;
      if (token === "R" && ULT_BONUS_AD_BY_RANK[champ]) {
        const gainedAd = ultBonusAd(champ, ranks);
        bonusAd += gainedAd;
        totalAd += gainedAd;
        yield [`R (rank ${rank}): +${gainedAd} bonus AD from here on`, "physical", 0];
        continue;
      }
      const cast = castCountByAbility[token] || 0;
      // Every second cast of a recast ability uses the recast's row (Zaahen's Q: the knock-up attack).
      const rowAbility = castRowAbility(champ, token, cast);
      const row = getAbilityRow(champ, rowAbility, rank);
      if (!row) continue;
      castCountByAbility[token] = cast + 1;
      const count = abilityCount(champ, token, abilityMultipliers, build, cast);
      let label = `${ABILITY_DISPLAY_NAMES[`${champ}|${rowAbility}`] || rowAbility} (rank ${rank})${passiveNote()}`;
      if (count !== 1) label += ` ×${formatCount(count)}`;
      let hit = abilityDamage(row, apTotal, hitTotalAd, hitBonusAd) * count;
      // Abilities that are attacks: their strikes crit (Zaahen's Q for 50% AD each, its recast's attack as usual).
      const rowKey = `${champ}|${rowAbility}`;
      const abilityCritAdRatio = CRIT_CHANCE_AD_RATIO[rowKey];
      if (abilityCritAdRatio && build.critChance) {
        const critBonus = critChanceScaling(abilityCritAdRatio, build) * hitTotalAd * count;
        hit += critBonus;
        label += ` (+${critBonus.toFixed(1)} from crit chance)`;
      }
      if (ATTACK_PART_CRITS.has(rowKey) && build.critChance) {
        const critBonus = (critExpectation(build) - 1) * hitTotalAd * count;
        hit += critBonus;
        label += ` (+${critBonus.toFixed(1)} from crit chance)`;
      }
      const attackHits = ATTACK_HITS_BY_ABILITY[rowKey] || 0;
      const critIncrease = CRIT_CHANCE_DAMAGE_INCREASE[`${champ}|${token}`];
      if (critIncrease && build.critChance) {
        const increase = critChanceScaling(critIncrease, build);
        hit *= 1 + increase;
        label += ` (+${(increase * 100).toFixed(1)}% from crit chance)`;
      }
      const [abilityAmp, ampNote] = abilityAmps[`${token}#${cast}`] || abilityAmps[token] || [1, ""];
      if (abilityAmp !== 1) {
        hit *= abilityAmp;
        label += ` (${ampNote} ×${formatCount(abilityAmp)})`;
      }
      abilityHasHit = true;
      addPassiveStack(attackHits);
      if (charge && token === charge.ability) {
        if (pendingCharge) yield detonateCharge();   // a recast sets off the old charge first
        pendingCharge = { label, damageType: row.damageType, hit, stacks: 0 };
        continue;
      }
      yield hitRow(label, row.damageType, hit * amp, count, true);
      if (attackHits) {
        // An ability that is an attack counts its strikes toward Press the Attack's three.
        attacksSoFar += attackHits;
        yield* pressTheAttackProc();
      }
      const companionAbility = COMPANION_HITS[`${champ}|${token}`];
      const companionRow = companionAbility ? getAbilityRow(champ, companionAbility, rank) : null;
      if (companionRow) {
        yield hitRow(`${ABILITY_DISPLAY_NAMES[`${champ}|${companionAbility}`] || companionAbility} (rank ${rank})`,
          companionRow.damageType, abilityDamage(companionRow, apTotal, hitTotalAd, hitBonusAd) * amp, 1, true);
      }
      if (ABILITIES_TRIGGERING_ON_HIT.has(`${champ}|${token}`) && onHitApplies(onHit, combo, position)) {
        const passiveRow = getAbilityRow(champ, onHit.ability, rankFor(onHit.ability, ranks, championLevel));
        if (passiveRow) {
          yield hitRow(ABILITY_DISPLAY_NAMES[`${champ}|${onHit.ability}`] || `Passive (${onHit.ability})`,
            passiveRow.damageType, abilityDamage(passiveRow, apTotal, hitTotalAd, hitBonusAd) * amp, 1, true);
        }
      }
      if (charge?.stackingAbilities.includes(token)) {
        const detonation = stackCharge();
        if (detonation) yield detonation;
      }
    }
    if (pendingCharge) yield detonateCharge();
    if (kitRun) {
      const finalAp = build.ap * build.apMult + (conquerorGivesAd ? 0 : conquerorStat()) * build.apMult;
      const finalConquerorAd = conquerorGivesAd ? conquerorStat() : 0;
      const finalState = kitState(stackingStarts, build, finalAp, totalAd + finalConquerorAd, bonusAd + finalConquerorAd);
      for (const hit of window.championKits.hitsAtEnd(kitRun, finalState)) yield hitRow(hit.label, hit.type, hit.damage * amp, hit.count, true);
    }
    comboState.vileDecayStacks = shredByDamageType.magic.stacks;
    comboState.carveStacks = shredByDamageType.physical.stacks;
  }

  // Extra hits outside the combo (rune procs, per-stack rows): [label, damageType, damage, row-or-null, count].
  function* extraHits(champ, ranks, championLevel, build, extraHitSpecs) {
    const apTotal = build.ap * build.apMult;
    const bonusAd = build.bonusAd;
    const totalAd = baseAdFor(champ, championLevel, build.cost) + bonusAd;
    for (const spec of extraHitSpecs) {
      if (!spec.count) continue;
      if ("flat" in spec) {
        let perUnit = spec.flat + spec.ratio * apTotal + (spec.bonusAdRatio || 0) * bonusAd
          + (spec.bonusHealthRatio || 0) * build.bonusHealth + (spec.bonusAttackSpeedRatio || 0) * build.bonusAttackSpeed;
        if (spec.critScaledFlat) perUnit += spec.critScaledFlat * critChanceScaling(spec.critScaling, build);
        const damageType = spec.damageType === "adaptive" ? adaptiveDamageType(build, champ) : spec.damageType || "magic";
        yield [`${spec.label} ×${formatCount(spec.count)}`, damageType, perUnit * spec.count, null, spec.count, spec];
        continue;
      }
      if (!spec.ability) continue;
      const rank = rankFor(spec.ability, ranks, championLevel);
      if (rank <= 0) continue;
      const row = getAbilityRow(champ, spec.ability, rank);
      if (!row) continue;
      // extraBonusAd: a combo buff active when this part lands (Twitch's R before E).
      const specBonusAd = bonusAd + (spec.extraBonusAd || 0);
      const specTotalAd = totalAd + (spec.extraBonusAd || 0);
      yield [`${spec.label} ×${formatCount(spec.count)}`, row.damageType, abilityDamage(row, apTotal, specTotalAd, specBonusAd) * spec.count, row, spec.count, spec];
    }
  }

  const itemProcTotal = (extra, build, baseAd) =>
    extra.flat + extra.apRatio * build.ap * build.apMult + extra.baseAdRatio * baseAd + extra.critFlat * build.critChance;

  // Damage per type, plus magic split by the Vile Decay stacks it lands at (all at 0 without Bloodletter's) and
  // physical by the Carve stacks (all at 0 without Black Cleaver). Hits outside the combo order (bursts,
  // per-stack rows, item and rune procs) land at the combo's final stacks.
  function comboDamageByType(setup, build) {
    const pools = Object.fromEntries(DAMAGE_TYPES.map((damageType) => [damageType, 0]));
    const magicByVileDecayStacks = Array(VILE_DECAY_MAX_STACKS + 1).fill(0);
    const physicalByCarveStacks = Array(CARVE_MAX_STACKS + 1).fill(0);
    const damageByShredStacks = { magic: magicByVileDecayStacks, physical: physicalByCarveStacks };
    const comboState = {};
    for (const [, damageType, damage, shredParts] of walkCombo(setup.champ, setup.combo, setup.ranks, setup.championLevel, build,
      setup.abilityMultipliers, setup.pressTheAttack, setup.abilityAmps, comboState, setup)) {
      pools[damageType] += damage;
      for (const [partDamage, stacks] of shredParts || []) damageByShredStacks[damageType][stacks] += partDamage;
    }
    const finalStacks = { magic: comboState.vileDecayStacks || 0, physical: comboState.carveStacks || 0 };
    for (const [, damageType, damage] of extraHits(setup.champ, setup.ranks, setup.championLevel, build, setup.extraHitSpecs)) {
      pools[damageType] += damage * setup.procAmp;
      if (damageByShredStacks[damageType]) damageByShredStacks[damageType][finalStacks[damageType]] += damage * setup.procAmp;
    }
    const baseAd = baseAdFor(setup.champ, setup.championLevel, build.cost);
    for (const [damageType, extra] of Object.entries(build.extras)) {
      const procDamage = itemProcTotal(extra, build, baseAd) * setup.procAmp;
      pools[damageType] += procDamage;
      if (damageByShredStacks[damageType]) damageByShredStacks[damageType][finalStacks[damageType]] += procDamage;
    }
    return { ...pools, magicByVileDecayStacks, physicalByCarveStacks };
  }

  // % armor pen from the build plus the champion's own (Zaahen's R passive).
  const percentArmorPenFor = (build, setup) => combinePercent(build.percentArmorPen, setup.bonusPercentArmorPen || 0);
  // The armor left after Carve's reduction, % armor pen, then lethality (reduction comes before pen).
  function effectiveArmor(armor, build, setup, carveStacks) {
    return armor * (1 - carveStacks * CARVE_ARMOR_REDUCTION_PER_STACK) * (1 - percentArmorPenFor(build, setup)) - build.flatArmorPen;
  }
  function physicalAfterResist(pools, armor, build, setup) {
    return pools.physicalByCarveStacks.reduce((total, damage, stacks) => total +
      applyResist(damage, armor * (1 - stacks * CARVE_ARMOR_REDUCTION_PER_STACK), build.flatArmorPen, percentArmorPenFor(build, setup)), 0);
  }

  // The MR left after Vile Decay's reduction, % pen and shred, then flat pen (reduction comes before pen).
  function effectiveMagicResist(resist, build, setup, vileDecayStacks) {
    const percentReduction = combinePercent(combinePercent(build.percentPen, setup.bonusPercentPen), vileDecayStacks * VILE_DECAY_MR_REDUCTION_PER_STACK);
    return resist * (1 - percentReduction) - build.flatPen;
  }

  function magicAfterResist(pools, resist, build, setup) {
    return pools.magicByVileDecayStacks.reduce((total, damage, stacks) => total +
      applyResist(damage, resist, build.flatPen, combinePercent(combinePercent(build.percentPen, setup.bonusPercentPen), stacks * VILE_DECAY_MR_REDUCTION_PER_STACK)), 0);
  }

  function comboDamageVsResist(setup, build, resist) {
    return comboDamageVsDefenses(setup, build, resist, resist);
  }

  // Combo damage against separate armor and MR. withResistShred false: every hit meets the armor and MR as if
  // Vile Decay and Carve had no stacks (the HP bars count that shred as pen).
  function comboDamageVsDefenses(setup, build, armor, magicResist, withResistShred = true) {
    const pools = comboDamageByType(setup, build);
    const magic = withResistShred
      ? magicAfterResist(pools, magicResist, build, setup)
      : applyResist(pools.magic, magicResist, build.flatPen, combinePercent(build.percentPen, setup.bonusPercentPen));
    const physical = withResistShred
      ? physicalAfterResist(pools, armor, build, setup)
      : applyResist(pools.physical, armor, build.flatArmorPen, percentArmorPenFor(build, setup));
    return (magic + physical + pools.true) * build.dmgMult * setup.firstStrikeMult;
  }

  // The combo against one target, split into what each part adds: base damage (no AP, no bonus AD, no pen),
  // then the build's scaling stats (AP and bonus AD, labelled by which it has), then pen on both sides:
  // magic pen and MR shred, lethality and armor pen.
  function comboDamageSplit(setup, build, armor, magicResist) {
    const hasAp = build.ap * build.apMult > 0;
    const hasBonusAd = build.bonusAd > 0;
    const scalingLabel = hasAp && hasBonusAd ? "AP+AD" : hasBonusAd ? "AD" : "AP";
    const buildWithoutPen = { ...build, flatPen: 0, percentPen: 0, flatArmorPen: 0, percentArmorPen: 0 };
    const setupWithoutPen = { ...setup, bonusPercentPen: 0, bonusPercentArmorPen: 0 };
    const buildWithoutScaling = { ...buildWithoutPen, ap: 0, apBeforeFirstAbility: 0, bonusAd: 0 };
    const total = comboDamageVsDefenses(setup, build, armor, magicResist);
    const withoutPen = comboDamageVsDefenses(setupWithoutPen, buildWithoutPen, armor, magicResist, false);
    const base = comboDamageVsDefenses(setupWithoutPen, buildWithoutScaling, armor, magicResist, false);
    return { total, base, scaling: withoutPen - base, pen: total - withoutPen, scalingLabel };
  }

  // The support target's level at the game minute this champion typically reaches championLevel: supports
  // split lane XP and level later. The highest level the support has typically reached by then; the same
  // level when either has no timings.
  function supportLevelAt(champ, championLevel) {
    const championMinutes = expectedGold?.defense_targets?.[champ]?.by_level?.[championLevel - 1]?.minutes;
    const supportLevels = expectedGold?.defense_targets?.[expectedGold?.support_target]?.by_level;
    if (championMinutes == null || !supportLevels) return championLevel;
    let supportLevel = 1;
    supportLevels.forEach((levelEntry, index) => {
      if (levelEntry?.minutes != null && levelEntry.minutes <= championMinutes) supportLevel = index + 1;
    });
    return supportLevel;
  }

  // A target's health, armor and MR at a level: base stats on Riot's growth curve, plus the median bonus from
  // the items (and health shards) players of it hold on reaching that level. Null without data for the level.
  function targetAtLevel(targetName, championLevel) {
    const target = expectedGold?.defense_targets?.[targetName];
    const levelBonus = target?.by_level?.[championLevel - 1];
    if (!levelBonus) return null;
    return {
      name: targetName,
      level: championLevel,
      icon: target.icon,
      isSupport: targetName === expectedGold.support_target,
      health: statAtLevel(target.hp, target.hp_per_level, championLevel) + levelBonus.bonus_hp,
      armor: statAtLevel(target.armor, target.armor_per_level, championLevel) + levelBonus.bonus_armor,
      magicResist: statAtLevel(target.mr, target.mr_per_level, championLevel) + levelBonus.bonus_mr,
      items: levelBonus.items,
    };
  }

  // Headline numbers for the chart title: flat damage plus the AP and AD ratios behind it.
  function comboBaseAndRatio(setup, build) {
    const { champ, combo, ranks, championLevel } = setup;
    const baseAd = baseAdFor(champ, championLevel, build.cost);
    let baseTotal = 0;
    let apRatioTotal = 0;
    let adRatioTotal = 0;
    if (setup.kit) {
      // A kit's ratios are read off its own damage: the combo with no AP or AD, then with 100 of each.
      const kitDamage = (ap, totalAd, bonusAd) => {
        const run = window.championKits.start(setup.kit, combo, ranks, championLevel, setup.kitValues);
        const state = kitState(setup, build, ap, totalAd, bonusAd);
        return [...combo.flatMap((token, position) => window.championKits.hitsAt(run, position, state)), ...window.championKits.hitsAtEnd(run, state)]
          .reduce((total, hit) => total + hit.damage, 0);
      };
      baseTotal = kitDamage(0, 0, 0);
      apRatioTotal = (kitDamage(100, 0, 0) - baseTotal) / 100;
      adRatioTotal = (kitDamage(0, 100, 100) - baseTotal) / 100;
    }
    const add = (row, count) => {
      if (!row) return;
      baseTotal += row.base * count;
      apRatioTotal += row.apRatio * count;
      adRatioTotal += (row.adRatio + row.bonusAdRatio) * count;
    };
    const onHit = ON_HIT_PASSIVES[champ];
    const castCountByAbility = {};
    (setup.kit ? [] : combo).forEach((token, position) => {
      if (token === ATTACK_TOKEN) {
        adRatioTotal += 1;
        if (onHitApplies(onHit, combo, position)) {
          add(getAbilityRow(champ, onHit.ability, rankFor(onHit.ability, ranks, championLevel)),
            abilityCount(champ, onHit.ability, setup.abilityMultipliers, build));
        }
        const empoweredAbility = empoweredAttackRow(champ, combo, position);
        if (empoweredAbility) add(getAbilityRow(champ, empoweredAbility, rankFor(empoweredAbility, ranks, championLevel)), 1);
        return;
      }
      const rank = rankFor(token, ranks, championLevel);
      if (rank <= 0) return;
      const cast = castCountByAbility[token] || 0;
      castCountByAbility[token] = cast + 1;
      add(getAbilityRow(champ, token, rank), abilityCount(champ, token, setup.abilityMultipliers, build, cast));
      const companionAbility = COMPANION_HITS[`${champ}|${token}`];
      if (companionAbility) add(getAbilityRow(champ, companionAbility, rank), 1);
      if (ABILITIES_TRIGGERING_ON_HIT.has(`${champ}|${token}`) && onHitApplies(onHit, combo, position)) {
        add(getAbilityRow(champ, onHit.ability, rankFor(onHit.ability, ranks, championLevel)), 1);
      }
    });
    for (const [, , , row, count, spec] of extraHits(champ, ranks, championLevel, build, setup.extraHitSpecs)) {
      if (row) add(row, count);
      else {
        baseTotal += spec.flat * count;
        apRatioTotal += spec.ratio * count;
        adRatioTotal += (spec.bonusAdRatio || 0) * count;
      }
    }
    for (const extra of Object.values(build.extras)) {
      baseTotal += extra.flat + extra.baseAdRatio * baseAd;
      apRatioTotal += extra.apRatio;
    }
    return [baseTotal, apRatioTotal, adRatioTotal];
  }

  const pctIncrease = (buildDamage, baselineDamage) =>
    buildDamage.map((value, index) => (baselineDamage[index] <= 0 ? 0 : (value / baselineDamage[index] - 1) * 100));
  const itemsFromNames = (names) => names.filter(Boolean).map((name) => itemByName[name]).filter(Boolean);
  const buildAbilityHaste = (names, isRanged) => {
    const items = itemsFromNames(names);
    const itemBonusAd = items.reduce((total, item) => total + (Number(item.AD) || 0), 0);
    return itemsAbilityHaste(items, itemBonusAd, isRanged);
  };

  // Plays the combo as fast as possible and counts how often Comet (ability damage) or Aery (any damage)
  // would fire. Returns { activations, seconds } or null when the keystone isn't one of them.
  function comboProcEstimate(setup, abilityHaste, keystone) {
    if (keystone !== ARCANE_COMET && keystone !== SUMMON_AERY) return null;
    const { champ, combo, ranks, championLevel } = setup;
    const cooldownsBySlot = expectedGold?.champion_cooldowns?.[champ] || {};
    const hasteFactor = 100 / (100 + abilityHaste);
    const readyAtBySlot = {};
    const damageTimes = [];   // [seconds, isAbility]
    let clock = 0;
    for (const [position, token] of combo.entries()) {
      if (token === ATTACK_TOKEN || setup.typedCombo[position] === ATTACK_TOKEN) {
        damageTimes.push([clock, false]);
        clock += COMBO_SECONDS_PER_ACTION;
        continue;
      }
      // Stand-in keys (Mel's S is her R) share their source ability's cooldown and rank.
      const slot = RANK_ALIASES[champ]?.[token] || token;
      const rank = ranks[slot] || 0;
      // A second press of the same cast (Sylas's E: dash, then chain) doesn't wait for the cooldown.
      const presses = PRESSES_PER_CAST[`${champ}|${token}`] || 1;
      const isSecondPress = combo.slice(0, position).filter((earlierToken) => earlierToken === token).length % presses > 0;
      const castStart = isSecondPress ? clock : Math.max(clock, readyAtBySlot[slot] ?? 0);
      const baseCooldown = cooldownsBySlot[slot]?.[rank - 1];
      if (baseCooldown && !isSecondPress) readyAtBySlot[slot] = castStart + baseCooldown * hasteFactor;
      const [actionSeconds, secondsToDamage] = ACTION_SECONDS[`${champ}|${token}`] || [COMBO_SECONDS_PER_ACTION, 0];
      const isDamagelessPress = presses > 1 && !isSecondPress;
      if (rank > 0 && !isDamagelessPress && getAbilityRow(champ, token, rank)) damageTimes.push([castStart + secondsToDamage, true]);
      clock = castStart + Math.max(actionSeconds, COMBO_SECONDS_PER_ACTION);
    }
    const secondsUntilReady = keystone === ARCANE_COMET
      ? interpolateByLevel(COMET_COOLDOWN_AT_LEVEL_1, COMET_COOLDOWN_AT_LEVEL_18, championLevel) : AERY_SECONDS_UNTIL_READY;
    let activations = 0;
    let readyAt = 0;
    for (const [seconds, isAbility] of damageTimes.sort((first, second) => first[0] - second[0])) {
      if (keystone === ARCANE_COMET && !isAbility) continue;
      if (seconds < readyAt) continue;
      activations += 1;
      readyAt = seconds + secondsUntilReady;
    }
    return { activations, seconds: clock };
  }

  // Buying an item uses up its components, as in the shop: each part of its recipe is taken from the
  // held items if there, otherwise that part's own parts are looked for (two Amplifying Tomes can stand
  // in for a Lost Chapter). Consumed slots are blanked, not removed, so slot 1 stays the boots slot.
  function consumeComponents(heldNames, itemName, consumed) {
    for (const part of expectedGold?.item_recipes?.[itemName] || []) {
      const slot = heldNames.indexOf(part);
      if (slot >= 0) {
        heldNames[slot] = "";
        consumed.push(part);
      } else {
        consumeComponents(heldNames, part, consumed);
      }
    }
  }

  // The core build plus one next-item option, with the option's components taken out of the core.
  function coreWithOption(optionName) {
    const names = [...calcState.core];
    const consumed = [];
    if (optionName) {
      consumeComponents(names, optionName, consumed);
      names.push(optionName);
    }
    return { names, consumed };
  }

  function breakdown(setup, build, resist) {
    const rows = [];
    for (const [label, damageType, damage] of walkCombo(setup.champ, setup.combo, setup.ranks, setup.championLevel, build,
      setup.abilityMultipliers, setup.pressTheAttack, setup.abilityAmps, {}, setup)) {
      rows.push([label, damageType, damage]);
    }
    const procAmpNote = setup.procAmp !== 1 ? " (Press the Attack)" : "";
    for (const [label, damageType, damage] of extraHits(setup.champ, setup.ranks, setup.championLevel, build, setup.extraHitSpecs)) {
      rows.push([label + procAmpNote, damageType, damage * setup.procAmp]);
    }
    const baseAd = baseAdFor(setup.champ, setup.championLevel, build.cost);
    for (const [damageType, extra] of Object.entries(build.extras)) {
      const total = itemProcTotal(extra, build, baseAd) * setup.procAmp;
      if (total) rows.push([`Item procs (${damageType})${procAmpNote}`, damageType, total]);
    }
    const apTotal = build.ap * build.apMult;
    const totalAd = baseAd + build.bonusAd;
    const pools = comboDamageByType(setup, build);
    const magicPercentPen = combinePercent(build.percentPen, setup.bonusPercentPen);
    let effectiveMrText = `effective MR ${effectiveMagicResist(resist, build, setup, 0).toFixed(1)}`;
    if (build.hasBloodletter) {
      const stacksUsed = pools.magicByVileDecayStacks.map((damage, stacks) => (damage > 0 ? stacks : -1)).filter((stacks) => stacks >= 0);
      const fewestStacks = stacksUsed.length ? Math.min(...stacksUsed) : 0;
      const mostStacks = stacksUsed.length ? Math.max(...stacksUsed) : 0;
      effectiveMrText = `effective MR ${effectiveMagicResist(resist, build, setup, fewestStacks).toFixed(1)}` +
        (mostStacks !== fewestStacks ? `–${effectiveMagicResist(resist, build, setup, mostStacks).toFixed(1)}` : "") +
        ` (Vile Decay ${fewestStacks}${mostStacks !== fewestStacks ? `–${mostStacks}` : ""} stacks, −7.5% MR each)`;
    }
    let effectiveArmorText = `effective armor ${effectiveArmor(resist, build, setup, 0).toFixed(1)}`;
    if (build.hasBlackCleaver) {
      const stacksUsed = pools.physicalByCarveStacks.map((damage, stacks) => (damage > 0 ? stacks : -1)).filter((stacks) => stacks >= 0);
      const fewestStacks = stacksUsed.length ? Math.min(...stacksUsed) : 0;
      const mostStacks = stacksUsed.length ? Math.max(...stacksUsed) : 0;
      effectiveArmorText = `effective armor ${effectiveArmor(resist, build, setup, fewestStacks).toFixed(1)}` +
        (mostStacks !== fewestStacks ? `–${effectiveArmor(resist, build, setup, mostStacks).toFixed(1)}` : "") +
        ` (Carve ${fewestStacks}${mostStacks !== fewestStacks ? `–${mostStacks}` : ""} stacks, −6% armor each)`;
    }
    let percentArmorPenNote = `% armor pen ${(percentArmorPenFor(build, setup) * 100).toFixed(1)}%`;
    if (setup.bonusPercentArmorPen) percentArmorPenNote += ` (incl. ${(setup.bonusPercentArmorPen * 100).toFixed(0)}% from ${setup.kit ? "abilities" : "R"})`;
    const magicFinal = magicAfterResist(pools, resist, build, setup);
    const physicalFinal = physicalAfterResist(pools, resist, build, setup);
    const finalDamage = (magicFinal + physicalFinal + pools.true) * build.dmgMult * setup.firstStrikeMult;
    const firstAbilityAp = build.apBeforeFirstAbility * build.apMultBeforeBurn;
    const firstAbilityReasons = [];
    if (build.apMultBeforeBurn !== build.apMult) firstAbilityReasons.push("Blackfire's burn");
    if (build.apBeforeFirstAbility !== build.ap) firstAbilityReasons.push("Cosmic Drive's speed");
    let percentPenNote = `% pen ${(magicPercentPen * 100).toFixed(1)}%`;
    if (setup.bonusPercentPen) percentPenNote += ` (incl. ${(setup.bonusPercentPen * 100).toFixed(1)}% shred)`;

    // Total AP, AD and move speed sit in each build's stat box; here only what the box doesn't say.
    const lines = [];
    // One AP row, read like move speed: the first ability's AP → the AP once it has landed (Blackfire's burn,
    // Cosmic Drive's speed), with the item AP × amps behind it.
    const apChanges = firstAbilityAp.toFixed(0) !== apTotal.toFixed(0);
    const ampNote = build.apMult !== 1 ? `${build.ap.toFixed(0)} AP × ${build.apMult.toFixed(2)} amps` : "";
    if (apChanges) {
      lines.push(`AP: <strong>${firstAbilityAp.toFixed(0)} → ${apTotal.toFixed(0)}</strong> after first ability (${firstAbilityReasons.join(" and ")}`
        + `${ampNote ? `; ${ampNote}` : ""})`);
    } else if (apTotal && ampNote) {
      lines.push(`AP: <strong>${apTotal.toFixed(0)}</strong> (${ampNote})`);
    }
    if (pools.physical) {
      lines.push(`AD: <strong>${totalAd.toFixed(0)}</strong> (${baseAd.toFixed(0)} champion base AD + ${build.bonusAd.toFixed(0)} bonus)`);
    }
    if (build.moveSpeedBeforeFirstAbility !== build.moveSpeed || build.swiftmarchForce) {
      // Before → after the first ability, like the AP line; one number when they match.
      let speedLine = build.moveSpeedBeforeFirstAbility !== build.moveSpeed
        ? `Move speed: <strong>${build.moveSpeedBeforeFirstAbility.toFixed(0)} → ${build.moveSpeed.toFixed(0)}</strong> after first ability`
        : `Move speed: <strong>${build.moveSpeed.toFixed(0)}</strong>`;
      if (build.swiftmarchForce) {
        const statGain = build.swiftmarchAdaptive === "AD"
          ? `${(BONUS_AD_PER_ADAPTIVE_FORCE * build.swiftmarchForce).toFixed(1)} bonus AD` : `${build.swiftmarchForce.toFixed(1)} AP`;
        speedLine += ` · Swiftmarch: +${statGain}`;
      }
      lines.push(speedLine);
    }
    if (build.critChance) {
      lines.push(`Crit chance: <strong>${(build.critChance * 100).toFixed(0)}%</strong> (crit deals ${((BASE_CRIT_MULTIPLIER + build.critDamage) * 100).toFixed(0)}%, so critable hits average ×${critExpectation(build).toFixed(3)})`);
    }
    if (pools.magic) {
      lines.push(`Magic: <strong>${pools.magic.toFixed(0)}</strong> raw → ${effectiveMrText} (flat pen ${build.flatPen.toFixed(0)}, ${percentPenNote}) → <strong>${magicFinal.toFixed(0)}</strong>`);
    }
    if (pools.physical) {
      // Parallel to the magic line: lethality is physical's flat pen, armor pen its % pen.
      lines.push(`Physical: <strong>${pools.physical.toFixed(0)}</strong> raw → ${effectiveArmorText} (lethality ${build.flatArmorPen.toFixed(0)}, ${percentArmorPenNote}) → <strong>${physicalFinal.toFixed(0)}</strong>`);
    }
    if (pools.true) lines.push(`True: <strong>${pools.true.toFixed(1)}</strong> (ignores armor and MR)`);
    if (build.dmgMult !== 1) lines.push(`Damage multiplier: <strong>${build.dmgMult.toFixed(2)}</strong>`);
    if (setup.firstStrikeMult !== 1) {
      lines.push(`First Strike: <strong>×${setup.firstStrikeMult.toFixed(2)}</strong> (${(FIRST_STRIKE_DAMAGE_AMP * 100).toFixed(0)}% of damage dealt added as true damage)`);
    }
    lines.push(`Final damage: <strong>${finalDamage.toFixed(0)}</strong>`);
    return { rows, lines };
  }

  // ---------------------------------------------------------------- UI state
  const calcState = {
    champ: DEFAULT_CHAMPION,
    combo: DEFAULT_COMBOS[DEFAULT_CHAMPION],
    hasComboDefaults: true,
    ranks: { Q: 5, W: 3, E: 1, R: 2 },
    specialByChampion: {},   // champ -> {optionIndex: value}
    itemSpecial: {},         // item name (or the option's stateKey) -> value
    runes: {},               // rune name -> activations (Comet) or seconds (Deathfire)
    keystone: null,          // one of KEYSTONE_CHOICES; null until the champion's most common one is filled in
    mode: MODE_BUILDS,
    lastBuildMode: MODE_BUILDS,   // the comparison to return to from Item WPA or Effective HP
    controlForGold: false,
    buildA: Array(6).fill(""),
    buildB: Array(6).fill(""),
    core: Array(6).fill(""),
    options: Array(2).fill(""),
    breakdownResist: BREAKDOWN_DEFAULT_RESIST,
    breakdownOpen: false,
  };
  function saveCalcState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(calcState)); } catch { /* storage off: settings just don't persist */ }
  }
  // ---------------------------------------------------------------- saved comparisons
  // Whole setups (champion, combo, ranks, keystone, item options and both builds), newest first.
  const SAVED_COMPARISONS_KEY = "buildCalculator.savedComparisons";
  const VOID_STAFF = "Void Staff";
  const RABADONS = "Rabadon's";
  let savedMenuOpen = false;
  function loadSavedComparisons() {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVED_COMPARISONS_KEY) || "[]");
      return Array.isArray(saved) ? saved : [];
    } catch { return []; }
  }
  function storeSavedComparisons(savedComparisons) {
    try { localStorage.setItem(SAVED_COMPARISONS_KEY, JSON.stringify(savedComparisons)); } catch { /* storage off */ }
  }

  // The two item lists a saved setup compares: Build A and B, or the core plus each of the first two options.
  function comparedBuildNames(state) {
    if (state.mode === MODE_BUILDS) return [state.buildA, state.buildB];
    return state.options.filter(Boolean).slice(0, 2).map((optionName) => [...state.core, optionName]);
  }
  const itemPrice = (name) => Number(itemByName[name]?.Price) || 0;
  // A build's stand-in icon: its priciest legendary mana item when it is an AP build, else its priciest item.
  function signatureItem(names) {
    const heldNames = names.filter((name) => itemByName[name]);
    const apTotal = heldNames.reduce((total, name) => total + (Number(itemByName[name].AP) || 0), 0);
    const adTotal = heldNames.reduce((total, name) => total + (Number(itemByName[name].AD) || 0), 0);
    const manaItems = apTotal >= adTotal
      ? heldNames.filter((name) => expectedGold?.item_mana?.[name] && itemTier(name) === "final") : [];
    const candidates = manaItems.length ? manaItems : heldNames;
    return [...candidates].sort((first, second) => itemPrice(second) - itemPrice(first))[0] || "";
  }
  // The two icons for a saved setup: the one legendary each build has that the other lacks, when that is the
  // only difference; Void Staff against Rabadon's when that is among the differences; otherwise each build's
  // signature item.
  function comparisonIconItems(state) {
    const [firstNames = [], secondNames = []] = comparedBuildNames(state);
    const legendaries = (names) => names.filter((name) => name && itemTier(name) === "final");
    const onlyIn = (names, otherNames) => {
      const unmatched = [...otherNames];
      return names.filter((name) => {
        const matchIndex = unmatched.indexOf(name);
        if (matchIndex < 0) return true;
        unmatched.splice(matchIndex, 1);
        return false;
      });
    };
    const firstOnly = onlyIn(legendaries(firstNames), legendaries(secondNames));
    const secondOnly = onlyIn(legendaries(secondNames), legendaries(firstNames));
    if (firstOnly.length === 1 && secondOnly.length === 1) return [firstOnly[0], secondOnly[0]];
    for (const [firstItem, secondItem] of [[VOID_STAFF, RABADONS], [RABADONS, VOID_STAFF]]) {
      if (firstOnly.includes(firstItem) && secondOnly.includes(secondItem)) return [firstItem, secondItem];
    }
    return [signatureItem(firstNames), signatureItem(secondNames)];
  }

  function renderSavedComparisons() {
    const container = document.getElementById("calc-saved");
    if (!container) return;
    const savedComparisons = loadSavedComparisons();
    // Only the selected champion's; the index stays the one in the whole list.
    const savedRows = savedComparisons.map((entry, index) => {
      if (entry.state.champ !== calcState.champ) return "";
      const [firstIcon, secondIcon] = comparisonIconItems(entry.state);
      const championLevel = Object.values(entry.state.ranks || {}).reduce((total, rank) => total + Number(rank || 0), 0);
      return `<div class="calc-saved-row"><button type="button" role="menuitem" data-load-comparison="${index}" title="${escapeText(firstIcon)} vs ${escapeText(secondIcon)}">`
        + `${itemIcon(firstIcon)}<span class="calc-saved-versus">vs</span>${itemIcon(secondIcon)}`
        + `<span>${escapeText(entry.state.champ)} · ${escapeText(entry.state.combo)} · lvl ${championLevel}</span></button>`
        + `<button type="button" class="calc-saved-delete" data-delete-comparison="${index}" aria-label="Delete this saved comparison" title="Delete">×</button></div>`;
    }).join("");
    container.innerHTML = `<button type="button" class="calc-saved-toggle" id="calc-saved-toggle" aria-haspopup="menu" aria-expanded="${savedMenuOpen}">Saved comparisons ▾</button>`
      + (savedMenuOpen ? `<div class="calc-saved-menu" role="menu"><button type="button" role="menuitem" data-save-comparison>+ Save this comparison</button>`
        + (savedRows || `<p class="calc-saved-empty">Nothing saved for ${escapeText(calcState.champ)} yet.</p>`) + `</div>` : "");
  }

  // Saving the same setup twice moves it to the top instead of adding a copy.
  function saveCurrentComparison() {
    const snapshot = JSON.parse(JSON.stringify(calcState));
    const snapshotText = JSON.stringify(snapshot);
    const savedComparisons = loadSavedComparisons().filter((entry) => JSON.stringify(entry.state) !== snapshotText);
    savedComparisons.unshift({ savedAt: new Date().toISOString(), state: snapshot });
    storeSavedComparisons(savedComparisons);
  }

  function loadComparison(index) {
    const entry = loadSavedComparisons()[index];
    if (!entry) return;
    for (const key of Object.keys(calcState)) {
      if (key in entry.state) calcState[key] = JSON.parse(JSON.stringify(entry.state[key]));
    }
    // A two-build comparison was saved with whatever next-item options were left over, unseen: drop them.
    if (calcState.mode === MODE_BUILDS) calcState.options = calcState.options.map(() => "");
  }

  // Returns whether there were saved settings to restore.
  function restoreCalcState() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch { saved = null; }
    if (!saved || typeof saved !== "object") return false;
    for (const key of Object.keys(calcState)) if (key in saved) calcState[key] = saved[key];
    // Saved before champions had default combos, and never changed from the general one.
    if (!saved.hasComboDefaults && calcState.combo === GENERAL_COMBO) calcState.combo = defaultComboFor(calcState.champ, calcState.combo);
    calcState.hasComboDefaults = true;
    for (const listName of BUILD_LISTS) {
      calcState[listName] = calcState[listName].map((name) => (name === OLD_QUEST_WITHOUT_BOOTS ? QUEST_WITHOUT_BOOTS : name));
    }
    return true;
  }

  // What a typical player of this champion has at level 11: its skill points, and its items in
  // every build (Build A, Build B and the core build), and its most common keystone. The combo comes from DEFAULT_COMBOS.
  // The champion's most taken keystone; None when the calculator doesn't model it (Conqueror, Guardian...).
  function defaultKeystone(champ) {
    const keystone = expectedGold?.champions?.[champ]?.keystone;
    return PICKABLE_KEYSTONES.includes(keystone) ? keystone : NO_KEYSTONE;
  }
  // The picker's keystones: the champion's most taken modelled ones first (ties in the fixed order), then None.
  function pickerKeystones(champ) {
    const shareByKeystone = expectedGold?.champions?.[champ]?.keystone_shares || {};
    const byPopularity = [...PICKABLE_KEYSTONES].sort((first, second) =>
      (shareByKeystone[second] || 0) - (shareByKeystone[first] || 0) || PICKABLE_KEYSTONES.indexOf(first) - PICKABLE_KEYSTONES.indexOf(second));
    const shown = byPopularity.slice(0, KEYSTONE_PICKER_SLOTS - 1);
    // A chosen keystone past the cut (from saved settings) stays visible in place of the least taken one.
    if (PICKABLE_KEYSTONES.includes(calcState.keystone) && !shown.includes(calcState.keystone)) shown[shown.length - 1] = calcState.keystone;
    return [...shown, NO_KEYSTONE];
  }
  function applyChampionDefaults(champ) {
    calcState.combo = defaultComboFor(champ, calcState.combo);
    const defaults = expectedGold?.champions?.[champ];
    if (!defaults) return;
    calcState.keystone = defaultKeystone(champ);
    for (const [runeName, rune] of Object.entries(RUNE_OPTIONS)) calcState.runes[runeName] = rune.default;
    if (defaults.default_ranks) calcState.ranks = { ...defaults.default_ranks };
    if (defaults.default_items) {
      calcState.buildA = [...defaults.default_items];
      calcState.buildB = [...defaults.default_items];
      calcState.core = [...defaults.default_items];
      calcState.options = calcState.options.map(() => "");   // the last champion's next-item options don't carry over
    }
  }

  const escapeText = (text) => String(text).replace(/[&<>"']/g, (character) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]);

  function currentSetup() {
    const champ = calcState.champ;
    const championLevel = Math.min(Object.keys(ABILITY_MAX_RANKS).reduce((total, ability) => total + (calcState.ranks[ability] || 0), 0), MAX_CHAMPION_LEVEL);
    const kit = kitFor(champ);
    const ranks = { ...calcState.ranks };
    for (const [ability, freeRank] of Object.entries(kit?.freeRanks || {})) ranks[ability] = (ranks[ability] || 0) + freeRank;
    for (const [alias, sourceAbility] of Object.entries(RANK_ALIASES[champ] || {})) ranks[alias] = ranks[sourceAbility];

    const availableAbilities = kit ? window.championKits.comboKeys(kit) : new Set((abilityRowsByChampion[champ] || []).map((row) => row.ability));
    if (ULT_BONUS_AD_BY_RANK[champ]) availableAbilities.add("R");   // no damage row, but it buffs what follows
    const onHitTrigger = ON_HIT_PASSIVES[champ]?.requiresEarlierAbility;
    if (onHitTrigger) availableAbilities.add(onHitTrigger);   // Sivir's W: no damage, but it empowers later attacks
    for (const ability of DAMAGELESS_PASSIVE_TRIGGERS[champ] || []) availableAbilities.add(ability);
    let combo = calcState.combo.replace(/\s/g, "").toUpperCase().split("")
      .filter((token) => token === ATTACK_TOKEN || availableAbilities.has(token));

    const abilityMultipliers = {};
    const abilityAmps = {};   // ability -> [multiplier, note]
    const extraHitSpecs = [];
    let bonusPercentPen = 0;
    let championApBonus = 0;   // a champion's own AP amp (Syndra's Transcendent), on every build
    let burstCount = 0;
    let stardust = 0;
    let enemyMaxHealth = 0;
    let dragonPracticeStacks = null;   // Smolder only
    let passiveStacksAtStart = 0;      // Zaahen's Determination
    const chosen = calcState.specialByChampion[champ] || {};
    const options = CHAMPION_SPECIAL_OPTIONS[champ] || [];
    const optionValue = (option, index) => championOptionValue(option, chosen[index]);
    const typedCombo = combo;
    // Ability swaps first, so every other option sees the combo as it will be played.
    options.forEach((option, index) => {
      if (option.kind === "replace_ability" && optionValue(option, index) !== "Off") {
        combo = combo.map((token) => (token === option.from ? option.to : token));
      }
    });
    abilityRowOverrides = {};
    const kitValues = {};   // a kit's options: id -> number
    if (kit) {
      options.forEach((option, index) => {
        const value = optionValue(option, index);
        kitValues[option.id] = option.toggle ? option.choices[value] ?? 0 : Number(value);
        if (option.alsoSets) kitValues[option.alsoSets.id] = option.alsoSets.values[Number(value)];
      });
      combo = window.championKits.playedCombo(kit, combo, kitValues);
    }
    options.forEach((option, index) => {
      const value = optionValue(option, index);
      if (option.kind === "bolts_hit") {
        const rank = ranks[option.ability] || 0;
        if (rank > 0) {
          const { boltsHit } = boltsHitAtRank(option, chosen[index], rank);
          const fullRow = getAbilityRow(champ, option.ability, rank);
          abilityRowOverrides[`${champ}|${option.ability}|${rank}`] = {
            ...fullRow,
            base: option.firstBoltBase + (boltsHit - 1) * option.laterBoltBaseByRank[rank - 1],
            apRatio: (option.firstBoltApRatio + (boltsHit - 1) * option.laterBoltApRatio) / 100,
          };
        }
      } else if (option.kind === "hit_share") abilityMultipliers[option.ability] = value / 100;
      else if (option.kind === "scale") {
        // A per-cast option holds one value per cast in the combo; walkCombo picks each cast's own.
        const castValues = option.perCast
          ? perCastValues(option, chosen[index], combo.filter((token) => token === option.ability).length) : [value];
        abilityMultipliers[option.ability] = option.perCast ? castValues : value;
        if (option.burstAbility && combo.includes(option.ability)) {
          burstCount = castValues.reduce((total, seconds) => total + Math.floor(seconds), 0);
          extraHitSpecs.push({ count: burstCount, ability: option.burstAbility, label: option.burstLabel });
        }
      } else if (option.kind === "stacks" && option.abilities) {
        for (const [ability, label] of Object.entries(option.abilities)) {
          const neededAbility = option.requiresComboAbility?.[ability];
          if (neededAbility && !combo.includes(neededAbility)) continue;
          const spec = { count: value, ability, label };
          // Twitch's R buffs the E parts when it comes before E in the combo.
          const ultPosition = combo.indexOf("R");
          if (neededAbility && ULT_BONUS_AD_BY_RANK[champ] && ultPosition >= 0 && ultPosition < combo.indexOf(neededAbility)) {
            spec.extraBonusAd = ultBonusAd(champ, ranks);
            if (spec.extraBonusAd) spec.label += " (after R)";
          }
          extraHitSpecs.push(spec);
        }
      } else if (option.kind === "stacks") extraHitSpecs.push({ count: value, ability: option.ability, label: option.label });
      else if (option.kind === "shred") bonusPercentPen = combinePercent(bonusPercentPen, option.choices[value] ?? 0);
      else if (option.kind === "ap_amp") championApBonus += (option.choices[value] ?? 1) - 1;
      else if (option.kind === "ability_amp") {
        const ampMultiplier = (choice) => {
          const multiplier = option.choices[choice] ?? 1;
          if (!option.ampByRank) return multiplier;
          return multiplier && ranks[option.rankedBy] > 0 ? option.ampByRank[ranks[option.rankedBy] - 1] : 1;
        };
        if (option.perCast) {
          // Keyed "Q#0", "Q#1": walkCombo looks up each cast's own.
          const castChoices = perCastValues(option, chosen[index], combo.filter((token) => token === option.ability).length);
          castChoices.forEach((choice, cast) => {
            const multiplier = ampMultiplier(choice);
            if (multiplier !== 1) abilityAmps[`${option.ability}#${cast}`] = [multiplier, option.note];
          });
        } else {
          const multiplier = ampMultiplier(value);
          if (multiplier !== 1) abilityAmps[option.ability] = [multiplier, option.note];
        }
      } else if (option.kind === "dragon_practice") dragonPracticeStacks = value;
      else if (option.kind === "stardust") stardust = value;
      else if (option.kind === "enemy_health") enemyMaxHealth = value;
      else if (option.kind === "passive_stacks") passiveStacksAtStart = Number(value);
    });
    for (const [abilityKey, maxHealthHit] of Object.entries(MAX_HEALTH_MAGIC_HITS)) {
      const [hitChamp, ability] = abilityKey.split("|");
      if (hitChamp !== champ || !(ranks[ability] > 0)) continue;
      const percent = maxHealthHit.percentByRank[ranks[ability] - 1];
      extraHitSpecs.push({
        count: combo.filter((token) => token === ability).length, ratio: 0, damageType: "magic",
        label: `${maxHealthHit.label} (${percent}% of ${enemyMaxHealth} health)`, flat: percent / 100 * enemyMaxHealth,
      });
    }
    let bonusPercentArmorPen = ranks.R > 0 ? ULT_PERCENT_ARMOR_PEN_BY_RANK[champ]?.[ranks.R - 1] || 0 : 0;
    if (kit) {
      // Shred and pen from the kit's buffs count for the whole combo once it includes what gives them.
      const ignored = window.championKits.penetration(window.championKits.start(kit, combo, ranks, championLevel, kitValues),
        { level: championLevel, ap: 0, totalAd: 0, bonusAd: 0, targetMaxHealth: 0, targetMissingShare: 0, bonusAttackSpeed: 0 });
      bonusPercentPen = combinePercent(bonusPercentPen, ignored.magic);
      bonusPercentArmorPen = ignored.armor;
    }
    if (stardust && burstCount) {
      extraHitSpecs.push({
        count: burstCount, label: `Q burst Stardust (${stardust} × 0.031% of ${enemyMaxHealth} health)`,
        flat: stardust * STARDUST_MAX_HEALTH_FRACTION * enemyMaxHealth, ratio: 0, damageType: "magic",
      });
    }
    if (dragonPracticeStacks !== null) {
      const stacks = dragonPracticeStacks;
      // Flap, Flap, Flap fires 5 bolts plus 1 per 100 stacks, all assumed on the target.
      const boltsPerCast = DRAGON_PRACTICE_BASE_BOLTS + Math.floor(stacks / 100);
      abilityMultipliers.E = boltsPerCast;
      const castCount = (ability) => (ranks[ability] > 0 ? combo.filter((token) => token === ability).length : 0);
      for (const [ability, part] of Object.entries(DRAGON_PRACTICE_BONUS)) {
        const hits = castCount(ability) * (ability === "E" ? boltsPerCast : 1);
        extraHitSpecs.push({
          count: hits, label: `${part.label} (${stacks} stacks)`, flat: stacks * part.fraction, ratio: 0, damageType: "magic",
          critScaledFlat: part.critScaling ? stacks : 0, critScaling: part.critScaling,
        });
      }
      if (stacks >= DRAGON_PRACTICE_BURN_STACKS) {
        // Tier 3: each fireball burns for 2.5% max health per 100 bonus AD + 0.5% per 100 stacks, true damage.
        extraHitSpecs.push({
          count: castCount("Q"), label: `Q burn (true, ${enemyMaxHealth} max health)`, damageType: "true", ratio: 0,
          flat: enemyMaxHealth * 0.005 * stacks / 100, bonusAdRatio: enemyMaxHealth * 0.025 / 100,
        });
      }
    }
    const championStats = expectedGold?.champion_stats?.[champ];
    const isRanged = (championStats?.attack_range || 0) > MELEE_MAX_ATTACK_RANGE;
    const keystoneRune = RUNE_OPTIONS[calcState.keystone];
    let stackingKeystone = null;   // Conqueror: no damage row, it raises AD/AP inside the combo
    if (keystoneRune?.stackingAdaptive) {
      const stacksAtStart = Math.min(calcState.runes[calcState.keystone] ?? keystoneRune.default, Math.max(...keystoneRune.choices));
      stackingKeystone = { ...keystoneRune.stackingAdaptive, stacksAtStart, isRanged };
    } else if (keystoneRune) {
      const runeName = calcState.keystone;
      const chosenCount = keystoneRune.choices
        ? Math.min(calcState.runes[runeName] ?? keystoneRune.default, Math.max(...keystoneRune.choices)) : 0;
      const spec = {
        count: chosenCount, label: runeName, damageType: keystoneRune.damageType,
        flat: keystoneRune.damageAtLevel1 !== undefined
          ? interpolateByLevel(keystoneRune.damageAtLevel1, keystoneRune.damageAtLevel18, championLevel) : 0,
        ratio: (keystoneRune.apRatio || 0) / 100, bonusAdRatio: (keystoneRune.bonusAdRatio || 0) / 100,
        bonusHealthRatio: (keystoneRune.bonusHealthPercent || 0) / 100,
      };
      if (keystoneRune.burnRampSeconds) {
        // Seconds past the ramp count 1.75 times: a 4 s burn is worth 3 + 1.75 = 4.75 plain seconds.
        spec.count = Math.min(chosenCount, keystoneRune.burnRampSeconds)
          + (1 + keystoneRune.burnRampAmp) * Math.max(0, chosenCount - keystoneRune.burnRampSeconds);
        spec.label = `${runeName} (${chosenCount} s burn, ×${1 + keystoneRune.burnRampAmp} after ${keystoneRune.burnRampSeconds} s)`;
      } else if (keystoneRune.damagePerSoul) {
        spec.count = 1;
        spec.flat = keystoneRune.flatDamage + keystoneRune.damagePerSoul * chosenCount;
        spec.label = `${runeName} (${chosenCount} souls)`;
      } else if (keystoneRune.empoweredAttacks) {
        spec.count = Math.min(keystoneRune.empoweredAttacks, attackHitCount(champ, combo));
        spec.label = `${runeName} (first ${keystoneRune.empoweredAttacks} attacks)`;
      } else if (keystoneRune.fullStackAttackSpeed) {
        // The bolt grows 1% per 1% bonus attack speed: the rune's own stacks here, the items' in extraHits.
        const baseBolt = isRanged
          ? interpolateByLevel(keystoneRune.rangedDamageAtLevel1, keystoneRune.rangedDamageAtLevel18, championLevel)
          : spec.flat;
        const runeAttackSpeed = isRanged ? keystoneRune.rangedFullStackAttackSpeed : keystoneRune.fullStackAttackSpeed;
        spec.flat = baseBolt * (1 + runeAttackSpeed);
        spec.bonusAttackSpeedRatio = baseBolt;
        spec.label = `${runeName} bolt (${isRanged ? "ranged" : "melee"}, full stacks)`;
      } else if (keystoneRune.maxHealthPercent) {
        // Own max health = base health at this level (Riot's growth curve) + item health in extraHits.
        const baseHealth = baseHealthAtLevel(championStats, championLevel);
        const healthPercent = isRanged ? keystoneRune.rangedMaxHealthPercent : keystoneRune.maxHealthPercent;
        spec.flat = baseHealth * healthPercent / 100;
        spec.bonusHealthRatio = healthPercent / 100;
        spec.label = `${runeName} (${healthPercent}% max health, ${isRanged ? "ranged" : "melee"})`;
      }
      extraHitSpecs.push(spec);
    }
    const firstStrikeMult = calcState.keystone === FIRST_STRIKE ? 1 + FIRST_STRIKE_DAMAGE_AMP : 1;
    const keystoneSpeed = KEYSTONE_MOVE_SPEED[calcState.keystone];
    const keystoneSpeedPercent = keystoneSpeed && (!keystoneSpeed.needsAttack || attackHitCount(champ, combo) > 0)
      ? (isRanged ? keystoneSpeed.ranged : keystoneSpeed.melee) : 0;
    const baseMoveSpeed = expectedGold?.champion_move_speed?.[champ] || 0;
    // Press the Attack's +8% also covers item and rune procs, which are counted outside the combo order:
    // they get it whenever the combo reaches the third attack.
    const attacksInCombo = attackHitCount(champ, combo);
    const pressTheAttack = calcState.keystone === PRESS_THE_ATTACK;
    const procAmp = pressTheAttack && attacksInCombo >= PTA_ATTACKS_REQUIRED ? 1 + PTA_DAMAGE_AMP : 1;
    return { champ, combo, typedCombo, ranks, championLevel, abilityMultipliers, abilityAmps, extraHitSpecs, bonusPercentPen, bonusPercentArmorPen,
      championApBonus, baseMoveSpeed, procAmp, pressTheAttack, firstStrikeMult, isRanged, keystoneSpeedPercent, passiveStacksAtStart,
      stackingKeystone, kit, kitValues };
  }

  const selectedItemNames = () => (calcState.mode === MODE_BUILDS
    ? [...calcState.buildA, ...calcState.buildB] : [...calcState.core, ...calcState.options]);

  // A saved item option outside today's choices (Blackfire seconds below 3) falls back to the default.
  function itemOptionValue(itemName, option) {
    const value = calcState.itemSpecial[option.stateKey ?? itemName] ?? option.default;
    return option.choices && !option.choices.includes(value) ? option.default : value;
  }

  function itemOptionValues() {
    const itemMultipliers = {};
    const itemStackCounts = {};
    const selected = new Set(selectedItemNames());
    for (const [itemName, options] of Object.entries(ITEM_SPECIAL_OPTIONS)) {
      if (!selected.has(itemName)) continue;
      for (const option of options) {
        const value = itemOptionValue(itemName, option);
        if (option.kind === "item_stacks") itemStackCounts[itemName] = value;
        else itemMultipliers[itemName] = value;
      }
    }
    return { itemMultipliers, itemStackCounts };
  }

  // ---------------------------------------------------------------- rendering
  const root = () => document.getElementById("calculator");
  const optionTags = (choices, current) => choices.map((choice) => {
    const [value, label] = Array.isArray(choice) ? choice : [choice, choice];
    return `<option value="${escapeText(value)}"${String(value) === String(current) ? " selected" : ""}>${escapeText(label)}</option>`;
  }).join("");
  // One dropdown per slot. A native <select> can't lay its list out in columns, so this is a button
  // styled like the other selects; it opens a list with AD items on the left and AP items on the right.
  // The square before it clears the slot; the open list spans both, covering it.
  const itemSelect = (listName, slot, current) => `<div class="item-picker">
    <button type="button" class="item-clear-button" data-clear-list="${listName}" data-clear-slot="${slot}"
      aria-label="Clear ${listName} item ${slot + 1}" title="Clear slot"${current ? "" : " disabled"}><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2L8 8M8 2L2 8"/></svg></button>
    <button type="button" class="item-picker-button" data-picker-list="${listName}" data-picker-slot="${slot}"
      aria-haspopup="listbox" aria-expanded="false" aria-label="${listName} item ${slot + 1}">${itemIcon(current)}${
        escapeText(current || (isBootsSlot(listName, slot) ? "(boots slot)" : "—"))}</button>${itemSlotSwitches(current)}</div>`;

  // Switches that belong beside the item itself in its build slot (Manaflow Band on Archangel's/Seraph's).
  function itemSlotSwitches(itemName) {
    return (ITEM_SPECIAL_OPTIONS[itemName] || []).filter((option) => option.inSlot)
      .map((option) => toggleSwitch(option.slotLabel, itemOptionValue(itemName, option) === 1,
        `data-item-special="${escapeText(option.stateKey ?? itemName)}" title="${escapeText(option.label)}"`, true)).join("");
  }

  // "component", "final", or "other" for pseudo-items, from expected-gold.json.
  function itemTier(name) { return expectedGold?.item_tiers?.[name] || "other"; }

  // Item icon from Data Dragon (report/item-icons, listed in expected-gold.json); pseudo-items have none.
  function itemIcon(name) {
    const iconPath = name && expectedGold?.item_icons?.[name];
    return iconPath ? `<img class="item-icon" src="${escapeText(iconPath)}" alt="" loading="lazy">` : "";
  }

  function itemPickerTable(current, bootsOnly) {
    const cell = (name) => (name
      ? `<td class="tier-${itemTier(name)}"><button type="button" role="option" data-pick-item="${escapeText(name)}" aria-selected="${name === current}">${itemIcon(name)}${escapeText(name)}</button></td>`
      : `<td aria-hidden="true"></td>`);
    const emptyRow = (columnSpan) =>
      `<tr><td colspan="${columnSpan}"><button type="button" role="option" data-pick-item="" aria-selected="${!current}">— (empty slot)</button></td></tr>`;
    if (bootsOnly) {
      return `<div class="item-picker-list single-column" role="listbox">
        <table><thead><tr><th>Boots</th></tr></thead>
        <tbody>${emptyRow(1)}${itemNamesByKind.boots.map((name) => `<tr>${cell(name)}</tr>`).join("")}</tbody></table></div>`;
    }
    const adNames = itemNamesByKind.ad;
    const apNames = itemNamesByKind.ap;
    // The shorter column is padded with blank cells so every row has both sides.
    const rowCount = Math.max(adNames.length, apNames.length);
    const rows = Array.from({ length: rowCount }, (_, index) => `<tr>${cell(adNames[index])}${cell(apNames[index])}</tr>`).join("");
    return `<div class="item-picker-list" role="listbox">
      <table><thead><tr><th>AD</th><th>AP</th></tr></thead>
      <tbody>${emptyRow(2)}${rows}</tbody></table></div>`;
  }

  function closeItemPicker() {
    document.querySelectorAll(".item-picker-list").forEach((list) => list.remove());
    document.querySelectorAll('.item-picker-button[aria-expanded="true"]').forEach((button) => button.setAttribute("aria-expanded", "false"));
  }

  function openItemPicker(button) {
    closeItemPicker();
    const listName = button.dataset.pickerList;
    const slot = Number(button.dataset.pickerSlot);
    button.insertAdjacentHTML("afterend", itemPickerTable(calcState[listName][slot], isBootsSlot(listName, slot)));
    button.setAttribute("aria-expanded", "true");
    const list = button.nextElementSibling;
    // Open toward whichever side has room, so the right-hand build's list stays on screen.
    if (button.parentElement.getBoundingClientRect().left + list.offsetWidth > document.documentElement.clientWidth - 8) list.classList.add("align-right");
    (list.querySelector('[aria-selected="true"]') || list.querySelector("button")).focus();
  }

  // A row of number buttons (the site's segmented control). `dataAttribute` is how the change handler
  // tells which setting it is, e.g. 'data-rune="Arcane Comet"'.
  let buttonGroupCount = 0;
  // choiceLabel: the HTML shown for a choice (the keystone picker adds each rune's icon); the choice itself by default.
  function buttonGroup(label, choices, value, dataAttribute, choiceLabel = (choice) => choice) {
    const groupName = `calc-buttons-${buttonGroupCount++}`;
    return `<fieldset class="filter-group calc-field"><legend class="eyebrow">${escapeText(label)}</legend><div class="segmented">${
      choices.map((choice, index) => `<input type="radio" name="${groupName}" id="${groupName}-${index}" value="${choice}" ${dataAttribute}${
        choice === value ? " checked" : ""}><label for="${groupName}-${index}">${choiceLabel(choice)}</label>`).join("")}</div></fieldset>`;
  }
  // A keystone's rune icon from keystone-icons/ ("Press the Attack" -> press_the_attack.webp); None has none.
  const keystoneIcon = (keystone) => (PICKABLE_KEYSTONES.includes(keystone)
    ? `<img class="calc-keystone-icon" src="keystone-icons/${keystone.toLowerCase().replace(/'/g, "").replace(/ /g, "_")}.webp" alt="" aria-hidden="true" onerror="this.remove()">` : "");

  // Five or more choices: a slider across the column that steps from one choice to the next, with a tick
  // per choice. It moves by index; data-choices maps the index back to the choice.
  const SLIDER_MIN_CHOICES = 5;
  // Small labels under a slider, each centred on its spot along the track (fraction 0 to 1).
  const sliderTickLabels = (labelsWithFractions) => `<span class="calc-slider-ticks" aria-hidden="true">${labelsWithFractions.map(([text, fraction]) =>
    `<span style="left:${(fraction * 100).toFixed(3)}%">${escapeText(text)}</span>`).join("")}</span>`;
  // tickLabels: shorter names to print under the ticks (Evelynn's "W1" for "On – W1 (−35%)").
  // headerExtra: markup shown right of the label (Aurelion Sol's per-cast Flying switch).
  function choiceSlider(label, choices, value, dataAttribute, tickLabels = choices, headerExtra = "") {
    const tickListId = `calc-ticks-${buttonGroupCount++}`;
    const index = Math.max(0, choices.findIndex((choice) => String(choice) === String(value)));
    const lastIndex = choices.length - 1;
    return `<div class="calc-field"><div class="calc-slider-head"><span class="eyebrow">${escapeText(label)}</span>${headerExtra}</div>` +
      `<input type="range" min="0" max="${lastIndex}" step="1" value="${index}" list="${tickListId}" aria-label="${escapeText(label)}" ` +
      `aria-valuetext="${escapeText(choices[index])}" data-choices="${escapeText(JSON.stringify(choices))}" ${dataAttribute}>` +
      `<datalist id="${tickListId}">${choices.map((_, choiceIndex) => `<option value="${choiceIndex}"></option>`).join("")}</datalist>` +
      `${sliderTickLabels(tickLabels.map((text, choiceIndex) => [text, choiceIndex / lastIndex]))}</div>`;
  }
  // Buttons for a short list of choices, a stepped slider for a long one.
  const choiceControl = (label, choices, value, dataAttribute, headerExtra = "") => (choices.length >= SLIDER_MIN_CHOICES
    ? choiceSlider(label, choices, value, dataAttribute, choices, headerExtra) : buttonGroup(label, choices, value, dataAttribute));
  // An on/off switch; `small` is the compact one that sits beside a label.
  const toggleSwitch = (label, isOn, dataAttribute, small = false) =>
    `<label class="toggle${small ? " toggle-small" : ""}"><input type="checkbox" role="switch" ${dataAttribute}${isOn ? " checked" : ""}>` +
    `<span class="toggle-track" aria-hidden="true"></span><span>${escapeText(label)}</span></label>`;

  function renderControls() {
    buttonGroupCount = 0;
    const champ = calcState.champ;
    const setup = currentSetup();
    const champions = Object.keys(abilityRowsByChampion).sort((first, second) => first.localeCompare(second));
    const chosen = calcState.specialByChampion[champ] || {};
    const championOptions = CHAMPION_SPECIAL_OPTIONS[champ] || [];
    const championControls = championOptions.map((option, index) => {
      const value = championOptionValue(option, chosen[index]);
      if (option.kind === "bolts_hit") {
        // 1 to the bolts this rank fires (Mel's Q: 6 at rank 1 ... 10 at rank 5); hidden while the ability is unranked.
        const rank = calcState.ranks[option.ability] || 0;
        if (rank <= 0) return "";
        const { boltCount, boltsHit } = boltsHitAtRank(option, chosen[index], rank);
        return choiceControl(`${option.label} (of ${boltCount})`, Array.from({ length: boltCount }, (_, boltIndex) => boltIndex + 1),
          boltsHit, `data-champ-special="${index}"`);
      }
      // A per-cast switch is drawn beside its ability's per-cast slider instead of on its own.
      if (option.perCast && option.kind === "ability_amp") return "";
      if (option.perCast) {
        // One control per cast of the ability in the combo, none when it isn't cast.
        const castCount = setup.combo.filter((token) => token === option.ability).length;
        const castValues = perCastValues(option, chosen[index], castCount);
        const castSwitches = championOptions.map((switchOption, switchIndex) => [switchOption, switchIndex])
          .filter(([switchOption]) => switchOption.perCast && switchOption.kind === "ability_amp" && switchOption.ability === option.ability);
        return castValues.map((castValue, cast) => {
          const switches = castSwitches.map(([switchOption, switchIndex]) => toggleSwitch(switchOption.label,
            perCastValues(switchOption, chosen[switchIndex], castCount)[cast] !== "Off",
            `data-champ-special="${switchIndex}" data-cast="${cast}"`, true)).join("");
          return choiceControl(castValues.length > 1 ? `${option.label}, cast ${cast + 1}` : option.label,
            option.choices, castValue, `data-champ-special="${index}" data-cast="${cast}"`, switches);
        }).join("");
      }
      if (option.display === "slider") {
        // Smooth, with a label every tickStep (Stardust: 0, 100, ... 600).
        // Too many to fit: round numbers further apart (1 to 20 shows 2, 4 ... 20).
        const labelStep = [1, 2, 5, 10, 20, 25, 50, 100].map((multiple) => multiple * option.tickStep)
          .find((step) => (option.max - option.min) / step <= 10);
        const tickValues = [];
        for (let tickValue = Math.ceil(option.min / labelStep) * labelStep; tickValue <= option.max; tickValue += labelStep) tickValues.push(tickValue);
        // alsoSets: a second number that follows the slider (Tibbers' autos: how long they take).
        const { alsoSets } = option;
        const readout = `${option.showValue || alsoSets ? `: <output>${value}</output>` : ""}${
          alsoSets ? ` <small class="calc-slider-note" data-note-values="${escapeText(JSON.stringify(alsoSets.values))}" data-note-unit="${escapeText(alsoSets.unit)}">(${alsoSets.values[value]} ${escapeText(alsoSets.unit)})</small>` : ""}`;
        return `<label class="calc-field"><span class="eyebrow">${escapeText(option.label)}${readout}</span>` +
          `<input type="range" min="${option.min}" max="${option.max}" step="1" value="${value}" data-champ-special="${index}">` +
          `${sliderTickLabels(tickValues.map((tickValue) => [tickValue, (tickValue - option.min) / (option.max - option.min)]))}</label>`;
      }
      if (option.kind === "ap_amp" || option.toggle) {
        // An on/off switch, like Press the Attack.
        return toggleSwitch(option.label, value !== "Off", `data-champ-special="${index}"`);
      }
      if (option.display === "buttons") return choiceControl(option.label, option.choices, value, `data-champ-special="${index}"`);
      // Labelled choices ({label: value}) list their labels; the label is what gets saved.
      const choices = Array.isArray(option.choices) ? option.choices : Object.keys(option.choices);
      if (choices.length >= SLIDER_MIN_CHOICES) return choiceSlider(option.label, choices, value, `data-champ-special="${index}"`, option.tickLabels);
      return `<label class="calc-field"><span class="eyebrow">${escapeText(option.label)}</span><select data-champ-special="${index}">${optionTags(choices, value)}</select></label>`;
    });
    const itemControls = [];
    const selected = new Set(selectedItemNames());
    const renderedStateKeys = new Set();   // a switch shared by two items (Manaflow Band) shows once
    for (const [itemName, options] of Object.entries(ITEM_SPECIAL_OPTIONS)) {
      if (!selected.has(itemName)) continue;
      for (const option of options) {
        if (option.inSlot) continue;   // shown in the item's build slot instead
        const value = itemOptionValue(itemName, option);
        if (renderedStateKeys.has(option.stateKey ?? itemName)) continue;
        renderedStateKeys.add(option.stateKey ?? itemName);
        const stateKey = escapeText(option.stateKey ?? itemName);
        if (option.toggle) {
          itemControls.push(toggleSwitch(option.label, value === 1, `data-item-special="${stateKey}"`));
        } else if (option.display === "buttons" || option.choices?.length >= SLIDER_MIN_CHOICES) {
          itemControls.push(choiceControl(option.label, option.choices, value, `data-item-special="${stateKey}"`));
        } else if (option.kind === "item_stacks" && option.tickStep) {
          // Smooth, with a label every tickStep (Yun Tal: 0, 25, ... 125).
          const tickValues = [];
          for (let tickValue = option.min; tickValue <= option.max; tickValue += option.tickStep) tickValues.push(tickValue);
          itemControls.push(`<label class="calc-field"><span class="eyebrow">${escapeText(option.label)}</span>` +
            `<input type="range" min="${option.min}" max="${option.max}" step="1" value="${value}" data-item-special="${stateKey}">` +
            `${sliderTickLabels(tickValues.map((tickValue) => [tickValue, (tickValue - option.min) / (option.max - option.min)]))}</label>`);
        } else if (option.kind === "item_stacks") {
          itemControls.push(`<label class="calc-field"><span class="eyebrow">${escapeText(option.label)}: <output>${value}</output></span><input type="range" min="${option.min}" max="${option.max}" value="${value}" data-item-special="${stateKey}"></label>`);
        } else {
          itemControls.push(`<label class="calc-field"><span class="eyebrow">${escapeText(option.label)}</span><select data-item-special="${stateKey}">${optionTags(option.choices, value)}</select></label>`);
        }
      }
    }
    // One keystone at a time, in a 4-column grid (two rows); only the chosen one's amount control shows.
    const keystonePicker = `<div class="calc-keystones">${buttonGroup("Keystone", pickerKeystones(champ), calcState.keystone, "data-keystone",
      (keystone) => `${keystoneIcon(keystone)}<span>${keystone}</span>`)}</div>`;
    const chosenRune = RUNE_OPTIONS[calcState.keystone];
    let runeControls = "";
    if (calcState.keystone === HAIL_OF_BLADES) {
      runeControls = `<span class="calc-hint">Bonus true damage on the first two attacks in the combo.</span>`;
    } else if (calcState.keystone === FIRST_STRIKE) {
      runeControls = `<span class="calc-hint">Adds 7% of all damage dealt as true damage.</span>`;
    } else if (calcState.keystone === FLEET_FOOTWORK) {
      runeControls = `<span class="calc-hint">No damage. Its energized attack adds 20% move speed (15% ranged) for 1 s, counted in the build's combat speed when the combo has an attack.</span>`;
    } else if (calcState.keystone === STORMRAIDERS_SURGE) {
      runeControls = `<span class="calc-hint">No damage. Dealing 25% of the target's max health within 3 s adds 48% move speed (36% ranged) for 4 s, counted in the build's combat speed (assumes the combo reaches it).</span>`;
    } else if (chosenRune) {
      const runeName = calcState.keystone;
      const activations = Math.min(calcState.runes[runeName] ?? chosenRune.default, Math.max(...chosenRune.choices));
      runeControls = chosenRune.display === "buttons" || chosenRune.choices.length >= SLIDER_MIN_CHOICES
        ? choiceControl(chosenRune.label, chosenRune.choices, activations, `data-rune="${escapeText(runeName)}"`)
        : `<label class="calc-field"><span class="eyebrow">${escapeText(chosenRune.label)}</span><select data-rune="${escapeText(runeName)}">${optionTags(chosenRune.choices, activations)}</select></label>`;
    } else if (calcState.keystone === PRESS_THE_ATTACK) {
      runeControls = `<span class="calc-hint">Procs on the 3rd attack hit in the combo (Lucian's passive second shot counts as one), then amplifies the rest of the combo by 8%.</span>`;
    }

    document.getElementById("calc-controls").innerHTML = `
      <label class="calc-field"><span class="eyebrow">Champion</span><select id="calc-champ">${optionTags(champions, champ)}</select></label>
      <label class="calc-field"><span class="eyebrow">Combo</span><input class="search" id="calc-combo" type="text" value="${escapeText(calcState.combo)}" placeholder="e.g. QAWAR" autocomplete="off" spellcheck="false"><span class="calc-hint">Input "a" for an attack, e.g. QAWAR${COMBO_HINTS[champ] ? ` ${escapeText(COMBO_HINTS[champ])}` : ""}</span></label>
      ${kitFor(champ)?.notes ? `<details class="calc-hint calc-kit-notes"><summary>How ${escapeText(champ)} is counted</summary>${escapeText(kitFor(champ).notes)}</details>` : ""}
      <div class="calc-field"><span class="eyebrow">Ability ranks</span><div class="calc-ranks">${Object.entries(maxRanksFor(champ)).map(([ability, maxRank]) =>
        `<label><span>${ability}</span><select data-rank="${ability}">${optionTags(Array.from({ length: maxRank + 1 }, (_, rank) => rank), calcState.ranks[ability] || 0)}</select></label>`).join("")}</div>
        <span class="calc-hint">Champion level ${setup.championLevel}</span></div>
      ${championControls.length ? `<h3 class="calc-group-title">${escapeText(champ)} Special</h3>${championControls.join("")}` : ""}
      ${itemControls.length ? `<h3 class="calc-group-title">Items</h3>${itemControls.join("")}` : ""}
      <h3 class="calc-group-title">Runes</h3>
      ${keystonePicker}
      ${runeControls}
      ${procEstimateHint(setup)}`;
  }

  // "If the combo is done as fast as possible, Comet activates 2 times", per build when their haste differs.
  function procEstimateHint(setup) {
    if (!setup.combo.length) return "";
    const buildLists = calcState.mode === MODE_BUILDS ? [["Build A", calcState.buildA], ["Build B", calcState.buildB]] : [["Core build", calcState.core]];
    const estimates = buildLists.map(([label, names]) => [label, comboProcEstimate(setup, buildAbilityHaste(names, setup.isRanged), calcState.keystone)]);
    if (!estimates[0][1]) return "";
    const keystoneShortName = calcState.keystone === ARCANE_COMET ? "Comet" : "Aery";
    const timesText = (count) => `${count} time${count === 1 ? "" : "s"}`;
    const counts = estimates.map(([, estimate]) => estimate.activations);
    const countText = counts.every((count) => count === counts[0])
      ? timesText(counts[0]) : estimates.map(([label, estimate]) => `${timesText(estimate.activations)} (${label})`).join(", ");
    const tooltip = `${COMBO_SECONDS_PER_ACTION} s per cast or attack, longer for channels; repeated abilities wait for their cooldown after ability haste. `
      + estimates.map(([label, estimate]) => `${label}: combo takes ${estimate.seconds.toFixed(1)} s.`).join(" ")
      + (calcState.keystone === ARCANE_COMET ? " Comet recharges in 20-6.59 s by level, unaffected by haste."
        : ` Aery is ready again about ${AERY_SECONDS_UNTIL_READY} s after she hits.`);
    return `<p class="calc-hint" title="${escapeText(tooltip)}">If the combo is done as fast as possible, ${keystoneShortName} activates ${countText}.</p>`;
  }

  // A stat icon from stat-icons/ (rune shards adaptive_force, ability_haste, movement_speed; gold.svg), sized to the text.
  const statIcon = (iconName, extension = "webp") => `<img class="calc-stat-icon" src="stat-icons/${iconName}.${extension}" alt="" aria-hidden="true">`;
  const penetrationText = (percentPen, flatPen, word) => `${(percentPen * 100).toFixed(0)}% + ${flatPen.toFixed(0)} ${word}`;
  // A champion stat at a level, on Riot's stat growth curve.
  function statAtLevel(baseValue, growthPerLevel, championLevel) {
    const levelsGained = championLevel - 1;
    return baseValue + growthPerLevel * levelsGained * (0.7025 + 0.0175 * levelsGained);
  }
  // Champion base health at a level (0 when the champion has no stats).
  function baseHealthAtLevel(championStats, championLevel) {
    return championStats ? statAtLevel(championStats.hp, championStats.hp_per_level, championLevel) : 0;
  }

  // The stat box under a build. Line 1: the damage stat (AP and magic pen, AD and lethality when the build
  // has bonus AD) and ability haste. Line 2: health and move speed. Line 3: the build's price and how it
  // compares with a typical player's gold.
  function buildStatBox(build, names, championLevel) {
    const damageStats = [];
    const apTotal = build.ap * build.apMult;
    if (apTotal || !build.bonusAd) damageStats.push(`${statIcon("adaptive_force")}${apTotal.toFixed(0)} AP · ${penetrationText(build.percentPen, build.flatPen, "pen")}`);
    if (build.bonusAd) {
      let adText = `${statIcon("adaptive_force")}${build.bonusAd.toFixed(0)} bonus AD`;
      if (build.percentArmorPen || build.flatArmorPen) adText += ` · ${penetrationText(build.percentArmorPen, build.flatArmorPen, "lethality")}`;
      damageStats.push(adText);
    }
    // Line 1: damage stat(s), then ability haste and the cooldown reduction it works out to: haste / (100 + haste).
    const cooldownReductionPercent = (build.abilityHaste / (100 + build.abilityHaste) * 100).toFixed(0);
    const damageAndHasteLine = damageStats.map((text) => `<span class="calc-stat">${text}</span>`).join("")
      + `<span class="calc-stat" title="Ability haste (cooldown reduction)">`
      + `${statIcon("ability_haste")}${build.abilityHaste} AH (${cooldownReductionPercent}% CDR)</span>`;
    // Line 2: total health at this level (base + items), then move speed before → once the combo connects
    // (Cosmic Drive, Crimson Lucidity, speed keystones); one number when equal.
    const totalHealth = baseHealthAtLevel(expectedGold?.champion_stats?.[calcState.champ], championLevel) + build.bonusHealth;
    let healthAndSpeedLine = `<span class="calc-stat" title="Health at level ${championLevel} (base + items)">${statIcon("health")}${totalHealth.toFixed(0)} HP</span>`;
    if (build.moveSpeed) {
      const speedBefore = build.moveSpeedBeforeFirstAbility.toFixed(0);
      const speedAfter = build.moveSpeed.toFixed(0);
      healthAndSpeedLine += speedBefore === speedAfter
        ? `<span class="calc-stat" title="Move speed">${statIcon("movement_speed")}${speedAfter} MS</span>`
        : `<span class="calc-stat" title="Move speed, then once the combo connects (Cosmic Drive, Crimson Lucidity, Fleet Footwork, Stormraider's Surge)">${statIcon("movement_speed")}${speedBefore} → ${speedAfter} MS</span>`;
    }
    // Line 3: build price and how it compares with a typical player's gold.
    const goldLine = `<span class="calc-stat" title="Build price">${statIcon("gold", "svg")}${Math.round(build.cost).toLocaleString("en-US")}</span>`
      + goldWarning(names, championLevel, true);
    return `<div class="calc-stat-box tabular"><div class="calc-stat-line">${damageAndHasteLine}</div>`
      + `<div class="calc-stat-line">${healthAndSpeedLine}</div>`
      + `<div class="calc-stat-line calc-gold-line">${goldLine}</div></div>`;
  }

  // Shop price of the build against the gold a typical player of this champion has earned on reaching
  // this level (median of recent Diamond+ games). Red: the build needs a gold lead. Green: it fits.
  // compact: a short span for the stat box ("▼ 899 gold below a typical lvl 11 Syndra").
  function goldWarning(names, championLevel, compact = false) {
    const champion = expectedGold?.champions?.[calcState.champ];
    const buildItems = itemsFromNames(names);
    if (!champion || championLevel < 1 || !buildItems.length) return "";
    const price = buildItems.reduce((total, item) => total + (Number(item.Price) || 0), 0);
    const typicalGold = champion.gold_by_level[championLevel - 1];
    if (typicalGold == null) {
      const tooFewText = `Too few ${escapeText(calcState.champ)} games reach level ${championLevel} for a typical-gold figure.`;
      return compact ? `<span class="calc-hint">${tooFewText}</span>` : `<p class="calc-hint">${tooFewText}</p>`;
    }
    const difference = price - typicalGold;
    const isOver = difference > 0;
    const format = (value) => Math.round(value).toLocaleString("en-US");
    const tooltip = `Build price ${format(price)} gold vs ${format(typicalGold)} gold earned by a typical ${calcState.champ} ` +
      `(${champion.position.toLowerCase()}) on reaching level ${championLevel}, the median of ${champion.games} recent Diamond+ games.`;
    const levelText = compact ? `lvl ${championLevel} ${escapeText(calcState.champ)}` : `${escapeText(calcState.champ)} at level ${championLevel}`;
    const text = `${isOver ? "▲" : "▼"} ${format(Math.abs(difference))} gold ${isOver ? "above" : "below"} a typical ${levelText}`;
    const tag = compact ? "span" : "p";
    return `<${tag} class="calc-gold-warning ${isOver ? "is-over" : "is-under"} tabular" title="${escapeText(tooltip)}">${text}</${tag}>`;
  }

  function renderBuilds(builds, baselineBuild, championLevel) {
    const container = document.getElementById("calc-builds");
    if (calcState.mode === MODE_BUILDS) {
      container.innerHTML = ["A", "B"].map((letter, index) => {
        const listName = letter === "A" ? "buildA" : "buildB";
        const otherLetter = letter === "A" ? "B" : "A";
        const copyButton = ` <button type="button" class="calc-text-button" id="calc-copy-build-${otherLetter.toLowerCase()}">(copy over build ${otherLetter})</button>`;
        return `<div class="calc-build" style="--series:${SERIES_COLORS[index]}"><h3>Build ${letter}${copyButton}</h3>
          <div class="calc-slots">${calcState[listName].map((name, slot) => itemSelect(listName, slot, name)).join("")}</div>
          ${buildStatBox(builds[index][1], calcState[listName], championLevel)}</div>`;
      }).join("");
    } else {
      // Under the lists, one stat box per option: the core with that item bought. Neither picked yet: just the core.
      const optionBox = (name, slot) => {
        const { names, consumed } = coreWithOption(name);
        const detail = name ? `${Number(itemByName[name]?.Cost || 0).toFixed(0)} gold${consumed.length ? ` · replaces ${consumed.map(escapeText).join(", ")}` : ""}` : "core build as it is";
        return `<div class="calc-build calc-option-summary" style="--series:${SERIES_COLORS[slot]}"><h4>${itemIcon(name)}${escapeText(name || "(No item)")} <span class="calc-hint tabular">${detail}</span></h4>
          ${buildStatBox(builds[slot][1], names, championLevel)}</div>`;
      };
      container.innerHTML = `<div class="calc-build"><h3>Core build</h3>
          <div class="calc-slots">${calcState.core.map((name, slot) => itemSelect("core", slot, name)).join("")}</div></div>
        <div class="calc-build"><h3>Next item options</h3>
          <div class="calc-slots">${calcState.options.map((name, slot) =>
            `<div class="calc-option" style="--series:${SERIES_COLORS[slot]}">${itemSelect("options", slot, name)}</div>`).join("")}</div></div>
        ${calcState.options.some(Boolean) ? calcState.options.map(optionBox).join("")
          : `<div class="calc-build calc-option-summary"><h4>Core build</h4>${buildStatBox(baselineBuild, calcState.core, championLevel)}</div>`}`;
    }
  }

  function niceStep(range) {
    const rough = range / 5;
    const magnitude = 10 ** Math.floor(Math.log10(rough || 1));
    const scaled = rough / magnitude;
    return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10) * magnitude;
  }

  // hpBarGroups: one group per target ({target, bars: [{label, color, split}]}, a bar per build), drawn where
  // the lines' 125-150 armor/MR would be. Each bar is the combo against the target as a share of its HP,
  // stacked Base, AP, Pen.
  function renderChart(title, yLabel, series, goldNote, hpBarGroups = []) {
    const width = 820;
    const height = 420;
    const margin = { top: 16, right: 22, bottom: 52, left: 84 };
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const hasBars = hpBarGroups.length > 0;
    // With bars, the lines stop at HP_BAR_START_RESIST and the bars take the rest of the width.
    const lineResistCount = hasBars ? RESIST_VALUES.indexOf(HP_BAR_START_RESIST) + 1 : RESIST_VALUES.length;
    const lineResists = RESIST_VALUES.slice(0, lineResistCount);
    const lineMaxResist = lineResists.at(-1);
    // With bars, the lines give up a further 5% of their width so the bars get more room.
    const LINE_WIDTH_SHARE_WITH_BARS = 0.95;
    const linePlotWidth = plotWidth * (lineMaxResist - RESIST_VALUES[0]) / (RESIST_VALUES.at(-1) - RESIST_VALUES[0])
      * (hasBars ? LINE_WIDTH_SHARE_WITH_BARS : 1);
    const lineValues = (line) => line.values.slice(0, lineResistCount);
    const allValues = series.flatMap(lineValues);
    const yMin = Math.min(0, ...allValues);
    const step = niceStep(Math.max(...allValues, 1) - yMin);
    const yMax = Math.ceil(Math.max(...allValues, step) / step) * step;
    const yBottom = Math.floor(yMin / step) * step;
    const xScale = (resist) => margin.left + (resist - RESIST_VALUES[0]) / (lineMaxResist - RESIST_VALUES[0]) * linePlotWidth;
    const yScale = (value) => margin.top + (1 - (value - yBottom) / (yMax - yBottom)) * plotHeight;

    let grid = "";
    for (let value = yBottom; value <= yMax + step / 2; value += step) {
      grid += `<line x1="${margin.left}" x2="${margin.left + linePlotWidth}" y1="${yScale(value)}" y2="${yScale(value)}" class="calc-grid"/>
        <text x="${margin.left - 8}" y="${yScale(value) + 4}" text-anchor="end" class="calc-tick">${Number(value.toFixed(2))}%</text>`;
    }
    for (let resist = 25; resist <= lineMaxResist; resist += 25) {
      grid += `<text x="${xScale(resist)}" y="${height - margin.bottom + 20}" text-anchor="middle" class="calc-tick">${resist}</text>`;
    }
    const lines = series.map((line) => `<polyline fill="none" stroke="${line.color}" stroke-width="3" stroke-linejoin="round" points="${
      lineValues(line).map((value, index) => `${xScale(RESIST_VALUES[index]).toFixed(1)},${yScale(value).toFixed(1)}`).join(" ")}"/>`).join("");

    // HP bars, one group per target (the champion's mirror, then the support): the target's HP bar (green,
    // its icon on top), then each build's combo damage on the same scale. Packed tight to the right edge.
    const barsLeft = margin.left + linePlotWidth;
    const barsBottom = margin.top + plotHeight;
    const BARS_LEFT_PADDING = 8;
    const BARS_RIGHT_EDGE = width;
    const BAR_GROUP_GAP = 8;
    // The two-line title starts in the top margin; the bars may reach just under its second line.
    const BARS_TITLE_LINE_HEIGHT = 13;
    const BARS_TITLE_BASELINE = margin.top - 4 + BARS_TITLE_LINE_HEIGHT;
    const BARS_TITLE_GAP = 8;   // about a lowercase letter's height of space under the title
    const PERCENT_LABEL_HEIGHT = 14;
    const barsPerGroup = hasBars ? 1 + hpBarGroups[0].bars.length : 0;
    const barWidth = hasBars
      ? (BARS_RIGHT_EDGE - barsLeft - BARS_LEFT_PADDING - BAR_GROUP_GAP * (hpBarGroups.length - 1)) / (hpBarGroups.length * barsPerGroup) : 0;
    // As tall as fits: the HP bar (100%) with its icon on top, and the highest damage bar with its % label.
    const barsHeight = barsBottom - BARS_TITLE_BASELINE - BARS_TITLE_GAP;
    const highestDamagePercent = Math.max(0, ...hpBarGroups.flatMap((group) => group.bars.map((bar) => bar.split.total / group.target.health * 100)));
    const heightPerPercent = Math.min((barsHeight - barWidth) / 100,
      highestDamagePercent ? (barsHeight - PERCENT_LABEL_HEIGHT) / highestDamagePercent : Infinity);
    const barHoverZones = [];
    let hpBars = "";
    if (hasBars) {
      const barsCenter = (barsLeft + BARS_LEFT_PADDING + BARS_RIGHT_EDGE) / 2;
      const supportTitleName = hpBarGroups.find((group) => group.target.isSupport)?.target.name ?? "Leona";
      hpBars += `<defs><linearGradient id="calc-health-gradient" x1="0" y1="0" x2="0" y2="1">`
        + `<stop offset="0" stop-color="#7cc497"/><stop offset="1" stop-color="#3e8a5c"/></linearGradient></defs>`
        + `<line x1="${barsLeft}" x2="${barsLeft}" y1="${margin.top}" y2="${barsBottom}" class="calc-bars-divider"/>`
        + `<text x="${barsCenter.toFixed(1)}" y="${BARS_TITLE_BASELINE - BARS_TITLE_LINE_HEIGHT}" text-anchor="middle" class="calc-bar-title">`
        + `<tspan x="${barsCenter.toFixed(1)}">Dmg compared to your own HP</tspan>`
        + `<tspan x="${barsCenter.toFixed(1)}" dy="${BARS_TITLE_LINE_HEIGHT}">and vs a ${escapeText(supportTitleName)} support</tspan></text>`;
      const fullHealthTop = barsBottom - 100 * heightPerPercent;
      hpBarGroups.forEach((group, groupIndex) => {
        const groupLeft = barsLeft + BARS_LEFT_PADDING + groupIndex * (barsPerGroup * barWidth + BAR_GROUP_GAP);
        // The target's HP bar: 100% tall, its HP written near the top, its icon above.
        hpBars += `<rect x="${groupLeft.toFixed(1)}" y="${fullHealthTop.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${(barsBottom - fullHealthTop).toFixed(1)}" class="calc-bar-health"/>`
          + `<text x="${(groupLeft + barWidth / 2).toFixed(1)}" y="${(fullHealthTop + 12).toFixed(1)}" text-anchor="middle" class="calc-bar-health-label">${group.target.health.toFixed(0)}</text>`
          + `<image href="${escapeText(group.target.icon)}" x="${groupLeft.toFixed(1)}" y="${(fullHealthTop - barWidth).toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barWidth.toFixed(1)}"/>`;
        barHoverZones.push({ left: groupLeft, right: groupLeft + barWidth, group });
        group.bars.forEach((bar, barIndex) => {
          const barLeft = groupLeft + (barIndex + 1) * barWidth;
          const segments = [
            ["Base", bar.split.base, `color-mix(in srgb, ${bar.color} 72%, black)`],
            [bar.split.scalingLabel, bar.split.scaling, bar.color],
            ["Pen", bar.split.pen, `color-mix(in srgb, ${bar.color} 62%, white)`],
          ];
          let segmentBottom = barsBottom;
          for (const [segmentLabel, damage, fill] of segments) {
            const segmentHeight = Math.max(0, damage / group.target.health * 100 * heightPerPercent);
            if (!segmentHeight) continue;
            segmentBottom -= segmentHeight;
            hpBars += `<rect x="${barLeft.toFixed(1)}" y="${segmentBottom.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${segmentHeight.toFixed(1)}" style="fill:${fill}"/>`;
            if (segmentHeight >= 11) {
              hpBars += `<text x="${(barLeft + barWidth / 2).toFixed(1)}" y="${(segmentBottom + segmentHeight / 2 + 3).toFixed(1)}" text-anchor="middle" class="calc-bar-segment-label">${segmentLabel}</text>`;
            }
          }
          hpBars += `<text x="${(barLeft + barWidth / 2).toFixed(1)}" y="${(segmentBottom - 4).toFixed(1)}" text-anchor="middle" class="calc-bar-percent">${(bar.split.total / group.target.health * 100).toFixed(0)}%</text>`;
          barHoverZones.push({ left: barLeft, right: barLeft + barWidth, group, bar });
        });
      });
    }

    // Break-even points: wherever two lines cross, interpolated between the two neighbouring resist samples.
    const breakevenPoints = [];
    series.forEach((firstLine, firstIndex) => series.slice(firstIndex + 1).forEach((secondLine) => {
      for (let index = 0; index < lineResistCount - 1; index++) {
        const gapHere = firstLine.values[index] - secondLine.values[index];
        const gapNext = firstLine.values[index + 1] - secondLine.values[index + 1];
        if (gapHere * gapNext >= 0) continue;
        const fraction = gapHere / (gapHere - gapNext);
        const resist = RESIST_VALUES[index] + fraction * (RESIST_VALUES[index + 1] - RESIST_VALUES[index]);
        const value = firstLine.values[index] + fraction * (firstLine.values[index + 1] - firstLine.values[index]);
        breakevenPoints.push({ resist, value, x: xScale(resist), y: yScale(value), firstLine, secondLine });
      }
    }));
    const breakevenDots = breakevenPoints.map((point) =>
      `<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="6" class="calc-breakeven-dot"/>`).join("");
    const BREAKEVEN_HOVER_DISTANCE = 24;

    document.getElementById("calc-chart").innerHTML = `
      <h3 class="calc-chart-title">${escapeText(title)}</h3>
      ${goldNote ? `<p class="calc-hint">${escapeText(goldNote)}</p>` : ""}
      <div class="legend">${series.map((line) => `<span class="legend-item"><svg width="18" height="4"><rect width="18" height="4" rx="2" fill="${line.color}"/></svg>${escapeText(line.label)}</span>`).join("")}${
        hasBars ? `<span class="calc-bar-note">${hpBarGroups.map((group, groupIndex) =>
          `<span>${groupIndex ? "Right" : "Left"} bars: lvl ${group.target.level} ${escapeText(group.target.name)}${group.target.isSupport ? " support" : ""}</span>`).join("")}</span>` : ""}</div>
      <div class="calc-chart-frame">
        <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeText(title)}">
          ${grid}
          <text x="${margin.left + linePlotWidth / 2}" y="${height - 10}" text-anchor="middle" class="calc-axis-label">Enemy armor/MR</text>
          <text transform="translate(14, ${margin.top + plotHeight / 2}) rotate(-90)" text-anchor="middle" class="calc-axis-label">${escapeText(yLabel)}</text>
          ${lines}
          ${hpBars}
          ${breakevenDots}
          <line id="calc-hover-line" y1="${margin.top}" y2="${margin.top + plotHeight}" class="calc-hover-line" visibility="hidden"/>
          <rect x="${margin.left}" y="${margin.top}" width="${plotWidth}" height="${plotHeight}" fill="transparent" id="calc-hover-target"/>
        </svg>
        <div class="tooltip calc-tooltip" id="calc-tooltip" hidden></div>
      </div>`;

    const svg = document.querySelector("#calc-chart .calc-chart-frame svg");
    const hoverLine = document.getElementById("calc-hover-line");
    const tooltip = document.getElementById("calc-tooltip");
    const target = document.getElementById("calc-hover-target");
    target.addEventListener("mousemove", (event) => {
      const box = svg.getBoundingClientRect();
      const svgX = (event.clientX - box.left) / box.width * width;
      const svgY = (event.clientY - box.top) / box.height * height;
      const placeTooltip = () => {
        tooltip.hidden = false;
        const frame = tooltip.parentElement.getBoundingClientRect();
        const left = event.clientX - frame.left + 14;
        tooltip.style.left = `${Math.max(4, Math.min(left, frame.width - tooltip.offsetWidth - 4))}px`;
        tooltip.style.top = `${event.clientY - frame.top + 14}px`;
      };
      // Over the HP bars: the bar under the pointer, its target and the Base / AP / Pen damage.
      if (hasBars && svgX > barsLeft) {
        hoverLine.setAttribute("visibility", "hidden");
        const zone = barHoverZones.find((candidate) => svgX >= candidate.left && svgX <= candidate.right);
        if (!zone) { tooltip.hidden = true; return; }
        const barTarget = zone.group.target;
        const targetName = `lvl ${barTarget.level} ${escapeText(barTarget.name)}${barTarget.isSupport ? " support" : ""}`;
        const targetLines = `<p>${barTarget.health.toFixed(0)} HP · ${barTarget.armor.toFixed(0)} armor · ${barTarget.magicResist.toFixed(0)} MR</p>`
          + `<p class="calc-hint">Typical items: ${barTarget.items.length ? barTarget.items.map(escapeText).join(", ") : "none with defensive stats"}</p>`;
        if (zone.bar) {
          const { split } = zone.bar;
          const damageLine = (label, damage) =>
            `<dt>${label}</dt><dd>${damage.toFixed(0)} (${(damage / barTarget.health * 100).toFixed(0)}% HP)</dd>`;
          tooltip.innerHTML = `<h4><span style="color:${zone.bar.color}">●</span> ${escapeText(zone.bar.label)} vs ${targetName}</h4>${targetLines}`
            + `<dl>${damageLine("Base", split.base)}${damageLine(split.scalingLabel, split.scaling)}${damageLine("Pen", split.pen)}${damageLine("Total", split.total)}</dl>`;
        } else {
          tooltip.innerHTML = `<h4>${targetName}</h4>${targetLines}`;
        }
        placeTooltip();
        return;
      }
      // Near a break-even dot: name the armor/MR where the two builds are equal. Otherwise: every line at this resist.
      const nearestBreakeven = breakevenPoints
        .map((point) => ({ point, distance: Math.hypot(point.x - svgX, point.y - svgY) }))
        .filter((candidate) => candidate.distance <= BREAKEVEN_HOVER_DISTANCE)
        .sort((first, second) => first.distance - second.distance)[0]?.point;
      let x;
      if (nearestBreakeven) {
        x = nearestBreakeven.x;
        const lineName = (line) => `<span style="color:${line.color}">●</span> ${escapeText(line.label)}`;
        tooltip.innerHTML = `<h4>Break-even at ${nearestBreakeven.resist.toFixed(1)} armor/MR</h4>`
          + `<p>${lineName(nearestBreakeven.firstLine)} = ${lineName(nearestBreakeven.secondLine)} at ${nearestBreakeven.value.toFixed(1)}%</p>`;
      } else {
        const index = clamp(Math.round((svgX - margin.left) / linePlotWidth * (lineResistCount - 1)), 0, lineResistCount - 1);
        x = xScale(RESIST_VALUES[index]);
        tooltip.innerHTML = `<h4>Resist ${RESIST_VALUES[index]}</h4><dl>${series.map((line) =>
          `<dt><span style="color:${line.color}">●</span> ${escapeText(line.label)}</dt><dd>${line.values[index].toFixed(1)}%</dd>`).join("")}</dl>`;
      }
      hoverLine.setAttribute("x1", x);
      hoverLine.setAttribute("x2", x);
      hoverLine.setAttribute("visibility", "visible");
      placeTooltip();
    });
    target.addEventListener("mouseleave", () => { hoverLine.setAttribute("visibility", "hidden"); tooltip.hidden = true; });
  }

  function renderBreakdown(setup, baselineLabel, baselineBuild, builds) {
    const resist = calcState.breakdownResist;
    const columns = [[`Baseline (${baselineLabel})`, baselineBuild, null], ...builds.map(([label, build], index) => [label, build, SERIES_COLORS[index]])];
    // The slider is built once and kept: rebuilding it on every input event ended the drag after a step or two.
    const body = document.getElementById("calc-breakdown-body");
    if (!document.getElementById("calc-breakdown-resist")) {
      body.innerHTML = `<label class="calc-field calc-resist"><span class="eyebrow">Enemy armor/MR: <output>${resist}</output></span>
        <input type="range" min="0" max="200" value="${resist}" id="calc-breakdown-resist"></label>
        <div class="calc-breakdown-grid" id="calc-breakdown-grid"></div>`;
    }
    body.querySelector(".calc-resist output").textContent = resist;
    const resistSlider = document.getElementById("calc-breakdown-resist");
    if (Number(resistSlider.value) !== resist) resistSlider.value = resist;
    document.getElementById("calc-breakdown-grid").innerHTML = `${columns.map(([label, build, color]) => {
        const { rows, lines } = breakdown(setup, build, resist);
        return `<div class="calc-breakdown-column"${color ? ` style="--series:${color}"` : ""}>
          <h4>${escapeText(label)}</h4>
          <div class="table-wrap"><table class="small-table calc-table"><thead><tr><th>Source</th><th>Type</th><th class="numeric">Damage</th></tr></thead>
          <tbody>${rows.map(([source, damageType, damage]) => `<tr><td>${escapeText(source)}</td><td>${damageType}</td><td class="numeric">${damage.toFixed(1)}</td></tr>`).join("") || `<tr><td colspan="3" class="low-data">No hits</td></tr>`}</tbody></table></div>
          <ul class="calc-summary">${lines.map((line) => `<li>${line}</li>`).join("")}</ul></div>`;
      }).join("")}`;
  }

  // Item WPA and Effective HP take over the rail and the sheet; everything of the damage calculator is hidden meanwhile.
  const DAMAGE_MODE_IDS = ["calc-controls", "calc-damage-bar", "calc-shared-note", "calc-builds", "calc-chart", "calc-breakdown", "calc-data-note"];
  function showModeSections() {
    const isWpa = calcState.mode === MODE_WPA;
    const isEhp = calcState.mode === MODE_EHP;
    DAMAGE_MODE_IDS.forEach((id) => { document.getElementById(id).hidden = isWpa || isEhp; });
    document.getElementById("wpa-rail").hidden = !isWpa;
    document.getElementById("wpa-sheet").hidden = !isWpa;
    document.getElementById("ehp-rail").hidden = !isEhp;
    document.getElementById("ehp-sheet").hidden = !isEhp;
    const page = isWpa || isEhp ? calcState.mode : "damage";
    document.querySelectorAll('#calculator input[name="calc-page"]').forEach((input) => { input.checked = input.value === page; });
    if (isWpa) window.itemWpa.show();
    else window.itemWpa.hide();
    if (isEhp) window.effectiveHp.show(calcState.champ);
    else window.effectiveHp.hide();
    return isWpa || isEhp;
  }

  function renderCalculator() {
    if (showModeSections()) return;
    if (!calcState.champ || !abilityRowsByChampion[calcState.champ]) {
      calcState.champ = abilityRowsByChampion[DEFAULT_CHAMPION] ? DEFAULT_CHAMPION : Object.keys(abilityRowsByChampion).sort()[0] || "";
    }
    const setup = currentSetup();
    const { itemMultipliers, itemStackCounts } = itemOptionValues();
    // Each build gets the quest's +8% AP from its own boots slot (a next-item build from the core's).
    const summarize = (names) => summarizeBuild(itemsFromNames(names), itemMultipliers, itemStackCounts, setup.championLevel,
      questApBonusFor(names) + setup.championApBonus, setup.baseMoveSpeed, setup.isRanged, setup.keystoneSpeedPercent);

    let builds;
    let baselineBuild;
    let baselineLabel;
    if (calcState.mode === MODE_BUILDS) {
      builds = [["Build A", summarize(calcState.buildA)], ["Build B", summarize(calcState.buildB)]];
      baselineBuild = summarizeBuild([]);
      baselineLabel = "no items";
    } else {
      baselineBuild = summarize(calcState.core);
      baselineLabel = "core build";
      builds = calcState.options.map((optionName) => [optionName || "(No item)", summarize(coreWithOption(optionName).names)]);
    }

    renderControls();
    renderSavedComparisons();
    renderSharedNote();
    renderBuilds(builds, baselineBuild, setup.championLevel);
    document.querySelectorAll('#calculator input[name="calc-mode"]').forEach((input) => { input.checked = input.value === calcState.mode; });
    document.getElementById("calc-gold").checked = calcState.controlForGold;
    const chart = document.getElementById("calc-chart");
    const breakdownSection = document.getElementById("calc-breakdown");
    if (!setup.combo.length) {
      chart.innerHTML = `<p class="notice">Enter a combo using this champion's abilities to see the chart.</p>`;
      breakdownSection.hidden = true;
      return;
    }
    breakdownSection.hidden = false;

    const baselineDamage = RESIST_VALUES.map((resist) => comboDamageVsResist(setup, baselineBuild, resist));
    // Gold control: the cheapest option stays as it is; dearer ones scale down by how much more they cost.
    const goldOverBaseline = builds.map(([, build]) => build.cost - baselineBuild.cost);
    const positiveGold = goldOverBaseline.filter((gold) => gold > 0);
    const cheapestGold = positiveGold.length ? Math.min(...positiveGold) : 0;
    const series = builds.map(([label, build], index) => {
      let values = pctIncrease(RESIST_VALUES.map((resist) => comboDamageVsResist(setup, build, resist)), baselineDamage);
      if (calcState.controlForGold && cheapestGold > 0 && goldOverBaseline[index] > cheapestGold) {
        const priceRatio = cheapestGold / goldOverBaseline[index];
        values = values.map((value) => value * priceRatio);
      }
      return { label, color: SERIES_COLORS[index], values };
    });
    const [comboBase, comboApRatio, comboAdRatio] = comboBaseAndRatio(setup, baselineBuild);
    const scalingParts = [];
    if (comboApRatio) scalingParts.push(`${(comboApRatio * 100).toFixed(0)}% AP`);
    if (comboAdRatio) scalingParts.push(`${(comboAdRatio * 100).toFixed(0)}% AD`);
    const title = `${setup.champ} ${setup.typedCombo.join("")} (${comboBase.toFixed(0)} base dmg + ${scalingParts.join(" + ") || "no scaling"})`;
    const yLabel = `% damage increase vs ${baselineLabel}`;
    const goldNote = calcState.controlForGold && cheapestGold > 0 ? `Normalised to ${cheapestGold.toFixed(0)} gold: the pricier option is scaled down by how much more it costs.` : "";
    // HP bars: each build's combo against this champion at this level (the mirror) and against the support
    // target at the level it has by then, both with their typical items. Left out when either lacks data.
    const supportTarget = expectedGold?.support_target;
    const barTargets = [
      targetAtLevel(setup.champ, setup.championLevel),
      supportTarget && targetAtLevel(supportTarget, supportLevelAt(setup.champ, setup.championLevel)),
    ];
    const hpBarGroups = barTargets.every(Boolean)
      ? barTargets.map((barTarget) => ({
        target: barTarget,
        bars: builds.map(([label, build], index) => ({
          label, color: SERIES_COLORS[index], split: comboDamageSplit(setup, build, barTarget.armor, barTarget.magicResist),
        })),
      }))
      : [];
    renderChart(title, yLabel, series, goldNote, hpBarGroups);
    breakdownSection.open = calcState.breakdownOpen;
    renderBreakdown(setup, baselineLabel, baselineBuild, builds);
  }

  // ---------------------------------------------------------------- events
  function changeMode(newMode) {
    if (newMode === calcState.mode) return;
    if (newMode === MODE_NEXT) calcState.core = [...calcState.buildA];   // Build A becomes the core; last options return.
    else { calcState.buildA = [...calcState.core]; calcState.buildB = [...calcState.core]; }   // the core fills both builds
    calcState.mode = newMode;
  }
  // ---------------------------------------------------------------- shared with Effective HP
  // Both calculators show one champion, one set of builds and one comparison mode. Leaving either one
  // hands them to the other (changePage), with items as Data Dragon ids.
  const SHARED_LISTS = ["buildA", "buildB", "core", "options"];
  const UNSHARED_KEY = "buildCalculator.unshared";
  const itemIdByName = {};        // this calculator's item name -> Data Dragon id
  const itemNameById = {};
  const unmodelledItems = new Set();   // items only Effective HP lists: base stats here, no passives
  // Set while Effective HP is on a champion with no abilities here: that champion, and the setup kept
  // here instead. Until that setup is changed, going back leaves Effective HP as it was.
  let unshared = null;
  try { unshared = JSON.parse(localStorage.getItem(UNSHARED_KEY) || "null"); } catch { unshared = null; }
  function setUnshared(value) {
    unshared = value;
    try { localStorage.setItem(UNSHARED_KEY, JSON.stringify(value)); } catch { /* storage off */ }
  }

  // Adds the items this calculator's sheet lacks, so a shared build shows whole: their AD, AP, health,
  // haste, speed and price count, their passives don't. They are not offered in the item lists.
  function addEffectiveHpItems(ehpData) {
    if (!ehpData || !expectedGold) return;
    expectedGold.item_armor = {};
    expectedGold.item_mr = {};
    for (const [name, iconPath] of Object.entries(expectedGold.item_icons || {})) {
      const itemId = iconPath.match(/(\d+)\.png$/)?.[1];
      if (!itemByName[name] || !ehpData.items[itemId]) continue;
      expectedGold.item_armor[name] = ehpData.items[itemId].armor;
      expectedGold.item_mr[name] = ehpData.items[itemId].mr;
      itemIdByName[name] = Number(itemId);
      itemNameById[itemId] = name;
    }
    const added = Object.entries(ehpData.items).filter(([itemId]) => !itemNameById[itemId]);
    for (const [itemId, item] of added) {
      itemByName[item.name] = {
        Item: item.name, Cost: item.price, Price: item.price, AP: item.ap, FlatPen: 0, PercentPen: 0, APMult: 1, DamageMult: 1,
        ExtraDamage: 0, ExtraAPScaling: 0, AD: item.ad, CritChance: 0, CritDamage: 0, FlatArmorPen: 0, PercentArmorPen: 0,
      };
      itemIdByName[item.name] = Number(itemId);
      itemNameById[itemId] = item.name;
      unmodelledItems.add(item.name);
      expectedGold.item_icons[item.name] = `item-icons/${itemId}.png`;
      expectedGold.item_tiers[item.name] = item.tier;
      expectedGold.item_health[item.name] = item.hp;
      expectedGold.item_armor[item.name] = item.armor;
      expectedGold.item_mr[item.name] = item.mr;
      expectedGold.item_ability_haste[item.name] = item.haste;
      expectedGold.item_attack_speed[item.name] = item.attack_speed;
      expectedGold.item_move_speed[item.name] = item.speed;
    }
    for (const [, item] of added) expectedGold.item_recipes[item.name] = item.from.map((partId) => itemNameById[partId]);
  }

  function sharedSetup() {
    return { championName: calcState.champ, mode: isGuestMode(calcState.mode) ? calcState.lastBuildMode : calcState.mode,
      ...Object.fromEntries(SHARED_LISTS.map((listName) => [listName, calcState[listName].map((name) => itemIdByName[name] ?? "")])) };
  }
  const isSetupStillUnshared = () => Boolean(unshared) && JSON.stringify(sharedSetup()) === unshared.setup;

  function giveToEffectiveHp() {
    if (isSetupStillUnshared()) return;
    setUnshared(null);
    window.effectiveHp.receive(sharedSetup());
  }
  function takeFromEffectiveHp() {
    const shared = window.effectiveHp.shared();
    if (!shared) return;
    if (!abilityRowsByChampion[shared.championName]) {
      setUnshared({ championName: shared.championName, setup: JSON.stringify(sharedSetup()) });
      return;
    }
    setUnshared(null);
    const isSameChampion = shared.championName === calcState.champ;
    const isSameMode = shared.mode === calcState.lastBuildMode;
    const before = Object.fromEntries(SHARED_LISTS.map((listName) => [listName, [...calcState[listName]]]));
    if (!isSameChampion) {
      calcState.champ = shared.championName;
      applyChampionDefaults(calcState.champ);
    }
    // Entries that exist only here (pen presets, "Quest complete but no boots") were an empty slot over
    // there; one still empty gets its entry back, from the list its items came from.
    const cameFrom = (listName) => (isSameMode || listName === "options" ? listName : listName === "core" ? "buildA" : "core");
    for (const listName of SHARED_LISTS) {
      calcState[listName] = shared[listName].map((itemId, slot) => {
        if (itemId) return itemNameById[itemId] || "";
        const nameBefore = before[cameFrom(listName)][slot];
        return isSameChampion && nameBefore && !itemIdByName[nameBefore] ? nameBefore : "";
      });
    }
    calcState.lastBuildMode = shared.mode;
  }

  // Under the compare tabs: why this isn't the champion from Effective HP, and which items count only in part.
  function renderSharedNote() {
    const notes = [];
    if (isSetupStillUnshared()) notes.push(`${unshared.championName}'s abilities aren't in the damage calculator, so this is your last damage setup. Effective HP keeps ${unshared.championName} unless you change something here.`);
    const partItems = [...new Set(selectedItemNames().filter((name) => unmodelledItems.has(name)))];
    if (partItems.length) notes.push(`${partItems.join(", ")}: stats and price count here, but not any damage from the passive.`);
    const container = document.getElementById("calc-shared-note");
    container.hidden = !notes.length;
    container.innerHTML = notes.map((note) => `<p class="calc-hint">${escapeText(note)}</p>`).join("");
  }

  // Moves the mode about to show to the champion picked on another page (or in Item WPA). A champion already
  // there keeps its build.
  function showSelectedChampion(mode) {
    if (!selectedChampion.name) return;
    if (mode === MODE_WPA) {
      window.itemWpa.follow(selectedChampion.name, window.effectiveHp.positionOf(selectedChampion.name));
      return;
    }
    const shownInEffectiveHp = window.effectiveHp.shared()?.championName;
    if (mode === MODE_EHP && shownInEffectiveHp && isSelectedChampion(shownInEffectiveHp)) return;
    const champ = Object.keys(abilityRowsByChampion).find((championName) => isSelectedChampion(championName));
    if (!champ) return;
    if (champ !== calcState.champ) {
      calcState.champ = champ;
      applyChampionDefaults(champ);
    }
    if (mode === MODE_EHP) window.effectiveHp.receive(sharedSetup());
  }

  // The top row. Damage goes back to the comparison that was open.
  function changePage(newPage) {
    if (newPage === calcState.mode) return;
    if (calcState.mode === MODE_WPA) showSelectedChampion(newPage);
    if (!isGuestMode(calcState.mode)) giveToEffectiveHp();
    else if (calcState.mode === MODE_EHP) takeFromEffectiveHp();
    if (newPage === MODE_WPA) {
      // Effective HP's champion, now that the two are in step: it can be one with no abilities here.
      const shared = window.effectiveHp.shared();
      window.itemWpa.follow(shared?.championName || calcState.champ, shared?.usualRole);
    }
    if (isGuestMode(newPage)) {
      if (!isGuestMode(calcState.mode)) calcState.lastBuildMode = calcState.mode;
      calcState.mode = newPage;
    } else if (isGuestMode(calcState.mode)) {
      calcState.mode = calcState.lastBuildMode;
    }
  }

  function wireEvents() {
    const section = root();
    section.addEventListener("change", (event) => {
      const input = event.target;
      // A stepped slider's position is an index into its choices.
      const chosenValue = input.dataset.choices ? JSON.parse(input.dataset.choices)[Number(input.value)] : input.value;
      if (input.id === "calc-champ") {
        calcState.champ = input.value;
        applyChampionDefaults(calcState.champ);
        selectChampion(calcState.champ);
      }
      else if (input.dataset.rank) calcState.ranks[input.dataset.rank] = Number(input.value);
      else if (input.dataset.champSpecial !== undefined) {
        const option = CHAMPION_SPECIAL_OPTIONS[calcState.champ][Number(input.dataset.champSpecial)];
        calcState.specialByChampion[calcState.champ] = calcState.specialByChampion[calcState.champ] || {};
        let value;
        if (option.kind === "ap_amp" || option.toggle) {
          // The switch: on picks the one choice that isn't "Off".
          value = input.checked ? Object.keys(option.choices).find((label) => label !== "Off") : "Off";
        } else {
          value = Array.isArray(option.choices) || option.display === "slider" ? Number(chosenValue) : chosenValue;
        }
        const savedOptions = calcState.specialByChampion[calcState.champ];
        if (input.dataset.cast !== undefined) {
          // A per-cast option keeps a list, one value per cast.
          const castValues = Array.isArray(savedOptions[input.dataset.champSpecial]) ? [...savedOptions[input.dataset.champSpecial]] : [];
          castValues[Number(input.dataset.cast)] = value;
          savedOptions[input.dataset.champSpecial] = castValues;
        } else {
          savedOptions[input.dataset.champSpecial] = value;
        }
      } else if (input.dataset.itemSpecial) {
        calcState.itemSpecial[input.dataset.itemSpecial] = input.type === "checkbox" ? Number(input.checked) : Number(chosenValue);
      }
      else if (input.dataset.rune) calcState.runes[input.dataset.rune] = Number(chosenValue);
      else if (input.dataset.keystone !== undefined) {
        calcState.keystone = KEYSTONE_CHOICES.includes(input.value) ? input.value : NO_KEYSTONE;
      }
      else if (input.name === "calc-page") changePage(input.value);
      else if (input.name === "calc-mode") changeMode(input.value);
      else if (input.id === "calc-gold") calcState.controlForGold = input.checked;
      else return;
      saveCalcState();
      renderCalculator();
    });

    // Item dropdowns: the button opens the two-column list; a cell picks that item for the slot.
    section.addEventListener("click", (event) => {
      // Saved comparisons menu: open/close, save the current setup, load one, delete one.
      if (event.target.closest("#calc-saved-toggle")) {
        savedMenuOpen = !savedMenuOpen;
        renderSavedComparisons();
        return;
      }
      if (event.target.closest("[data-save-comparison]")) {
        saveCurrentComparison();
        savedMenuOpen = false;
        renderSavedComparisons();
        return;
      }
      const loadButton = event.target.closest("[data-load-comparison]");
      if (loadButton) {
        loadComparison(Number(loadButton.dataset.loadComparison));
        savedMenuOpen = false;
        saveCalcState();
        renderCalculator();
        return;
      }
      const deleteButton = event.target.closest("[data-delete-comparison]");
      if (deleteButton) {
        const savedComparisons = loadSavedComparisons();
        savedComparisons.splice(Number(deleteButton.dataset.deleteComparison), 1);
        storeSavedComparisons(savedComparisons);
        renderSavedComparisons();
        return;
      }
      if (event.target.closest("#calc-copy-build-a")) {
        calcState.buildB = [...calcState.buildA];
        saveCalcState();
        renderCalculator();
        return;
      }
      if (event.target.closest("#calc-copy-build-b")) {
        calcState.buildA = [...calcState.buildB];
        saveCalcState();
        renderCalculator();
        return;
      }
      const clearButton = event.target.closest("[data-clear-list]");
      if (clearButton) {
        calcState[clearButton.dataset.clearList][Number(clearButton.dataset.clearSlot)] = "";
        closeItemPicker();
        saveCalcState();
        renderCalculator();
        return;
      }
      const pick = event.target.closest("[data-pick-item]");
      if (pick) {
        const button = pick.closest(".item-picker").querySelector(".item-picker-button");
        const listName = button.dataset.pickerList;
        const slot = Number(button.dataset.pickerSlot);
        calcState[listName][slot] = pick.dataset.pickItem;
        closeItemPicker();
        saveCalcState();
        renderCalculator();
        document.querySelector(`.item-picker-button[data-picker-list="${listName}"][data-picker-slot="${slot}"]`)?.focus();
        return;
      }
      const button = event.target.closest(".item-picker-button");
      if (!button) return;
      if (button.getAttribute("aria-expanded") === "true") closeItemPicker();
      else openItemPicker(button);
    });
    document.addEventListener("click", (event) => {
      if (!event.target.closest(".item-picker")) closeItemPicker();
      // isConnected: a click that re-rendered the menu has a detached target, which is not "outside".
      if (savedMenuOpen && event.target.isConnected && !event.target.closest(".calc-saved")) {
        savedMenuOpen = false;
        renderSavedComparisons();
      }
    });
    section.addEventListener("keydown", (event) => {
      const list = event.target.closest(".item-picker-list");
      if (!list) return;
      if (event.key === "Escape") {
        const button = list.previousElementSibling;
        closeItemPicker();
        button.focus();
        return;
      }
      // Arrows move through the grid: up/down within a column, left/right across the middle line.
      const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      if (!moves[event.key]) return;
      event.preventDefault();
      const rows = [...list.querySelectorAll("tbody tr")];
      const cell = event.target.closest("td");
      let rowIndex = rows.indexOf(cell.parentElement);
      let columnIndex = cell.colSpan === 2 ? 0 : cell.cellIndex;
      const [rowStep, columnStep] = moves[event.key];
      for (let attempt = 0; attempt < rows.length; attempt++) {
        rowIndex = clamp(rowIndex + rowStep, 0, rows.length - 1);
        columnIndex = clamp(columnIndex + columnStep, 0, 1);
        const target = rows[rowIndex].cells[Math.min(columnIndex, rows[rowIndex].cells.length - 1)]?.querySelector("button");
        if (target) { target.focus(); return; }
        if (!rowStep) return;   // a blank cell sideways: stay put
      }
    });
    section.addEventListener("input", (event) => {
      const input = event.target;
      if (input.id === "calc-combo") {
        calcState.combo = input.value;
        saveCalcState();
        const caret = input.selectionStart;
        renderCalculator();
        const comboInput = document.getElementById("calc-combo");
        comboInput.focus();
        comboInput.setSelectionRange(caret, caret);
      } else if (input.id === "calc-breakdown-resist") {
        calcState.breakdownResist = Number(input.value);
        saveCalcState();
        renderBreakdown(currentSetup(), ...breakdownInputs());
      } else if (input.type === "range" && input.closest("#calc-controls")) {
        // Sliders with a readout (Mejai's stacks) show the value while dragging; the change event commits it.
        const readout = input.previousElementSibling.querySelector("output");
        if (readout) readout.textContent = input.value;
        const note = input.previousElementSibling.querySelector(".calc-slider-note");
        if (note) note.textContent = `(${JSON.parse(note.dataset.noteValues)[Number(input.value)]} ${note.dataset.noteUnit})`;
      }
    });
    document.getElementById("calc-breakdown").addEventListener("toggle", (event) => {
      calcState.breakdownOpen = event.target.open;
      saveCalcState();
    });
  }

  // The breakdown slider re-renders only the breakdown, so it rebuilds the builds the same way renderCalculator does.
  function breakdownInputs() {
    const setup = currentSetup();
    const { itemMultipliers, itemStackCounts } = itemOptionValues();
    const summarize = (names) => summarizeBuild(itemsFromNames(names), itemMultipliers, itemStackCounts, setup.championLevel,
      questApBonusFor(names) + setup.championApBonus, setup.baseMoveSpeed, setup.isRanged, setup.keystoneSpeedPercent);
    if (calcState.mode === MODE_BUILDS) {
      return ["no items", summarizeBuild([]), [["Build A", summarize(calcState.buildA)], ["Build B", summarize(calcState.buildB)]]];
    }
    return ["core build", summarize(calcState.core),
      calcState.options.map((optionName) => [optionName || "(No item)", summarize(coreWithOption(optionName).names)])];
  }

  // ---------------------------------------------------------------- page switching
  let loaded = false;
  async function loadData() {
    if (loaded) return true;
    const response = await fetch("calculator-data.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`calculator-data.json returned ${response.status}`);
    const payload = await response.json();
    abilityRowsByChampion = {};
    for (const row of payload.abilities) {
      (abilityRowsByChampion[row.Champ] = abilityRowsByChampion[row.Champ] || []).push({
        ability: row.Ability, rank: Number(row.Rank), base: Number(row.BaseDamage),
        apRatio: Number(row.APRatio) / 100, adRatio: (Number(row.ADRatio) || 0) / 100,
        bonusAdRatio: (Number(row.BonusADRatio) || 0) / 100, damageType: row.DamageType || "magic",
      });
    }
    // Champions kept as data files. Their rows are listed here too, for the code that only asks what an ability
    // is (its damage type, whether it deals damage); the damage itself comes from champion-kits.js.
    const kits = await window.championKits.load().catch((error) => { console.warn("champion-kits.json didn't load", error); return {}; });
    for (const [champ, kit] of Object.entries(kits)) {
      abilityRowsByChampion[champ] = Object.entries(kit.rows).flatMap(([ability, row]) => Array.from({ length: MAX_CHAMPION_LEVEL }, (_, index) => ({
        ability, rank: index + 1, base: 0, apRatio: 0, adRatio: 0, bonusAdRatio: 0, damageType: row.type,
      })));
      CHAMPION_SPECIAL_OPTIONS[champ] = window.championKits.optionsFor(kit);
      RANK_ALIASES[champ] = Object.fromEntries(Object.entries(kit.rows).filter(([key, row]) => row.rank && row.rank !== "level" && row.rank !== key)
        .map(([key, row]) => [key, row.rank]));
      if (kit.comboHint) COMBO_HINTS[champ] = kit.comboHint;
      for (const [ability, seconds] of Object.entries(kit.castSeconds || {})) ACTION_SECONDS[`${champ}|${ability}`] = seconds;
    }
    itemByName = Object.fromEntries(payload.items.map((item) => [item.Item, item]));
    const isAdItem = (item) => Number(item.AD) > 0 || Number(item.CritChance) > 0 || Number(item.FlatArmorPen) > 0
      || Number(item.PercentArmorPen) > 0 || ITEM_EXTRA_DAMAGE_TYPE[item.Item] === "physical";
    // Lists sort components first, then completed items, then the rest (pen presets), A-Z within each.
    const TIER_ORDER = { component: 0, final: 1, other: 2 };
    const namesAtoZ = (items) => items.map((item) => item.Item).sort((first, second) =>
      (TIER_ORDER[itemTier(first)] - TIER_ORDER[itemTier(second)]) || first.localeCompare(second));
    // expected-gold.json carries the gold warning, each champion's level-11 defaults and the boots list.
    // It is optional: without it the calculator still works.
    try {
      const goldResponse = await fetch("expected-gold.json", { cache: "no-store" });
      expectedGold = goldResponse.ok ? await goldResponse.json() : null;
    } catch { expectedGold = null; }
    const bootsNames = new Set(expectedGold?.boots || FALLBACK_BOOTS);
    const isBoots = (item) => bootsNames.has(item.Item);
    // "Quest complete but no boots": no stats and no price; it only turns the quest on for its build.
    itemByName[QUEST_WITHOUT_BOOTS] = {
      Item: QUEST_WITHOUT_BOOTS, Cost: 0, Price: 0, AP: 0, FlatPen: 0, PercentPen: 0, APMult: 1, DamageMult: 1,
      ExtraDamage: 0, ExtraAPScaling: 0, AD: 0, CritChance: 0, CritDamage: 0, FlatArmorPen: 0, PercentArmorPen: 0,
    };
    // Boots: plain Boots, then the regular boots, then the mid lane quest upgrades (with "Quest complete but
    // no boots" last), each group A to Z.
    const questBootsNames = new Set(expectedGold?.quest_boots || FALLBACK_QUEST_BOOTS);
    const bootsGroup = (name) => (name === PLAIN_BOOTS ? 0 : questBootsNames.has(name) ? 2 : 1);
    const bootsInOrder = payload.items.filter(isBoots).map((item) => item.Item)
      .sort((first, second) => (bootsGroup(first) - bootsGroup(second)) || first.localeCompare(second));
    itemNamesByKind = {
      boots: [...bootsInOrder, QUEST_WITHOUT_BOOTS],
      ad: namesAtoZ(payload.items.filter((item) => !isBoots(item) && isAdItem(item))),
      ap: namesAtoZ(payload.items.filter((item) => !isBoots(item) && !isAdItem(item))),
    };
    // Without Effective HP's data the damage calculator still works; builds just aren't shared.
    addEffectiveHpItems(await window.effectiveHp.loadData().catch(() => null));
    document.getElementById("calc-data-note").textContent = payload.note || "";
    loaded = true;
    return true;
  }

  const counterSheetSections = () => ["filters", "app", "method", "status-line"].map((id) => document.getElementById(id));
  const calculatorButton = document.getElementById("calc-switch");
  const sheetSwitch = document.getElementById("sheet-switch");

  async function openCalculator() {
    // Tells the other pages (Runes + Starting Items) to close before this one takes over.
    document.dispatchEvent(new CustomEvent("page-open", { detail: "calculator" }));
    counterSheetSections().forEach((element) => { if (element) element.hidden = true; });
    root().hidden = false;
    calculatorButton.setAttribute("aria-pressed", "true");
    sheetSwitch.classList.add("is-inactive");
    document.getElementById("sheet-dek").hidden = true;
    document.title = "Build Calculator";
    document.dispatchEvent(new Event("page-changed"));
    if (location.hash !== "#calculator") history.replaceState(null, "", "#calculator");
    try {
      await loadData();
    } catch (error) {
      document.getElementById("calc-chart").innerHTML = `<p class="loading">Couldn't load the calculator data (${escapeText(error.message)}). Reload the page to try again.</p>`;
      return;
    }
    // A first visit starts from the default champion's typical level-11 build.
    if (!hadSavedSettings && !firstVisitDefaultsApplied) {
      applyChampionDefaults(calcState.champ);
      firstVisitDefaultsApplied = true;
    }
    // Settings saved before the keystone picker carry no keystone: start from the champion's most common one.
    if (!KEYSTONE_CHOICES.includes(calcState.keystone)) {
      calcState.keystone = defaultKeystone(calcState.champ);
      for (const [runeName, rune] of Object.entries(RUNE_OPTIONS)) calcState.runes[runeName] = rune.default;
    }
    showSelectedChampion(calcState.mode);
    saveCalcState();
    renderCalculator();
  }

  function closeCalculator() {
    counterSheetSections().forEach((element) => { if (element) element.hidden = false; });
    root().hidden = true;
    calculatorButton.setAttribute("aria-pressed", "false");
    sheetSwitch.classList.remove("is-inactive");
    document.getElementById("sheet-dek").hidden = false;
    if (location.hash === "#calculator") history.replaceState(null, "", location.pathname + location.search);
    // The counter sheet's own render restores its title, dek and pressed tab.
    if (typeof syncFilterInputs === "function") syncFilterInputs();
    document.dispatchEvent(new Event("page-changed"));
  }

  const hadSavedSettings = restoreCalcState();
  let firstVisitDefaultsApplied = false;
  wireEvents();
  calculatorButton.addEventListener("click", () => { if (root().hidden) openCalculator(); });
  // Choosing either counter sheet leaves the calculator (the sheet's own handler switches sheets).
  sheetSwitch.addEventListener("click", (event) => { if (event.target.closest("button[data-sheet]") && !root().hidden) closeCalculator(); });
  document.addEventListener("page-open", (event) => { if (event.detail !== "calculator" && !root().hidden) closeCalculator(); });
  if (location.hash === "#calculator") openCalculator();
})();
