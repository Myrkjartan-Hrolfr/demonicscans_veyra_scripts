// ==UserScript==
// @name         The Plague - Venom Circuit Auto Pull
// @namespace    veyra-local
// @version      1.0.0
// @description  Uses all captured rats in the Venom Circuit without animations and shows every reward.
// @match        *://demonicscans.org/event_page.php*
// @match        *://www.demonicscans.org/event_page.php*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';

  const page = new URL(location.href);
  if (page.searchParams.get('event') !== '14' || window.__veyraPlagueCircuitAuto) return;
  window.__veyraPlagueCircuitAuto = true;
  const managed = window.__veyraManagedEvent?.routeId === 'plague' ? window.__veyraManagedEvent : null;
  const embedded = window.__veyraEmbeddedEvents === true;

  const wheelUrl = document.querySelector('#panels')?.dataset.wheelUrl;
  if (!wheelUrl) {
    managed?.report?.('roulette', 'done', 'The Venom Circuit is not available on this page.');
    return;
  }

  const endpoint = new URL(wheelUrl, location.origin);
  const number = value => Number(value || 0).toLocaleString('en-US');
  const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
  let running = false;
  let stopRequested = false;
  let csrf = '';
  let state = null;
  let config = null;
  let results = [];
  let status = 'Ready. Start the circuit to use all captured rats.';

  const style = document.createElement('style');
  style.textContent = `
    #vp-circuit-auto{position:fixed;z-index:2147483645;left:12px;bottom:12px;width:min(410px,calc(100vw - 24px));max-height:min(82vh,760px);display:flex;flex-direction:column;overflow:hidden;border:1px solid #718763;border-radius:14px;background:#101c17;color:#edf5df;box-shadow:0 16px 48px #000c;font:13px/1.4 system-ui,sans-serif}
    #vp-circuit-auto *{box-sizing:border-box}#vp-circuit-auto header{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 13px;background:#263a2d;border-bottom:1px solid #526653}
    #vp-circuit-auto header strong{font-size:15px}#vp-circuit-auto button{border:1px solid #789067;border-radius:8px;background:#45653e;color:#fff;padding:8px 11px;font-weight:800;cursor:pointer}
    #vp-circuit-auto button:hover:not(:disabled){filter:brightness(1.12)}#vp-circuit-auto button:disabled{opacity:.42;cursor:default}#vp-circuit-auto .vp-danger{background:#713e3e;border-color:#a15b5b}
    #vp-circuit-auto .vp-muted{background:#29362e;border-color:#526653}#vp-circuit-auto .vp-body{padding:12px;overflow:auto}#vp-circuit-auto.vp-collapsed .vp-body{display:none}
    #vp-circuit-auto .vp-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}#vp-circuit-auto .vp-stat{padding:7px;border:1px solid #405442;border-radius:8px;background:#17251d;text-align:center}
    #vp-circuit-auto .vp-stat small,#vp-circuit-auto .vp-stat b{display:block}#vp-circuit-auto .vp-stat small{color:#afc2aa;font-size:10px;text-transform:uppercase}#vp-circuit-auto .vp-stat b{color:#dcff9a;font-size:17px}
    #vp-circuit-auto .vp-actions{display:flex;gap:7px;flex-wrap:wrap;margin:10px 0}#vp-circuit-auto .vp-status{min-height:38px;margin:8px 0;color:#d4e5c7;white-space:pre-wrap;overflow-wrap:anywhere}
    #vp-circuit-auto progress{display:block;width:100%;height:13px;accent-color:#a9dc73}#vp-circuit-auto .vp-loot{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin-top:10px}
    #vp-circuit-auto .vp-item{display:grid;grid-template-columns:38px minmax(0,1fr) auto;align-items:center;gap:7px;min-width:0;padding:7px;border:1px solid #405442;border-radius:9px;background:#17251d}
    #vp-circuit-auto .vp-item img{width:38px;height:38px;object-fit:contain}#vp-circuit-auto .vp-item span{min-width:0;font-size:11px;overflow-wrap:anywhere}#vp-circuit-auto .vp-item b{color:#dcff9a;font-size:14px}
    #vp-circuit-auto details{margin-top:11px;border-top:1px solid #405442;padding-top:8px}#vp-circuit-auto summary{cursor:pointer;font-weight:800}#vp-circuit-auto ol{max-height:210px;margin:8px 0 0;padding-left:34px;overflow:auto;color:#cbd9c3}
    #vp-circuit-auto .vp-note{display:block;margin-top:10px;color:#93a58e;font-size:10px}@media(max-width:520px){#vp-circuit-auto .vp-loot{grid-template-columns:1fr}}
  `;
  document.head.appendChild(style);

  const root = document.createElement('section');
  root.id = 'vp-circuit-auto';
  root.innerHTML = `
    <header><strong>🐀 Venom Circuit Auto</strong><button id="vp-fold" class="vp-muted" type="button" title="Collapse">−</button></header>
    <div class="vp-body">
      <div class="vp-summary">
        <div class="vp-stat"><small>Rats left</small><b id="vp-rats">—</b></div>
        <div class="vp-stat"><small>Pulls this run</small><b id="vp-pulls">0</b></div>
        <div class="vp-stat"><small>Total pulls</small><b id="vp-total">—</b></div>
      </div>
      <div class="vp-actions"><button id="vp-start" type="button">▶ Use all rats</button><button id="vp-stop" class="vp-danger" type="button" disabled>■ Stop</button><button id="vp-clear" class="vp-muted" type="button">Clear results</button></div>
      <progress id="vp-progress" max="1" value="0"></progress>
      <div id="vp-status" class="vp-status"></div>
      <div id="vp-loot" class="vp-loot"></div>
      <details id="vp-details"><summary>All pulls in order</summary><ol id="vp-order"></ol></details>
      <small class="vp-note">Rat pulls only. No Gems are used and milestone parcels are not opened. Animation is bypassed entirely.</small>
    </div>`;
  document.body.appendChild(root);
  if (managed || embedded) root.style.setProperty('display', 'none', 'important');

  const find = id => root.querySelector(`#${id}`);
  const startButton = find('vp-start');
  const stopButton = find('vp-stop');
  const clearButton = find('vp-clear');
  const progress = find('vp-progress');

  function item(id) {
    return config?.items?.[id] || config?.items?.[String(id)] || { name: `Item #${id}`, image: '' };
  }

  function render() {
    find('vp-rats').textContent = state ? number(state.rats) : '—';
    find('vp-pulls').textContent = number(results.length);
    find('vp-total').textContent = state ? number(state.pulls) : '—';
    find('vp-status').textContent = status;
    startButton.disabled = running;
    stopButton.disabled = !running;
    clearButton.disabled = running || results.length === 0;

    const counts = new Map();
    for (const id of results) counts.set(String(id), (counts.get(String(id)) || 0) + 1);
    const loot = find('vp-loot');
    loot.replaceChildren();
    for (const [id, count] of [...counts].sort((left, right) => right[1] - left[1] || item(left[0]).name.localeCompare(item(right[0]).name))) {
      const data = item(id);
      const card = document.createElement('div');
      card.className = 'vp-item';
      if (data.image) {
        const image = document.createElement('img');
        image.src = new URL(data.image, location.origin).href;
        image.alt = '';
        image.loading = 'lazy';
        card.appendChild(image);
      } else {
        card.appendChild(document.createElement('span'));
      }
      const label = document.createElement('span');
      label.textContent = data.name;
      const quantity = document.createElement('b');
      quantity.textContent = `×${number(count)}`;
      card.append(label, quantity);
      loot.appendChild(card);
    }

    const order = find('vp-order');
    order.replaceChildren();
    results.forEach((id, index) => {
      const row = document.createElement('li');
      row.textContent = `${index + 1}. ${item(id).name}`;
      order.appendChild(row);
    });
  }

  function sync(payload) {
    if (payload.config) config = payload.config;
    if (payload.csrf) csrf = payload.csrf;
    if (payload.state) state = payload.state;
  }

  async function loadState() {
    const response = await fetch(endpoint, { cache: 'no-store', credentials: 'same-origin' });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.message || 'The Venom Circuit is unavailable.');
    sync(payload);
  }

  async function pull(quantity) {
    const body = new URLSearchParams({ csrf, version: state.v, action: 'rat' });
    if (quantity > 1) body.set('quantity', String(quantity));
    const response = await fetch(endpoint, { method: 'POST', body, credentials: 'same-origin' });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.message || 'The pull could not be completed.');
    sync(payload);
    if (!Array.isArray(payload.result) || payload.result.length !== quantity) {
      throw new Error(`The server confirmed the pull but returned ${payload.result?.length || 0} of ${quantity} rewards.`);
    }
    results.push(...payload.result);
  }

  function updateNativeDisplay() {
    const wallet = document.querySelector('#reward-wheel .rw-wallet');
    if (wallet && state) wallet.textContent = `${state.rats} rats  ·  ${state.gems} Gems`;
    const total = document.querySelector('#reward-wheel .rw-lead strong');
    if (total && state) total.textContent = state.pulls;
    const purse = document.querySelector('#rat-purse');
    if (purse && state) purse.textContent = `Your purse: ${state.rats} captured rats`;
  }

  async function runAll() {
    if (running) return;
    running = true;
    stopRequested = false;
    results = [];
    let planned = 0;
    try {
      status = 'Loading current rat balance…';
      render();
      await loadState();
      const price = Math.max(1, Number(config?.price || 1));
      planned = Math.floor(Number(state.rats || 0) / price);
      progress.max = Math.max(1, planned);
      progress.value = 0;
      if (planned === 0) {
        status = `No rats available for a pull. ${number(state.rats)} rat${state.rats === 1 ? '' : 's'} left.`;
        managed?.report?.('roulette', 'done', status);
        return;
      }
      if (!managed && !confirm(`Use all ${number(state.rats)} captured rats for ${number(planned)} Venom Circuit pulls?`)) {
        status = 'Cancelled. No rats were used.';
        return;
      }

      while (!stopRequested && Number(state.rats || 0) >= price) {
        const remainingPulls = Math.floor(Number(state.rats) / price);
        const quantity = remainingPulls >= 10 ? 10 : 1;
        status = `Pulling without animation… ${number(results.length)} of ${number(planned)} complete.`;
        render();
        await pull(quantity);
        progress.value = results.length;
        updateNativeDisplay();
        render();
        await sleep(80);
      }
      status = stopRequested
        ? `Stopped after ${number(results.length)} pulls. ${number(state.rats)} rats remain.`
        : `Complete: ${number(results.length)} rewards collected. No usable rats remain.`;
      if (!stopRequested) managed?.report?.('roulette', 'done', status);
    } catch (error) {
      status = `Stopped: ${error.message}`;
      managed?.report?.('roulette', 'error', status);
      try { await loadState(); updateNativeDisplay(); } catch (_) {}
    } finally {
      running = false;
      render();
    }
  }

  find('vp-fold').addEventListener('click', () => {
    root.classList.toggle('vp-collapsed');
    find('vp-fold').textContent = root.classList.contains('vp-collapsed') ? '+' : '−';
  });
  startButton.addEventListener('click', runAll);
  stopButton.addEventListener('click', () => {
    stopRequested = true;
    status = 'Stop requested. The current request will still be collected.';
    render();
  });
  clearButton.addEventListener('click', () => {
    results = [];
    progress.value = 0;
    status = 'Results cleared.';
    render();
  });

  render();
  loadState().then(() => render()).catch(error => {
    status = error.message;
    render();
  });
  if (managed?.settings?.rouletteEnabled) {
    managed.report?.('roulette', 'working', 'Starting the Venom Circuit…');
    runAll();
  }
})();
