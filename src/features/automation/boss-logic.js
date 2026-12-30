'use strict';

// Pure logic of the Wave 3 / Olympus boss worker: boss matching, domain
// planning, command evaluation and the private run state. No DOM access, so
// everything here is unit-testable.

const { formatGameNumber, parseGameNumber } = require('../../core/numbers');
const { normalizeBossDamage } = require('../../routes/boss-settings');
const protocol = require('../../core/protocol');
const wave3 = require('../../routes/wave3');
const olympus = require('../../routes/olympus');
const eventmobs = require('../../routes/eventmobs');

const BOSS_ROUTE_IDS = Object.freeze(['wave3', 'olympus', 'eventmobs']);
const RUN_KEY = 'veyra:bossworker:run:v1';
const OWNER_KEY = 'veyra:bossworker:owner:v1';
const RUN_VERSION = 1;
const VISIT_PARAM = 'veyra_visit';

const TIMING = Object.freeze({
  tickMs: 1_000,
  heartbeatMs: 3_000,
  leaseMs: 2 * 60_000,
  leaseRenewMs: 5_000,
  actionRetryMs: 5_000,
  navigationRetryMs: 15_000,
  hubSettleMs: 1_000,
  hubEmptyWaitMs: 30_000,
  controllerWaitMs: 15_000,
  stopWaitMs: 10_000,
  suspendGapMs: 20_000,
});

const LIMITS = Object.freeze({
  maxActionAttempts: 3,
  maxFightsPerBoss: 3,
});

const RUN_PHASES = Object.freeze(['hub', 'opening', 'battle', 'duel', 'returning', 'finished']);

// ------------------------------------------------------------------ routes

const ROUTE_DOMAINS = Object.freeze({
  wave3: Object.freeze(
    wave3.WAVE3_DOMAINS.map((domain) => Object.freeze({
      id: domain.id,
      label: domain.label,
      path: wave3.domainPath(domain),
      bosses: domain.bosses,
      monsters: domain.monsters,
    })),
  ),
  olympus: Object.freeze(
    olympus.OLYMPUS_DOMAINS.map((domain) =>
      Object.freeze({
        id: domain.id,
        label: domain.label,
        path: olympus.domainPath(domain),
        bosses: domain.bosses,
        monsters: domain.monsters,
      }),
    ),
  ),
  eventmobs: Object.freeze([eventmobs.EVENT_DOMAIN]),
});

function routeLabel(routeId) {
  return routeId === 'wave3'
    ? wave3.label
    : routeId === 'olympus'
      ? olympus.label
      : routeId === 'eventmobs'
        ? eventmobs.label
        : String(routeId);
}

function allDomains(routeId) {
  return ROUTE_DOMAINS[routeId] || [];
}

function findDomain(routeId, domainId) {
  return allDomains(routeId).find((domain) => domain.id === domainId) || null;
}

// Which boss route a hub URL belongs to (or null).
function hubRouteForUrl(url) {
  if (!url) return null;
  if (wave3.matchesUrl(url)) return 'wave3';
  if (olympus.matchesUrl(url)) return 'olympus';
  if (eventmobs.matchesUrl(url)) return 'eventmobs';
  return null;
}

function domainIdForUrl(routeId, url) {
  if (!url) return null;
  if (routeId === 'wave3') return wave3.domainForUrl(url)?.id || null;
  if (routeId === 'olympus') return olympus.domainForUrl(url)?.id || null;
  if (routeId === 'eventmobs') return eventmobs.matchesUrl(url) ? eventmobs.EVENT_DOMAIN.id : null;
  return null;
}

function isBattleUrl(url) {
  return Boolean(url && /\/battle\.php\/?$/i.test(url.pathname));
}

function isPhaseDuelUrl(url) {
  return Boolean(
    url &&
      /\/pvp_style_battle\.php\/?$/i.test(url.pathname) &&
      url.searchParams.get('source') === 'monster_phase',
  );
}

function withVisit(path, visitId, origin = 'https://demonicscans.org') {
  const url = new URL(path, origin);
  if (visitId) url.searchParams.set(VISIT_PARAM, visitId);
  return url;
}

function battlePath(monsterId) {
  return `/battle.php?id=${encodeURIComponent(String(monsterId))}`;
}

