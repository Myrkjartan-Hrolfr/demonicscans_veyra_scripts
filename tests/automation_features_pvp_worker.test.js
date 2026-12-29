'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { COMMAND_KEY, workerStatusKey } = require('../src/core/protocol');
const { CONFIG_KEY } = require('../src/scheduler/config');
const { LEASE_KEY, TAB_KEY } = require('../src/scheduler/engine');
const { saveProfile } = require('../src/features/pvp/strategy-store');
const {
  MODES,
  TIMING,
  createPvpWorker,
  getLobbySnapshot,
  readSoloTokenCount,
} = require('../src/features/automation/pvp-worker');

const NOW = 1_800_000_000_000;

function createStore(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    read(key) {
      return values.has(key) ? structuredClone(values.get(key)) : null;
    },
    write(key, value) {
      values.set(key, structuredClone(value));
      return true;
    },
    remove(key) {
      values.delete(key);
    },
  };
}

function command(overrides = {}) {
  return {
    version: 1,
    visitId: 'pvp-visit',
    taskId: 'pvp',
    phase: 'running',
    returnPath: '/pvp.php',
    issuedAt: NOW - 1_000,
    deadlineAt: NOW + 60_000,
    ...overrides,
  };
}

function pvpConfig(mode = MODES.autoplay) {
  return {
    version: 1,
    enabled: true,
    homeRouteId: 'pvp',
    routes: { pvp: { enabled: true, loopMinutes: 5, settings: { mode } } },
  };
}

function createWindow(pathname) {
  const timers = [];
  const listeners = new Map();
  const navigation = { replacedWith: null };
  const location = {
    origin: 'https://demonicscans.org',
    href: `https://demonicscans.org${pathname}`,
    pathname,
    replace(value) {
      navigation.replacedWith = value;
    },
  };
  return {
    navigation,
    timers,
    win: {
      location,
      setInterval() {
        return 1;
      },
      clearInterval() {},
      setTimeout(callback, delay) {
        timers.push({ callback, delay, cleared: false });
        return timers.length;
      },
      clearTimeout(id) {
        if (timers[id - 1]) timers[id - 1].cleared = true;
      },
      addEventListener(type, listener) {
        listeners.set(type, listener);
      },
      removeEventListener(type) {
        listeners.delete(type);
      },
    },
  };
}

function createDocument(nodes = {}, nodeLists = {}) {
  return {
    hidden: false,
    visibilityState: 'visible',
    documentElement: { dataset: {} },
    querySelector(selector) {
      return nodes[selector] || null;
    },
    querySelectorAll(selector) {
      return nodeLists[selector] || [];
    },
    addEventListener() {},
    removeEventListener() {},
  };
}

function createLobby(tokens) {
  let clicks = 0;
  const strong = { textContent: 'Tokens' };
  const span = { textContent: String(tokens) };
  const pill = {
    querySelector(selector) {
      return selector === 'strong' ? strong : selector === 'span' ? span : null;
    },
  };
  const section = {
    querySelector() {
      return null;
    },
    querySelectorAll(selector) {
      return selector === '.info-pill' ? [pill] : [];
    },
  };
  const button = {
    disabled: false,
    closest(selector) {
      return selector === 'section' ? section : null;
    },
    click() {
      clicks += 1;
    },
  };
  const doc = createDocument(
    { '.js-matchmake[data-ladder="solo"]': button },
    { section: [section] },
  );
  return { button, doc, get clicks() { return clicks; } };
}

function createBattle({ ended = false } = {}) {
  let autoPlayClicks = 0;
  const autoPlay = {
    disabled: false,
    textContent: 'Auto Play: Off',
    classList: { contains: () => false },
    getAttribute: () => 'false',
    click() {
      autoPlayClicks += 1;
    },
  };
  const formation = {};
  const living = {};
  const nodes = {
    '#autoPlayBtn': autoPlay,
    '#fastEnemyBtn': { disabled: false, classList: { contains: () => true }, getAttribute: () => 'true' },
    '#battleControlCard': {},
    '#viewerModeBadge': { textContent: '' },
    '#matchStatusBadge': { textContent: ended ? 'Allied victory' : 'Battle in progress' },
    '#rewardsModal': { classList: { contains: () => false } },
    '#allyFormation': formation,
    '#enemyFormation': formation,
    '#allyFormation .pSlot[data-side="ally"][data-alive="1"]': living,
    '#enemyFormation .pSlot[data-side="enemy"][data-alive="1"]:not(.dead)': living,
  };
  return {
    doc: createDocument(nodes),
    get autoPlayClicks() {
      return autoPlayClicks;
    },
  };
}

