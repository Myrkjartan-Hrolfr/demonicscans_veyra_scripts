// ==UserScript==
// @name         Veyra - Tartarus Auto Attack
// @namespace    local.veyra.tartarus
// @version      1.0.1
// @description  Automates Tartarus attacks, rotating Flesh/Bronze/Spirit and using selected stamina potions.
// @match        https://demonicscans.org/tartarus.php*
// @match        https://www.demonicscans.org/tartarus.php*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  if (!new URL(location.href).searchParams.has('titan') || !document.getElementById('arena')) return;

  const KEY = 'veyra:tartarus-auto-attack:v1';
  const COSTS = [1, 10, 50, 100, 200, 1000, 2500];
  const MODES = [
    { key: 'hero', label: 'Flesh' },
    { key: 'equipment', label: 'Bronze' },
    { key: 'pets', label: 'Spirit' },
  ];
  const DEFAULTS = {
    running: false,
    costs: [...COSTS],
    potions: [],
    nextMode: 0,
    collapsed: false,
  };

  let settings = load();
  let busy = false;
  let stopped = false;

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || 'null') || {};
      return {
        running: saved.running === true,
        costs: COSTS.filter((cost) => Array.isArray(saved.costs) ? saved.costs.includes(cost) : true),
        potions: Array.isArray(saved.potions) ? saved.potions.map(String) : [],
        nextMode: Math.max(0, Math.min(2, Number(saved.nextMode) || 0)),
        collapsed: saved.collapsed === true,
      };
    } catch { return { ...DEFAULTS, costs: [...DEFAULTS.costs], potions: [] }; }
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch {}
  }

  function towerData() {
    try { return JSON.parse(document.getElementById('towerState')?.textContent || '{}'); }
    catch { return {}; }
  }

  function numberFrom(text) {
    const digits = String(text || '').replace(/[^\d-]/g, '');
    return digits ? Number(digits) : Number.NaN;
  }

  function resource(index) {
    return numberFrom(document.querySelector(`.res${index} b`)?.textContent);
  }

  function click(selector) {
    const button = document.querySelector(selector);
    if (!button || button.disabled) return false;
    button.click();
    return true;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function waitForSettled(before, timeout = 60_000) {
    const deadline = Date.now() + timeout;
    while (!stopped && settings.running && Date.now() < deadline) {
      const note = document.getElementById('note')?.textContent || '';
      const actionNodeReplaced = before.actionNode && !before.actionNode.isConnected;
      const resourcesChanged = resource(2) !== before.stamina || resource(0) !== before.hp;
      if (!document.body.hasAttribute('aria-busy') && (actionNodeReplaced || note !== before.note || resourcesChanged)) return true;
      await sleep(100);
    }
    return false;
  }

  function setStatus(message, error = false) {
    const status = document.querySelector('#tta-status');
    if (!status) return;
    status.textContent = message;
    status.dataset.error = String(error);
  }

  function potionNames() {
    return towerData().potions?.map((potion) => String(potion.name)) || [];
  }

  async function heal() {
    setStatus('Using a Full HP Potion…');
    if (!click('[data-go="heal"]')) throw Error('Full HP Potion action is unavailable.');
    await sleep(100);
    if (!click('#pop [data-go="drink"]')) throw Error('No Full HP Potion is available.');
    const before = { note: document.getElementById('note')?.textContent || '', stamina: resource(2), hp: resource(0) };
    if (!await waitForSettled(before)) throw Error('HP potion confirmation timed out.');
    if (resource(0) <= 0) throw Error('No Full HP Potion is available.');
  }

  async function drinkStamina() {
    if (!settings.potions.length) throw Error('Not enough stamina and no stamina potion is selected.');
    if (!click('[data-go="pouch"]')) throw Error('The stamina potion menu is unavailable.');
    await sleep(100);
    const rows = [...document.querySelectorAll('#pop [data-go^="pot:"]')];
    const row = settings.potions.map((name) => rows.find((item) =>
      !item.disabled && item.textContent?.toLowerCase().includes(name.toLowerCase()),
    )).find(Boolean);
    if (!row) {
      document.querySelector('#pop [data-go="close"]')?.click();
      throw Error('None of the selected stamina potions is available.');
    }
    const name = settings.potions.find((value) => row.textContent?.toLowerCase().includes(value.toLowerCase())) || 'stamina potion';
    setStatus(`Using ${name}…`);
    row.click();
    await sleep(100);
    const confirm = document.querySelector('#pop [data-go^="consume:"]');
    if (!confirm || confirm.disabled) throw Error(`${name} could not be selected.`);
    const before = { note: document.getElementById('note')?.textContent || '', stamina: resource(2), hp: resource(0) };
    confirm.click();
    if (!await waitForSettled(before)) throw Error('Stamina potion confirmation timed out.');
    if (resource(2) <= before.stamina) throw Error(`${name} did not restore stamina.`);
  }

  async function attack() {
    const mode = MODES[settings.nextMode];
    const modeButton = [...document.querySelectorAll('.ttPicks [data-go^="choose:"]')].find((button) =>
      button.dataset.go === `choose:${mode.key}` && !button.disabled,
    );
    if (!modeButton) throw Error('Flesh/Bronze/Spirit selection is unavailable for this fight.');
    modeButton.click();
    await sleep(100);

    const stamina = resource(2);
    const cost = [...settings.costs].sort((a, b) => b - a).find((value) => {
      const button = document.querySelector(`[data-go="cost:${value}"]`);
      return value <= stamina && button && !button.disabled;
    });
    if (!cost) return drinkStamina();

    click(`[data-go="cost:${cost}"]`);
    await sleep(100);
    const button = document.querySelector('[data-go="attack"]');
    if (!button || button.disabled) {
      if (resource(0) <= 0) return heal();
      throw Error('The selected Tartarus attack is currently unavailable.');
    }
    const before = {
      note: document.getElementById('note')?.textContent || '',
      stamina: resource(2),
      hp: resource(0),
      actionNode: button,
    };
    setStatus(`${mode.label}: attacking with ${cost.toLocaleString('en-US')} stamina…`);
    button.click();
    if (!await waitForSettled(before)) throw Error('Attack confirmation timed out.');
    settings.nextMode = (settings.nextMode + 1) % MODES.length;
    save();
  }

  async function tick() {
    if (busy || stopped || !settings.running) return;
    busy = true;
    try {
      if (!document.querySelector('[data-go="attack"]')) throw Error('No active Tartarus fight was found.');
      if (resource(0) <= 0) await heal();
      else await attack();
    } catch (error) {
      settings.running = false;
      save();
      renderRunning();
      setStatus(error?.message || String(error), true);
    } finally { busy = false; }
  }

  const style = document.createElement('style');
  style.textContent = `
    #tta-panel{position:fixed;z-index:2147483646;right:12px;bottom:12px;width:min(360px,calc(100vw - 24px));max-height:82vh;overflow:auto;background:#171a27;color:#f5f6ff;border:1px solid #626b98;border-radius:14px;box-shadow:0 14px 46px #000b;font:13px/1.35 system-ui,sans-serif}
    #tta-panel *{box-sizing:border-box}#tta-panel header{position:sticky;top:0;display:flex;align-items:center;gap:8px;padding:11px 12px;background:#282d45;z-index:1}#tta-panel header strong{flex:1;font-size:14px}
    #tta-panel button{border:1px solid #6873a5;border-radius:8px;background:#3a436d;color:#fff;padding:7px 10px;font:inherit;font-weight:700}#tta-panel .tta-body{padding:11px}#tta-panel[data-collapsed="true"] .tta-body{display:none}
    #tta-panel fieldset{margin:9px 0;padding:8px;border:1px solid #3c425e;border-radius:9px}#tta-panel legend{padding:0 5px;color:#cbd2ff;font-weight:700}#tta-panel label{display:flex;align-items:center;gap:7px;padding:4px 2px}#tta-panel .tta-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
    #tta-panel .tta-actions{display:flex;gap:8px}#tta-panel .tta-actions button{flex:1}#tta-start[data-running="true"]{background:#863e49}#tta-status{margin:9px 0 0;padding:8px;border-radius:8px;background:#22263a;color:#cbd3ff}#tta-status[data-error="true"]{color:#ffb6bd;background:#411f28}
  `;
  document.head.append(style);

  const panel = document.createElement('section');
  panel.id = 'tta-panel';
  panel.dataset.collapsed = String(settings.collapsed);
  const costs = COSTS.map((cost) => `<label><input type="checkbox" data-cost="${cost}"> ${cost.toLocaleString('en-US')} stamina</label>`).join('');
  const potions = potionNames().map((name) => `<label><input type="checkbox" data-potion="${name.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"> ${name}</label>`).join('');
  panel.innerHTML = `<header><strong>⚔ Tartarus Auto Attack</strong><button id="tta-fold" type="button">${settings.collapsed ? '+' : '−'}</button></header><div class="tta-body"><div class="tta-actions"><button id="tta-start" type="button"></button></div><fieldset><legend>Attack costs</legend><div class="tta-grid">${costs}</div></fieldset><fieldset><legend>Stamina potions (priority order)</legend>${potions || '<span>No stamina potions detected.</span>'}</fieldset><p>Full HP Potions are used automatically when HP reaches zero. Attack modes rotate Flesh → Bronze → Spirit after every confirmed attack.</p><div id="tta-status">Ready.</div></div>`;
  document.body.append(panel);

  function renderRunning() {
    const button = document.getElementById('tta-start');
    if (!button) return;
    button.dataset.running = String(settings.running);
    button.textContent = settings.running ? 'Stop' : 'Start';
  }

  panel.querySelectorAll('[data-cost]').forEach((input) => {
    input.checked = settings.costs.includes(Number(input.dataset.cost));
    input.addEventListener('change', () => {
      settings.costs = [...panel.querySelectorAll('[data-cost]:checked')].map((item) => Number(item.dataset.cost));
      save();
    });
  });
  panel.querySelectorAll('[data-potion]').forEach((input) => {
    input.checked = settings.potions.includes(input.dataset.potion);
    input.addEventListener('change', () => {
      settings.potions = [...panel.querySelectorAll('[data-potion]:checked')].map((item) => item.dataset.potion);
      save();
    });
  });
  panel.querySelector('#tta-start').addEventListener('click', () => {
    settings.running = !settings.running;
    save();
    renderRunning();
    setStatus(settings.running ? 'Running…' : 'Stopped.');
    if (settings.running) void tick();
  });
  panel.querySelector('#tta-fold').addEventListener('click', (event) => {
    settings.collapsed = !settings.collapsed;
    panel.dataset.collapsed = String(settings.collapsed);
    event.currentTarget.textContent = settings.collapsed ? '+' : '−';
    save();
  });

  renderRunning();
  const timer = window.setInterval(() => void tick(), 500);
  window.addEventListener('pagehide', () => { stopped = true; window.clearInterval(timer); }, { once: true });
  if (settings.running) void tick();
})();