function battleDamageTarget(target, ascended = false) {
  if (target?.continuousPhases === true) {
    const phase = target.wavePhase === 2 ? 2 : 1;
    const damageValue = phase === 2
      ? Number(target?.phase2DamageValue || 0)
      : Number(target?.phase1DamageValue);
    return {
      phase,
      damage: phase === 2 ? String(target.phase2Damage) : String(target.phase1Damage),
      damageValue,
    };
  }
  const useCombined = target?.phased === true && ascended === true;
  // Phase 3 normally adds to the Phase 1 total. A zero increment must
  // never cause an attack to make up missing Phase 1 damage.
  if (useCombined && target.phase3DamageValue === 0) {
    return { phase: 3, damage: '0', damageValue: 0 };
  }
  const phaseOneActual = Number(target?.phase1ActualDamageValue);
  const phaseOneBase = Number.isFinite(phaseOneActual) && phaseOneActual > 0
    ? phaseOneActual
    : Number(target?.phase1DamageValue);
  const value = useCombined
    ? phaseOneBase + Number(target?.phase3DamageValue || 0)
    : Number(target?.phase1DamageValue ?? target?.damageValue);
  const fallback = Number(target?.damageValue) || 0;
  const damageValue = Number.isFinite(value) && value >= 0 ? value : fallback;
  const damage = useCombined
    ? formatGameNumber(damageValue)
    : String(target?.phase1Damage || target?.damage || formatGameNumber(damageValue));
  return { phase: useCombined ? 3 : 1, damage, damageValue };
}

function withActualPhaseOneDamage(target, actualDamage) {
  const actual = Number(actualDamage);
  if (
    !target ||
    target.phased !== true ||
    !Number.isFinite(actual) ||
    actual <= 0
  ) return target;
  const additional = Math.max(0, Number(target.phase3DamageValue) || 0);
  const damageValue = actual + additional;
  return {
    ...target,
    phase1ActualDamageValue: actual,
    damageValue,
    damage: formatGameNumber(damageValue),
  };
}

// Enabled bosses per domain, in visit order. Domains without an enabled boss
// are left out, so they are never visited.
function buildPlan(routeId, routeConfig) {
  const configured = routeConfig?.settings?.bosses || {};
  const configuredMonsters = routeConfig?.settings?.monsters || {};
  const plan = [];
  for (const domain of allDomains(routeId)) {
    const makeTarget = (boss, saved, settingsGroup) => {
      const phase1Damage = normalizeBossDamage(boss, saved?.damage);
      const phase1DamageValue = parseGameNumber(phase1Damage);
      const phased = boss.phase3 === true;
      const continuousPhases = boss.phase2 === true;
      const phase2Damage = continuousPhases
        ? String(saved?.phase2Damage ?? boss.defaultPhase2Damage ?? '0')
        : '0';
      const phase2DamageValue = continuousPhases ? (parseGameNumber(phase2Damage) ?? 0) : 0;
      const phase3Damage = phased
        ? String(saved?.phase3Damage ?? boss.defaultPhase3Damage ?? '0')
        : '0';
      const phase3DamageValue = phased ? (parseGameNumber(phase3Damage) ?? 0) : 0;
      const damageValue = phase1DamageValue + phase2DamageValue + phase3DamageValue;
      return {
        id: boss.id,
        name: boss.name,
        aliases: Array.isArray(boss.aliases) ? [...boss.aliases] : [],
        enabled: saved?.enabled === true,
        phased,
        continuousPhases,
        damage: phased || continuousPhases ? formatGameNumber(damageValue) : phase1Damage,
        damageValue,
        phase1Damage,
        phase1DamageValue,
        phase2Damage,
        phase2DamageValue,
        phase3Damage,
        phase3DamageValue,
        settingsGroup,
      };
    };
    const bosses = domain.bosses.map((boss) => makeTarget(boss, configured[boss.id], 'bosses'));
    bosses.push(...(domain.monsters || []).map((monster) =>
      makeTarget(monster, configuredMonsters[monster.id], 'monsters'),
    ));
    if (bosses.some((boss) => boss.enabled)) {
      plan.push({ id: domain.id, label: domain.label, path: domain.path, bosses });
    }
  }
  return plan;
}

