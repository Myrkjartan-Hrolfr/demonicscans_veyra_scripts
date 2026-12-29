'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const pvp = require('../src/routes/pvp');
const { CONFIG_KEY, createDefaultConfig, normalizeConfig } = require('../src/scheduler/config');
const { createJsonStore } = require('../src/core/storage');
const { createSchedulerEngine } = require('../src/scheduler/engine');
const { createSchedulerUi, UI_ID } = require('../src/scheduler/ui');

function makeElement(tagName, options = {}) {
  const listeners = new Map();
  return {
    tagName,
    id: options.id || '',
    className: options.className || '',
    textContent: options.text ?? '',
    type: options.type || '',
    children: [],
    attributes: {},
    dataset: {},
    style: {},
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    dispatch(type) {
      listeners.get(type)?.();
    },
  };
}

function renderHarness(initialMode = 'autoplay') {
  const container = makeElement('div');
  const settings = pvp.normalizeSettings({ mode: initialMode });
  let updates = 0;
  const ctx = {
    container,
    doc: {
      querySelector(selector) {
        if (selector.includes('small-ava')) return { getAttribute: () => '/images/user_42_avatar.webp' };
        if (selector.startsWith('#pattern-solo ')) return { options: [
          { value: '6', textContent: 'Back Stab · Cost 3 · Attack' },
          { value: 'adv:19', textContent: 'Death Mark · Cost 8 · Attack' },
          { value: 'adv:20', textContent: 'Final Wish · Cost 15 · Attack', selected: true },
        ] };
        return null;
      },
    },
    rerender() {
      container.children = [];
      pvp.renderSettings(ctx);
    },
    idPrefix: 'veyra-automation-pvp',
    settings,
    cls: (name) => `veyra-automation__${name}`,
    make: makeElement,
    addSectionTitle(text) {
      container.appendChild(makeElement('div', { text }));
    },
    updateSettings(mutator) {
      const next = { ...settings };
      mutator(next);
      Object.assign(settings, pvp.normalizeSettings(next));
      updates += 1;
      return settings;
    },
  };

  pvp.renderSettings(ctx);
  return { container, settings, updateCount: () => updates };
}

test('PvP route defaults to autoplay and normalizes unsupported saved modes', () => {
  assert.deepEqual(pvp.createDefaultSettings(), { mode: 'autoplay', profiles: {} });
  assert.deepEqual(pvp.normalizeSettings(null), pvp.createDefaultSettings());
  assert.deepEqual(pvp.normalizeSettings({ mode: 'unsupported' }), pvp.createDefaultSettings());
  assert.deepEqual(pvp.normalizeSettings({ mode: 'skill-planner' }), { mode: 'skill-planner', profiles: {} });

  assert.equal(createDefaultConfig().routes.pvp.settings.mode, 'autoplay');
  assert.equal(
    normalizeConfig({ version: 1, routes: { pvp: { settings: { mode: 'skill-planner' } } } }).routes.pvp
      .settings.mode,
    'skill-planner',
  );
  assert.equal(
    normalizeConfig({ version: 1, routes: { pvp: { settings: { mode: 'unknown' } } } }).routes.pvp.settings
      .mode,
    'autoplay',
  );
});

test('PvP route renders touch-friendly English mode controls and persists changes', () => {
  const harness = renderHarness();
  assert.equal(harness.container.children[0].textContent, 'Battle mode');

  const group = harness.container.children[1];
  const [autoLabel, plannerLabel, hint] = group.children;
  const autoInput = autoLabel.children[0];
  const plannerInput = plannerLabel.children[0];

  assert.equal(autoLabel.children[1].textContent, 'Game Auto Play');
  assert.equal(plannerLabel.children[1].textContent, 'Custom rotation · Button clicks');
  assert.match(hint.textContent, /Enemy Turns 1s/);
  assert.match(hint.textContent, /clicks skill buttons/);

  assert.equal(autoInput.type, 'radio');
  assert.equal(autoInput.value, 'autoplay');
  assert.equal(autoInput.checked, true);
  assert.equal(plannerInput.type, 'radio');
  assert.equal(plannerInput.value, 'skill-planner');
  assert.equal(plannerInput.checked, false);
  assert.equal(autoInput.name, plannerInput.name);
  assert.equal(autoInput.attributes['aria-describedby'], hint.id);
  assert.equal(autoLabel.style.minHeight, '44px');
  assert.equal(plannerLabel.style.minHeight, '44px');

  plannerInput.checked = true;
  plannerInput.dispatch('change');
  assert.equal(harness.settings.mode, 'skill-planner');
  assert.equal(harness.updateCount(), 1);

  plannerInput.checked = false;
  plannerInput.dispatch('change');
  assert.equal(harness.settings.mode, 'skill-planner');
  assert.equal(harness.updateCount(), 1);
});

