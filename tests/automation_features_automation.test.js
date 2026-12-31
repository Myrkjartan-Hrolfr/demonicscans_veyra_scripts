'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const logic = require('../src/features/automation/boss-logic');
const dom = require('../src/features/automation/boss-dom');
const { createBossWorker, bossWorkerFeature } = require('../src/features/automation/boss-worker');
const AUTOMATION_FEATURES = require('../src/features/automation');
const { createJsonStore } = require('../src/core/storage');
const { COMMAND_KEY, workerStatusKey } = require('../src/core/protocol');
const { CONFIG_KEY, createDefaultConfig, normalizeConfig } = require('../src/scheduler/config');

// ------------------------------------------------------------------ stubs

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    values,
  };
}

function el({ attrs = {}, text = '', children = {} } = {}) {
  return {
    textContent: text,
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
    querySelector: (selector) => {
      const value = children[selector];
      return Array.isArray(value) ? value[0] || null : value || null;
    },
    querySelectorAll: (selector) => {
      const value = children[selector];
      return Array.isArray(value) ? value : value ? [value] : [];
    },
    clicks: 0,
    click() {
      this.clicks += 1;
    },
  };
}

function monsterCard({ id, name, dead = '0', joined = '1', userdmg = '0', expire = '1793385061' }) {
  return el({
    attrs: {
      'data-monster-id': String(id),
      'data-name': name,
      'data-dead': dead,
      'data-joined': joined,
      'data-userdmg': String(userdmg),
      'data-expire': expire,
      'data-boss': '0',
    },
  });
}

function summonCard({ name, alive = true, id = '' }) {
  return el({
    attrs: { 'data-alive': alive ? '1' : '0' },
    children: {
      '.auto-summon-name': el({ text: name }),
      'a[href*="battle.php"]': id ? el({ attrs: { href: `battle.php?id=${id}` } }) : null,
    },
  });
}

function healingPotion({ invId = 'hp-1', quantity = 3 } = {}) {
  return el({
    attrs: { 'data-inv-id': invId, 'data-item-id': '108' },
    children: {
      '.potion-use-btn': el({
        attrs: { 'data-name': 'Full HP Potion', 'data-max': String(quantity) },
      }),
      '.potion-qty-left': el({ text: String(quantity) }),
      '.potion-name': el({ text: 'Full HP Potion' }),
    },
  });
}

const GOOD_COOKIES = { hide_dead_monsters: '1', show_dead_bosses_only: '0' };

