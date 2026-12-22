'use strict';

const { COMMAND_KEY, normalizeVisit, publishWorkerStatus } = require('../../core/protocol');
const { CONFIG_KEY, normalizeConfig } = require('../../scheduler/config');
const { getRoute } = require('../../routes');

const EXPEDITION_SETTINGS_KEY = 'veyra:expedition-auto:settings:v1';
const INDEPENDENT_ROUTE_CONFIG_KEYS = Object.freeze({
  dragonrealm: 'veyra:orchestrator:route:dragonrealm:v1',
  plague: 'veyra:orchestrator:route:plague:v1',
});

function stablesOpener(doc) {
  return doc.querySelector('#hotspots [data-location="stables"]')
    || doc.querySelector('[role="button"][data-location="stables"]')
    || doc.querySelector('[tabindex][data-location="stables"]');
}

function createEventWorker(ctx, routeId) {
  const { win, doc, store } = ctx;
  const runtime = {
    interval: 0,
    visitId: '',
    moduleStates: {},
    stopped: false,
    dragoncallAttempts: 0,
    gachaWindowOpened: false,
    caravanWindowOpened: false,
    caravanOpenAttempts: 0,
    caravanRetryAt: 0,
    expeditionWindowOpened: false,
    settledAt: 0,
  };

  function command() {
    const value = normalizeVisit(store.read(COMMAND_KEY), () => true);
    return value?.taskId === routeId ? value : null;
  }

  function publish(state, safeToLeave, message, visitId = runtime.visitId, hint = null) {
    publishWorkerStatus(store, routeId, {
      visitId,
      workerId: `${routeId}-event-worker`,
      state,
      safeToLeave,
      message,
      retryAt: hint?.retryAt || 0,
      note: hint?.note || '',
    });
  }

  function settings() {
    const shared = normalizeConfig(store.read(CONFIG_KEY)).routes[routeId]?.settings || {};
    const savedRoute = store.read(INDEPENDENT_ROUTE_CONFIG_KEYS[routeId]);
    const selected = savedRoute?.settings && typeof savedRoute.settings === 'object'
      ? savedRoute.settings
      : shared;
    return getRoute(routeId)?.normalizeSettings?.(selected) || selected;
  }

  function selectedModules(value) {
    if (routeId === 'dragonrealm') {
      return [value.expeditionEnabled && 'expedition', value.gachaEnabled && 'gacha', value.caravanEnabled && 'caravan'].filter(Boolean);
    }
    return value.rouletteEnabled ? ['roulette'] : [];
  }

  function configureManagedMode(visit) {
    const value = settings();
    runtime.visitId = visit.visitId;
    runtime.moduleStates = {};
    runtime.dragoncallAttempts = 0;
    runtime.gachaWindowOpened = false;
    runtime.caravanWindowOpened = false;
    runtime.caravanOpenAttempts = 0;
    runtime.caravanRetryAt = 0;
    runtime.expeditionWindowOpened = false;
    runtime.settledAt = 0;
    if (routeId === 'dragonrealm') {
      try {
        const previous = JSON.parse(win.localStorage.getItem(EXPEDITION_SETTINGS_KEY) || 'null') || {};
        win.localStorage.setItem(EXPEDITION_SETTINGS_KEY, JSON.stringify({ ...previous, ...value, enabled: value.expeditionEnabled === true, collapsed: true }));
      } catch {}
    }
    win.__veyraManagedEvent = {
      routeId,
      visitId: visit.visitId,
      settings: value,
      isModuleSettled(moduleId) {
        return ['done', 'error'].includes(runtime.moduleStates[moduleId]?.state);
      },
      report(moduleId, state, message, details = null) {
        if (runtime.visitId !== visit.visitId) return;
        runtime.moduleStates[moduleId] = { state, message: String(message || '') };
        if (moduleId === 'caravan') runtime.caravanRetryAt = Number(details?.retryAt) || 0;
        evaluate(visit, value);
      },
    };
  }

  function evaluate(visit, value = settings()) {
    const modules = selectedModules(value);
    if (!modules.length) {
      publish('done', true, 'No event automation is enabled.', visit.visitId);
      return;
    }
    const states = modules.map((id) => runtime.moduleStates[id]);
    const active = states.find((entry) => entry && entry.state === 'working');
    if (active) return publish('working', false, active.message || 'Event automation is working…', visit.visitId);
    if (states.every((entry) => entry && ['done', 'error'].includes(entry.state))) {
      const requiredWindowMissing = routeId === 'dragonrealm' && (
        (value.gachaEnabled && !runtime.gachaWindowOpened)
        || (value.caravanEnabled && runtime.moduleStates.caravan?.state !== 'error' && !runtime.caravanWindowOpened)
        || (value.expeditionEnabled && !runtime.expeditionWindowOpened)
      );
      if (requiredWindowMissing) {
        runtime.settledAt = 0;
        return publish('working', false, 'Opening the selected Dragon Realm window…', visit.visitId);
      }
      if (!runtime.settledAt) runtime.settledAt = Date.now();
      if (Date.now() - runtime.settledAt < 1_500) {
        return publish('working', false, 'Finishing the Dragon Realm event visit…', visit.visitId);
      }
      const failures = states.filter((entry) => entry.state === 'error');
      const message = failures.length ? failures.map((entry) => entry.message).join(' · ') : 'Event automation completed.';
      const retryAt = runtime.caravanRetryAt > Date.now() ? runtime.caravanRetryAt : 0;
      return publish(failures.length ? 'error' : 'done', true, message, visit.visitId, retryAt ? {
        retryAt,
        note: 'Second caravan becomes available',
      } : null);
    }
    publish('working', false, 'Preparing event automation…', visit.visitId);
  }

  function openDragoncallIfNeeded() {
    if (doc.querySelector('#ecDialog[open]')) runtime.gachaWindowOpened = true;
    if (routeId !== 'dragonrealm' || !settings().gachaEnabled || doc.querySelector('#ecDialogBody form')) return;
    if (['done', 'error'].includes(runtime.moduleStates.gacha?.state)) return;
    const candidate = [...doc.querySelectorAll('button, a, [role="button"], [data-location]')].find((element) =>
      /dragoncall\s+summoning/i.test(element.textContent || element.getAttribute?.('aria-label') || element.getAttribute?.('title') || ''),
    );
    if (candidate) {
      runtime.dragoncallAttempts += 1;
      candidate.click?.();
    } else runtime.dragoncallAttempts += 1;
    if (runtime.dragoncallAttempts >= 15 && runtime.moduleStates.gacha?.state !== 'done') {
      runtime.gachaWindowOpened = true;
      runtime.moduleStates.gacha = { state: 'done', message: 'Dragoncall Summoning is not available.' };
    }
  }

  function openExpeditionsIfNeeded() {
    if (doc.querySelector('iframe.hunt-frame')) runtime.expeditionWindowOpened = true;
    if (routeId !== 'dragonrealm' || !settings().expeditionEnabled) return;
    if (settings().gachaEnabled && !['done', 'error'].includes(runtime.moduleStates.gacha?.state)) return;
    if (settings().caravanEnabled && !['done', 'error'].includes(runtime.moduleStates.caravan?.state)) return;
    if (['done', 'error'].includes(runtime.moduleStates.expedition?.state)) return;
    if (doc.querySelector('iframe.hunt-frame')) return;
    doc.getElementById('public-expeditions')?.click?.();
  }

  function openCaravanIfNeeded() {
    if (doc.querySelector('.sc-service.sc-view-caravan')) runtime.caravanWindowOpened = true;
    if (routeId !== 'dragonrealm' || !settings().caravanEnabled) return;
    if (settings().gachaEnabled && !['done', 'error'].includes(runtime.moduleStates.gacha?.state)) return;
    if (['done', 'error'].includes(runtime.moduleStates.caravan?.state)) return;
    if (doc.querySelector('.sc-service.sc-view-caravan')) return;
    const gachaDialog = doc.querySelector('#ecDialog[open]');
    if (gachaDialog) {
      doc.getElementById('ecClose')?.click?.();
      if (gachaDialog.open && typeof gachaDialog.close === 'function') gachaDialog.close();
    }
    const candidate = stablesOpener(doc);
    if (candidate) {
      runtime.caravanOpenAttempts += 1;
      candidate.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      candidate.click?.();
    } else {
      doc.getElementById('location-list')?.click?.();
      const choice = [...doc.querySelectorAll('.location-choice')].find((item) => /Stables\s*&\s*Caravans/i.test(item.textContent || ''));
      choice?.click?.();
      runtime.caravanOpenAttempts += 1;
    }
    if (runtime.caravanOpenAttempts >= 15 && !doc.querySelector('.sc-service.sc-view-caravan')) {
      runtime.caravanWindowOpened = true;
      runtime.moduleStates.caravan = { state: 'error', message: 'Stables & Caravans could not be opened.' };
    }
  }

  function tick() {
    if (runtime.stopped) return;
    const visit = command();
    if (!visit) {
      runtime.visitId = '';
      delete win.__veyraManagedEvent;
      return;
    }
    if (visit.visitId !== runtime.visitId) configureManagedMode(visit);
    if (visit.phase === 'draining') {
      publish('done', true, 'Event visit stopped at the scheduler deadline.', visit.visitId);
      return;
    }
    openDragoncallIfNeeded();
    openCaravanIfNeeded();
    openExpeditionsIfNeeded();
    evaluate(visit);
  }

  runtime.interval = win.setInterval(tick, 1_000);
  tick();
  return () => {
    runtime.stopped = true;
    win.clearInterval(runtime.interval);
    if (win.__veyraManagedEvent?.routeId === routeId) delete win.__veyraManagedEvent;
  };
}

function feature(routeId, eventNumber) {
  return Object.freeze({
    id: `${routeId}-worker`,
    group: 'Event automation',
    settings: [],
    matches(url) {
      return /\/event_(?:page|hunt)\.php\/?$/i.test(url.pathname) && url.searchParams.get('event') === eventNumber;
    },
    run(ctx) {
      return createEventWorker(ctx, routeId);
    },
  });
}

module.exports = Object.freeze([
  feature('dragonrealm', '13'),
  feature('plague', '14'),
]);