function customBattle(slots, fallback = 'skip', mode = MODES.skillPlanner) {
  const clicks = [];
  const classes = (...names) => ({ contains: (name) => names.includes(name) });
  const skillButton = (skillId, name, cost, resourceCost, requiresFullResource = false) => ({
    dataset: {
      skillId,
      cost: String(cost),
      resourceCost: String(resourceCost),
      requiresFullResource: requiresFullResource ? '1' : '0',
    },
    disabled: false,
    isConnected: true,
    querySelector: (selector) => (selector === '.skillName' ? { textContent: name } : null),
    click() {
      clicks.push(skillId);
    },
  });
  const skills = [
    skillButton('0', 'Slash', 0, 0),
    skillButton('-1', 'Power Slash', 9, 0),
    skillButton('6', 'Back Stab', 3, 0),
    skillButton('adv:18', 'Venom Rend', 8, 0),
    skillButton('adv:19', 'Death Mark', 8, 0),
    skillButton('adv:20', 'Final Wish', 15, 100, true),
  ];
  const grid = {
    querySelector: () => skills[0],
    querySelectorAll: () => skills,
  };
  const logLine = {
    dataset: { logId: '7' },
    querySelector: (selector) => (selector === '.logText' ? { textContent: 'Ron takes the turn.' } : null),
  };
  const living = {};
  const enemy = {
    dataset: { key: 'enemy-1' },
    classList: classes('targeted'),
    click() {},
  };
  const nodes = {
    '.small-ava img[src*="user_"]': { getAttribute: () => '/images/user_42_avatar.webp' },
    '#autoPlayBtn': {
      disabled: false,
      textContent: 'Auto Play: Off',
      classList: classes(),
      getAttribute: () => 'false',
      click() {},
    },
    '#fastEnemyBtn': {
      disabled: false,
      textContent: 'Enemy Turns 1s: On',
      classList: classes('active'),
      getAttribute: () => 'true',
      click() {},
    },
    '#viewerModeBadge': { textContent: '' },
    '#matchStatusBadge': { textContent: 'Battle in progress' },
    '#rewardsModal': { classList: classes() },
    '#battleControlCard': {},
    '#attackBtn': { disabled: false, click() {} },
    '#allyFormation': {},
    '#enemyFormation': {},
    '#allyFormation .pSlot[data-side="ally"][data-alive="1"]': {
      ...living,
      dataset: { username: 'Ron' },
    },
    '#enemyFormation .pSlot[data-side="enemy"][data-alive="1"]:not(.dead)': enemy,
    '#myTokens': { textContent: '15' },
    '#advancedResourceValue': { textContent: '100 / 100' },
    '#skillsModal': { classList: classes('show') },
    '#skillsGrid': grid,
  };
  const lines = [logLine];
  const doc = createDocument(nodes, { '#logBox .logLine[data-log-id]': lines });
  const { win } = createWindow('/pvp_battle.php?match_id=1');
  const config = pvpConfig(mode);
  config.routes.pvp.settings.profiles = {
    42: { active: 1, strategies: [{ slots: ['adv:20'] }, { slots, fallback }] },
    43: { active: 0, strategies: [{ slots: ['adv:18'] }] },
  };
  const store = createStore({ [COMMAND_KEY]: command(), [CONFIG_KEY]: config });
  const worker = createPvpWorker({ win, doc, store, now: () => NOW, logger: null });
  return {
    worker, nodes, clicks, skills, store,
    nextTurn() {
      const skill = skills.find((button) => button.dataset.skillId === clicks.at(-1));
      const name = skill.querySelector('.skillName').textContent;
      for (const textContent of ['Ron used ' + name + ' on Enemy.', 'Ron takes the turn.']) {
        lines.push({ dataset: { logId: String(7 + lines.length) }, querySelector: () => ({ textContent }) });
      }
    },
  };
}

test('reads the Solo token count from the lobby section', () => {
  const lobby = createLobby('1,234');
  assert.equal(readSoloTokenCount(lobby.doc), 1234);
  assert.deepEqual(
    { tokens: getLobbySnapshot(lobby.doc).tokens, canStart: getLobbySnapshot(lobby.doc).canStart },
    { tokens: 1234, canStart: true },
  );
});

test('does not start matchmaking without an orchestrator command', async () => {
  const lobby = createLobby(3);
  const { win } = createWindow('/pvp.php');
  const store = createStore({ [CONFIG_KEY]: pvpConfig() });
  const worker = createPvpWorker({ win, doc: lobby.doc, store, now: () => NOW, logger: null });

  await worker.tick();

  assert.equal(lobby.clicks, 0);
  assert.equal(store.read(workerStatusKey('pvp')).state, 'idle');
  assert.equal(store.read(workerStatusKey('pvp')).safeToLeave, true);
});