function fakeDoc({ selectors = {}, cookies = GOOD_COOKIES } = {}) {
  const jar = { ...cookies };
  return {
    hidden: false,
    visibilityState: 'visible',
    get cookie() {
      return Object.entries(jar)
        .map(([key, value]) => `${key}=${value}`)
        .join('; ');
    },
    set cookie(text) {
      const [pair] = String(text).split(';');
      const index = pair.indexOf('=');
      jar[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
    },
    querySelector(selector) {
      const value = selectors[selector];
      return Array.isArray(value) ? value[0] || null : value || null;
    },
    querySelectorAll(selector) {
      const value = selectors[selector];
      return Array.isArray(value) ? value : value ? [value] : [];
    },
  };
}

function hubDoc({ cards = [], summons = [], cookies } = {}) {
  return fakeDoc({
    cookies,
    selectors: {
      '.auto-summon-card': summons,
      '.monster-card[data-monster-id]': cards,
      '.monster-container': el(),
    },
  });
}

function fakeWin(href) {
  const url = new URL(href);
  const replaced = [];
  return {
    location: {
      href: url.href,
      origin: url.origin,
      replace(next) {
        replaced.push(next);
      },
    },
    replaced,
  };
}

function stubController(initial = {}) {
  const calls = [];
  const listeners = new Set();
  let state = { running: false, finished: false, reason: '', yourDamage: 0, message: '', ...initial };
  return {
    calls,
    setTargetDamage: (value) => calls.push(['target', value]),
    setAttacks: (skills) => {
      calls.push(['attacks', skills]);
      return true;
    },
    setPotions: (potions) => calls.push(['potions', potions]),
    start: () => {
      calls.push(['start']);
      state = initial.finishOnStart
        ? { ...state, running: false, finished: true, reason: 'target' }
        : { ...state, running: true, finished: false };
      if (initial.finishOnStart) {
        for (const callback of [...listeners]) callback(state);
      }
    },
    stop: () => {
      calls.push(['stop']);
      state = { ...state, running: false, finished: true, reason: 'stopped' };
    },
    getState: () => state,
    onChange(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    emit(patch) {
      state = { ...state, ...patch };
      for (const callback of [...listeners]) callback(state);
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const T0 = 1_800_000_000_000;

function createEnv({ routeId = 'olympus', configure, visitId = 'v1', phase = 'running', deadlineAt } = {}) {
  const storage = createStorage();
  const store = createJsonStore(storage);
  const sessionStore = createJsonStore(createStorage());
  const clock = { time: T0 };
  const config = createDefaultConfig();
  configure?.(config);
  store.write(CONFIG_KEY, config);
  if (routeId) {
    store.write(COMMAND_KEY, {
      version: 1,
      visitId,
      taskId: routeId,
      phase,
      returnPath: '/pvp.php',
      issuedAt: T0 - 1_000,
      deadlineAt: deadlineAt ?? T0 + 45 * 60_000,
    });
  }
  const posts = [];
  const fetches = [];
  const waits = [];
  const env = {
    store,
    storage,
    sessionStore,
    clock,
    posts,
    fetches,
    waits,
    phaseStates: [],
    joinAnswer: 'You have successfully joined the battle!',
    controller: null,
    status: (route) => store.read(workerStatusKey(route)),
    run: () => logic.normalizeRunState(store.read(logic.RUN_KEY), clock.time),
    setCommandPhase(nextPhase) {
      store.write(COMMAND_KEY, { ...store.read(COMMAND_KEY), phase: nextPhase });
    },
    page(href, doc) {
      const win = fakeWin(href);
      const worker = createBossWorker({
        win,
        doc,
        store,
        sessionStore,
        postForm: async (url, params) => {
          posts.push({ url, params });
          return { ok: true, status: 200, text: env.joinAnswer };
        },
        fetchJson: async (url) => {
          fetches.push(url);
          return env.phaseStates.shift() || { ok: false, error: 'No queued phase state.' };
        },
        getUserId: async () => 159129,
        bridge: {
          whenController: async () => env.controller,
          getController: () => env.controller,
        },
        wait: async (milliseconds) => waits.push(milliseconds),
        now: () => clock.time,
        logger: { info() {}, warn() {}, error() {} },
      });
      worker.initOwner();
      return { win, worker };
    },
  };
  return env;
}

function enableOlympus(config, ids, damage = '10b', phase3Damage = null) {
  for (const id of ids) {
    config.routes.olympus.settings.bosses[id].enabled = true;
    config.routes.olympus.settings.bosses[id].damage = damage;
    if (phase3Damage !== null && 'phase3Damage' in config.routes.olympus.settings.bosses[id]) {
      config.routes.olympus.settings.bosses[id].phase3Damage = phase3Damage;
    }
  }
  config.routes.olympus.potions = { stamina: [30], heal: [108] };
  config.routes.olympus.settings.skills = ['0', '-1'];
}

const HUB = 'https://demonicscans.org/active_wave.php';

// --------------------------------------------------------------- matching

test('boss names normalize and the prefix is the part before the first comma', () => {
  assert.equal(logic.normalizeBossName('Zeus, Sovereign of the Storm Throne'), 'zeus sovereign of the storm throne');
  assert.equal(logic.bossNamePrefix('Zeus, Sovereign of the Storm Throne'), 'zeus');
  assert.equal(logic.bossNamePrefix('Drakzareth The Tyrant Lizard King'), 'drakzareth the tyrant lizard king');
});

const ZEUS_BOSSES = [
  { id: 'aeolus', name: 'Aeolus, Herald of Bound Winds', enabled: true, damage: '1b', damageValue: 1e9 },
  { id: 'zeus', name: 'Zeus, Sovereign of the Storm Throne', enabled: true, damage: '8b', damageValue: 8e9 },
];

test('an alive Sovereign is matched through its duelist card name', () => {
  const matches = logic.matchHubBosses({
    bosses: ZEUS_BOSSES,
    summons: [
      { name: 'Aeolus, Herald of Bound Winds', alive: true, monsterId: '557482543' },
      { name: 'Zeus, Sovereign of the Storm Throne', alive: true, monsterId: '' },
    ],
    cards: [
      { monsterId: '557482543', name: 'aeolus, herald of bound winds', dead: false, joined: true, userDamage: 1025181950, expire: 2 },
      { monsterId: '557125239', name: 'zeus, duelist of the storm throne', dead: false, joined: true, userDamage: 7014853693, expire: 1 },
    ],
  });
  assert.deepEqual(
    matches.map((match) => [match.bossId, match.monsterId, match.source]),
    [
      ['aeolus', '557482543', 'card'],
      ['zeus', '557125239', 'card'],
    ],
  );
  assert.equal(logic.needsWork(matches[0]), false);
  assert.equal(logic.needsWork(matches[1]), true);
});

test('the prefix fallback needs an alive auto-summon card and ignores dead cards', () => {
  const cards = [
    { monsterId: '1', name: 'zeus, duelist of the storm throne', dead: false, joined: true, userDamage: 0 },
    { monsterId: '2', name: 'zeus, sovereign of the storm throne', dead: true, joined: true, userDamage: 0 },
  ];
  const waiting = logic.matchHubBosses({
    bosses: ZEUS_BOSSES,
    summons: [{ name: 'Zeus, Sovereign of the Storm Throne', alive: false, monsterId: '' }],
    cards,
  });
  assert.deepEqual(waiting, []);

  const alive = logic.matchHubBosses({
    bosses: ZEUS_BOSSES,
    summons: [{ name: 'Zeus, Sovereign of the Storm Throne', alive: true, monsterId: '' }],
    cards,
  });
  assert.deepEqual(alive.map((match) => match.monsterId), ['1']);
});

test('disabled bosses are ignored and a card-less alive boss uses its auto-summon link', () => {
  const matches = logic.matchHubBosses({
    bosses: [
      { ...ZEUS_BOSSES[0], enabled: false },
      { id: 'oceanus', name: 'Oceanus The Water Titan', enabled: true, damage: '1b', damageValue: 1e9 },
    ],
    summons: [
      { name: 'Aeolus, Herald of Bound Winds', alive: true, monsterId: '9' },
      { name: 'Oceanus The Water Titan', alive: true, monsterId: '557482535' },
    ],
    cards: [{ monsterId: '9', name: 'aeolus, herald of bound winds', dead: false, joined: false, userDamage: 0 }],
  });
  assert.deepEqual(matches.map((match) => [match.bossId, match.monsterId, match.source, match.joined]), [
    ['oceanus', '557482535', 'summon', null],
  ]);
  assert.equal(logic.needsWork(matches[0]), true);
});

test('Wave 3 bosses are matched by exact name, ordinary monsters never', () => {
  const plan = logic.buildPlan('wave3', createDefaultConfig().routes.wave3);
  assert.equal(plan.length, 1);
  const matches = logic.matchHubBosses({
    bosses: plan[0].bosses,
    summons: [{ name: 'Drakzareth The Tyrant Lizard King', alive: true, monsterId: '557578482' }],
    cards: [
      { monsterId: '557578482', name: 'drakzareth the tyrant lizard king', dead: false, joined: true, userDamage: 3247818809 },
      { monsterId: '557587554', name: 'lizardman vanguard', dead: false, joined: false, userDamage: 0 },
    ],
  });
  assert.deepEqual(matches.map((match) => match.monsterId), ['557578482']);
  assert.equal(matches[0].damageValue, 3e9);
  assert.equal(
    logic.needsWork(matches[0]),
    false,
    'The Phase 1 card already exceeds its independent Phase 1 target',
  );
});

test('enabled monster farming attacks every living instance of the selected species', () => {
  const config = createDefaultConfig();
  config.routes.wave3.settings.monsters['lizardman-vanguard'].enabled = true;
  config.routes.wave3.settings.monsters['lizardman-vanguard'].damage = '25m';
  const domain = logic.buildPlan('wave3', config.routes.wave3)[0];
  const matches = logic.matchHubBosses({
    bosses: domain.bosses,
    summons: [],
    cards: [
      { monsterId: 'v1', name: 'lizardman vanguard', dead: false, joined: false, userDamage: 0 },
      { monsterId: 'v2', name: 'Lizardman Vanguard', dead: false, joined: true, userDamage: 5e6 },
      { monsterId: 'v3', name: 'lizardman vanguard', dead: true, joined: true, userDamage: 0 },
      { monsterId: 'w1', name: 'lizardman warmage', dead: false, joined: false, userDamage: 0 },
    ],
  });
  assert.deepEqual(matches.map((match) => match.monsterId), ['v1', 'v2']);
  assert.equal(matches.every((match) => match.settingsGroup === 'monsters'), true);
  assert.equal(matches.every((match) => match.damageValue === 25e6), true);
});

test('Dragon Realm event mobs form an independent route and match every enabled instance', () => {
  const config = createDefaultConfig();
  config.routes.eventmobs.settings.monsters['blightwing-drake'].enabled = true;
  config.routes.eventmobs.settings.monsters['blightwing-drake'].damage = '10m';
  const plan = logic.buildPlan('eventmobs', config.routes.eventmobs);
  assert.deepEqual(plan.map((domain) => domain.id), ['dragon-realm']);
  const matches = logic.matchHubBosses({
    bosses: plan[0].bosses,
    summons: [],
    cards: [
      { monsterId: 'd1', name: 'blightwing drake', dead: false, joined: false, userDamage: 0 },
      { monsterId: 'd2', name: 'Blightwing Drake', dead: false, joined: true, userDamage: 1e6 },
      { monsterId: 'g1', name: 'fernfang goblin', dead: false, joined: false, userDamage: 0 },
    ],
  });
  assert.deepEqual(matches.map((match) => match.monsterId), ['d1', 'd2']);
  assert.equal(matches.every((match) => match.damageValue === 10e6), true);
});

test('Wave 3 Phase 2 boss names map back to their configured Phase 1 bosses', () => {
  const plan = logic.buildPlan('wave3', createDefaultConfig().routes.wave3);
  const phaseTwoNames = [
    ['skarn', 'Skarn, The Molten General'],
    ['vessir', 'Vessir, The Solar Inferna Empress'],
    ['hrazz', 'Hrazz The Dawnflame Seraph'],
    ['drakzareth', 'Drakzareth The Cataclysmic Half Dragon King'],
  ];
  const matches = logic.matchHubBosses({
    bosses: plan[0].bosses,
    summons: [],
    cards: phaseTwoNames.map(([bossId, name], index) => ({
      monsterId: String(index + 1),
      name,
      dead: false,
      joined: true,
      userDamage: 3e9,
      bossId,
    })),
  });
  assert.deepEqual(matches.map((match) => match.bossId), phaseTwoNames.map(([bossId]) => bossId));
  assert.equal(matches.every((match) => match.continuousPhases === true), true);
  assert.equal(matches.every((match) => match.wavePhase === 2), true);
  assert.equal(matches.every((match) => match.damageValue === 0), true);
});

test('Wave 3 evaluates Phase 1 and Phase 2 damage independently', () => {
  assert.equal(logic.needsWork({
    joined: true,
    continuousPhases: true,
    wavePhase: 1,
    userDamage: 387_408_083,
    damageValue: 50e6,
  }), false);
  assert.equal(logic.needsWork({
    joined: true,
    continuousPhases: true,
    wavePhase: 2,
    userDamage: 1e9,
    damageValue: 3e9,
  }), true);
  assert.equal(logic.needsWork({ joined: false, damageValue: 0 }), false);
});

test('damage target checks: unjoined or unknown damage always needs a fight', () => {
  assert.equal(logic.reachedTarget(3e9, 3e9), true);
  assert.equal(logic.reachedTarget(2.9e9, 3e9), false);
  assert.equal(logic.reachedTarget(null, 3e9), false);
  assert.equal(logic.needsWork({ joined: false, userDamage: 5e9, damageValue: 3e9 }), true);
  assert.equal(logic.needsWork({ joined: null, userDamage: null, damageValue: 3e9 }), true);
  assert.equal(logic.needsWork({ joined: true, userDamage: 5e9, damageValue: 3e9 }), false);
});

test('chooseNextBoss skips processed, failed and exhausted bosses', () => {
  const matches = ['a', 'b', 'c', 'd'].map((monsterId) => ({
    monsterId,
    joined: true,
    userDamage: 0,
    damageValue: 1,
  }));
  const run = {
    ...logic.createRunState({ visitId: 'v', routeId: 'olympus', now: 0 }),
    processed: ['a'],
    failed: ['b'],
    fights: { c: logic.LIMITS.maxFightsPerBoss },
  };
  assert.equal(logic.chooseNextBoss(matches, run).monsterId, 'd');
  assert.equal(logic.chooseNextBoss(matches.slice(0, 3), run), null);
});

// ---------------------------------------------------------------- domains

test('the Olympus plan only contains domains with enabled bosses, in visit order', () => {
  const config = createDefaultConfig();
  enableOlympus(config, ['zeus', 'hera'], '5b');
  const plan = logic.buildPlan('olympus', config.routes.olympus);
  assert.deepEqual(plan.map((domain) => domain.id), ['hera', 'zeus']);
  assert.equal(plan[0].path, '/active_wave.php?gate=5&wave=16');
  assert.equal(plan[0].bosses.find((boss) => boss.id === 'hera').damageValue, 5e9);
  assert.equal(plan[0].bosses.find((boss) => boss.id === 'nemesis').enabled, false);

  assert.equal(logic.nextDomainId('olympus', plan, ''), 'hera');
  assert.equal(logic.nextDomainId('olympus', plan, 'outer'), 'hera');
  assert.equal(logic.nextDomainId('olympus', plan, 'hera'), 'zeus');
  assert.equal(logic.nextDomainId('olympus', plan, 'zeus'), null);
  assert.deepEqual(logic.buildPlan('olympus', createDefaultConfig().routes.olympus), []);
});

test('phased Olympus gods keep Phase 1 and Phase 3 separate but use their sum on the hub', () => {
  const config = createDefaultConfig();
  enableOlympus(config, ['zeus'], '3b', '4b');
  const zeus = logic.buildPlan('olympus', config.routes.olympus)[0].bosses.find((boss) => boss.id === 'zeus');
  assert.equal(zeus.phased, true);
  assert.equal(zeus.phase1DamageValue, 3e9);
  assert.equal(zeus.phase3DamageValue, 4e9);
  assert.equal(zeus.damageValue, 7e9);
  assert.equal(zeus.damage, '7b');
  assert.deepEqual(logic.battleDamageTarget(zeus, false), { phase: 1, damage: '3b', damageValue: 3e9 });
  assert.deepEqual(logic.battleDamageTarget(zeus, true), { phase: 3, damage: '7b', damageValue: 7e9 });
  const actual = logic.withActualPhaseOneDamage(zeus, 3_509_177_599);
  assert.equal(actual.damageValue, 7_509_177_599);
  const skipped = logic.withActualPhaseOneDamage(zeus, 0);
  assert.equal(logic.battleDamageTarget(skipped, true).damageValue, 4e9);
  assert.equal(skipped.damageValue, 4e9);
  assert.deepEqual(logic.battleDamageTarget(actual, true), {
    phase: 3,
    damage: '7.51b',
    damageValue: 7_509_177_599,
  });
});

test('Wave 3 bosses use independent damage targets for their two monster forms', () => {
  const config = createDefaultConfig();
  config.routes.wave3.settings.bosses.skarn.enabled = true;
  config.routes.wave3.settings.bosses.skarn.damage = '3b';
  config.routes.wave3.settings.bosses.skarn.phase2Damage = '2b';
  const skarn = logic.buildPlan('wave3', config.routes.wave3)[0].bosses.find((boss) => boss.id === 'skarn');
  assert.equal(skarn.phased, false);
  assert.equal(skarn.continuousPhases, true);
  assert.equal(skarn.phase1DamageValue, 3e9);
  assert.equal(skarn.phase2DamageValue, 2e9);
  assert.deepEqual(logic.battleDamageTarget({ ...skarn, wavePhase: 1 }), { phase: 1, damage: '3b', damageValue: 3e9 });
  const second = { ...skarn, wavePhase: 2 };
  assert.deepEqual(logic.battleDamageTarget(second), { phase: 2, damage: '5b', damageValue: 5e9 });
  assert.equal(logic.battleDamageTarget(logic.withActualPhaseOneDamage(second, 0)).damageValue, 2e9);
  assert.equal(logic.battleDamageTarget(logic.withActualPhaseOneDamage(second, 1.5e9)).damageValue, 3.5e9);
  assert.equal(logic.battleDamageTarget(logic.withActualPhaseOneDamage({ ...second, phase2DamageValue: 0 }, 3.2e9)).damageValue, 0);
});

test('only multi-phase bosses accept zero in the first field, including after a settings reload', () => {
  const config = createDefaultConfig();
  enableOlympus(config, ['zeus', 'aeolus'], '0', '1,5B');
  config.routes.wave3.settings.bosses.skarn.damage = 0;
  config.routes.wave3.settings.bosses.skarn.phase2Damage = '500M';
  const routes = normalizeConfig(JSON.parse(JSON.stringify(config))).routes;
  assert.equal(routes.olympus.settings.bosses.aeolus.damage, '1b');
  assert.equal(routes.olympus.settings.bosses.zeus.damage, '0');
  assert.equal(routes.wave3.settings.bosses.skarn.damage, '0');
  assert.equal(routes.wave3.settings.bosses.skarn.phase2Damage, '500m');
  const zeus = logic.buildPlan('olympus', routes.olympus)[0].bosses.find((boss) => boss.id === 'zeus');
  assert.equal(logic.battleDamageTarget(zeus).damageValue, 0);
  assert.equal(logic.battleDamageTarget(zeus, true).damageValue, 1.5e9);
  assert.equal(logic.needsWork({ ...zeus, damageValue: 0, joined: true }), false);
  assert.equal(logic.needsWork({ ...zeus, damageValue: 0, joined: false }), true);
});

test('Olympus duel logic prefers affordable Power Slash and falls back to Slash', () => {
  const state = {
    ok: true,
    room_status: 'live',
    match: { ended: false },
    turn: { side: 'ally', user_id: 159129 },
    me: {
      in_match: true,
      alive: true,
      tokens: 40,
      skills: [
        { id: '0', name: 'Slash', cost: 0 },
        { id: '-1', name: 'Power Slash', cost: 9 },
      ],
    },
    teams: { enemy: { players_by_num: { 3: { key: 'enemy:monster_phase:7', alive: true } } } },
  };
  assert.deepEqual(logic.decidePhaseDuelAction(state, 159129), {
    kind: 'attack',
    skillId: '-1',
    skillName: 'Power Slash',
    targetKey: 'enemy:monster_phase:7',
  });
  assert.equal(logic.decidePhaseDuelAction({ ...state, me: { ...state.me, tokens: 8 } }, 159129).skillId, '0');
  assert.deepEqual(
    logic.decidePhaseDuelAction({ ...state, room_status: 'cleared', match: { ended: true, winner_side: 'ally' } }),
    { kind: 'won' },
  );
  assert.deepEqual(
    logic.decidePhaseDuelAction({ ...state, room_status: 'lost', match: { ended: true, winner_side: 'enemy' } }),
    { kind: 'retry' },
  );
});

test('hub URLs map to their route and domain', () => {
  const url = (search) => new URL(`${HUB}${search}`);
  assert.equal(logic.hubRouteForUrl(url('?gate=3&wave=8')), 'wave3');
  assert.equal(logic.hubRouteForUrl(url('?gate=5&wave=17&veyra_visit=x')), 'olympus');
  assert.equal(logic.hubRouteForUrl(url('?event=13&wave=116')), 'eventmobs');
  assert.equal(logic.hubRouteForUrl(url('?gate=3&wave=3')), 'wave3');
  assert.equal(logic.domainIdForUrl('olympus', url('?gate=5&wave=17')), 'zeus');
  assert.equal(logic.domainIdForUrl('wave3', url('?gate=3&wave=8')), 'wave3');
  assert.equal(logic.domainIdForUrl('wave3', url('?gate=3&wave=3')), 'wave1');
  assert.equal(logic.domainIdForUrl('wave3', url('?gate=3&wave=5')), 'wave2');
  assert.equal(
    logic.withVisit('/battle.php?id=5', 'v1').href,
    'https://demonicscans.org/battle.php?id=5&veyra_visit=v1',
  );
});

// ---------------------------------------------------------------- command

test('commands: only running/draining visits of the boss routes count', () => {
  const base = { version: 1, visitId: 'v', returnPath: '/x', issuedAt: 1, deadlineAt: 100 };
  assert.equal(logic.evaluateCommand(null).kind, 'none');
  assert.equal(logic.evaluateCommand({ ...base, taskId: 'pvp', phase: 'running' }, 50).kind, 'none');
  assert.deepEqual(logic.evaluateCommand({ ...base, taskId: 'olympus', phase: 'running' }, 50), {
    kind: 'running',
    routeId: 'olympus',
    visitId: 'v',
    deadlineAt: 100,
  });
  assert.equal(logic.evaluateCommand({ ...base, taskId: 'wave3', phase: 'draining' }, 50).kind, 'draining');
  assert.equal(logic.evaluateCommand({ ...base, taskId: 'wave3', phase: 'running' }, 150).kind, 'expired');
  assert.equal(logic.evaluateCommand({ ...base, taskId: 'wave3', phase: 'paused' }, 50).kind, 'none');
});

// -------------------------------------------------------------- run state

test('run state transitions: target, fight, completion and failure limits', () => {
  let run = logic.createRunState({ visitId: 'v', routeId: 'olympus', ownerId: 'me', now: 10 });
  run = logic.enterDomain(run, 'hera', 11);
  run = logic.selectTarget(run, { monsterId: '7', bossId: 'hera', name: 'Hera', damage: '5b', damageValue: 5e9 }, 'hera', 12);
  assert.equal(run.target.domainId, 'hera');

  run = logic.beginFight(run, 13);
  assert.equal(run.phase, 'opening');
  assert.equal(logic.fightCount(run, '7'), 1);

  let failed = logic.failTarget(run, 'stopped', 14);
  assert.equal(failed.target, null);
  assert.deepEqual(failed.failed, [], 'first failed fight is retried');
  assert.equal(failed.phase, 'returning');
  assert.equal(logic.settleOnHub(failed, 15).phase, 'hub');

  for (let i = 1; i < logic.LIMITS.maxFightsPerBoss; i += 1) run = logic.beginFight(run, 16);
  failed = logic.failTarget(run, 'stopped', 17);
  assert.deepEqual(failed.failed, ['7'], 'gives up after the last allowed fight');
  assert.deepEqual(logic.failTarget({ ...run, fights: {} }, 'x', 17, { abandon: true }).failed, ['7']);

  const done = logic.completeTarget(run, 18);
  assert.deepEqual(done.processed, ['7']);
  assert.equal(done.target, null);

  const finished = logic.finishRun(done, 'done', 'ok', 19);
  assert.deepEqual(finished.finished, { state: 'done', message: 'ok', at: 19 });
  const restored = logic.normalizeRunState(JSON.parse(JSON.stringify(finished)), 20);
  assert.equal(restored.phase, 'finished');
  assert.deepEqual(restored.processed, ['7']);
  assert.equal(logic.normalizeRunState({ ...finished, version: 99 }), null);
  assert.equal(logic.normalizeRunState({ ...finished, routeId: 'pvp' }), null);
});

test('actions retry after a pause and are exhausted after the attempt limit', () => {
  let run = logic.createRunState({ visitId: 'v', routeId: 'wave3', now: 0 });
  run = logic.recordAction(run, 'join', 1_000);
  assert.equal(logic.actionReady(run, 'join', 2_000), false);
  assert.equal(logic.actionReady(run, 'join', 6_000), true);
  assert.equal(logic.actionReady(run, 'enter', 2_000), true);
  run = logic.recordAction(logic.recordAction(run, 'join', 6_000), 'join', 12_000);
  assert.equal(run.action.attempts, 3);
  assert.equal(logic.actionExhausted(run, 'join'), true);
  assert.equal(logic.recordAction(run, 'other', 13_000).action.attempts, 1);
});

test('resume re-bases timeouts only for the owning tab; lease helpers', () => {
  let run = logic.createRunState({ visitId: 'v', routeId: 'wave3', ownerId: 'me', now: 0 });
  run = logic.recordAction(run, 'join', 100);
  const resumed = logic.refreshAfterResume(run, 'me', 900_000);
  assert.equal(resumed.action.at, 900_000);
  assert.equal(resumed.phaseAt, 900_000);
  assert.equal(logic.refreshAfterResume(run, 'other', 900_000), run);
  assert.equal(logic.isLeaseHeldByOther(run, 'other', 1_000), true);
  assert.equal(logic.isLeaseHeldByOther(run, 'other', logic.TIMING.leaseMs + 1), false);
  assert.equal(logic.isLeaseHeldByOther(run, 'me', 1_000), false);
});

test('fight results and join answers are classified', () => {
  assert.equal(logic.decideAfterFight('target'), 'complete');
  assert.equal(logic.decideAfterFight('defeated'), 'complete');
  assert.equal(logic.decideAfterFight('no-stamina'), 'stop-visit');
  assert.equal(logic.decideAfterFight('stopped'), 'retry');
  assert.equal(logic.decideAfterFight('error'), 'retry');
  assert.equal(logic.isJoinSuccess('You have successfully joined the battle!'), true);
  assert.equal(logic.isJoinSuccess('Invalid monster.'), false);
  assert.equal(logic.isJoinFatal('Invalid monster.'), true);
});

test('alive-monsters filter cookies', () => {
  const url = new URL(`${HUB}?gate=3&wave=8`);
  assert.equal(logic.isAliveFilterActive('hide_dead_monsters=1; show_dead_bosses_only=0', url), true);
  assert.equal(logic.isAliveFilterActive('hide_dead_monsters=0; show_dead_bosses_only=0', url), false);
  assert.equal(
    logic.isAliveFilterActive('hide_dead_monsters=1; show_dead_bosses_only=0', new URL(`${url.href}&dead_page=2`)),
    false,
  );
});

// --------------------------------------------------------------------- DOM

test('DOM readers parse auto-summon and monster cards', () => {
  const doc = hubDoc({
    summons: [
      summonCard({ name: 'Aeolus, Herald of Bound Winds', id: '557482543' }),
      summonCard({ name: 'Zeus, Sovereign of the Storm Throne' }),
      summonCard({ name: 'Poseidon, The Sea Emperor', alive: false }),
    ],
    cards: [monsterCard({ id: 557125239, name: 'zeus, duelist of the storm throne', userdmg: '7014853693' })],
  });
  assert.deepEqual(dom.readSummons(doc), [
    { name: 'Aeolus, Herald of Bound Winds', alive: true, monsterId: '557482543' },
    { name: 'Zeus, Sovereign of the Storm Throne', alive: true, monsterId: '' },
    { name: 'Poseidon, The Sea Emperor', alive: false, monsterId: '' },
  ]);
  assert.deepEqual(dom.readMonsterCards(doc), [
    {
      monsterId: '557125239',
      name: 'zeus, duelist of the storm throne',
      dead: false,
      joined: true,
      userDamage: 7014853693,
      expire: 1793385061,
    },
  ]);
  assert.equal(dom.hasBossList(doc), true);
  assert.equal(dom.battleMonsterId(new URL('https://demonicscans.org/battle.php?id=5'), fakeDoc()), '5');
  const deadCard = el({ children: { '.card-sub': el({ text: 'HP 0 / 100,000,000' }) } });
  assert.equal(dom.isDeadBattle(fakeDoc({ selectors: { '.battle-card.monster-card': deadCard } })), true);
  const liveCard = el({ children: { '.card-sub': el({ text: 'HP 93,680,255 / 100,000,000' }) } });
  assert.equal(dom.isDeadBattle(fakeDoc({ selectors: { '.battle-card.monster-card': liveCard } })), false);
});

test('DOM readers recognize the Olympus phase-duel link and Ascended PvE form', () => {
  const phaseLink = el({ attrs: { href: 'pvp_style_battle.php?source=monster_phase&active_id=557845671' } });
  const phaseDoc = fakeDoc({ selectors: { [dom.SELECTORS.phaseDuel]: phaseLink } });
  assert.deepEqual(dom.findPhaseDuelControl(phaseDoc), {
    element: phaseLink,
    href: '/pvp_style_battle.php?source=monster_phase&active_id=557845671',
    activeId: '557845671',
  });
  assert.equal(
    dom.isAscendedBattle(fakeDoc({ selectors: { [dom.SELECTORS.battleTitle]: el({ text: 'Zeus, Ascended Sovereign' }) } })),
    true,
  );
  assert.equal(
    dom.isAscendedBattle(fakeDoc({ selectors: { [dom.SELECTORS.activeDamagePhase]: el() } })),
    true,
  );
  const changedImage = fakeDoc({
    selectors: { [dom.SELECTORS.monsterImage]: el({ attrs: { src: '/images/monsters/Skarn-The-Molten-General.webp' } }) },
  });
  assert.equal(dom.isAscendedBattle(changedImage, 'images/monsters/skarn-phase-1.webp'), true);
  const ascended = fakeDoc({
    selectors: {
      [dom.SELECTORS.playerDamage]: el({ text: '3,759,177,599' }),
      [dom.SELECTORS.phaseDamageChip]: [el({ text: 'Phase DMG: 250,000,000' })],
    },
  });
  assert.equal(dom.readPlayerDamage(ascended), 3_759_177_599);
  assert.equal(dom.readPhaseDamage(ascended, 3), 250_000_000);
  assert.equal(dom.readActualPhaseOneDamage(ascended, 3), 3_509_177_599);
  assert.equal(dom.readActualPhaseOneDamage(fakeDoc({ selectors: {
    [dom.SELECTORS.playerDamage]: el({ text: '4,000,000,000' }),
    [dom.SELECTORS.phaseDamageChip]: [el({ text: 'Phase 2 DMG: 800,000,000' })],
  } }), 2), 3_200_000_000);
  assert.equal(
    dom.readActualPhaseOneDamage(
      fakeDoc({ selectors: { [dom.SELECTORS.playerDamage]: el({ text: '3,759,177,599' }) } }),
      3,
    ),
    null,
  );
});

// ------------------------------------------------------------------ worker

test('the feature is registered for wave and battle pages', () => {
  assert.ok(AUTOMATION_FEATURES.includes(bossWorkerFeature));
  assert.equal(bossWorkerFeature.group, 'Automation');
  assert.deepEqual(bossWorkerFeature.settings, []);
  assert.equal(bossWorkerFeature.matches(new URL(`${HUB}?gate=5&wave=9`)), true);
  assert.equal(bossWorkerFeature.matches(new URL('https://demonicscans.org/battle.php?id=1')), true);
  assert.equal(
    bossWorkerFeature.matches(new URL('https://demonicscans.org/pvp_style_battle.php?source=monster_phase&active_id=1')),
    true,
  );
  assert.equal(
    bossWorkerFeature.matches(new URL('https://demonicscans.org/pvp_style_battle.php?source=cube&instance_id=1')),
    false,
  );
  assert.equal(bossWorkerFeature.matches(new URL('https://demonicscans.org/pvp.php')), false);
});

test('without a visit the hub only publishes an idle, safe heartbeat', () => {
  const env = createEnv({ routeId: null });
  const { win, worker } = env.page(`${HUB}?gate=5&wave=9`, hubDoc());
  worker.tick();
  const status = env.status('olympus');
  assert.equal(status.state, 'idle');
  assert.equal(status.safeToLeave, true);
  assert.equal(status.visitId, '');
  assert.deepEqual(win.replaced, []);
  assert.equal(env.run(), null);
});

test('a visit for another boss route leaves this hub idle', () => {
  const env = createEnv({ routeId: 'wave3' });
  const { win, worker } = env.page(`${HUB}?gate=5&wave=9`, hubDoc());
  worker.tick();
  assert.equal(env.status('olympus').state, 'idle');
  assert.deepEqual(win.replaced, []);
});

test('Olympus skips domains without enabled bosses and keeps veyra_visit', () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera', 'zeus']) });
  const { win, worker } = env.page(`${HUB}?gate=5&wave=9`, hubDoc());
  worker.tick();
  assert.deepEqual(win.replaced, ['https://demonicscans.org/active_wave.php?gate=5&wave=16&veyra_visit=v1']);
  assert.equal(env.run().domainId, 'hera');
  assert.equal(env.status('olympus').state, 'busy');
  assert.equal(env.status('olympus').safeToLeave, false);
});

test('a done domain moves on to the next planned domain; the last one finishes the visit', () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera', 'zeus'], '5b') });
  const heraDoc = hubDoc({
    summons: [summonCard({ name: 'Hera, Sovereign of the Crown Court' })],
    cards: [monsterCard({ id: 557125237, name: 'hera, duelist of the crown court', userdmg: '7050785263' })],
  });
  let page = env.page(`${HUB}?gate=5&wave=16&veyra_visit=v1`, heraDoc);
  env.clock.time += 1_500;
  page.worker.tick();
  assert.deepEqual(page.win.replaced, ['https://demonicscans.org/active_wave.php?gate=5&wave=17&veyra_visit=v1']);
  assert.equal(env.run().domainId, 'zeus');

  const zeusDoc = hubDoc({
    summons: [summonCard({ name: 'Zeus, Sovereign of the Storm Throne' })],
    cards: [monsterCard({ id: 557125239, name: 'zeus, duelist of the storm throne', userdmg: '7014853693' })],
  });
  page = env.page(`${HUB}?gate=5&wave=17&veyra_visit=v1`, zeusDoc);
  env.clock.time += 1_500;
  page.worker.tick();
  assert.deepEqual(page.win.replaced, []);
  const status = env.status('olympus');
  assert.equal(status.state, 'done');
  assert.equal(status.safeToLeave, true);
  assert.equal(status.visitId, 'v1');
  assert.equal(env.run().finished.state, 'done');

  // A reload of the finished visit only repeats the result.
  env.clock.time += 5_000;
  page = env.page(`${HUB}?gate=5&wave=17&veyra_visit=v1`, zeusDoc);
  page.worker.tick();
  assert.equal(env.status('olympus').state, 'done');
  assert.deepEqual(page.win.replaced, []);
});

test('the hub fixes the alive-monsters filter cookies before checking bosses', () => {
  const env = createEnv({ routeId: 'wave3' });
  const doc = hubDoc({ cookies: {} });
  const { win, worker } = env.page(`${HUB}?gate=3&wave=8&dead_page=2`, doc);
  worker.tick();
  assert.match(doc.cookie, /hide_dead_monsters=1/);
  assert.match(doc.cookie, /show_dead_bosses_only=0/);
  assert.deepEqual(win.replaced, ['https://demonicscans.org/active_wave.php?gate=3&wave=8&veyra_visit=v1']);
});

test('an unjoined boss is joined on the hub and its battle opened with veyra_visit', async () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['asclepius']) });
  const doc = hubDoc({
    summons: [summonCard({ name: 'Asclepius, Herald of Golden Mercy', id: '557602201' })],
    cards: [monsterCard({ id: 557602201, name: 'asclepius, herald of golden mercy', joined: '0', userdmg: '0' })],
  });
  const { win, worker } = env.page(`${HUB}?gate=5&wave=14&veyra_visit=v1`, doc);
  env.clock.time += 1_500;
  worker.tick();
  await flush();
  assert.deepEqual(env.posts, [
    { url: 'user_join_battle.php', params: { monster_id: '557602201', user_id: 159129 } },
  ]);
  assert.deepEqual(win.replaced, ['https://demonicscans.org/battle.php?id=557602201&veyra_visit=v1']);
  const run = env.run();
  assert.equal(run.phase, 'opening');
  assert.equal(run.target.monsterId, '557602201');
  assert.equal(logic.fightCount(run, '557602201'), 1);
});

