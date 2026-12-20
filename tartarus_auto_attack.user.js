// ==UserScript==
// @name         Veyra - Tartarus Auto Attack
// @namespace    local.veyra.tartarus
// @version      1.8.0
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
  const TITAN = new URL(location.href).searchParams.get('titan')?.toLowerCase() || '';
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
    delaySeconds: 6,
    collapsed: false,
  };

  let settings = load();
  let busy = false;
  let stopped = false;
  let nextActionAt = 0;
  let rejectedAttempts = 0;
  let lastConflictAt = 0;
  const criusRejectedSkills = new Set();

  const nativeFetch = window.fetch.bind(window);
  window.fetch = (...args) => nativeFetch(...args).then((response) => {
    try {
      const requestUrl = new URL(response.url || String(args[0] || ''), location.href);
      if (response.status === 409 && requestUrl.pathname === '/tartarus.php') lastConflictAt = Date.now();
    } catch {}
    return response;
  });

  class RetryLater extends Error {
    constructor(message, delayMs) {
      super(message);
      this.delayMs = delayMs;
    }
  }

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || 'null') || {};
      return {
        running: saved.running === true,
        costs: COSTS.filter((cost) => Array.isArray(saved.costs) ? saved.costs.includes(cost) : true),
        potions: Array.isArray(saved.potions) ? saved.potions.map(String) : [],
        nextMode: Math.max(0, Math.min(2, Number(saved.nextMode) || 0)),
        delaySeconds: Math.max(1, Math.min(60, Number(saved.delaySeconds) || DEFAULTS.delaySeconds)),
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
    const startedAt = Date.now();
    let sawBusy = document.body.hasAttribute('aria-busy');
    while (!stopped && settings.running && Date.now() < deadline) {
      const note = document.getElementById('note')?.textContent || '';
      const actionNodeReplaced = before.actionNode && !before.actionNode.isConnected;
      const resourcesChanged = resource(2) !== before.stamina || resource(0) !== before.hp;
      const requestFinished = !document.body.hasAttribute('aria-busy');
      if (!requestFinished) sawBusy = true;
      if (lastConflictAt >= startedAt) return 'conflict';
      if (requestFinished && (actionNodeReplaced || resourcesChanged)) return 'confirmed';
      // Tartarus clears aria-busy before some views (especially Crius duels)
      // finish rebuilding. Only an explicit changed error message may reject
      // quickly; otherwise allow the replacement DOM several seconds.
      if (requestFinished && note !== before.note && /too many|rate|try again|unable|failed|error/i.test(note)) return 'rejected';
      if (requestFinished && sawBusy && Date.now() - startedAt >= 5_000) return 'rejected';
      await sleep(100);
    }
    return 'timeout';
  }

  function setStatus(message, error = false) {
    const status = document.querySelector('#tta-status');
    if (!status) return;
    status.textContent = message;
    status.dataset.error = String(error);
  }

  function reloadAfterConflict(context) {
    settings.running = true;
    save();
    nextActionAt = Date.now() + 10_000;
    setStatus(`${context} state changed on the server. Reloading Tartarus…`, true);
    window.setTimeout(() => location.reload(), 2_000);
  }

  function potionNames() {
    return towerData().potions?.map((potion) => String(potion.name)) || [];
  }

  function hyperionPreference() {
    const split = towerData().fights?.iapetus?.split;
    const equipment = Number(split?.[1] || 0);
    const pets = Number(split?.[2] || 0);
    return pets >= equipment ? 'pets' : 'equipment';
  }

  function coeusPreference() {
    const split = towerData().fights?.iapetus?.split || [];
    const values = [Number(split[0] || 0), Number(split[1] || 0), Number(split[2] || 0)];
    const strongest = values.indexOf(Math.max(...values));
    return ['hero', 'equipment', 'pets'][strongest < 0 ? 0 : strongest];
  }

  function themisOath() {
    const preference = coeusPreference();
    return { hero: 'sacrifice', equipment: 'solitude', pets: 'beasts' }[preference] || 'sacrifice';
  }

  async function heal() {
    setStatus('Using a Full HP Potion…');
    if (!click('[data-go="heal"]')) throw Error('Full HP Potion action is unavailable.');
    await sleep(100);
    if (!click('#pop [data-go="drink"]')) throw Error('No Full HP Potion is available.');
    const before = { note: document.getElementById('note')?.textContent || '', stamina: resource(2), hp: resource(0) };
    if (await waitForSettled(before) !== 'confirmed') throw Error('HP potion was not confirmed.');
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
    if (await waitForSettled(before) !== 'confirmed') throw Error('Stamina potion was not confirmed.');
    if (resource(2) <= before.stamina) throw Error(`${name} did not restore stamina.`);
  }

  async function handleCriusDuel() {
    const duel = document.querySelector('.ttDuel');
    if (!duel) return false;
    const enter = duel.querySelector('[data-go="duel:start"]');
    let action = enter;
    let label = 'Entering Blood Arena duel';
    if (!action) {
      const tokens = Number((duel.textContent?.match(/You:\s*[\d,]+\s+HP\s*·\s*([\d,]+)\s+tokens/i)?.[1] || '0').replaceAll(',', ''));
      const skills = [...duel.querySelectorAll('[data-go^="duel:"]')].filter((button) =>
        button.dataset.go !== 'duel:start' && !button.disabled && !criusRejectedSkills.has(button.dataset.go),
      );
      action = skills.map((button, index) => ({
        button,
        index,
        cost: Number((button.textContent?.match(/\(([\d,]+)\)\s*$/)?.[1] || '0').replaceAll(',', '')),
      })).filter((entry) => entry.cost <= tokens).sort((left, right) => right.cost - left.cost || left.index - right.index)[0]?.button;
      if (!action) {
        criusRejectedSkills.clear();
        throw new RetryLater(`No available Crius duel skill for ${tokens} tokens. Checking the turn again in 3 seconds…`, 3_000);
      }
      label = `Blood Arena: ${action.textContent.trim()}`;
    }
    const before = {
      note: document.getElementById('note')?.textContent || '',
      stamina: resource(2),
      hp: resource(0),
      actionNode: action,
    };
    setStatus(`${label}…`);
    action.click();
    const result = await waitForSettled(before);
    if (result === 'conflict') {
      if (action.dataset.go === 'duel:start') {
        reloadAfterConflict('Crius duel');
        return true;
      }
      criusRejectedSkills.add(action.dataset.go);
      nextActionAt = Date.now() + 1_000;
      setStatus(`${action.textContent.trim()} is unavailable this turn. Trying the next affordable skill…`, true);
      return true;
    }
    if (result !== 'confirmed') {
      const delay = result === 'rejected' ? 30_000 : 15_000;
      const reason = result === 'rejected' ? 'was rejected by the server' : 'timed out';
      throw new RetryLater(`Crius duel action ${reason}. Retrying in ${delay / 1000} seconds…`, delay);
    }
    criusRejectedSkills.clear();
    nextActionAt = Date.now() + settings.delaySeconds * 1000;
    return true;
  }

  async function enterHeartIfReady() {
    if (document.querySelector('.heart-hp')) return false;
    const broken = document.querySelectorAll('.progress i.shattered').length;
    const heart = document.querySelector('[data-go="heart"]');
    if (broken < 2 || !heart || heart.disabled) return false;
    const before = {
      note: document.getElementById('note')?.textContent || '',
      stamina: resource(2),
      hp: resource(0),
      actionNode: heart,
    };
    setStatus(`Two seals are broken. Entering the ${TITAN} Heart…`);
    heart.click();
    await sleep(100);
    const hyperionChoice = hyperionPreference() === 'pets' ? 'night' : 'day';
    const enter = document.querySelector(`#pop [data-go="heartGo:${TITAN === 'hyperion' ? hyperionChoice : 'go'}"]`);
    if (!enter || enter.disabled) throw Error('The Titan Heart could not be entered.');
    enter.click();
    const result = await waitForSettled(before);
    if (result === 'conflict') {
      reloadAfterConflict('Heart transition');
      return true;
    }
    if (result !== 'confirmed') throw new RetryLater('Heart transition was not confirmed. Retrying in 30 seconds…', 30_000);
    nextActionAt = Date.now() + settings.delaySeconds * 1000;
    return true;
  }

  async function handleHyperionPhase() {
    if (TITAN !== 'hyperion') return false;
    const mechanic = document.querySelector('.ttMechanic');
    const text = mechanic?.textContent || '';
    const current = /Eclipse/i.test(text) ? 'pets' : /Daylight/i.test(text) ? 'equipment' : '';
    const preferred = hyperionPreference();
    const shift = mechanic?.querySelector('[data-go="shift"]');
    if (!current || current === preferred || !shift || shift.disabled) return false;
    const before = {
      note: document.getElementById('note')?.textContent || '',
      stamina: resource(2),
      hp: resource(0),
      actionNode: shift,
    };
    setStatus(`Switching Hyperion to ${preferred === 'pets' ? 'Eclipse' : 'Daylight'}…`);
    shift.click();
    const result = await waitForSettled(before);
    if (result === 'conflict') {
      reloadAfterConflict('Hyperion phase');
      return true;
    }
    if (result !== 'confirmed') throw new RetryLater('Hyperion phase switch was not confirmed. Retrying in 15 seconds…', 15_000);
    nextActionAt = Date.now() + settings.delaySeconds * 1000;
    return true;
  }

  async function handleThemisOath() {
    const pledge = document.querySelector('[data-go="pledge"]');
    if (!pledge || pledge.disabled) return false;
    const oath = themisOath();
    const before = {
      note: document.getElementById('note')?.textContent || '',
      stamina: resource(2),
      hp: resource(0),
      actionNode: pledge,
    };
    setStatus(`Taking the ${oath[0].toUpperCase()}${oath.slice(1)} oath…`);
    pledge.click();
    await sleep(100);
    const choice = document.querySelector(`#pop [data-go="oath:${oath}"]`);
    if (!choice || choice.disabled) throw Error('The selected Divine Oath is unavailable.');
    choice.click();
    const result = await waitForSettled(before);
    if (result === 'conflict') {
      reloadAfterConflict('Divine Oath');
      return true;
    }
    if (result !== 'confirmed') throw new RetryLater('The Divine Oath was not confirmed. Retrying in 15 seconds…', 15_000);
    nextActionAt = Date.now() + settings.delaySeconds * 1000;
    return true;
  }

  async function attack() {
    let attackLabel = '';
    let tethysVent = false;
    if (TITAN === 'iapetus') {
      const mode = MODES[settings.nextMode];
      const modeButton = [...document.querySelectorAll('.ttPicks [data-go^="choose:"]')].find((button) =>
        button.dataset.go === `choose:${mode.key}` && !button.disabled,
      );
      if (!modeButton) throw Error('No usable Flesh/Bronze/Spirit reflection is available.');
      modeButton.click();
      attackLabel = mode.label;
      await sleep(100);
    } else if (TITAN === 'phoebe') {
      const heartChoices = [...document.querySelectorAll('.ttMechanic .ttPicks [data-go^="choose:"]')]
        .filter((button) => /^choose:\d+$/.test(button.dataset.go || '') && !button.disabled);
      if (heartChoices.length) {
        const choice = heartChoices.find((button) => button.classList.contains('moonlit')) || heartChoices[0];
        choice.click();
        attackLabel = `Moonlit ${choice.childNodes[0]?.textContent?.trim() || 'Heart'}`;
      } else {
        const targets = [...document.querySelectorAll('.rows [data-go^="part:"]')].filter((button) => !button.disabled);
        const choice = targets.find((button) => button.classList.contains('moonlit')) || targets[0];
        if (!choice) throw Error('No living Phoebe target is available.');
        choice.click();
        attackLabel = `Moonlit ${choice.querySelector('label')?.textContent?.trim() || 'seal'}`;
      }
      await sleep(100);
    } else if (TITAN === 'tethys') {
      const priority = [2, 3, 0, 1];
      const targets = [...document.querySelectorAll('.rows [data-go^="part:"]')].filter((button) => !button.disabled);
      const target = priority.map((index) => targets.find((button) => button.dataset.go === `part:${index}`)).find(Boolean);
      if (target) {
        target.click();
        await sleep(100);
      }
      const vent = document.querySelector('.ttMechanic [data-go="choose:vent"]');
      const normal = document.querySelector('.ttMechanic [data-go="choose:normal"]');
      tethysVent = Boolean(vent && !vent.disabled);
      const choice = tethysVent ? vent : normal;
      if (!choice || choice.disabled) throw Error('No Tethys Strike or Vent action is available.');
      choice.click();
      const pressure = document.querySelector('.ttMechanic')?.textContent?.match(/Pressure\s+(\d+)\s*\/\s*(\d+)/i);
      attackLabel = tethysVent
        ? `Vent at Pressure ${pressure?.[1] || '?'}`
        : `Strike at Pressure ${pressure?.[1] || '0'}`;
      await sleep(100);
    } else if (TITAN === 'crius') {
      const priority = [0, 1, 2, 3];
      const targets = [...document.querySelectorAll('.rows [data-go^="part:"]')].filter((button) => !button.disabled);
      const target = priority.map((index) => targets.find((button) => button.dataset.go === `part:${index}`)).find(Boolean);
      if (target) {
        target.click();
        attackLabel = target.querySelector('label')?.textContent?.trim() || 'Crius seal';
        await sleep(100);
      } else attackLabel = 'Crius Heart';
    } else if (TITAN === 'hyperion') {
      const preferred = hyperionPreference();
      const priority = [0, preferred === 'pets' ? 1 : 2];
      const targets = [...document.querySelectorAll('.rows [data-go^="part:"]')].filter((button) => !button.disabled);
      const target = priority.map((index) => targets.find((button) => button.dataset.go === `part:${index}`)).find(Boolean);
      if (target) {
        target.click();
        attackLabel = target.querySelector('label')?.textContent?.trim() || 'Hyperion seal';
        await sleep(100);
      } else attackLabel = `Hyperion Heart · ${preferred === 'pets' ? 'Eclipse' : 'Daylight'}`;
    } else if (TITAN === 'coeus') {
      const preferred = coeusPreference();
      const matchingSeal = { equipment: 0, pets: 1, hero: 2 }[preferred];
      const priority = [matchingSeal, 3];
      const targets = [...document.querySelectorAll('.rows [data-go^="part:"]')].filter((button) => !button.disabled);
      const target = priority.map((index) => targets.find((button) => button.dataset.go === `part:${index}`)).find(Boolean);
      if (target) {
        target.click();
        attackLabel = target.querySelector('label')?.textContent?.trim() || 'Coeus seal';
        await sleep(100);
      } else {
        const order = document.querySelector('.ttMechanic')?.textContent?.split('›')[0]?.trim();
        attackLabel = `Coeus Heart${order ? ` · ${order}` : ''}`;
      }
    } else if (TITAN === 'themis') {
      // Mercy minimizes every Verdict penalty; Blindfold dismisses the first
      // Verdict in the Heart. Together they make the automatic route robust.
      const priority = [1, 0];
      const targets = [...document.querySelectorAll('.rows [data-go^="part:"]')].filter((button) => !button.disabled);
      const target = priority.map((index) => targets.find((button) => button.dataset.go === `part:${index}`)).find(Boolean);
      if (target) {
        target.click();
        attackLabel = target.querySelector('label')?.textContent?.trim() || 'Themis seal';
        await sleep(100);
      } else attackLabel = 'Themis Heart';

      const verdicts = [...document.querySelectorAll('.ttMechanic .ttPicks [data-go^="choose:"]')]
        .filter((button) => !button.disabled);
      if (verdicts.length) {
        const appeal = verdicts.find((button) => button.dataset.go === 'choose:appeal');
        const verdict = appeal || verdicts
          .filter((button) => button.dataset.go !== 'choose:normal')
          .map((button, index) => ({
            button,
            index,
            penalty: Number(button.textContent?.match(/-(\d+)%/)?.[1] || Number.MAX_SAFE_INTEGER),
          }))
          .sort((left, right) => left.penalty - right.penalty || left.index - right.index)[0]?.button;
        if (!verdict) throw Error('No Themis Verdict is available.');
        verdict.click();
        attackLabel += appeal ? ' · Appeal' : ` · ${verdict.childNodes[0]?.textContent?.trim() || 'Verdict'}`;
        await sleep(100);
      }
    } else if (TITAN === 'kronos') {
      const preferred = coeusPreference();
      const sourceSeal = { hero: 0, equipment: 3, pets: 2 }[preferred];
      const priority = [...new Set([sourceSeal, 0, 1])];
      const targets = [...document.querySelectorAll('.rows [data-go^="part:"]')].filter((button) => !button.disabled);
      const target = priority.map((index) => targets.find((button) => button.dataset.go === `part:${index}`)).find(Boolean);
      if (target) {
        target.click();
        attackLabel = target.querySelector('label')?.textContent?.trim() || 'Kronos seal';
        await sleep(100);
      } else {
        const inherited = document.querySelector('.inherited h3')?.textContent?.trim();
        attackLabel = inherited || 'Kronos Heart';
      }
    } else {
      throw Error(`Titan ${TITAN || 'unknown'} is not supported yet.`);
    }

    const stamina = resource(2);
    const affordableCost = () => [...settings.costs].sort((a, b) => b - a).find((value) => {
      const button = document.querySelector(`[data-go="cost:${value}"]`);
      return value <= stamina && button && !button.disabled;
    });
    let cost = affordableCost();
    if (!cost && TITAN === 'tethys' && tethysVent) {
      const normal = document.querySelector('.ttMechanic [data-go="choose:normal"]');
      normal?.click();
      tethysVent = false;
      attackLabel = 'Strike (selected costs are below the Vent minimum)';
      await sleep(100);
      cost = affordableCost();
    }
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
    setStatus(`${attackLabel}: attacking with ${cost.toLocaleString('en-US')} stamina…`);
    button.click();
    const result = await waitForSettled(before);
    if (result === 'conflict') {
      reloadAfterConflict('Attack');
      return;
    }
    if (result === 'rejected') {
      const delay = Math.min(5 * 60_000, 30_000 * (2 ** Math.min(rejectedAttempts, 4)));
      rejectedAttempts += 1;
      throw new RetryLater(`Attack rejected by the server. Cooling down for ${Math.ceil(delay / 1000)} seconds…`, delay);
    }
    if (result !== 'confirmed') throw new RetryLater('Attack was not confirmed. Retrying in 30 seconds…', 30_000);
    rejectedAttempts = 0;
    if (TITAN === 'iapetus') settings.nextMode = (settings.nextMode + 1) % MODES.length;
    save();
    nextActionAt = Date.now() + settings.delaySeconds * 1000;
  }

  async function tick() {
    if (busy || stopped || !settings.running || Date.now() < nextActionAt) return;
    busy = true;
    try {
      if (document.querySelector('.ttDuel') && await handleCriusDuel()) return;
      if (!document.querySelector('.ttDuel')) criusRejectedSkills.clear();
      if (await handleThemisOath()) return;
      if (await enterHeartIfReady()) return;
      if (await handleHyperionPhase()) return;
      if (!document.querySelector('[data-go="attack"]')) {
        throw Error('No active Tartarus fight was found.');
      }
      if (resource(0) <= 0) await heal();
      else await attack();
    } catch (error) {
      if (error instanceof RetryLater) {
        nextActionAt = Date.now() + error.delayMs;
        setStatus(error.message, true);
        return;
      }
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
  const mechanicNote = TITAN === 'phoebe'
    ? 'Phoebe: always attacks a living moonlit seal or the moonlit Heart choice.'
    : TITAN === 'tethys'
      ? 'Tethys: breaks Abyssal Crown and Tidal Lung, then enters the Heart. Vents automatically at 3+ Pressure.'
      : TITAN === 'crius'
        ? 'Crius: breaks Horn and Gauntlet, then enters the Heart and automatically fights every Blood Arena duel.'
        : TITAN === 'hyperion'
          ? `Hyperion: uses the ${hyperionPreference() === 'pets' ? 'pet/Eclipse' : 'equipment/Daylight'} strategy and breaks Solar Diadem plus the matching weak-phase Wing.`
          : TITAN === 'coeus'
            ? `Coeus: removes the order against ${coeusPreference()} damage, then breaks Command Tablet before entering the Heart.`
            : TITAN === 'themis'
              ? `Themis: takes the ${themisOath()} oath, breaks Golden Pan of Mercy and Blindfold of Law, appeals once, then accepts the milder Verdict.`
              : TITAN === 'kronos'
                ? `Kronos: lowers ${coeusPreference()} defense and general Heart defense, then handles inherited Crius duels and the inherited Themis oath automatically.`
    : 'Iapetus: attack modes rotate Flesh → Bronze → Spirit after every confirmed attack.';
  panel.innerHTML = `<header><strong>⚔ Tartarus Auto Attack</strong><button id="tta-fold" type="button">${settings.collapsed ? '+' : '−'}</button></header><div class="tta-body"><div class="tta-actions"><button id="tta-start" type="button"></button></div><fieldset><legend>Attack timing</legend><label>Delay after each attack <input id="tta-delay" type="number" min="1" max="60" step="1" value="${settings.delaySeconds}"> seconds</label></fieldset><fieldset><legend>Attack costs</legend><div class="tta-grid">${costs}</div></fieldset><fieldset><legend>Stamina potions (priority order)</legend>${potions || '<span>No stamina potions detected.</span>'}</fieldset><p>Full HP Potions are used automatically when HP reaches zero. ${mechanicNote}</p><div id="tta-status">Ready.</div></div>`;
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
  panel.querySelector('#tta-delay').addEventListener('change', (event) => {
    settings.delaySeconds = Math.max(1, Math.min(60, Number(event.currentTarget.value) || DEFAULTS.delaySeconds));
    event.currentTarget.value = String(settings.delaySeconds);
    save();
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