test('a PvP tab that does not own the scheduler lease cannot spend a token', async () => {
  const lobby = createLobby(3);
  const { win } = createWindow('/pvp.php');
  const store = createStore({
    [COMMAND_KEY]: command(),
    [CONFIG_KEY]: pvpConfig(),
    [LEASE_KEY]: { ownerId: 'primary-tab', leaseUntil: NOW + 30_000 },
  });
  const sessionStore = {
    available: true,
    readRaw(key) {
      return key === TAB_KEY ? 'secondary-tab' : null;
    },
  };
  const worker = createPvpWorker({
    win,
    doc: lobby.doc,
    store,
    sessionStore,
    now: () => NOW,
    logger: null,
  });

  await worker.tick();

  assert.equal(lobby.clicks, 0);
  assert.equal(store.read(workerStatusKey('pvp')), null);
});

test('publishes done when a scheduled lobby has no Solo tokens', async () => {
  const lobby = createLobby(0);
  const { win } = createWindow('/pvp.php');
  const store = createStore({ [COMMAND_KEY]: command(), [CONFIG_KEY]: pvpConfig() });
  const worker = createPvpWorker({ win, doc: lobby.doc, store, now: () => NOW, logger: null });

  await worker.tick();

  const status = store.read(workerStatusKey('pvp'));
  assert.equal(status.visitId, 'pvp-visit');
  assert.equal(status.state, 'done');
  assert.equal(status.safeToLeave, true);
  assert.equal(lobby.clicks, 0);
});

test('a draining visit settles safely in the lobby without matchmaking', async () => {
  const lobby = createLobby(4);
  const { win } = createWindow('/pvp.php');
  const store = createStore({
    [COMMAND_KEY]: command({ phase: 'draining' }),
    [CONFIG_KEY]: pvpConfig(),
  });
  const worker = createPvpWorker({ win, doc: lobby.doc, store, now: () => NOW, logger: null });

  await worker.tick();

  const status = store.read(workerStatusKey('pvp'));
  assert.equal(status.state, 'done');
  assert.equal(status.safeToLeave, true);
  assert.equal(lobby.clicks, 0);
});

test('Game Auto Play is enabled after the battle page has settled', async () => {
  let currentNow = NOW;
  const battle = createBattle();
  const { win } = createWindow('/pvp_battle.php?match_id=1');
  const store = createStore({ [COMMAND_KEY]: command(), [CONFIG_KEY]: pvpConfig(MODES.autoplay) });
  const worker = createPvpWorker({
    win,
    doc: battle.doc,
    store,
    now: () => currentNow,
    logger: null,
  });

  await worker.tick();
  assert.equal(battle.autoPlayClicks, 0);
  currentNow += 1_500;
  await worker.tick();

  assert.equal(battle.autoPlayClicks, 1);
  const status = store.read(workerStatusKey('pvp'));
  assert.equal(status.state, 'busy');
  assert.equal(status.safeToLeave, false);
});

test('Death Mark alone never triggers Final Wish, even at full energy', async () => {
  const { worker, clicks } = customBattle(['', 'adv:19']);
  await worker.tick();
  await worker.tick();
  assert.deepEqual(clicks, ['adv:19']);
  assert.equal(worker.runtime.handledTurnKey, '7');
});

test('battle reads the separate character strategy even with stale scheduler settings', async () => {
  const { worker, clicks, store } = customBattle(['adv:20']);
  saveProfile(store, '42', { active: 2, strategies: [{}, {}, { slots: ['adv:19'] }] });
  saveProfile(store, '43', { strategies: [{ slots: ['-1'] }] });
  await worker.tick();
  assert.deepEqual(clicks, ['adv:19']);
});

test('both modes start a scheduled Solo match only once while matchmaking is pending', async () => {
  for (const mode of [MODES.autoplay, MODES.skillPlanner]) {
    const lobby = createLobby(3);
    const { win } = createWindow('/pvp.php');
    const store = createStore({ [COMMAND_KEY]: command(), [CONFIG_KEY]: pvpConfig(mode) });
    const worker = createPvpWorker({ win, doc: lobby.doc, store, now: () => NOW, logger: null });
    await worker.tick();
    await worker.tick();
    assert.equal(lobby.clicks, 1);
  }
});

test('an untargeted battle selects the opponent and uses the signed-in character’s rotation', async () => {
  const { worker, clicks, nodes } = customBattle(['adv:19']);
  nodes['.small-ava img[src*="user_"]'].getAttribute = () => '/images/user_43_avatar.webp';
  const enemy = nodes['#enemyFormation .pSlot[data-side="enemy"][data-alive="1"]:not(.dead)'];
  let targeted = false;
  enemy.classList.contains = (name) => name === 'targeted' && targeted;
  nodes['#skillsModal'].classList.contains = (name) => name === 'show' && targeted;
  enemy.click = () => { targeted = true; };
  await worker.tick();
  assert.equal(targeted, true);
  assert.deepEqual(clicks, ['adv:18']);
});