test('zero targets join, open the battle and return without healing, attacking or repeating', async () => {
  for (const [name, first, second] of [
    ['General Skarn the Radiant Bastion', '0', '500m'],
    ['Skarn, The Molten General', '1b', '0'],
    ['Skarn, The Molten General', '0', '0'],
  ]) {
    const env = createEnv({ routeId: 'wave3', configure(config) {
      Object.assign(config.routes.wave3.settings.bosses.skarn, { damage: first, phase2Damage: second });
    } });
    env.controller = stubController();
    const hubUrl = HUB + '?gate=3&wave=8&veyra_visit=v1';
    const hub = hubDoc({ cards: [monsterCard({ id: 123, name, joined: '0' })] });
    const start = env.page(hubUrl, hub);
    env.clock.time += 1500;
    start.worker.tick();
    await flush();
    assert.equal(env.run().target.damageValue, 0);
    assert.deepEqual(start.win.replaced, ['https://demonicscans.org/battle.php?id=123&veyra_visit=v1']);
    const battle = env.page(start.win.replaced[0], fakeDoc({
      selectors: { [dom.SELECTORS.playerHp]: el({ text: '0 / 100' }) },
    }));
    battle.worker.tick();
    await flush();
    assert.deepEqual(env.run().processed, ['123']);
    assert.deepEqual(battle.win.replaced, [hubUrl]);
    const back = env.page(hubUrl, hub);
    env.clock.time += 1500;
    back.worker.tick();
    await flush();
    assert.deepEqual(back.win.replaced, []);
    assert.deepEqual(env.posts.map((entry) => entry.url), ['user_join_battle.php']);
    assert.deepEqual(env.controller.calls, []);
  }
});

