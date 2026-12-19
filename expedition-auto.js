// ==UserScript==
// @name         Veyra - Dragon Realm Expedition Auto
// @namespace    local.veyra.expeditions
// @version      1.6.4
// @description  Independently starts and completes Dragon Realm expeditions, including party setup, votes, combat, loot and powers.
// @match        https://demonicscans.org/event_page.php*
// @match        https://www.demonicscans.org/event_page.php*
// @match        https://demonicscans.org/event_hunt.php*
// @match        https://www.demonicscans.org/event_hunt.php*
// @grant        none
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function bootstrap(factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module?.exports) module.exports = api;
  if (typeof window !== 'undefined' && window.document) api.start(window);
})(function expeditionAutoFactory() {
  'use strict';

  const STORAGE_KEY = 'veyra:expedition-auto:settings:v1';
  const PANEL_ID = 'veyra-expedition-auto';
  const TICK_MS = 750;
  const ACTION_THROTTLE_MS = 2_500;
  const CLASSES = Object.freeze(['tank', 'warrior', 'mage', 'archer', 'assassin', 'healer']);
  const POWER_PREFERENCES = Object.freeze([
    Object.freeze({ value: 'deep_reserves', label: 'Deep Reserves' }),
    Object.freeze({ value: 'sharpened_instinct', label: 'Sharpened Instinct' }),
    Object.freeze({ value: 'steadfast', label: 'Steadfast' }),
  ]);
  const DEFAULTS = Object.freeze({
    enabled: false,
    autoStart: false,
    fillWithNpcs: true,
    npcCount: 9,
    npcClasses: [],
    preferredClass: 'mage',
    preferredPower: 'sharpened_instinct',
    routeChoice: 'left',
    claimRareLoot: true,
    autoRescue: true,
    collapsed: false,
    disabledSkills: {},
  });

  function normalizeDisabledSkills(value) {
    const normalized = {};
    for (const className of CLASSES) {
      if (!Array.isArray(value?.[className])) continue;
      const keys = [...new Set(value[className].map((key) => String(key || '').trim()).filter(Boolean))];
      if (keys.length) normalized[className] = keys;
    }
    return normalized;
  }

  function normalizeSettings(value) {
    const preferredClass = String(value?.preferredClass || DEFAULTS.preferredClass).toLowerCase();
    const preferredPower = String(value?.preferredPower || DEFAULTS.preferredPower).toLowerCase();
    const npcCount = Math.max(0, Math.min(9, Math.floor(Number(value?.npcCount ?? DEFAULTS.npcCount) || 0)));
    const classCounts = {};
    const npcClasses = Array.from({ length: npcCount }, (_, index) => {
      const className = String(value?.npcClasses?.[index] || '').toLowerCase();
      if (!CLASSES.includes(className) || (classCounts[className] || 0) >= 2) return '';
      classCounts[className] = (classCounts[className] || 0) + 1;
      return className;
    });
    return {
      enabled: value?.enabled === true,
      autoStart: value?.autoStart === true,
      fillWithNpcs: value?.fillWithNpcs !== false,
      npcCount,
      npcClasses,
      preferredClass: CLASSES.includes(preferredClass) ? preferredClass : DEFAULTS.preferredClass,
      preferredPower: POWER_PREFERENCES.some((power) => power.value === preferredPower) ? preferredPower : DEFAULTS.preferredPower,
      routeChoice: value?.routeChoice === 'right' ? 'right' : 'left',
      claimRareLoot: value?.claimRareLoot !== false,
      autoRescue: value?.autoRescue !== false,
      collapsed: value?.collapsed === true,
      disabledSkills: normalizeDisabledSkills(value?.disabledSkills),
    };
  }

  function nextNpcSelection(settings, members, userId, maximum = 10) {
    const list = Array.isArray(members) ? members : [];
    const npcMembers = list.filter((member) => Number(member?.IS_TEST) === 1);
    const targetCount = Math.min(
      Math.max(0, Number(settings?.npcCount) || 0),
      Math.max(0, Number(maximum) - (list.length - npcMembers.length)),
    );
    if (npcMembers.length >= targetCount) return { done: true, className: '' };

    const classCounts = {};
    for (const member of list) {
      const className = String(member?.CLASS_KEY || '').toLowerCase();
      if (CLASSES.includes(className)) classCounts[className] = (classCounts[className] || 0) + 1;
    }
    const className = String(settings?.npcClasses?.[npcMembers.length] || '').toLowerCase();
    if (!className) return { done: false, className: '' };
    if (!CLASSES.includes(className)) return { done: false, error: 'The selected NPC class is invalid.' };
    if ((classCounts[className] || 0) >= 2) {
      const own = list.some(
        (member) => Number(member?.USER_ID) === Number(userId) && String(member?.CLASS_KEY || '').toLowerCase() === className,
      );
      return {
        done: false,
        error: `No more ${className} companions can be added: each class is limited to two party members${own ? ', including you' : ''}.`,
      };
    }
    return { done: false, className };
  }

  function npcRosterPlan(settings, members) {
    const npcs = (Array.isArray(members) ? members : []).filter((member) => Number(member?.IS_TEST) === 1);
    const requested = Array.from(
      { length: Math.max(0, Number(settings?.npcCount) || 0) },
      (_, index) => String(settings?.npcClasses?.[index] || '').toLowerCase(),
    );
    const wanted = {};
    let automaticSlots = 0;
    for (const className of requested) {
      if (!className) automaticSlots += 1;
      else wanted[className] = (wanted[className] || 0) + 1;
    }
    const keptByClass = {};
    const keep = [];
    const unmatched = [];
    for (const npc of npcs) {
      const className = String(npc?.CLASS_KEY || '').toLowerCase();
      if ((keptByClass[className] || 0) < (wanted[className] || 0)) {
        keptByClass[className] = (keptByClass[className] || 0) + 1;
        keep.push(npc);
      } else unmatched.push(npc);
    }
    keep.push(...unmatched.splice(0, automaticSlots));
    const missing = {};
    for (const [className, count] of Object.entries(wanted)) {
      const amount = count - (keptByClass[className] || 0);
      if (amount > 0) missing[className] = amount;
    }
    return { keep, remove: unmatched, missing, complete: keep.length === requested.length && !Object.keys(missing).length };
  }

  function readyPartyAction(party, catalog, userId) {
    const members = Array.isArray(party?.members) ? party.members : [];
    const own = members.find((member) => Number(member?.USER_ID) === Number(userId));
    if (own && Number(own.READY) !== 1) return 'ready';
    const minimum = Number(catalog?.minParty || 5);
    const creator = Number(party?.creator) === Number(userId);
    const allReady = members.length >= minimum && members.every((member) => Number(member?.READY) === 1);
    return creator && catalog?.creatorStartOnly && allReady ? 'start' : '';
  }

  function findButtonByText(root, text) {
    const wanted = String(text || '').trim().toLowerCase();
    return [...(root?.querySelectorAll?.('button') || [])].find(
      (button) => String(button?.textContent || '').trim().toLowerCase() === wanted && !button.disabled,
    ) || null;
  }

  function enabledCombatSkills(actor, catalog, settings) {
    const actorClass = String(actor?.class || actor?.combat_class || '').toLowerCase();
    const disabled = new Set(settings?.disabledSkills?.[actorClass] || []);
    return [...new Set(Array.isArray(actor?.skills) ? actor.skills : [])].filter((key) => {
      const skill = catalog?.skills?.[key];
      return skill && (Number(skill.cost) === 0 || !disabled.has(key));
    });
  }

  function footprint(unit) {
    return unit?.class ? 1 : Math.max(1, Math.min(3, Number(unit?.footprint) || 1));
  }

  function occupies(unit, position) {
    const size = footprint(unit);
    return (
      position.row >= Number(unit?.row) &&
      position.row < Number(unit?.row) + size &&
      position.col >= Number(unit?.col) &&
      position.col < Number(unit?.col) + size
    );
  }

  function distance(left, right) {
    return (
      Math.max(
        0,
        Number(left?.row) - Number(right?.row) - footprint(right) + 1,
        Number(right?.row) - Number(left?.row) - footprint(left) + 1,
      ) +
      Math.max(
        0,
        Number(left?.col) - Number(right?.col) - footprint(right) + 1,
        Number(right?.col) - Number(left?.col) - footprint(left) + 1,
      )
    );
  }

  function effectActive(run, unit, key) {
    return Boolean(unit?.[key]) || Number(unit?.[`${key}_until`] ?? -1) >= Number(run?.round || 0);
  }

  function actedThisRound(run, actor) {
    return actor?.acted_on === `${run?.battleSerial}:${run?.round}`;
  }

  function movedThisRound(run, actor) {
    return actor?.moved_on === `${run?.battleSerial}:${run?.round}`;
  }

  function turnFinished(run, actor) {
    if (Number(run?.pacing_version) !== 1 || !actor?.id) return false;
    const stamp = [
      run.phase,
      run.section,
      run.encounter,
      run.battleSerial,
      run.round,
      run.vote_runoff || 0,
      run.branch_puzzle || '',
    ].join(':');
    return run?.pace_done?.[actor.id] === stamp;
  }

  function actorFor(run, userId) {
    // The server may temporarily mark a human actor as bot/AI-controlled after
    // missed background rounds. The uid remains the reliable identity and is
    // required so the automation can take control back.
    return (run?.actors || []).find((actor) => Number(actor?.uid) === Number(userId)) || null;
  }

  function needsControlResume(actor) {
    const aiActive = actor?.afk_active === true || Number(actor?.afk_active || 0) > 0;
    return Boolean(actor) && Number(actor.hp) > 0 && (aiActive || Number(actor.afk_missed || 0) > 0);
  }

  function skillRange(actor, skill) {
    if (skill?.target === 'self') return 0;
    if (Number.isFinite(Number(skill?.range))) return Number(skill.range);
    return ['mage', 'archer', 'healer'].includes(actor?.class || actor?.combat_class) ? 3 : 1;
  }

  function skillReady(run, actor, skillKey, catalog) {
    const skill = catalog?.skills?.[skillKey];
    if (!skill || run?.phase !== 'battle' || !actor || Number(actor.hp) <= 0 || actedThisRound(run, actor)) return false;
    if (skillKey !== 'guard' && effectActive(run, actor, 'interrupted')) return false;
    const known = (actor.skills || []).includes(skillKey) || ['guard', 'rescue'].includes(skillKey);
    return known && Number(actor.energy || 0) >= Number(skill.cost || 0) && Number(actor.cooldowns?.[skillKey] || 0) <= 0;
  }

  function targetable(run, actor, unit, skillKey, catalog) {
    const skill = catalog?.skills?.[skillKey];
    if (!skill || !unit || unit.id === 'o_cart') return false;
    if (skill.target === 'self') return unit.id === actor.id;
    if (distance(actor, unit) > skillRange(actor, skill)) return false;
    if (skill.target === 'enemy') {
      if (unit.class || Number(unit.hp) <= 0) return false;
      const taunters = (run.enemies || []).filter(
        (enemy) => Number(enemy.hp) > 0 && effectActive(run, enemy, 'taunting') && distance(actor, enemy) <= 1,
      );
      return !taunters.length || taunters.some((enemy) => enemy.id === unit.id);
    }
    if (skill.target === 'ally') return Boolean(unit.class) && Number(unit.hp) > 0;
    if (skill.target === 'fallen') return Boolean(unit.class) && Number(unit.hp) <= 0;
    return false;
  }

  function pointKey(point) {
    return `${Number(point?.row)}:${Number(point?.col)}`;
  }

  function dangerTiles(run) {
    const keys = new Set((run?.ground_warning || []).map(pointKey));
    for (const enemy of run?.enemies || []) {
      for (const tile of enemy?.intent?.tiles || []) keys.add(pointKey(tile));
      if (Number(enemy?.hazard?.resolve_round || -1) >= Number(run?.round || 0)) {
        for (const tile of enemy?.hazard?.tiles || []) keys.add(pointKey(tile));
      }
    }
    return keys;
  }

  function validMoves(run, actor) {
    if (!run || !actor || run.phase !== 'battle' || Number(actor.hp) <= 0 || movedThisRound(run, actor)) return [];
    const board = run.board || { rows: 8, cols: 8 };
    const blocked = new Set((run.blocked || []).map(pointKey));
    const occupied = [
      ...(run.actors || []).filter((unit) => unit.id !== actor.id && Number(unit.hp) > 0),
      ...(run.enemies || []).filter((unit) => Number(unit.hp) > 0),
      ...(run.objects || []).filter((unit) => Number(unit.hp) > 0),
    ];
    return [
      { lane: 0, row: Number(actor.row) - 1, col: Number(actor.col) },
      { lane: 0, row: Number(actor.row) + 1, col: Number(actor.col) },
      { lane: 0, row: Number(actor.row), col: Number(actor.col) - 1 },
      { lane: 0, row: Number(actor.row), col: Number(actor.col) + 1 },
    ].filter(
      (position) =>
        position.row >= 0 &&
        position.row < Number(board.rows || 8) &&
        position.col >= 0 &&
        position.col < Number(board.cols || 8) &&
        !blocked.has(pointKey(position)) &&
        !occupied.some((unit) => occupies(unit, position)),
    );
  }

  function chooseMove(run, actor, escapeOnly = false) {
    const moves = validMoves(run, actor);
    if (!moves.length) return null;
    const danger = dangerTiles(run);
    const enemies = (run.enemies || []).filter((enemy) => Number(enemy.hp) > 0);
    const safe = moves.filter((position) => !danger.has(pointKey(position)));
    const candidates = safe.length ? safe : escapeOnly ? [] : moves;
    const nearest = (position) => enemies.length ? Math.min(...enemies.map((enemy) => distance(position, enemy))) : 0;
    return candidates.sort(
      (left, right) =>
        Number(danger.has(pointKey(left))) - Number(danger.has(pointKey(right))) ||
        nearest(left) - nearest(right) ||
        left.row - right.row ||
        left.col - right.col,
    )[0] || null;
  }

  function unitRole(unit) {
    return `${unit?.class || ''} ${unit?.combat_class || ''} ${unit?.role || ''} ${unit?.archetype || ''} ${unit?.name || ''} ${unit?.id || ''} ${unit?.type || ''} ${unit?.kind || ''} ${unit?.enemy_type || ''} ${unit?.template || ''} ${unit?.slug || ''}`.toLowerCase();
  }

  function isHealer(unit) {
    return /\bheal(?:er|ing)?\b|\bcleric\b|\bpriest\b|\bmedic\b|\brestorer?\b/.test(unitRole(unit));
  }

  function isJackInTheBox(unit) {
    return /jack[-_ ]?in[-_ ]?the[-_ ]?box|clown[-_ ]?box/.test(unitRole(unit));
  }

  function isBattleObjective(unit) {
    return Boolean(unit?.objective || unit?.priority_target || unit?.must_destroy) ||
      isJackInTheBox(unit) ||
      /destroy.*(?:protection|shield)|\b(?:ward|totem|pylon)\b/.test(unitRole(unit));
  }

  function isBarricade(unit) {
    return (Boolean(unit?.is_object) && unit?.id !== 'o_cart') ||
      /\b(?:barricade|barrier|obstacle|blockade|wall)\b/.test(unitRole(unit));
  }

  function enemyClassPriority(unit) {
    const role = unitRole(unit);
    if (isJackInTheBox(unit) || isBattleObjective(unit)) return -3;
    if (isBarricade(unit)) return -2;
    if (/\bhealer\b/.test(role)) return 0;
    if (/\bmage\b/.test(role)) return 1;
    if (/\barcher\b/.test(role)) return 2;
    return 3;
  }

  function protectedObjective(run) {
    return run?.branch_objective?.type === 'cart'
      ? (run.objects || []).find((unit) => unit.id === 'o_cart' && Number(unit.hp) > 0) || null
      : null;
  }

  function hostileUnits(run) {
    return [
      ...(run?.enemies || []),
      ...(run?.objects || []).filter((unit) => unit.id !== 'o_cart'),
    ].filter((unit) => Number(unit.hp) > 0);
  }

  function choosePriorityTarget(run) {
    const cart = protectedObjective(run);
    return hostileUnits(run).filter((unit) => !isInvulnerable(unit)).sort(
      (left, right) =>
        enemyClassPriority(left) - enemyClassPriority(right) ||
        (cart ? distance(left, cart) - distance(right, cart) : 0) ||
        Number(left.hp || 0) - Number(right.hp || 0) ||
        String(left.id || '').localeCompare(String(right.id || '')),
    )[0] || null;
  }

  function movementRange(actor) {
    return ['mage', 'archer'].includes(String(actor?.class || actor?.combat_class || '').toLowerCase()) ? 3 : 1;
  }

  function chooseMoveToward(run, actor, target, desiredRange = movementRange(actor)) {
    if (!target || distance(actor, target) <= desiredRange) return null;
    const danger = dangerTiles(run);
    return validMoves(run, actor).filter((position) => !danger.has(pointKey(position))).sort(
      (left, right) =>
        Math.abs(distance(left, target) - desiredRange) - Math.abs(distance(right, target) - desiredRange) ||
        distance(left, target) - distance(right, target) ||
        left.row - right.row ||
        left.col - right.col,
    )[0] || null;
  }

  function chooseBeaconMove(run, actor) {
    if (run?.branch_objective?.type !== 'beacons') return null;
    const tiles = run.branch_objective.tiles || [];
    if (!tiles.length || tiles.some((tile) => pointKey(tile) === pointKey(actor))) return null;
    const occupied = new Set((run.actors || []).filter(
      (unit) => unit.id !== actor.id && Number(unit.hp) > 0,
    ).map(pointKey));
    const targets = tiles.filter((tile) => !occupied.has(pointKey(tile)));
    if (!targets.length) return null;
    const target = targets.sort(
      (left, right) => distance(actor, left) - distance(actor, right) || left.row - right.row || left.col - right.col,
    )[0];
    return chooseMoveToward(run, actor, target, 0);
  }

  function holdsBeacon(run, actor) {
    return run?.branch_objective?.type === 'beacons' &&
      (run.branch_objective.tiles || []).some((tile) => pointKey(tile) === pointKey(actor));
  }

  function isInvulnerable(unit) {
    return Boolean(unit?.immortal || unit?.invulnerable || unit?.untargetable) ||
      /\bimmortal\b|\binvulnerable\b|unlimited\s+hp/.test(unitRole(unit));
  }

  function compareScores(left, right) {
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      const difference = Number(left[index] || 0) - Number(right[index] || 0);
      if (difference) return difference;
    }
    return 0;
  }

  function enemyThreat(position, enemies) {
    return enemies.reduce((score, enemy) => {
      const tiles = distance(position, enemy);
      if (tiles <= 1) return score + 100;
      if (tiles === 2) return score + 10;
      if (tiles === 3) return score + 1;
      return score;
    }, 0);
  }

  function coverScore(position, protectedUnits, enemies) {
    let score = 0;
    for (const protectedUnit of protectedUnits) {
      for (const enemy of enemies) {
        const direct = distance(enemy, protectedUnit);
        const enemyToPosition = distance(enemy, position);
        const positionToProtected = distance(position, protectedUnit);
        if (enemyToPosition < direct && enemyToPosition + positionToProtected === direct) {
          score += isHealer(protectedUnit) ? 3 : 1;
        }
      }
    }
    return score;
  }

  function chooseTacticalMove(run, actor, force = false) {
    const danger = dangerTiles(run);
    const moves = validMoves(run, actor).filter((position) => !danger.has(pointKey(position)));
    if (!moves.length) return null;
    const enemies = (run.enemies || []).filter((enemy) => Number(enemy.hp) > 0);
    const allies = (run.actors || []).filter((unit) => Number(unit.hp) > 0 && unit.id !== actor.id);
    const actorClass = String(actor.class || actor.combat_class || '').toLowerCase();
    const healers = (run.actors || []).filter((unit) => Number(unit.hp) > 0 && isHealer(unit));
    const healer = healers.sort((left, right) => distance(actor, left) - distance(actor, right))[0] || null;
    const nearestEnemy = (position) => enemies.length
      ? Math.min(...enemies.map((enemy) => distance(position, enemy)))
      : 99;

    let score;
    let message;
    if (actorClass === 'healer') {
      const healingNeeded = [actor, ...allies].some((unit) => healthRatio(unit) < 0.9);
      const teammatesInHealRange = (position) => allies.filter((ally) => distance(position, ally) <= 3).length;
      const canAttack = (position) => enemies.some(
        (enemy) => !isInvulnerable(enemy) && distance(position, enemy) <= 3,
      );
      score = (position) => [
        -teammatesInHealRange(position),
        healingNeeded ? 0 : Number(!canAttack(position)),
        allies.reduce((sum, ally) => sum + distance(position, ally), 0),
      ];
      message = healingNeeded
        ? 'Positioning within heal range of as many party members as possible.'
        : 'Positioning near the party with an enemy in attack range.';
    } else if (actorClass === 'tank') {
      score = (position) => [
        healer ? Math.max(0, distance(position, healer) - 3) : 0,
        -enemies.filter((enemy) => distance(position, enemy) <= 1).length,
        -coverScore(position, allies, enemies),
        -enemies.filter((enemy) => distance(position, enemy) <= 3).length,
        nearestEnemy(position),
      ];
      message = 'Gathering enemies while covering the party.';
    } else {
      if (!healer) return null;
      score = (position) => [
        Math.max(0, distance(position, healer) - 3),
        -coverScore(position, [healer], enemies),
        enemyThreat(position, enemies),
        distance(position, healer),
      ];
      message = 'Staying close to and shielding the healer.';
    }

    const ranked = moves.map((position) => ({ position, score: score(position) })).sort(
      (left, right) =>
        compareScores(left.score, right.score) ||
        left.position.row - right.position.row ||
        left.position.col - right.position.col,
    );
    if (!ranked[0] || (!force && compareScores(ranked[0].score, score(actor)) >= 0)) return null;
    return { position: ranked[0].position, message };
  }

  function chooseEmergencyEscape(run, actor) {
    if (!actor || movedThisRound(run, actor) || !dangerTiles(run).has(pointKey(actor))) return null;
    return chooseTacticalMove(run, actor, true)?.position || chooseMove(run, actor, true);
  }

  function rescueAvailable(run, unit) {
    const guild = unit && !unit.bot && unit.guild_dragon
      ? Math.max(0, Number(run?.guild_dragon_rescues?.[unit.guild] || 0))
      : 0;
    return Number(run?.supplies || 0) + guild > 0 && Number(unit?.rescueCount || 0) < 2;
  }

  function orderDecision(run, skill, target, message) {
    return {
      action: 'order',
      key: `order:${run.battleSerial}:${run.round}:${skill}:${target}`,
      message,
      data: { round: run.round, battle: run.battleSerial, order: { skill, target, move: null } },
    };
  }

  function healthRatio(unit) {
    return Number(unit?.maxHp) > 0 ? Number(unit.hp || 0) / Number(unit.maxHp) : 1;
  }

  function chooseSupportAction(run, catalog, actor, skills, threshold, healingOnly = false) {
    const pattern = healingOnly
      ? /heal|restore|recover|mend|renew|regenerat|rejuvenat|cure\s+wound|vital/
      : /heal|restore|recover|mend|renew|regenerat|rejuvenat|cure\s+wound|vital|shield|protect|guard|cleanse/;
    for (const key of skills) {
      const skill = catalog.skills[key];
      if (!['ally', 'self'].includes(skill.target)) continue;
      const text = `${key} ${skill.name || ''} ${skill.text || ''} ${skill.description || ''}`.toLowerCase();
      if (!pattern.test(text)) continue;
      const targets = (run.actors || []).filter((unit) => targetable(run, actor, unit, key, catalog)).sort(
        (left, right) => healthRatio(left) - healthRatio(right),
      );
      if (targets[0] && healthRatio(targets[0]) < threshold) {
        return orderDecision(run, key, targets[0].id, `${skill.name || key} on ${targets[0].name || 'ally'}.`);
      }
    }
    return null;
  }

  function chooseHealerAction(run, catalog, actor, skills, threshold = 0.9) {
    const healingPattern = /heal|restore|recover|mend|renew|regenerat|rejuvenat|cure\s+wound|vital/;
    const candidates = [];
    skills.forEach((key, skillPriority) => {
      const skill = catalog.skills[key];
      if (!['ally', 'self'].includes(skill.target)) return;
      const text = `${key} ${skill.name || ''} ${skill.text || ''} ${skill.description || ''}`.toLowerCase();
      if (!healingPattern.test(text)) return;
      for (const target of run.actors || []) {
        if (targetable(run, actor, target, key, catalog) && healthRatio(target) < threshold) {
          candidates.push({ key, skill, skillPriority, target });
        }
      }
    });
    if (!candidates.length) return null;

    candidates.sort(
      (left, right) =>
        healthRatio(left.target) - healthRatio(right.target) ||
        left.skillPriority - right.skillPriority,
    );
    const chosen = candidates[0];
    return orderDecision(
      run,
      chosen.key,
      chosen.target.id,
      `${chosen.skill.name || chosen.key} on ${chosen.target.name || 'ally'}.`,
    );
  }

  function chooseAttackAction(run, catalog, actor, skills) {
    const candidates = [];
    skills.forEach((key, skillPriority) => {
      const skill = catalog.skills[key];
      if (skill.target !== 'enemy') return;
      for (const target of hostileUnits(run)) {
        if (targetable(run, actor, target, key, catalog)) candidates.push({ key, skill, skillPriority, target });
      }
    });
    candidates.sort(
      (left, right) =>
        enemyClassPriority(left.target) - enemyClassPriority(right.target) ||
        Number(isInvulnerable(left.target)) - Number(isInvulnerable(right.target)) ||
        left.skillPriority - right.skillPriority ||
        Number(right.target.boss) - Number(left.target.boss) ||
        Number(left.target.hp || 0) - Number(right.target.hp || 0),
    );
    if (!candidates[0]) return null;
    const chosen = candidates[0];
    return orderDecision(
      run,
      chosen.key,
      chosen.target.id,
      `${chosen.skill.name || chosen.key} on ${chosen.target.name || 'enemy'}.`,
    );
  }

  function chooseCombatAction(run, catalog, userId, settings) {
    const actor = actorFor(run, userId);
    if (!actor) return { action: '', message: 'Waiting for your hunter.' };
    if (Number(actor.hp) <= 0) return { action: '', message: 'Your hunter is down; waiting for Rescue.' };
    if (turnFinished(run, actor)) return { action: '', message: `Round ${run.round}: turn finished.` };

    if (actedThisRound(run, actor)) {
      const escape = chooseEmergencyEscape(run, actor);
      if (escape) {
        return {
          action: 'move',
          key: `move:${run.battleSerial}:${run.round}:${pointKey(escape)}`,
          message: 'Leaving a lethal or persistent special-effect tile after attacking.',
          data: { round: run.round, battle: run.battleSerial, position: escape },
        };
      }
      const beaconMove = chooseBeaconMove(run, actor);
      if (beaconMove) {
        return {
          action: 'move',
          key: `move:${run.battleSerial}:${run.round}:${pointKey(beaconMove)}`,
          message: 'Moving onto an objective tile and holding it.',
          data: { round: run.round, battle: run.battleSerial, position: beaconMove },
        };
      }
      if (!holdsBeacon(run, actor)) {
        const actorClass = String(actor.class || actor.combat_class || '').toLowerCase();
        const target = actorClass === 'healer' ? null : choosePriorityTarget(run);
        const targetMove = target ? chooseMoveToward(run, actor, target) : null;
        const tactical = actorClass === 'healer' ? chooseTacticalMove(run, actor) : null;
        const movement = targetMove || tactical?.position;
        if (movement) {
          return {
            action: 'move',
            key: `move:${run.battleSerial}:${run.round}:${pointKey(movement)}`,
            message: targetMove ? `Closing on ${target?.name || 'the selected target'}.` : tactical.message,
            data: { round: run.round, battle: run.battleSerial, position: movement },
          };
        }
      }
      if (Number(run.pacing_version) === 1) {
        return {
          action: 'finish',
          key: `finish:${run.battleSerial}:${run.round}`,
          message: `Round ${run.round}: ending turn.`,
          data: { round: run.round, battle: run.battleSerial },
        };
      }
      return { action: '', message: `Round ${run.round}: action completed.` };
    }

    if (effectActive(run, actor, 'interrupted')) {
      if (skillReady(run, actor, 'guard', catalog) && targetable(run, actor, actor, 'guard', catalog)) {
        return orderDecision(run, 'guard', actor.id, 'Interrupted; using Guard.');
      }
      return { action: '', message: 'Interrupted; Guard is not currently available.' };
    }

    const skills = enabledCombatSkills(actor, catalog, settings).filter((key) => skillReady(run, actor, key, catalog)).sort(
      (left, right) => Number(catalog.skills[right]?.cost || 0) - Number(catalog.skills[left]?.cost || 0),
    );
    const actorClass = String(actor.class || actor.combat_class || '').toLowerCase();
    if (actorClass === 'healer' && healthRatio(actor) <= 0.3) {
      const selfPreservation = chooseHealerAction(run, catalog, actor, skills);
      if (selfPreservation) return selfPreservation;
    }

    if (settings.autoRescue && skillReady(run, actor, 'rescue', catalog)) {
      const fallen = (run.actors || []).filter(
        (unit) =>
          unit.id !== actor.id &&
          targetable(run, actor, unit, 'rescue', catalog) &&
          rescueAvailable(run, unit),
      ).sort((left, right) => Number(left.bot) - Number(right.bot));
      if (fallen[0]) return orderDecision(run, 'rescue', fallen[0].id, `Rescuing ${fallen[0].name || 'party member'}.`);
    }

    if (actorClass === 'healer') {
      const healing = chooseHealerAction(run, catalog, actor, skills);
      if (healing) return healing;
    }
    const attack = chooseAttackAction(run, catalog, actor, skills);
    if (attack) return attack;

    const escape = chooseEmergencyEscape(run, actor);
    if (escape) {
      return {
        action: 'move',
        key: `move:${run.battleSerial}:${run.round}:${pointKey(escape)}`,
        message: 'No attack target is reachable; leaving a lethal or persistent special-effect tile.',
        data: { round: run.round, battle: run.battleSerial, position: escape },
      };
    }
    const beaconMove = chooseBeaconMove(run, actor);
    if (beaconMove) {
      return {
        action: 'move',
        key: `move:${run.battleSerial}:${run.round}:${pointKey(beaconMove)}`,
        message: 'Moving onto an objective tile and holding it.',
        data: { round: run.round, battle: run.battleSerial, position: beaconMove },
      };
    }
    if (actorClass !== 'healer') {
      const target = choosePriorityTarget(run);
      const targetMove = chooseMoveToward(run, actor, target);
      if (targetMove) {
        return {
          action: 'move',
          key: `move:${run.battleSerial}:${run.round}:${pointKey(targetMove)}`,
          message: `Closing on ${target?.name || 'the selected target'}.`,
          data: { round: run.round, battle: run.battleSerial, position: targetMove },
        };
      }
    } else {
      const tactical = chooseTacticalMove(run, actor);
      if (tactical) {
        return {
          action: 'move',
          key: `move:${run.battleSerial}:${run.round}:${pointKey(tactical.position)}`,
          message: tactical.message,
          data: { round: run.round, battle: run.battleSerial, position: tactical.position },
        };
      }
    }
    const support = chooseSupportAction(run, catalog, actor, skills, 0.8);
    if (support) return support;
    const move = actorClass === 'healer' ? null : chooseMove(run, actor);
    if (move) {
      return {
        action: 'move',
        key: `move:${run.battleSerial}:${run.round}:${pointKey(move)}`,
        message: 'Moving toward the nearest enemy.',
        data: { round: run.round, battle: run.battleSerial, position: move },
      };
    }
    if (skillReady(run, actor, 'guard', catalog) && targetable(run, actor, actor, 'guard', catalog)) {
      return orderDecision(run, 'guard', actor.id, 'No target in reach; Guarding.');
    }
    return { action: '', message: `Round ${run.round}: no valid action.` };
  }

  function choosePower(powers, actorClass, excluded = [], preferredPower = '') {
    const wanted = {
      tank: ['defense', 'armour', 'armor', 'health', 'hp', 'shield'],
      warrior: ['attack', 'damage', 'critical', 'strength'],
      mage: ['magic', 'energy', 'spell', 'damage'],
      archer: ['attack', 'critical', 'range', 'damage'],
      assassin: ['critical', 'attack', 'damage', 'evade'],
      healer: ['heal', 'magic', 'energy', 'health'],
    }[actorClass] || ['damage', 'health', 'energy'];
    const preference = POWER_PREFERENCES.find((power) => power.value === preferredPower);
    const omitted = new Set(excluded || []);
    return Object.entries(powers || {}).filter(([key]) => !omitted.has(key)).map(([key, power], index) => {
      const text = `${power?.name || ''} ${power?.text || ''}`.toLowerCase();
      const score = wanted.reduce((sum, word, priority) => sum + (text.includes(word) ? wanted.length - priority : 0), 0);
      const preferred = Boolean(preference) && (
        key === preference.value || String(power?.name || '').trim().toLowerCase() === preference.label.toLowerCase()
      );
      return { key, preferred, score, index };
    }).sort(
      (left, right) => Number(right.preferred) - Number(left.preferred) || right.score - left.score || left.index - right.index,
    )[0]?.key || '';
  }

  function choosePacedPhaseAction(run, actor, catalog, settings, party) {
    if (Number(run?.pacing_version) !== 1 || !['loot', 'powers'].includes(run?.phase)) return null;
    if (!actor) return { action: '', message: 'Waiting for your hunter.' };
    if (turnFinished(run, actor)) return { action: '', message: `${run.phase === 'loot' ? 'Loot choices' : 'Powers'} confirmed.` };
    const partyId = Number(party?.id || 0);
    const selection = party?.selection;

    if (run.phase === 'loot') {
      const lots = (run.loot || []).filter(
        (lot) => !lot.personal && !Object.prototype.hasOwnProperty.call(lot.claims || {}, actor.id),
      );
      if (lots.length) {
        return {
          action: 'claim',
          key: `loot:${selection}:${settings.claimRareLoot}`,
          message: `${settings.claimRareLoot ? 'Claiming' : 'Passing'} rare drops…`,
          data: { party: partyId, selection, lots: lots.map((lot) => lot.id), selected: settings.claimRareLoot },
        };
      }
      return {
        action: 'finish',
        key: `finish:${partyId}:${selection}:loot`,
        message: 'Confirming loot choices…',
        data: { party: partyId, selection },
      };
    }

    const choices = run.powerChoices?.[actor.id] || {};
    const picks = Math.max(1, Number(run.power_picks) || 1);
    const missingPick = Array.from({ length: picks }, (_, pick) => pick).find(
      (pick) => !Object.prototype.hasOwnProperty.call(choices, pick),
    );
    if (missingPick !== undefined) {
      const power = choosePower(
        catalog?.powers,
        actor.class || actor.combat_class,
        Object.values(choices),
        settings.preferredPower,
      );
      if (!power) throw Error('No temporary power is available.');
      return {
        action: 'power',
        key: `power:${partyId}:${selection}:${missingPick}:${power}`,
        message: `Selecting temporary power ${missingPick + 1}/${picks}…`,
        data: { party: partyId, selection, power, pick: missingPick },
      };
    }
    return {
      action: 'finish',
      key: `finish:${partyId}:${selection}:powers`,
      message: 'Confirming power choices…',
      data: { party: partyId, selection },
    };
  }

  function normalizeExpeditionMode(value) {
    const mode = String(value || '').trim().toLowerCase();
    return /^[a-z0-9_-]{1,32}$/.test(mode) ? mode : '';
  }

  function normalizeLodgeMap(value) {
    const map = Number(value);
    return Number.isSafeInteger(map) && map > 0 ? map : 24;
  }

  function createEndpoint(origin, mode = '', lodgeMap = 24, configuredPath = '') {
    let url;
    try {
      const configured = new URL(configuredPath, origin);
      url = configured.origin === origin &&
        /\/event_hunt\.php\/?$/i.test(configured.pathname) &&
        configured.searchParams.get('event') === '13'
        ? configured
        : null;
    } catch {
      url = null;
    }
    if (!url) {
      url = new URL('/event_hunt.php', origin);
      url.searchParams.set('event', '13');
      url.searchParams.set('lodge_map', String(normalizeLodgeMap(lodgeMap)));
    }
    url.searchParams.set('tab', 'expeditions');
    const normalizedMode = normalizeExpeditionMode(mode);
    if (normalizedMode) url.searchParams.set('mode', normalizedMode);
    return url;
  }

  // A normal window.setInterval is heavily throttled in background tabs.
  // A dedicated worker is usually allowed to keep a steadier cadence. The
  // window timer stays as a fallback for browsers or CSPs that block workers.
  function createBackgroundTicker(win, callback, intervalMs = TICK_MS) {
    const doc = win.document;
    let worker = null;
    let workerUrl = '';
    const fallbackId = win.setInterval(callback, intervalMs);
    try {
      if (typeof win.Worker === 'function' && typeof win.Blob === 'function' && win.URL?.createObjectURL) {
        const source = `
          let timer = 0;
          self.onmessage = (event) => {
            if (event.data?.type === 'stop') {
              clearInterval(timer);
              timer = 0;
              return;
            }
            if (event.data?.type === 'start') {
              clearInterval(timer);
              const delay = Math.max(250, Number(event.data.interval) || 1000);
              timer = setInterval(() => self.postMessage(Date.now()), delay);
              self.postMessage(Date.now());
            }
          };
        `;
        workerUrl = win.URL.createObjectURL(new win.Blob([source], { type: 'text/javascript' }));
        worker = new win.Worker(workerUrl);
        worker.onmessage = callback;
        worker.onerror = () => {
          worker?.terminate?.();
          worker = null;
        };
        worker.postMessage({ type: 'start', interval: intervalMs });
        win.setTimeout?.(() => {
          if (workerUrl) win.URL.revokeObjectURL?.(workerUrl);
          workerUrl = '';
        }, 0);
      }
    } catch {
      worker?.terminate?.();
      worker = null;
      if (workerUrl) win.URL?.revokeObjectURL?.(workerUrl);
      workerUrl = '';
    }

    const catchUp = () => callback();
    doc.addEventListener?.('visibilitychange', catchUp);
    win.addEventListener?.('pageshow', catchUp);
    win.addEventListener?.('focus', catchUp);
    return () => {
      win.clearInterval?.(fallbackId);
      worker?.postMessage?.({ type: 'stop' });
      worker?.terminate?.();
      if (workerUrl) win.URL?.revokeObjectURL?.(workerUrl);
      doc.removeEventListener?.('visibilitychange', catchUp);
      win.removeEventListener?.('pageshow', catchUp);
      win.removeEventListener?.('focus', catchUp);
    };
  }

  function start(win) {
    const doc = win.document;
    const page = new URL(win.location.href);
    const initialBoot = doc.getElementById('huntBootstrap');
    let bootLodgeMap = 0;
    try {
      bootLodgeMap = Number(new URL(initialBoot?.dataset?.lodge || '', win.location.origin).searchParams.get('map')) || 0;
    } catch {}
    const pageLodgeMap = Number(page.searchParams.get('lodge_map') || page.searchParams.get('map')) || 0;
    const activeLodgeMap = normalizeLodgeMap(bootLodgeMap || pageLodgeMap);
    let configuredEndpoint = '';
    try {
      const config = JSON.parse(doc.getElementById('markerless-config')?.textContent || 'null');
      configuredEndpoint = String(config?.expeditionsUrl || '');
    } catch {}
    const lodgePage = /\/event_page\.php$/i.test(page.pathname) && page.searchParams.get('event') === '13' && pageLodgeMap > 0;
    const huntPage = /\/event_hunt\.php$/i.test(page.pathname) && page.searchParams.get('event') === '13' && Boolean(initialBoot || pageLodgeMap);
    if ((!lodgePage && !huntPage) || win.__veyraExpeditionAutoLoaded) return;
    win.__veyraExpeditionAutoLoaded = true;

    let settings;
    try { settings = normalizeSettings(JSON.parse(win.localStorage.getItem(STORAGE_KEY) || 'null')); }
    catch { settings = normalizeSettings(null); }
    const managed = win.__veyraManagedEvent?.routeId === 'dragonrealm' ? win.__veyraManagedEvent : null;
    const embedded = win.__veyraEmbeddedEvents === true;
    if (managed) settings = normalizeSettings({ ...settings, ...managed.settings, enabled: managed.settings.expeditionEnabled === true });
    const runtime = {
      busy: false,
      boot: initialBoot || null,
      catalog: null,
      partyId: 0,
      lastActionKey: '',
      lastActionAt: 0,
      submittedSelections: new Set(),
      nextTickAt: 0,
      failures: 0,
      returning: false,
      message: 'Ready.',
      combatActor: null,
      skillSignature: '',
      rosterPartyId: 0,
      npcRosterFilled: false,
      npcRosterCycles: 0,
    };

    function save() {
      try { win.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch {}
      renderControls();
    }

    const style = doc.createElement('style');
    style.id = `${PANEL_ID}-style`;
    style.textContent = `
      #${PANEL_ID}{position:fixed;z-index:2147483645;left:12px;bottom:12px;width:min(390px,calc(100vw - 24px));max-height:min(82vh,680px);display:flex;flex-direction:column;background:#171a27;color:#f4f5ff;border:1px solid #58628f;border-radius:14px;box-shadow:0 14px 48px #000b;font:13px/1.4 system-ui,Arial,sans-serif;overflow:hidden}
      #${PANEL_ID} *{box-sizing:border-box}#${PANEL_ID} header{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 13px;background:#282d45}#${PANEL_ID} header strong{font-size:14px}
      #${PANEL_ID} .ea-body{padding:12px;overflow:auto}#${PANEL_ID}[data-collapsed="true"] .ea-body{display:none}#${PANEL_ID} .ea-actions{display:flex;gap:8px;margin-bottom:9px}
      #${PANEL_ID} button,#${PANEL_ID} select,#${PANEL_ID} input[type="number"]{min-height:36px;border:1px solid #626b98;border-radius:8px;background:#343b61;color:#fff;padding:7px 9px;font:inherit;font-weight:700;cursor:pointer}
      #${PANEL_ID} .ea-start{flex:1}#${PANEL_ID} .ea-start[data-running="true"]{background:#783c48;border-color:#aa5a67}#${PANEL_ID} .ea-fold{min-width:36px;padding:0}
      #${PANEL_ID} .ea-status{padding:9px;border-radius:8px;background:#22263a;color:#cbd3ff;white-space:pre-wrap;overflow-wrap:anywhere;margin-bottom:10px}
      #${PANEL_ID} .ea-grid{display:grid;gap:8px}#${PANEL_ID} label{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px;border:1px solid #34394f;border-radius:8px;background:#202332}
      #${PANEL_ID} label span{min-width:0}#${PANEL_ID} input[type="checkbox"]{width:18px;height:18px;flex:0 0 auto}#${PANEL_ID} select{width:145px;max-width:48%}#${PANEL_ID} .ea-note{margin:9px 1px 0;color:#a8aec7;font-size:11px}
      #${PANEL_ID} .ea-skill-section{margin-top:12px;padding-top:10px;border-top:1px solid #34394f}#${PANEL_ID} .ea-skill-title{font-weight:800;color:#eef0ff;margin-bottom:7px}
      #${PANEL_ID} .ea-skill-list{display:grid;gap:6px}#${PANEL_ID} .ea-skill-row{padding:7px 8px}#${PANEL_ID} .ea-skill-name{display:block;font-weight:700;color:#f4f5ff}
      #${PANEL_ID} .ea-skill-meta{display:block;color:#aeb5d2;font-size:11px;margin-top:1px}#${PANEL_ID} .ea-skill-row input:disabled{opacity:.65;cursor:not-allowed}
      #${PANEL_ID} .ea-npc-slots{display:grid;gap:6px;margin-top:7px}#${PANEL_ID} .ea-npc-slot{display:grid;grid-template-columns:72px 1fr;align-items:center;gap:8px}#${PANEL_ID} .ea-npc-slot select{width:100%;max-width:none}
    `;
    doc.head.appendChild(style);
    const root = doc.createElement('section');
    root.id = PANEL_ID;
    root.innerHTML = `<header><strong>🧭 Expedition Auto</strong><button class="ea-fold" type="button">−</button></header><div class="ea-body"><div class="ea-actions"><button class="ea-start" type="button">Start</button></div><div class="ea-status"></div><div class="ea-grid"><label><span>Start private expeditions automatically</span><input data-key="autoStart" type="checkbox"></label><label><span>Add NPC companions</span><input data-key="fillWithNpcs" type="checkbox"></label><label><span>Number of NPCs</span><input data-key="npcCount" type="number" min="0" max="9" step="1"></label><section class="ea-npc-settings"><strong>NPC classes</strong><div class="ea-npc-slots"></div><p class="ea-note">Automatic lets the game choose. A class may occur at most twice in the whole party, including your character.</p></section><label><span>Preferred class</span><select data-key="preferredClass">${CLASSES.map((name) => `<option value="${name}">${name[0].toUpperCase() + name.slice(1)}</option>`).join('')}</select></label><label><span>Preferred route</span><select data-key="routeChoice"><option value="left">Left</option><option value="right">Right</option></select></label><label><span>Preferred power</span><select data-key="preferredPower">${POWER_PREFERENCES.map((power) => `<option value="${power.value}">${power.label}</option>`).join('')}</select></label><label><span>Claim contested rare drops</span><input data-key="claimRareLoot" type="checkbox"></label><label><span>Rescue fallen party members</span><input data-key="autoRescue" type="checkbox"></label></div><section class="ea-skill-section" hidden><div class="ea-skill-title"></div><div class="ea-skill-list"></div><p class="ea-note">Changes apply live to the next available skill action. The 0-Energy skill always remains enabled.</p></section><p class="ea-note">Automatic start can spend daily expedition entries. Combat uses the most expensive ready attack first and avoids marked danger tiles. A background worker keeps polling while this tab is inactive; completely suspended or discarded tabs cannot run userscripts.</p></div>`;
    doc.body.appendChild(root);
    const status = root.querySelector('.ea-status');
    const startButton = root.querySelector('.ea-start');
    const foldButton = root.querySelector('.ea-fold');
    const skillSection = root.querySelector('.ea-skill-section');
    const skillTitle = root.querySelector('.ea-skill-title');
    const skillList = root.querySelector('.ea-skill-list');
    const npcSlots = root.querySelector('.ea-npc-slots');

    function ensureUiMounted() {
      if (!style.isConnected) doc.head?.appendChild(style);
      if (!root.isConnected) doc.body?.appendChild(root);
      // Page view changes must not be able to carry these generic attributes
      // over to the userscript panel.
      root.hidden = Boolean(managed || embedded);
      if (managed || embedded) root.style.setProperty('display', 'none', 'important');
      else root.style.removeProperty('display');
      root.style.removeProperty('visibility');
      root.style.removeProperty('opacity');
    }

    function setStatus(message, delay = 0) {
      runtime.message = String(message || '');
      status.textContent = runtime.message;
      if (delay > 0) runtime.nextTickAt = Date.now() + delay;
      managed?.report?.('expedition', 'working', runtime.message);
    }

    function clickExpeditionAction(text) {
      const direct = findButtonByText(doc, text);
      if (direct) {
        direct.click?.();
        return true;
      }
      for (const frame of doc.querySelectorAll?.('iframe.hunt-frame') || []) {
        try {
          const button = findButtonByText(frame.contentDocument, text);
          if (!button) continue;
          button.click?.();
          return true;
        } catch {
          // A cross-origin or not-yet-loaded frame is retried on the next tick.
        }
      }
      return false;
    }

    function renderControls() {
      root.dataset.collapsed = String(settings.collapsed);
      foldButton.textContent = settings.collapsed ? '+' : '−';
      startButton.textContent = settings.enabled ? '■ Stop' : '▶ Start';
      startButton.dataset.running = String(settings.enabled);
      for (const input of root.querySelectorAll('[data-key]')) {
        const key = input.dataset.key;
        if (input.type === 'checkbox') input.checked = settings[key] === true;
        else input.value = settings[key];
      }
      status.textContent = settings.enabled ? runtime.message : 'Paused.';
      renderNpcControls();
      renderSkillControls();
    }

    function renderNpcControls() {
      npcSlots.replaceChildren();
      for (let index = 0; index < settings.npcCount; index += 1) {
        const row = doc.createElement('label');
        row.className = 'ea-npc-slot';
        const title = doc.createElement('span');
        title.textContent = `NPC ${index + 1}`;
        const select = doc.createElement('select');
        select.dataset.npcIndex = String(index);
        select.innerHTML = `<option value="">Automatic</option>${CLASSES.map((name) => `<option value="${name}">${name[0].toUpperCase() + name.slice(1)}</option>`).join('')}`;
        select.value = settings.npcClasses[index] || '';
        select.addEventListener('change', () => {
          const next = [...settings.npcClasses];
          next[index] = select.value;
          settings = normalizeSettings({ ...settings, npcClasses: next });
          runtime.nextTickAt = 0;
          save();
        });
        row.append(title, select);
        npcSlots.appendChild(row);
      }
    }

    function renderSkillControls() {
      const actor = runtime.combatActor;
      const actorClass = String(actor?.class || actor?.combat_class || '').toLowerCase();
      const keys = [...new Set(Array.isArray(actor?.skills) ? actor.skills : [])].filter(
        (key) => runtime.catalog?.skills?.[key],
      );
      skillSection.hidden = !actorClass || !keys.length;
      skillList.replaceChildren();
      if (skillSection.hidden) return;
      skillTitle.textContent = `Combat skills · ${actorClass[0].toUpperCase()}${actorClass.slice(1)}`;
      const disabled = new Set(settings.disabledSkills?.[actorClass] || []);
      for (const key of keys) {
        const skill = runtime.catalog.skills[key];
        const free = Number(skill.cost) === 0;
        const row = doc.createElement('label');
        row.className = 'ea-skill-row';
        const text = doc.createElement('span');
        const name = doc.createElement('span');
        name.className = 'ea-skill-name';
        name.textContent = skill.name || key;
        const meta = doc.createElement('span');
        meta.className = 'ea-skill-meta';
        const details = [`${Number(skill.cost) || 0} Energy`];
        if (skill.target) details.push(String(skill.target));
        if (Number.isFinite(Number(skill.range))) details.push(`Range ${Number(skill.range)}`);
        if (free) details.push('always enabled');
        meta.textContent = details.join(' · ');
        text.append(name, meta);
        const checkbox = doc.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.skillKey = key;
        checkbox.checked = free || !disabled.has(key);
        checkbox.disabled = free;
        checkbox.setAttribute('aria-label', `${skill.name || key} enabled`);
        row.append(text, checkbox);
        skillList.appendChild(row);
      }
    }

    function syncSkillControls(actor) {
      runtime.combatActor = actor || null;
      const actorClass = String(actor?.class || actor?.combat_class || '').toLowerCase();
      const keys = Array.isArray(actor?.skills) ? actor.skills : [];
      const signature = `${actorClass}:${keys.join(',')}`;
      if (signature === runtime.skillSignature) return;
      runtime.skillSignature = signature;
      renderSkillControls();
    }

    startButton.addEventListener('click', () => {
      settings.enabled = !settings.enabled;
      runtime.nextTickAt = 0;
      runtime.failures = 0;
      setStatus(settings.enabled ? 'Starting expedition automation…' : 'Paused.');
      save();
      if (settings.enabled) void tick();
    });
    foldButton.addEventListener('click', () => {
      settings.collapsed = !settings.collapsed;
      save();
    });
    for (const input of root.querySelectorAll('[data-key]')) {
      input.addEventListener('change', () => {
        settings[input.dataset.key] = input.type === 'checkbox'
          ? input.checked
          : input.type === 'number'
            ? Number(input.value)
            : input.value;
        settings = normalizeSettings(settings);
        runtime.nextTickAt = 0;
        save();
      });
    }
    skillList.addEventListener('change', (event) => {
      const checkbox = event.target.closest?.('input[data-skill-key]');
      if (!checkbox || checkbox.disabled) return;
      const actorClass = String(runtime.combatActor?.class || runtime.combatActor?.combat_class || '').toLowerCase();
      const skill = runtime.catalog?.skills?.[checkbox.dataset.skillKey];
      if (!CLASSES.includes(actorClass) || !skill || Number(skill.cost) === 0) {
        checkbox.checked = true;
        return;
      }
      const disabled = new Set(settings.disabledSkills?.[actorClass] || []);
      if (checkbox.checked) disabled.delete(checkbox.dataset.skillKey);
      else disabled.add(checkbox.dataset.skillKey);
      settings.disabledSkills = { ...settings.disabledSkills, [actorClass]: [...disabled] };
      settings = normalizeSettings(settings);
      runtime.nextTickAt = 0;
      save();
      if (settings.enabled) void tick();
    });
    renderControls();
    ensureUiMounted();
    if (managed && settings.enabled) managed.report?.('expedition', 'working', 'Starting expedition automation…');

    function expeditionMode() {
      return normalizeExpeditionMode(runtime.boot?.dataset?.mode || page.searchParams.get('mode'));
    }

    function endpoint() {
      return createEndpoint(win.location.origin, expeditionMode(), activeLodgeMap, configuredEndpoint);
    }

    function attribute(tag, name) {
      return String(tag || '').match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1] || '';
    }

    async function ensureBootstrap() {
      if (runtime.boot?.dataset?.csrf && runtime.boot?.dataset?.user) return;
      const response = await win.fetch(endpoint().href, { credentials: 'same-origin', cache: 'no-store' });
      const html = await response.text();
      const tag = html.match(/<[^>]+id=["']huntBootstrap["'][^>]*>/i)?.[0] || '';
      const csrf = attribute(tag, 'data-csrf');
      const user = attribute(tag, 'data-user');
      if (!response.ok || !csrf || !user) throw Error('Could not load expedition access data.');
      runtime.boot = {
        dataset: {
          csrf,
          user,
          practice: attribute(tag, 'data-practice') || '0',
          mode: attribute(tag, 'data-mode') || expeditionMode(),
        },
      };
    }

    const userId = () => Number(runtime.boot?.dataset?.user || 0);
    function requestId() {
      try { return Array.from(win.crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, '0')).join(''); }
      catch { return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(64, '0').slice(0, 64); }
    }

    async function loadState(partyId = runtime.partyId) {
      const url = endpoint();
      url.searchParams.set('state', '1');
      url.searchParams.set('_veyra_auto', String(Date.now()));
      if (partyId) url.searchParams.set('party', String(partyId));
      if (!runtime.catalog) url.searchParams.set('catalog', '1');
      const response = await win.fetch(url.href, { credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) throw Error(data?.message || `State request failed (${response.status}).`);
      if (data.catalog) runtime.catalog = data.catalog;
      if (data.party?.id) runtime.partyId = Number(data.party.id);
      else if (!runtime.partyId && Number(data.activeParty) > 0) runtime.partyId = Number(data.activeParty);
      return data;
    }

    async function api(action, data = {}) {
      const response = await win.fetch(endpoint().href, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...data, csrf: runtime.boot.dataset.csrf, request: requestId() }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.ok) {
        const error = Error(result?.message || `Action ${action} failed (${response.status}).`);
        error.status = response.status;
        throw error;
      }
      if (Number(result.party) > 0) runtime.partyId = Number(result.party);
      return result;
    }

    async function perform(action, data, key, message) {
      if (runtime.lastActionKey === key && Date.now() - runtime.lastActionAt < ACTION_THROTTLE_MS) {
        setStatus(message);
        return;
      }
      runtime.lastActionKey = key;
      runtime.lastActionAt = Date.now();
      setStatus(message);
      await api(action, data);
    }

    async function waitingParty(state) {
      const party = state.party;
      const members = party.members || [];
      const minimum = Number(runtime.catalog?.minParty || 5);
      const maximum = Number(runtime.catalog?.maxParty || 10);
      const creator = Number(party.creator) === userId();
      if (party.status === 'lobby') {
        if (runtime.rosterPartyId !== Number(party.id)) {
          runtime.rosterPartyId = Number(party.id);
          runtime.npcRosterFilled = false;
          runtime.npcRosterCycles = 0;
        }
        if (members.length >= maximum && !runtime.npcRosterFilled) {
          runtime.npcRosterFilled = true;
          runtime.npcRosterCycles += 1;
        }
        if (creator && settings.fillWithNpcs && !runtime.npcRosterFilled && members.length < maximum) {
          return perform(
            'npc_add',
            { party: party.id },
            `npc-add:${party.id}:${members.length}:${runtime.npcRosterCycles}`,
            `Adding one NPC before selecting classes (${members.length}/${maximum})…`,
          );
        }
        if (creator && settings.fillWithNpcs) {
          const plan = npcRosterPlan(settings, members);
          const unwanted = plan.remove[0];
          if (unwanted) {
            const className = String(unwanted.CLASS_KEY || 'unknown');
            return perform(
              'npc_remove',
              { party: party.id, member: Number(unwanted.ID) },
              `npc-remove:${party.id}:${unwanted.ID}`,
              `Removing unwanted ${className} NPC…`,
            );
          }
          if (Object.keys(plan.missing).length) {
            const missing = Object.entries(plan.missing).map(([name, count]) => `${count}× ${name}`).join(', ');
            if (runtime.npcRosterCycles >= 20) {
              const message = `Could not roll the requested NPC composition after ${runtime.npcRosterCycles} full rosters (still missing ${missing}). Automation stopped before departure.`;
              settings.enabled = false;
              save();
              setStatus(message);
              managed?.report?.('expedition', 'error', message);
              return;
            }
            runtime.npcRosterFilled = false;
            return setStatus(`Adding NPCs one at a time to find the missing classes (${missing})…`, 1_000);
          }
          if (!plan.complete) {
            const message = 'The selected NPC count could not be produced from the full roster. Automation stopped before departure.';
            settings.enabled = false;
            save();
            setStatus(message);
            managed?.report?.('expedition', 'error', message);
            return;
          }
        }
        if (creator && members.length >= minimum) {
          return perform('call_ready', { party: party.id }, `depart:${party.id}`, 'Opening departure confirmation…');
        }
        return setStatus(`Waiting for party members (${members.length}/${minimum}).`, 5_000);
      }
      if (party.status === 'ready') {
        const action = readyPartyAction(party, runtime.catalog, userId());
        if (action === 'ready') {
          return perform('ready', { party: party.id }, `ready:${party.id}`, 'Confirming departure…');
        }
        if (action === 'start') {
          return perform(
            'start',
            { party: party.id },
            `start:${party.id}`,
            'Everyone is ready; starting the expedition…',
          );
        }
        return setStatus('Departure confirmed; waiting for the expedition to begin.');
      }
      setStatus(`Waiting for party state: ${party.status || 'unknown'}.`, 3_000);
    }

    function returnToLodge(message) {
      setStatus(message, 10_000);
      managed?.report?.('expedition', 'done', message);
      if (runtime.returning || !huntPage) return;
      runtime.returning = true;
      win.setTimeout(() => {
        const url = new URL('/event_page.php', win.location.origin);
        url.search = new URLSearchParams({ event: '13', map: String(activeLodgeMap), hunt: '1', tab: 'expeditions' });
        win.location.replace(url.href);
      }, 1_500);
    }

    function closeEmbeddedExpedition() {
      if (win.parent && win.parent !== win) {
        win.parent.postMessage({ type: 'event-hunt-close', event: 13 }, win.location.origin);
        return;
      }
      const dialog = doc.querySelector('#destination[open]');
      const frame = dialog?.querySelector('iframe.hunt-frame');
      if (!frame) return;
      const close = dialog.querySelector('#close, [aria-label="Close"], [data-action="close"]');
      if (close) close.click();
      else if (typeof dialog.close === 'function') dialog.close();
    }

    async function activeRun(state) {
      const party = state.party;
      const run = party.run;
      if (!run) return setStatus('Expedition is starting…');
      const actor = actorFor(run, userId());
      syncSkillControls(actor);
      const section = `Section ${Number(run.section || 0) + 1}/${run.sections?.length || '?'}`;
      if (run.phase === 'battle' && clickExpeditionAction('Return to battle')) {
        return setStatus(`${section} · Opening the active battle…`, 1_500);
      }
      const mapAction = doc.getElementById('mapAction');
      const mapPage = doc.getElementById('mapPage');
      if (run.phase === 'battle' && mapAction && mapPage?.hidden === false && /enter\s+battle/i.test(mapAction.textContent || '')) {
        mapAction.click();
      }
      // The server now counts missed rounds and eventually enables its own AI.
      // Clear both the warning and active-AI states before sending our next
      // decision, including while the page is being driven by the worker tick.
      if (needsControlResume(actor)) {
        const afkState = actor.afk_active ? 'active' : `missed-${Number(actor.afk_missed || 0)}`;
        return perform(
          'resume_control',
          { party: party.id },
          `resume-control:${party.id}:${run.battleSerial || 0}:${run.round || 0}:${afkState}`,
          `${section} · Taking control back from AI support…`,
        );
      }
      if (run.phase === 'battle') {
        const decision = chooseCombatAction(run, runtime.catalog, userId(), settings);
        if (!decision.action) return setStatus(`${section} · ${decision.message}`);
        return perform(decision.action, { party: party.id, ...decision.data }, decision.key, `${section} · ${decision.message}`);
      }
      if (run.phase === 'vote') {
        if (actor && run.votes?.[actor.id] === settings.routeChoice) return setStatus(`${section} · Route vote submitted.`);
        return perform('vote', { party: party.id, selection: party.selection, choice: settings.routeChoice }, `vote:${party.selection}:${settings.routeChoice}`, `${section} · Voting ${settings.routeChoice}…`);
      }
      const pacedPhase = choosePacedPhaseAction(run, actor, runtime.catalog, settings, party);
      if (pacedPhase) {
        if (!pacedPhase.action) return setStatus(`${section} · ${pacedPhase.message}`);
        return perform(pacedPhase.action, pacedPhase.data, pacedPhase.key, `${section} · ${pacedPhase.message}`);
      }
      if (run.phase === 'loot') {
        const lots = (run.loot || []).filter((lot) => !lot.personal && (!actor || !Object.prototype.hasOwnProperty.call(lot.claims || {}, actor.id)));
        if (!lots.length) return setStatus(`${section} · Loot choice submitted.`);
        return perform('claim', { party: party.id, selection: party.selection, lots: lots.map((lot) => lot.id), selected: settings.claimRareLoot }, `loot:${party.selection}:${settings.claimRareLoot}`, `${section} · ${settings.claimRareLoot ? 'Claiming' : 'Passing'} rare drops…`);
      }
      if (run.phase === 'powers') {
        const selectionKey = `power:${party.id}:${party.selection}`;
        if (runtime.submittedSelections.has(selectionKey)) return setStatus(`${section} · Power selected.`);
        const power = choosePower(runtime.catalog.powers, actor?.class);
        if (!power) throw Error('No temporary power is available.');
        await perform('power', { party: party.id, selection: party.selection, power }, `${selectionKey}:${power}`, `${section} · Selecting a temporary power…`);
        runtime.submittedSelections.add(selectionKey);
        return;
      }
      if (run.phase === 'travel') return setStatus(`${section} · Party is travelling.`);
      if (run.phase === 'cleared') return returnToLodge('Expedition completed. Returning to the Lodge…');
      if (run.phase === 'failed') return returnToLodge(`Expedition ended: ${run.result || 'party defeated.'}`);
      setStatus(`${section} · Waiting for phase ${run.phase || 'unknown'}.`);
    }

    async function process() {
      await ensureBootstrap();
      let state = await loadState();
      if (runtime.partyId && state.party?.id !== runtime.partyId) state = await loadState(runtime.partyId);
      if (!runtime.catalog) throw Error('The expedition catalog was not returned.');
      if (!state.party && Number(state.activeParty) > 0) {
        runtime.partyId = Number(state.activeParty);
        state = await loadState(runtime.partyId);
      }
      if (!state.party) {
        syncSkillControls(null);
        runtime.partyId = 0;
        if (!settings.autoStart) {
          setStatus('No active expedition. Automatic start is disabled.', 5_000);
          closeEmbeddedExpedition();
          managed?.report?.('expedition', 'done', 'No active expedition. Automatic start is disabled.');
          return;
        }
        const remaining = Math.max(0, Number(state.profile?.limit || 0) - Number(state.profile?.entries || 0));
        if (runtime.boot.dataset.practice === '1') return setStatus('Practice mode is not automated.', 30_000);
        if (state.otherModeParty) return setStatus('A party exists in another expedition mode.', 10_000);
        if (remaining <= 0) {
          setStatus('No expedition entries remain today.', 60_000);
          closeEmbeddedExpedition();
          managed?.report?.('expedition', 'done', 'No expedition entries remain today.');
          return;
        }
        if (!state.profile?.class) return perform('class', { class: settings.preferredClass }, `class:${settings.preferredClass}`, `Selecting ${settings.preferredClass}…`);
        return perform('create_private', {}, 'create-private', 'Creating a private expedition party…');
      }
      if (state.party.status === 'active' || ['cleared', 'failed'].includes(state.party.status)) return activeRun(state);
      syncSkillControls(null);
      return waitingParty(state);
    }

    async function tick() {
      ensureUiMounted();
      if (!settings.enabled || runtime.busy || Date.now() < runtime.nextTickAt) return;
      runtime.busy = true;
      try {
        await process();
        runtime.failures = 0;
      } catch (error) {
        runtime.failures += 1;
        const retryMs = error?.status === 409
          ? 1_000
          : Math.min(30_000, 2_000 * (2 ** Math.min(runtime.failures - 1, 4)));
        setStatus(`⛔ ${error?.message || error} · Retrying automatically…`, retryMs);
      } finally {
        runtime.busy = false;
      }
    }

    const uiObserver = typeof win.MutationObserver === 'function'
      ? new win.MutationObserver(() => {
          if (!root.isConnected || !style.isConnected) ensureUiMounted();
        })
      : null;
    uiObserver?.observe(doc.documentElement, { childList: true, subtree: true });
    createBackgroundTicker(win, () => void tick(), TICK_MS);
    if (settings.enabled) void tick();
  }

  return Object.freeze({
    start,
    helpers: Object.freeze({
      actedThisRound,
      actorFor,
      chooseCombatAction,
      chooseEmergencyEscape,
      chooseBeaconMove,
      chooseMove,
      chooseMoveToward,
      choosePriorityTarget,
      chooseTacticalMove,
      choosePower,
      choosePacedPhaseAction,
      dangerTiles,
      distance,
      enabledCombatSkills,
      createBackgroundTicker,
      createEndpoint,
      isBattleObjective,
      isBarricade,
      isInvulnerable,
      isJackInTheBox,
      holdsBeacon,
      normalizeExpeditionMode,
      normalizeLodgeMap,
      normalizeSettings,
      nextNpcSelection,
      npcRosterPlan,
      readyPartyAction,
      findButtonByText,
      needsControlResume,
      skillReady,
      targetable,
      turnFinished,
      validMoves,
    }),
  });
});