test('an ended scheduled battle returns to the PvP lobby', async () => {
  const battle = createBattle({ ended: true });
  const { win, timers, navigation } = createWindow('/pvp_battle.php?match_id=1');
  const store = createStore({ [COMMAND_KEY]: command(), [CONFIG_KEY]: pvpConfig() });
  const worker = createPvpWorker({ win, doc: battle.doc, store, now: () => NOW, logger: null });

  await worker.tick();
  const timer = timers.find((entry) => entry.delay === TIMING.returnToLobbyMs && !entry.cleared);
  assert.ok(timer);
  timer.callback();

  assert.equal(navigation.replacedWith, 'https://demonicscans.org/pvp.php');
});

test('a scheduled battle page that never renders fails safely after the grace period', async () => {
  const { win } = createWindow('/pvp_battle.php?match_id=1');
  const doc = createDocument();
  const store = createStore({ [COMMAND_KEY]: command(), [CONFIG_KEY]: pvpConfig() });
  const worker = createPvpWorker({
    win,
    doc,
    store,
    now: () => NOW + TIMING.renderGraceMs,
    logger: null,
  });

  // Move the page clock beyond the grace period established at construction.
  worker.runtime.startedAt = NOW;
  await worker.tick();

  const status = store.read(workerStatusKey('pvp'));
  assert.equal(status.state, 'error');
  assert.equal(status.safeToLeave, true);
});

test('custom rotation enables fast enemy turns before any click and leaves Game Auto Play alone', async () => {
  const manual = customBattle(['6']);
  const fast = manual.nodes['#fastEnemyBtn'];
  const actions = [];
  manual.nodes['#fastEnemyBtn'] = { click() { actions.push('fast'); } };
  await manual.worker.tick();
  assert.deepEqual(actions, ['fast']);
  assert.deepEqual(manual.clicks, []);
  manual.nodes['#fastEnemyBtn'] = fast;
  await manual.worker.tick();
  assert.deepEqual(manual.clicks, ['6']);

  const auto = customBattle(['6'], 'skip', MODES.autoplay);
  auto.nodes['#fastEnemyBtn'] = { click() { actions.push('fast'); } };
  auto.nodes['#autoPlayBtn'].textContent = 'Auto Play On';
  await auto.worker.tick();
  assert.deepEqual(actions, ['fast']);
  assert.deepEqual(auto.clicks, []);
});

test('skip checks the whole rotation and continues after the confirmed step, including explicit Slash', async () => {
  const { worker, nodes, skills, clicks, nextTurn } = customBattle(['adv:20', 'adv:19', '99', '-1', '0', '6']);
  nodes['#advancedResourceValue'].textContent = '50 / 100';
  skills.find((button) => button.dataset.skillId === 'adv:19').disabled = true;
  await worker.tick();
  for (let i = 0; i < 3; i += 1) {
    nextTurn();
    await worker.tick();
  }
  assert.deepEqual(clicks, ['-1', '0', '6', '-1']);
});

test('wait uses Slash until the current step is affordable, then moves to the next step', async () => {
  const { worker, nodes, clicks, nextTurn } = customBattle(['adv:19', '6'], 'wait');
  for (const tokens of [3, 6, 9, 3]) {
    nodes['#myTokens'].textContent = String(tokens);
    await worker.tick();
    nextTurn();
  }
  assert.deepEqual(clicks, ['0', '0', 'adv:19', '6']);
});

test('skip falls back to Slash for an empty or exhausted rotation and retries on a new turn', async () => {
  const empty = customBattle([]);
  await empty.worker.tick();
  assert.deepEqual(empty.clicks, ['0']);
  const { worker, nodes, clicks, nextTurn } = customBattle(['adv:19', '-1']);
  nodes['#myTokens'].textContent = '6';
  await worker.tick();
  nextTurn();
  nodes['#myTokens'].textContent = '9';
  await worker.tick();
  assert.deepEqual(clicks, ['0', 'adv:19']);
});

test('a fresh skill rejection permits one fallback click on the same turn', async () => {
  for (const fallback of ['skip', 'wait']) {
    const { worker, nodes, clicks, nextTurn } = customBattle(['adv:19', '6'], fallback);
    await worker.tick();
    nodes['#toast'] = {
      textContent: 'Skill not available this turn',
      classList: { contains: () => true },
      firstChild: {},
    };
    await worker.tick();
    await worker.tick();
    assert.deepEqual(clicks, ['adv:19', fallback === 'skip' ? '6' : '0']);
    nextTurn();
    await worker.tick();
    assert.equal(clicks.at(-1), 'adv:19');
  }
});