test('Olympus respects zero on either damage phase even with a positive combined target', async () => {
  const duel = el({ attrs: { href: 'pvp_style_battle.php?source=monster_phase&active_id=123' } });
  for (const [first, third, selectors] of [
    ['0', '4b', {}],
    ['3b', '0', { [dom.SELECTORS.activeDamagePhase]: el() }],
    ['3b', '0', { [dom.SELECTORS.phaseDuel]: duel }],
    ['0', '0', {}],
  ]) {
    const env = createEnv({ configure: (config) => enableOlympus(config, ['zeus'], first, third) });
    env.controller = stubController();
    const hubUrl = HUB + '?gate=5&wave=17&veyra_visit=v1';
    const hub = env.page(hubUrl, hubDoc({
      cards: [monsterCard({ id: 123, name: 'Zeus, Sovereign of the Storm Throne', joined: '0' })],
    }));
    env.clock.time += 1500;
    hub.worker.tick();
    await flush();
    assert.equal(env.run().target.phase1Damage, first);
    const battle = env.page(hub.win.replaced[0], fakeDoc({ selectors }));
    battle.worker.tick();
    await flush();
    assert.deepEqual(battle.win.replaced, [hubUrl]);
    assert.deepEqual(env.run().processed, ['123']);
    assert.deepEqual(env.controller.calls, []);
    assert.deepEqual(env.posts.map((entry) => entry.url), ['user_join_battle.php']);
  }
});