// The next planned domain after currentId (in the route's visit order), or
// the first planned one when there is no current domain.
function nextDomainId(routeId, plan, currentId) {
  if (!Array.isArray(plan) || plan.length === 0) return null;
  if (!currentId) return plan[0].id;
  const order = allDomains(routeId).map((domain) => domain.id);
  const currentIndex = order.indexOf(currentId);
  return plan.find((domain) => order.indexOf(domain.id) > currentIndex)?.id || null;
}

// --------------------------------------------------------------- matching

function normalizeBossName(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// "Zeus, Sovereign of the Storm Throne" → "zeus".
function bossNamePrefix(value) {
  return normalizeBossName(String(value ?? '').split(',')[0]);
}

// bosses:  [{ id, name, enabled, damageValue }] of one domain (all of them,
//          so the prefix fallback never steals another boss's card)
// summons: [{ name, alive, monsterId }]       from .auto-summon-card
// cards:   [{ monsterId, name, dead, joined, userDamage, expire }]
// Returns the alive instances of the enabled bosses:
//   [{ monsterId, bossId, name, damage, damageValue, joined, userDamage, source }]
function matchHubBosses({ bosses = [], summons = [], cards = [] }) {
  const aliveCards = cards.filter((card) => card && !card.dead && card.monsterId);
  const fullNames = new Map(bosses.map((boss) => [
    boss.id,
    [boss.name, ...(boss.aliases || [])].map(normalizeBossName),
  ]));
  const exactNames = new Set([...fullNames.values()].flat());
  const prefixCounts = new Map();
  for (const boss of bosses) {
    const prefix = bossNamePrefix(boss.name);
    prefixCounts.set(prefix, (prefixCounts.get(prefix) || 0) + 1);
  }

  const results = [];
  const seen = new Set();
  const push = (entry) => {
    if (seen.has(entry.monsterId)) return;
    seen.add(entry.monsterId);
    results.push(entry);
  };

  for (const boss of bosses) {
    if (!boss.enabled) continue;
    const names = fullNames.get(boss.id) || [];
    const prefix = bossNamePrefix(boss.name);
    const summon = summons.find((candidate) => names.includes(normalizeBossName(candidate.name))) || null;

    let matched = aliveCards.filter((card) => names.includes(normalizeBossName(card.name)));
    // An alive Sovereign god can carry a different monster-card name
    // ("zeus, duelist of the storm throne"). Fall back to the part before the
    // first comma, but only while the auto-summon card says the boss is alive
    // and the prefix identifies exactly one boss of this domain.
    if (matched.length === 0 && summon?.alive && prefix && prefixCounts.get(prefix) === 1) {
      matched = aliveCards.filter(
        (card) =>
          bossNamePrefix(card.name) === prefix && !exactNames.has(normalizeBossName(card.name)),
      );
    }

    const base = {
      bossId: boss.id,
      name: boss.name,
      phased: boss.phased === true,
      continuousPhases: boss.continuousPhases === true,
      damage: boss.damage,
      damageValue: boss.damageValue,
      phase1Damage: boss.phase1Damage,
      phase1DamageValue: boss.phase1DamageValue,
      phase2Damage: boss.phase2Damage,
      phase2DamageValue: boss.phase2DamageValue,
      phase3Damage: boss.phase3Damage,
      phase3DamageValue: boss.phase3DamageValue,
      settingsGroup: boss.settingsGroup || 'bosses',
    };
    const sorted = [...matched].sort(
      (left, right) =>
        (Number.isFinite(left.expire) ? left.expire : Infinity) -
        (Number.isFinite(right.expire) ? right.expire : Infinity),
    );
    for (const card of sorted) {
      const normalizedCardName = normalizeBossName(card.name);
      const wavePhase = boss.continuousPhases === true && (boss.aliases || [])
        .map(normalizeBossName)
        .includes(normalizedCardName)
        ? 2
        : 1;
      const phaseDamage = wavePhase === 2 ? boss.phase2Damage : boss.phase1Damage;
      const phaseDamageValue = wavePhase === 2 ? boss.phase2DamageValue : boss.phase1DamageValue;
      push({
        ...base,
        wavePhase,
        damage: boss.continuousPhases === true ? phaseDamage : base.damage,
        damageValue: boss.continuousPhases === true ? phaseDamageValue : base.damageValue,
        monsterId: String(card.monsterId),
        joined: card.joined,
        userDamage: card.userDamage,
        source: 'card',
      });
    }
    // No card at all (e.g. the list is paginated): the auto-summon link still
    // names the live instance.
    if (sorted.length === 0 && summon?.alive && summon.monsterId) {
      push({
        ...base,
        wavePhase: boss.continuousPhases === true ? 1 : undefined,
        damage: boss.continuousPhases === true ? boss.phase1Damage : base.damage,
        damageValue: boss.continuousPhases === true ? boss.phase1DamageValue : base.damageValue,
        monsterId: String(summon.monsterId),
        joined: null,
        userDamage: null,
        source: 'summon',
      });
    }
  }
  return results;
}

function reachedTarget(userDamage, damageValue) {
  return Number.isFinite(userDamage) && Number.isFinite(damageValue) && userDamage >= damageValue;
}

function needsWork(match) {
  if (!match) return false;
  if (match.damageValue === 0 && (match.phased || match.continuousPhases)) {
    return match.joined !== true;
  }
  if (!Number.isFinite(match.damageValue) || match.damageValue <= 0) return false;
  if (match.joined === false) return true;
  return !reachedTarget(match.userDamage, match.damageValue);
}

function fightCount(run, monsterId) {
  return Number(run?.fights?.[monsterId]) || 0;
}

function chooseNextBoss(matches, run) {
  return (
    (matches || []).find(
      (match) =>
        needsWork(match) &&
        !run.processed.includes(match.monsterId) &&
        !run.failed.includes(match.monsterId) &&
        fightCount(run, match.monsterId) < LIMITS.maxFightsPerBoss,
    ) || null
  );
}

function phaseDuelOutcome(state) {
  const roomStatus = String(state?.room_status || '').toLowerCase();
  const ended = state?.match?.ended === true;
  const winner = String(state?.match?.winner_side || '').toLowerCase();
  if ((ended && winner === 'ally') || roomStatus === 'cleared') return 'won';
  if (roomStatus === 'lost' || ended) return 'lost';
  return 'active';
}

function phaseDuelTargetKey(state) {
  const players = state?.teams?.enemy?.players_by_num;
  const candidates = Array.isArray(players) ? players : Object.values(players || {});
  const target = candidates.find((candidate) => candidate?.key && candidate.alive !== false);
  return String(target?.key || '');
}

// Boss phase duels are solo matches. Power Slash is preferred for as long
// as its current token cost is affordable; Slash is the deterministic fallback.
function decidePhaseDuelAction(state, userId = '') {
  const outcome = phaseDuelOutcome(state);
  if (outcome === 'won') return { kind: 'won' };
  if (outcome === 'lost') return { kind: 'retry' };
  if (!state || state.ok === false) return { kind: 'wait', reason: 'invalid-state' };

  const me = state.me || {};
  const turn = state.turn || {};
  const expectedUserId = String(userId || '');
  if (!me.in_match || me.alive === false) return { kind: 'wait', reason: 'not-ready' };
  if (String(turn.side || '') !== 'ally') return { kind: 'wait', reason: 'enemy-turn' };
  if (expectedUserId && String(turn.user_id || '') !== expectedUserId) {
    return { kind: 'wait', reason: 'other-turn' };
  }

  const targetKey = phaseDuelTargetKey(state);
  if (!targetKey) return { kind: 'wait', reason: 'no-target' };
  const tokens = Math.max(0, Number.parseInt(me.tokens || 0, 10));
  const skills = Array.isArray(me.skills) ? me.skills : [];
  const findSkill = (id) => skills.find((skill) => String(skill?.id) === id) || null;
  const affordable = (skill) => skill && tokens >= Math.max(0, Number.parseInt(skill.cost || 0, 10));
  const powerSlash = findSkill('-1');
  const slash = findSkill('0');
  const skill = affordable(powerSlash) ? powerSlash : (affordable(slash) ? slash : null);
  if (!skill) return { kind: 'wait', reason: 'no-affordable-attack' };
  return {
    kind: 'attack',
    skillId: String(skill.id),
    skillName: String(skill.name || (String(skill.id) === '-1' ? 'Power Slash' : 'Slash')),
    targetKey,
  };
}

// ---------------------------------------------------------------- command

// kind: 'none' | 'running' | 'draining' | 'expired' (running past deadline)
function evaluateCommand(raw, now = Date.now()) {
  const visit = protocol.normalizeVisit(raw, (taskId) => BOSS_ROUTE_IDS.includes(taskId));
  if (!visit) return { kind: 'none', routeId: null, visitId: '', deadlineAt: 0 };
  let kind = visit.phase;
  if (kind === 'running' && visit.deadlineAt > 0 && now > visit.deadlineAt) kind = 'expired';
  return { kind, routeId: visit.taskId, visitId: visit.visitId, deadlineAt: visit.deadlineAt };
}

// ------------------------------------------------------------ cookie filter

function parseCookies(text) {
  const cookies = {};
  for (const part of String(text || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      cookies[name] = part.slice(index + 1).trim();
    }
  }
  return cookies;
}

// The hub must show alive monsters only (like wave_3_boss_manager.js).
function isAliveFilterActive(cookieText, url) {
  const cookies = parseCookies(cookieText);
  return (
    cookies.hide_dead_monsters === '1' &&
    cookies.show_dead_bosses_only === '0' &&
    !url?.searchParams?.has('dead_page')
  );
}

// -------------------------------------------------------------- run state

function emptyAction() {
  return { kind: '', at: 0, attempts: 0 };
}

function createRunState({ visitId, routeId, ownerId = '', now = Date.now() }) {
  return {
    version: RUN_VERSION,
    visitId: String(visitId || ''),
    routeId: BOSS_ROUTE_IDS.includes(routeId) ? routeId : '',
    ownerId: String(ownerId || ''),
    leaseUntil: ownerId ? now + TIMING.leaseMs : 0,
    startedAt: now,
    phase: 'hub',
    phaseAt: now,
    domainId: '',
    target: null,
    processed: [],
    failed: [],
    fights: {},
    action: emptyAction(),
    finished: null,
    lastError: '',
  };
}

function idList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((entry) => String(entry || '').trim()).filter(Boolean))];
}