test('three independent rotations use the player skill options without importing game selections', () => {
  const { container, settings } = renderHarness('skill-planner');
  const field = (key) => container.children.at(-1).children.find((node) => node.id === 'veyra-automation-pvp-' + key);
  function change(key, value) {
    const node = field(key);
    node.value = value;
    node.dispatch('change');
  }
  assert.equal(field('strategy').children.length, 3);
  assert.equal(field('skill-0').value, '');
  assert.deepEqual(field('skill-0').children.map((node) => node.value), ['', '0', '-1', '6', 'adv:19', 'adv:20']);
  change('skill-0', 'adv:19');
  change('fallback', 'wait');
  change('strategy', '2');
  assert.equal(field('skill-0').value, '');
  assert.equal(field('fallback').value, 'skip');
  change('skill-5', '0');
  change('strategy', '0');
  assert.equal(field('skill-0').value, 'adv:19');
  assert.equal(field('fallback').value, 'wait');
  const saved = normalizeConfig({ version: 1, routes: { pvp: { settings } } }).routes.pvp.settings;
  assert.equal(saved.profiles['42'].strategies[2].slots[5], '0');
  assert.equal(saved.profiles['42'].active, 0);
});

test('Back and reopening PvP keep the rotation even if another tab rewrites the scheduler config', () => {
  const values = new Map();
  const store = createJsonStore({
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
  });
  function openMenu() {
    const body = makeElement('body');
    const find = (node, id) => node.id === id ? node : node.children.map((child) => find(child, id)).find(Boolean);
    const doc = {
      body,
      createElement: makeElement,
      getElementById: (id) => find(body, id),
      querySelector(selector) {
        if (selector.includes('small-ava')) return { getAttribute: () => '/images/user_42_avatar.webp' };
        if (selector.startsWith('#pattern-solo ')) return { options: [{ value: 'adv:19', textContent: 'Death Mark' }] };
        return null;
      },
    };
    const win = { document: doc };
    const ui = createSchedulerUi({ doc, win, store });
    ui.mount(createSchedulerEngine({ win, store, ui }));
    const field = (key) => doc.getElementById(UI_ID + '-' + key);
    field('route-pvp-settings').dispatch('click');
    return field;
  }
  const field = openMenu();
  function change(name, value, event = 'change') {
    const select = field('pvp-' + name);
    select.value = value;
    select.dispatch(event);
  }
  change('strategy', '1');
  change('skill-0', 'adv:19', 'input');
  field('sub-back').dispatch('click');
  field('route-pvp-settings').dispatch('click');
  assert.equal(field('pvp-skill-0').value, 'adv:19');
  change('skill-1', '0');
  change('fallback', 'wait');
  field('sub-back').dispatch('click');
  field('route-pvp-settings').dispatch('click');
  assert.equal(field('pvp-skill-0').value, 'adv:19');
  const config = store.read(CONFIG_KEY);
  delete config.routes.pvp.settings.profiles;
  store.write(CONFIG_KEY, config);
  const reopened = openMenu();
  assert.equal(reopened('pvp-strategy').value, '1');
  assert.equal(reopened('pvp-skill-0').value, 'adv:19');
  assert.equal(reopened('pvp-skill-1').value, '0');
  assert.equal(reopened('pvp-fallback').value, 'wait');
  reopened('pvp-skill-0').value = '';
  reopened('pvp-skill-0').dispatch('change');
  const cleared = openMenu();
  assert.equal(cleared('pvp-skill-0').value, '');
  assert.equal(cleared('pvp-skill-1').value, '0');
});