test('an unjoined normal monster opens its battle directly without the boss hub join handshake', () => {
  const env = createEnv({
    routeId: 'wave3',
    configure: (config) => {
      for (const boss of Object.values(config.routes.wave3.settings.bosses)) boss.enabled = false;
      config.routes.wave3.settings.monsters['lizardman-warmage'].enabled = true;
    },
  });
  const doc = hubDoc({
    cards: [monsterCard({ id: 580917365, name: 'lizardman warmage', joined: '0', userdmg: '0' })],
  });
  const { win, worker } = env.page(`${HUB}?gate=3&wave=8&veyra_visit=v1`, doc);
  env.clock.time += 1_500;
  worker.tick();
  assert.deepEqual(env.posts, []);
  assert.deepEqual(win.replaced, ['https://demonicscans.org/battle.php?id=580917365&veyra_visit=v1']);
  assert.equal(env.run().target.settingsGroup, 'monsters');
});

test('a joined boss below its target opens the battle directly', () => {
  const env = createEnv({ routeId: 'wave3' });
  const doc = hubDoc({
    summons: [summonCard({ name: 'Drakzareth The Tyrant Lizard King', id: '557578482' })],
    cards: [monsterCard({ id: 557578482, name: 'drakzareth the tyrant lizard king', userdmg: '1000' })],
  });
  const { win, worker } = env.page(`${HUB}?gate=3&wave=8`, doc);
  env.clock.time += 1_500;
  worker.tick();
  assert.deepEqual(env.posts, []);
  assert.deepEqual(win.replaced, ['https://demonicscans.org/battle.php?id=557578482&veyra_visit=v1']);
});