function timestamp(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function normalizeTarget(value) {
  if (!value || typeof value !== 'object') return null;
  const monsterId = String(value.monsterId || '').trim();
  const phased = value.phased === true;
  const continuousPhases = value.continuousPhases === true;
  const damageValue = Number(value.damageValue ?? NaN);
  if (!monsterId || !Number.isFinite(damageValue) || damageValue < 0) return null;
  if (damageValue === 0 && !phased && !continuousPhases) return null;
  const wavePhase = continuousPhases && value.wavePhase === 2 ? 2 : 1;
  const phase1DamageValue = Number(value.phase1DamageValue ?? NaN);
  const normalizedPhase1 = Number.isFinite(phase1DamageValue) && phase1DamageValue >= 0
    ? phase1DamageValue
    : damageValue;
  const phase3DamageValue = Number(value.phase3DamageValue);
  const normalizedPhase3 = phased && Number.isFinite(phase3DamageValue) && phase3DamageValue >= 0
    ? phase3DamageValue
    : 0;
  const phase2DamageValue = Number(value.phase2DamageValue);
  const normalizedPhase2 = continuousPhases && Number.isFinite(phase2DamageValue) && phase2DamageValue >= 0
    ? phase2DamageValue
    : 0;
  const combinedValue = phased
    ? normalizedPhase1 + normalizedPhase3
    : continuousPhases
      ? (wavePhase === 2 ? normalizedPhase2 : normalizedPhase1)
      : damageValue;
  const actualPhase1 = Number(value.phase1ActualDamageValue);
  const normalizedActualPhase1 = phased && Number.isFinite(actualPhase1) && actualPhase1 > 0
    ? actualPhase1
    : null;
  const effectiveCombinedValue = normalizedActualPhase1 !== null
    ? normalizedActualPhase1 + normalizedPhase3
    : combinedValue;
  return {
    monsterId,
    bossId: String(value.bossId || ''),
    settingsGroup: value.settingsGroup === 'monsters' ? 'monsters' : 'bosses',
    name: String(value.name || ''),
    domainId: String(value.domainId || ''),
    phased,
    continuousPhases,
    wavePhase,
    damage: formatGameNumber(effectiveCombinedValue),
    damageValue: effectiveCombinedValue,
    phase1Damage: String(value.phase1Damage ?? formatGameNumber(normalizedPhase1)),
    phase1DamageValue: normalizedPhase1,
    phase2Damage: String(value.phase2Damage ?? '0'),
    phase2DamageValue: normalizedPhase2,
    phase3Damage: String(value.phase3Damage ?? '0'),
    phase3DamageValue: normalizedPhase3,
    phase1ActualDamageValue: normalizedActualPhase1,
  };
}

function normalizeRunState(value, now = Date.now()) {
  if (!value || typeof value !== 'object' || value.version !== RUN_VERSION) return null;
  const visitId = String(value.visitId || '');
  if (!visitId || !BOSS_ROUTE_IDS.includes(value.routeId)) return null;

  const fights = {};
  for (const [id, count] of Object.entries(value.fights || {})) {
    const number = Math.floor(Number(count));
    if (id && Number.isFinite(number) && number > 0) fights[id] = number;
  }
  const finished =
    value.finished && typeof value.finished === 'object' && ['done', 'error'].includes(value.finished.state)
      ? {
          state: value.finished.state,
          message: String(value.finished.message || ''),
          at: timestamp(value.finished.at, now),
        }
      : null;

  return {
    version: RUN_VERSION,
    visitId,
    routeId: value.routeId,
    ownerId: String(value.ownerId || ''),
    leaseUntil: timestamp(value.leaseUntil),
    startedAt: timestamp(value.startedAt, now),
    phase: finished ? 'finished' : RUN_PHASES.includes(value.phase) ? value.phase : 'hub',
    phaseAt: timestamp(value.phaseAt, now),
    domainId: String(value.domainId || ''),
    target: finished ? null : normalizeTarget(value.target),
    processed: idList(value.processed),
    failed: idList(value.failed),
    fights,
    action: {
      kind: String(value.action?.kind || ''),
      at: timestamp(value.action?.at),
      attempts: Math.max(0, Math.floor(timestamp(value.action?.attempts))),
    },
    finished,
    lastError: String(value.lastError || ''),
  };
}

function setPhase(run, phase, now = Date.now()) {
  if (run.phase === phase) return run;
  return { ...run, phase, phaseAt: now };
}

function recordAction(run, kind, now = Date.now()) {
  const attempts = run.action.kind === kind ? run.action.attempts + 1 : 1;
  return { ...run, action: { kind, at: now, attempts } };
}

function clearAction(run) {
  return run.action.kind ? { ...run, action: emptyAction() } : run;
}

function actionReady(run, kind, now = Date.now(), retryMs = TIMING.actionRetryMs) {
  return run.action.kind !== kind || now - run.action.at >= retryMs;
}

function actionExhausted(run, kind, max = LIMITS.maxActionAttempts) {
  return run.action.kind === kind && run.action.attempts >= max;
}

function enterDomain(run, domainId, now = Date.now()) {
  return {
    ...run,
    domainId: String(domainId || ''),
    phase: 'hub',
    phaseAt: now,
    target: null,
    action: emptyAction(),
  };
}

function selectTarget(run, match, domainId, now = Date.now()) {
  return {
    ...run,
    phase: 'hub',
    phaseAt: now,
    target: normalizeTarget({ ...match, domainId }),
    action: emptyAction(),
  };
}

// Counts the fight before the battle page is opened, so a fight that never
// reports back still uses up one of its attempts.
function beginFight(run, now = Date.now()) {
  if (!run.target) return run;
  const id = run.target.monsterId;
  return {
    ...run,
    phase: 'opening',
    phaseAt: now,
    fights: { ...run.fights, [id]: fightCount(run, id) + 1 },
    action: emptyAction(),
  };
}

function completeTarget(run, now = Date.now()) {
  if (!run.target) return run;
  const id = run.target.monsterId;
  return {
    ...run,
    phase: 'returning',
    phaseAt: now,
    target: null,
    processed: idList([...run.processed, id]),
    failed: run.failed.filter((candidate) => candidate !== id),
    action: emptyAction(),
    lastError: '',
  };
}

// A fight ended without reaching the target. The boss is retried from the
// hub until it used up its fights; abandon=true gives it up right away.
function failTarget(run, message, now = Date.now(), { abandon = false } = {}) {
  if (!run.target) return { ...run, lastError: String(message || '') };
  const id = run.target.monsterId;
  const giveUp = abandon || fightCount(run, id) >= LIMITS.maxFightsPerBoss;
  return {
    ...run,
    phase: 'returning',
    phaseAt: now,
    target: null,
    failed: giveUp ? idList([...run.failed, id]) : run.failed,
    action: emptyAction(),
    lastError: String(message || ''),
  };
}

// Back on the hub without a result (e.g. browser back): drop the target; the
// fight attempt was already counted.
function settleOnHub(run, now = Date.now()) {
  if (run.phase === 'hub') return run;
  return { ...run, phase: 'hub', phaseAt: now, target: null, action: emptyAction() };
}

function finishRun(run, state, message, now = Date.now()) {
  return {
    ...run,
    phase: 'finished',
    phaseAt: now,
    target: null,
    action: emptyAction(),
    finished: { state: state === 'error' ? 'error' : 'done', message: String(message || ''), at: now },
  };
}

function summaryMessage(run) {
  const label = routeLabel(run.routeId);
  const done = run.processed.length;
  const failed = run.failed.length;
  if (done === 0 && failed === 0) return `${label}: no enabled boss needed a fight.`;
  return failed > 0
    ? `${label} finished: ${done} boss fight(s) completed, ${failed} incomplete.`
    : `${label} finished: ${done} boss fight(s) completed.`;
}

// Timers do not run while a mobile tab is frozen. Re-base the timeouts so
// the suspension itself does not count as a failed action.
function refreshAfterResume(run, ownerId, now = Date.now()) {
  if (!run || run.finished || run.ownerId !== ownerId) return run;
  return {
    ...run,
    phaseAt: now,
    action: run.action.at > 0 ? { ...run.action, at: now } : run.action,
    leaseUntil: now + TIMING.leaseMs,
  };
}

function isLeaseHeldByOther(run, ownerId, now = Date.now()) {
  return Boolean(run?.ownerId && run.ownerId !== ownerId && run.leaseUntil > now);
}

function withLease(run, ownerId, now = Date.now()) {
  return { ...run, ownerId, leaseUntil: now + TIMING.leaseMs };
}

function leaseNeedsRenewal(run, now = Date.now()) {
  return run.leaseUntil - now < TIMING.leaseMs - TIMING.leaseRenewMs;
}

// What to do after Monster Auto Battle finished a fight.
function decideAfterFight(reason) {
  if (reason === 'target' || reason === 'defeated') return 'complete';
  if (reason === 'no-stamina') return 'stop-visit';
  return 'retry';
}

function isJoinSuccess(text) {
  return /you have successfully|already (?:joined|in (?:this|the) battle)/i.test(String(text || ''));
}

function isJoinFatal(text) {
  return /invalid monster|monster is dead|not found|no longer/i.test(String(text || ''));
}

module.exports = {
  BOSS_ROUTE_IDS,
  LIMITS,
  OWNER_KEY,
  ROUTE_DOMAINS,
  RUN_KEY,
  RUN_VERSION,
  TIMING,
  VISIT_PARAM,
  actionExhausted,
  actionReady,
  allDomains,
  battleDamageTarget,
  battlePath,
  beginFight,
  bossNamePrefix,
  buildPlan,
  chooseNextBoss,
  clearAction,
  completeTarget,
  createRunState,
  decideAfterFight,
  decidePhaseDuelAction,
  domainIdForUrl,
  enterDomain,
  evaluateCommand,
  failTarget,
  fightCount,
  findDomain,
  finishRun,
  hubRouteForUrl,
  isAliveFilterActive,
  isBattleUrl,
  isPhaseDuelUrl,
  isJoinFatal,
  isJoinSuccess,
  isLeaseHeldByOther,
  leaseNeedsRenewal,
  matchHubBosses,
  needsWork,
  nextDomainId,
  normalizeBossName,
  normalizeRunState,
  parseCookies,
  phaseDuelOutcome,
  phaseDuelTargetKey,
  reachedTarget,
  recordAction,
  refreshAfterResume,
  routeLabel,
  selectTarget,
  setPhase,
  settleOnHub,
  summaryMessage,
  withLease,
  withActualPhaseOneDamage,
  withVisit,
};