test('Wave 3 skips disabled bosses and finishes when every enabled boss reached its target', () => {
  const env = createEnv({
    routeId: 'wave3',
    configure: (config) => {
      config.routes.wave3.settings.bosses.drakzareth.enabled = false;
    },
  });
  const doc = hubDoc({
    summons: [summonCard({ name: 'Drakzareth The Tyrant Lizard King', id: '557578482' })],
    cards: [monsterCard({ id: 557578482, name: 'drakzareth the tyrant lizard king', userdmg: '1000' })],
  });
  const { win, worker } = env.page(`${HUB}?gate=3&wave=8`, doc);
  env.clock.time += 1_500;
  worker.tick();
  assert.deepEqual(win.replaced, []);
  assert.equal(env.status('wave3').state, 'done');
});

function battleRun(env, { routeId = 'olympus', monsterId = '557125237', domainId = 'hera' } = {}) {
  let run = logic.createRunState({ visitId: 'v1', routeId, ownerId: 'other-tab', now: env.clock.time });
  run = logic.enterDomain(run, domainId, env.clock.time);
  run = logic.selectTarget(
    run,
    { monsterId, bossId: domainId, name: 'Hera, Sovereign of the Crown Court', damage: '10b', damageValue: 1e10 },
    domainId,
    env.clock.time,
  );
  run = logic.beginFight(run, env.clock.time);
  // The fight was opened by this tab after a navigation.
  env.store.write(logic.RUN_KEY, { ...run, ownerId: '' });
}

function phasedBattleRun(env, {
  routeId = 'olympus',
  monsterId = '557845671',
  domainId = 'zeus',
  bossId = domainId,
  name = 'Zeus, Sovereign of the Storm Throne',
} = {}) {
  let run = logic.createRunState({ visitId: 'v1', routeId, ownerId: 'other-tab', now: env.clock.time });
  run = logic.enterDomain(run, domainId, env.clock.time);
  run = logic.selectTarget(
    run,
    {
      monsterId,
      bossId,
      name,
      phased: true,
      damage: '7b',
      damageValue: 7e9,
      phase1Damage: '3b',
      phase1DamageValue: 3e9,
      phase3Damage: '4b',
      phase3DamageValue: 4e9,
    },
    domainId,
    env.clock.time,
  );
  run = logic.beginFight(run, env.clock.time);
  env.store.write(logic.RUN_KEY, { ...run, ownerId: '' });
}

function continuousWave3BattleRun(env, { monsterId = '557845671' } = {}) {
  let run = logic.createRunState({ visitId: 'v1', routeId: 'wave3', ownerId: 'other-tab', now: env.clock.time });
  run = logic.enterDomain(run, 'wave3', env.clock.time);
  run = logic.selectTarget(
    run,
    {
      monsterId,
      bossId: 'skarn',
      name: 'General Skarn the Radiant Bastion',
      continuousPhases: true,
      wavePhase: 1,
      damage: '3b',
      damageValue: 3e9,
      phase1Damage: '3b',
      phase1DamageValue: 3e9,
      phase2Damage: '2b',
      phase2DamageValue: 2e9,
    },
    'wave3',
    env.clock.time,
  );
  run = logic.beginFight(run, env.clock.time);
  env.store.write(logic.RUN_KEY, { ...run, ownerId: '' });
}

function livePhaseState(tokens = 40) {
  return {
    ok: true,
    room_status: 'live',
    match: { ended: false },
    turn: { side: 'ally', user_id: 159129 },
    me: {
      in_match: true,
      alive: true,
      tokens,
      skills: [
        { id: '0', name: 'Slash', cost: 0 },
        { id: '-1', name: 'Power Slash', cost: 9 },
      ],
    },
    teams: {
      enemy: {
        players_by_num: {
          3: { key: 'enemy:monster_phase:557845671', alive: true },
        },
      },
    },
  };
}

test('the battle page drives Monster Auto Battle and returns to the domain hub', async () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera']) });
  battleRun(env);
  env.controller = stubController();
  const { win, worker } = env.page('https://demonicscans.org/battle.php?id=557125237&veyra_visit=v1', fakeDoc());
  worker.tick();
  await flush();
  assert.deepEqual(env.controller.calls, [
    ['target', 1e10],
    ['attacks', ['-1', '0']],
    ['potions', { stamina: [30], mana: [], heal: [108] }],
    ['start'],
  ]);
  assert.equal(env.run().phase, 'battle');
  assert.equal(env.status('olympus').state, 'busy');

  env.clock.time += 2_000;
  env.controller.emit({ running: false, finished: true, reason: 'target', yourDamage: 1e10 });
  assert.deepEqual(win.replaced, ['https://demonicscans.org/active_wave.php?gate=5&wave=16&veyra_visit=v1']);
  const run = env.run();
  assert.deepEqual(run.processed, ['557125237']);
  assert.equal(run.target, null);
});

test('Wave 3 returns to the hub as soon as the current monster form reaches its target', async () => {
  const env = createEnv({ routeId: 'wave3' });
  continuousWave3BattleRun(env);
  env.controller = stubController();
  const href = 'https://demonicscans.org/battle.php?id=557845671&veyra_visit=v1';
  const phaseOneImage = el({ attrs: { src: '/images/monsters/skarn-phase-1.webp' } });
  let page = env.page(href, fakeDoc({ selectors: { [dom.SELECTORS.monsterImage]: phaseOneImage } }));
  page.worker.tick();
  await flush();
  assert.deepEqual(env.waits, [1_500]);
  assert.equal(env.controller.calls[0][0], 'target');
  assert.equal(env.controller.calls[0][1], 3e9);

  env.controller.emit({ running: false, finished: true, reason: 'target', yourDamage: 3.1e9 });
  assert.deepEqual(page.win.replaced, [
    'https://demonicscans.org/active_wave.php?gate=3&wave=8&veyra_visit=v1',
  ]);
  assert.deepEqual(env.run().processed, ['557845671']);
  assert.equal(env.run().target, null);
});

function skarnVisits() {
  const env = createEnv({ routeId: 'wave3', configure(config) {
    Object.assign(config.routes.wave3.settings.bosses.skarn, { damage: '3b', phase2Damage: '3b' });
  } });
  function visit(visitId, userdmg, phase = 2) {
    const name = phase === 1 ? 'General Skarn the Radiant Bastion' : 'Skarn, The Molten General';
    env.store.write(COMMAND_KEY, { ...env.store.read(COMMAND_KEY), visitId });
    const page = env.page(HUB + '?gate=3&wave=8&veyra_visit=' + visitId, hubDoc({
      cards: [monsterCard({ id: 557845671, name, userdmg })],
    }));
    env.clock.time += 1500;
    page.worker.tick();
    return page;
  }
  async function fight(hub, total, chips = []) {
    env.controller = stubController({ yourDamage: total });
    const page = env.page(hub.win.replaced[0], fakeDoc({ selectors: {
      [dom.SELECTORS.playerDamage]: el({ text: String(total) }),
      [dom.SELECTORS.phaseDamageChip]: chips,
    } }));
    page.worker.tick();
    await flush();
    return env.controller.calls[0];
  }
  return { env, visit, fight };
}

test('Wave 3 keeps the exact final Phase 1 hit across visits and stops at that total plus Phase 2', async () => {
  const { env, visit, fight } = skarnVisits();
  assert.deepEqual(await fight(visit('v1', 0, 1), 0), ['target', 3e9]);
  env.controller.emit({ running: false, finished: true, reason: 'target', yourDamage: 3_149_549_762 });
  for (const [visitId, total] of [['v2', 6_100_000_000], ['v3', 6_149_549_761]]) {
    const hub = visit(visitId, total);
    assert.equal(env.run().target.damageValue, 6_149_549_762);
    assert.deepEqual(await fight(hub, total), ['target', 6_149_549_762]);
  }
  const done = visit('v4', 6_149_549_762);
  assert.equal(done.win.replaced.some((url) => url.includes('battle.php')), false);
  assert.equal(env.run().target, null);
});

test('a first visit in Wave 3 Phase 2 uses the phase breakdown and preserves the baseline on reload', async () => {
  const { env, visit, fight } = skarnVisits();
  const hub = visit('v1', 4e9);
  const chips = [el({ text: 'Phase 1 DMG: 3,200,000,000' }), el({ text: 'Phase 2 DMG: 800,000,000' })];
  assert.deepEqual(await fight(hub, 4e9, chips), ['target', 6.2e9]);
  assert.equal(env.run().target.phase1ActualDamageValue, 3.2e9);
  assert.deepEqual(await fight(hub, 5.5e9), ['target', 6.2e9]);
});

test('Wave 3 uses a Phase 1 hub reading or freezes the first Phase 2 total when no breakdown exists', async () => {
  for (const seenFirst of [true, false]) {
    const { visit, fight } = skarnVisits();
    if (seenFirst) visit('v1', 3.2e9, 1);
    for (const [visitId, total] of [['v2', 4e9], ['v3', 5e9]]) {
      assert.deepEqual(await fight(visit(visitId, total), total), ['target', seenFirst ? 6.2e9 : 7e9]);
    }
  }
});

test('an already-reached battle target is completed once without restoring the stale run', async () => {
  const env = createEnv({ routeId: 'wave3' });
  continuousWave3BattleRun(env);
  env.controller = stubController({ finishOnStart: true, yourDamage: 3.1e9 });
  const { win, worker } = env.page(
    'https://demonicscans.org/battle.php?id=557845671&veyra_visit=v1',
    fakeDoc(),
  );

  worker.tick();
  await flush();

  assert.deepEqual(win.replaced, [
    'https://demonicscans.org/active_wave.php?gate=3&wave=8&veyra_visit=v1',
  ]);
  assert.deepEqual(env.run().processed, ['557845671']);
  assert.equal(env.run().target, null);

  worker.tick();
  await flush();
  assert.equal(env.controller.calls.filter((call) => call[0] === 'start').length, 1);
});

test('a zero-HP boss battle uses the selected healing potion before Monster Auto Battle', async () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera']) });
  battleRun(env);
  env.controller = stubController();
  const doc = fakeDoc({
    selectors: {
      [dom.SELECTORS.playerHp]: el({ text: '💚 0 / 968,450 HP' }),
      '.potion-card[data-inv-id][data-item-id]': [
        healingPotion({ invId: '823978883', quantity: 2 }),
      ],
    },
  });
  const { win, worker } = env.page(
    'https://demonicscans.org/battle.php?id=557125237&veyra_visit=v1',
    doc,
  );

  worker.tick();
  await flush();

  assert.deepEqual(env.posts, [
    {
      url: 'user_heal_potion.php',
      params: { inv_id: '823978883', qty: undefined },
    },
  ]);
  assert.deepEqual(env.controller.calls, []);
  assert.deepEqual(win.replaced, [
    'https://demonicscans.org/battle.php?id=557125237&veyra_visit=v1',
  ]);

  worker.tick();
  await flush();
  assert.equal(env.posts.length, 1, 'the same page never consumes a second healing potion');
});

test('a zero-HP boss battle stops safely when no healing potion is selected', async () => {
  const env = createEnv({
    configure: (config) => {
      enableOlympus(config, ['hera']);
      config.routes.olympus.potions.heal = [];
    },
  });
  battleRun(env);
  env.controller = stubController();
  const doc = fakeDoc({
    selectors: {
      [dom.SELECTORS.playerHp]: el({ text: '💚 0 / 968,450 HP' }),
      '.potion-card[data-inv-id][data-item-id]': [healingPotion()],
    },
  });
  const { win, worker } = env.page(
    'https://demonicscans.org/battle.php?id=557125237&veyra_visit=v1',
    doc,
  );

  worker.tick();
  await flush();

  assert.deepEqual(env.posts, []);
  assert.deepEqual(env.controller.calls, []);
  assert.deepEqual(win.replaced, []);
  assert.equal(env.status('olympus').state, 'done');
  assert.equal(env.status('olympus').safeToLeave, true);
  assert.match(env.status('olympus').message, /no healing potion is selected/i);
});

test('a phased Olympus battle records actual Phase 1 damage before opening Phase 2', () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['zeus'], '3b', '4b') });
  phasedBattleRun(env);
  const phaseLink = el({ attrs: { href: 'pvp_style_battle.php?source=monster_phase&active_id=557845671' } });
  const doc = fakeDoc({
    selectors: {
      [dom.SELECTORS.phaseDuel]: phaseLink,
      [dom.SELECTORS.playerDamage]: el({ text: '3,509,177,599' }),
    },
  });
  const { win, worker } = env.page(
    'https://demonicscans.org/battle.php?id=557845671&veyra_visit=v1',
    doc,
  );
  worker.tick();
  assert.deepEqual(win.replaced, [
    'https://demonicscans.org/pvp_style_battle.php?source=monster_phase&active_id=557845671&veyra_visit=v1',
  ]);
  assert.equal(env.run().phase, 'duel');
  assert.equal(env.run().target.phase1ActualDamageValue, 3_509_177_599);
  assert.equal(env.run().target.damageValue, 7_509_177_599);
});

test('a later visit reuses recorded Phase 1 damage when deciding whether Phase 3 is complete', () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['zeus'], '3b', '4b') });
  phasedBattleRun(env);
  const phaseLink = el({ attrs: { href: 'pvp_style_battle.php?source=monster_phase&active_id=557845671' } });
  let page = env.page(
    'https://demonicscans.org/battle.php?id=557845671&veyra_visit=v1',
    fakeDoc({
      selectors: {
        [dom.SELECTORS.phaseDuel]: phaseLink,
        [dom.SELECTORS.playerDamage]: el({ text: '3,509,177,599' }),
      },
    }),
  );
  page.worker.tick();

  env.store.write(COMMAND_KEY, {
    ...env.store.read(COMMAND_KEY),
    visitId: 'v2',
    issuedAt: env.clock.time,
    deadlineAt: env.clock.time + 45 * 60_000,
  });
  page = env.page(
    `${HUB}?gate=5&wave=17&veyra_visit=v2`,
    hubDoc({
      summons: [summonCard({ name: 'Zeus, Sovereign of the Storm Throne' })],
      cards: [
        monsterCard({
          id: 557845671,
          name: 'zeus, duelist of the storm throne',
          userdmg: '7200000000',
        }),
      ],
    }),
  );
  env.clock.time += 1_500;
  page.worker.tick();

  assert.deepEqual(page.win.replaced, [
    'https://demonicscans.org/battle.php?id=557845671&veyra_visit=v2',
  ]);
  assert.equal(env.run().target.damageValue, 7_509_177_599);
});

test('the Phase 2 worker uses Power Slash while affordable and Slash otherwise', async () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['zeus'], '3b', '4b') });
  phasedBattleRun(env);
  env.phaseStates.push(livePhaseState(40));
  let page = env.page(
    'https://demonicscans.org/pvp_style_battle.php?source=monster_phase&active_id=557845671&veyra_visit=v1',
    fakeDoc(),
  );
  page.worker.tick();
  await flush();
  assert.match(env.fetches[0], /pvp_style_state\.php\?source=monster_phase/);
  assert.deepEqual(env.posts.at(-1), {
    url: '/pvp_style_action.php',
    params: {
      source: 'monster_phase',
      active_id: '557845671',
      action: 'use_skill',
      skill_id: '-1',
      target_key: 'enemy:monster_phase:557845671',
    },
  });

  env.phaseStates.push(livePhaseState(8));
  page = env.page(
    'https://demonicscans.org/pvp_style_battle.php?source=monster_phase&active_id=557845671&veyra_visit=v1',
    fakeDoc(),
  );
  page.worker.tick();
  await flush();
  assert.equal(env.posts.at(-1).params.skill_id, '0');
});

test('a won Phase 2 duel returns to the same boss and Phase 3 adds to actual Phase 1 damage', async () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['zeus'], '3b', '4b') });
  phasedBattleRun(env);
  env.phaseStates.push({
    ...livePhaseState(),
    room_status: 'cleared',
    match: { ended: true, winner_side: 'ally' },
  });
  let page = env.page(
    'https://demonicscans.org/pvp_style_battle.php?source=monster_phase&active_id=557845671&veyra_visit=v1',
    fakeDoc(),
  );
  page.worker.tick();
  await flush();
  assert.deepEqual(page.win.replaced, [
    'https://demonicscans.org/battle.php?id=557845671&veyra_visit=v1',
  ]);
  assert.equal(env.run().phase, 'battle');
  assert.equal(env.run().target.damageValue, 7e9);

  env.controller = stubController();
  const ascendedDoc = fakeDoc({
    selectors: {
      [dom.SELECTORS.battleTitle]: el({ text: 'Zeus, Ascended Sovereign of the Storm Throne' }),
      [dom.SELECTORS.playerDamage]: el({ text: '3,509,177,599' }),
      [dom.SELECTORS.phaseDamageChip]: [el({ text: 'Phase DMG: 0' })],
    },
  });
  page = env.page('https://demonicscans.org/battle.php?id=557845671&veyra_visit=v1', ascendedDoc);
  page.worker.tick();
  await flush();
  assert.deepEqual(env.controller.calls.slice(0, 2), [
    ['target', 7_509_177_599],
    ['attacks', ['-1', '0']],
  ]);
  assert.equal(env.run().target.phase1ActualDamageValue, 3_509_177_599);
});

test('a failed fight returns to the hub for a retry; no stamina ends the visit', async () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera']) });
  battleRun(env);
  env.controller = stubController();
  let page = env.page('https://demonicscans.org/battle.php?id=557125237&veyra_visit=v1', fakeDoc());
  page.worker.tick();
  await flush();
  env.controller.emit({ running: false, finished: true, reason: 'error', message: 'Attack failed' });
  assert.equal(page.win.replaced.length, 1);
  assert.deepEqual(env.run().failed, []);
  assert.match(env.run().lastError, /error/);

  battleRun(env);
  env.controller = stubController();
  page = env.page('https://demonicscans.org/battle.php?id=557125237&veyra_visit=v1', fakeDoc());
  page.worker.tick();
  await flush();
  env.controller.emit({ running: false, finished: true, reason: 'no-stamina' });
  assert.deepEqual(page.win.replaced, []);
  const status = env.status('olympus');
  assert.equal(status.state, 'done');
  assert.equal(status.safeToLeave, true);
  assert.match(status.message, /stamina/);
});

test('draining stops Monster Auto Battle and then reports safeToLeave', async () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera']) });
  battleRun(env);
  env.controller = stubController();
  const { worker } = env.page('https://demonicscans.org/battle.php?id=557125237&veyra_visit=v1', fakeDoc());
  worker.tick();
  await flush();
  assert.equal(env.controller.getState().running, true);

  env.setCommandPhase('draining');
  env.clock.time += 1_000;
  worker.tick();
  assert.deepEqual(env.controller.calls.at(-1), ['stop']);
  const status = env.status('olympus');
  assert.equal(status.state, 'done');
  assert.equal(status.safeToLeave, true);
  assert.deepEqual(env.run().processed, [], 'the stop is not mistaken for a result');
});

test('draining on the hub ends the run at that safe point', () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera']) });
  const { worker } = env.page(`${HUB}?gate=5&wave=9`, hubDoc());
  worker.tick();
  assert.ok(env.run());
  env.setCommandPhase('draining');
  env.clock.time += 1_000;
  const second = env.page(`${HUB}?gate=5&wave=16&veyra_visit=v1`, hubDoc());
  second.worker.tick();
  assert.equal(env.status('olympus').state, 'done');
  assert.equal(env.status('olympus').safeToLeave, true);
  assert.deepEqual(second.win.replaced, []);
});

test('battles without this visit marker are never touched', async () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera']) });
  battleRun(env);
  env.controller = stubController();
  const { win, worker } = env.page('https://demonicscans.org/battle.php?id=557125237', fakeDoc());
  worker.tick();
  await flush();
  assert.deepEqual(env.controller.calls, []);
  assert.deepEqual(win.replaced, []);
  assert.equal(env.status('olympus'), null);
});

test('the battle page joins first when the game still shows Join the Battle', async () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera']) });
  battleRun(env);
  env.controller = stubController();
  const doc = fakeDoc({ selectors: { '#join-battle': el() } });
  const { win, worker } = env.page('https://demonicscans.org/battle.php?id=557125237&veyra_visit=v1', doc);
  worker.tick();
  await flush();
  assert.deepEqual(env.posts, [
    { url: 'user_join_battle.php', params: { monster_id: '557125237', user_id: 159129 } },
  ]);
  assert.deepEqual(win.replaced, ['https://demonicscans.org/battle.php?id=557125237&veyra_visit=v1']);
  assert.deepEqual(env.controller.calls, []);
});

test('a wrong monster on the battle page abandons the target and returns', () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera']) });
  battleRun(env);
  const { win, worker } = env.page('https://demonicscans.org/battle.php?id=1&veyra_visit=v1', fakeDoc());
  worker.tick();
  assert.deepEqual(win.replaced, ['https://demonicscans.org/active_wave.php?gate=5&wave=16&veyra_visit=v1']);
  assert.deepEqual(env.run().failed, ['557125237']);
});

test('another tab with a live lease only waits', () => {
  const env = createEnv({ configure: (config) => enableOlympus(config, ['hera']) });
  env.store.write(logic.RUN_KEY, {
    ...logic.createRunState({ visitId: 'v1', routeId: 'olympus', ownerId: 'tab-elsewhere', now: env.clock.time }),
  });
  env.sessionStore.writeRaw(logic.OWNER_KEY, 'tab-mine');
  const { win, worker } = env.page(`${HUB}?gate=5&wave=9`, hubDoc());
  worker.tick();
  assert.deepEqual(win.replaced, []);
  assert.equal(env.run().ownerId, 'tab-elsewhere');
});

test('a new visit never inherits the previous run', () => {
  const env = createEnv({ visitId: 'v2', configure: (config) => enableOlympus(config, ['hera']) });
  env.store.write(logic.RUN_KEY, {
    ...logic.createRunState({ visitId: 'v1', routeId: 'olympus', ownerId: 'tab-elsewhere', now: env.clock.time }),
    processed: ['557125237'],
  });
  const { worker } = env.page(`${HUB}?gate=5&wave=9`, hubDoc());
  worker.tick();
  const run = env.run();
  assert.equal(run.visitId, 'v2');
  assert.deepEqual(run.processed, []);
});
