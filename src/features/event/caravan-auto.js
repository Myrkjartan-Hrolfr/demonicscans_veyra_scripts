'use strict';

const MOUNT_NAMES = Object.freeze({
  foot: 'Travel on foot',
  horse: 'Sanctuary Riding Horse',
  buffalo: 'Sanctuary Pack Buffalo',
});
const STATE_KEY = 'veyra:dragonrealm:caravan:v1';
const ARRIVAL_MARGIN_MS = 60_000;

function parseNumber(value) {
  const text = String(value || '').replace(/[^\d.,-]/g, '');
  if (!text) return Number.NaN;
  const sign = text.startsWith('-') ? -1 : 1;
  const digits = text.replace(/-/g, '').replace(/[.,]/g, '');
  return sign * Number(digits);
}

function submit(form) {
  if (!form) return false;
  const button = form.querySelector('button[type="submit"], button:not([type])');
  if (!button || button.disabled) return false;
  if (typeof form.requestSubmit === 'function') form.requestSubmit(button);
  else button.click();
  return true;
}

function remainingTravelMs(text) {
  const match = String(text || '').match(/(?:(\d+)h\s*)?(?:(\d+)m\s*)?(\d+)s\s+until arrival/i);
  if (!match) return 0;
  return ((Number(match[1]) || 0) * 3600 + (Number(match[2]) || 0) * 60 + Number(match[3])) * 1000;
}

function journeyUsage(text) {
  const source = String(text || '');
  const fraction = source.match(/(\d+)\s*\/\s*(\d+)\s+journeys used today/i);
  if (fraction) return { used: Number(fraction[1]), limit: Number(fraction[2]) };
  const shared = source.match(/(\d+)\s+journeys per day;\s*(\d+)\s+used today/i);
  return shared ? { used: Number(shared[2]), limit: Number(shared[1]) } : null;
}

function stablesOpener(doc) {
  return doc.querySelector('#hotspots [data-location="stables"]')
    || doc.querySelector('[role="button"][data-location="stables"]')
    || doc.querySelector('[tabindex][data-location="stables"]');
}

module.exports = Object.freeze({
  id: 'dragonrealm-caravan-auto',
  group: 'Dragon Realm event',
  settings: [],
  matches(url) {
    return /\/event_page\.php\/?$/i.test(url.pathname) && url.searchParams.get('event') === '13';
  },
  run(ctx) {
    const { win, doc } = ctx;
    let stopped = false;
    let busyUntil = 0;
    let lastAction = '';
    let openAttempts = 0;

    function managed() {
      const value = win.__veyraManagedEvent;
      return value?.routeId === 'dragonrealm' && value.settings?.caravanEnabled ? value : null;
    }

    function report(state, message, details = null) {
      managed()?.report?.('caravan', state, message, details);
    }

    function readState() {
      try {
        const value = JSON.parse(win.localStorage.getItem(STATE_KEY) || 'null');
        return value && typeof value === 'object' ? value : {};
      } catch { return {}; }
    }

    function saveDeparture(panel) {
      const remaining = remainingTravelMs(panel.querySelector('.sc-countdown')?.textContent);
      if (!remaining) return readState();
      const usage = journeyUsage(panel.textContent);
      const value = {
        retryAt: Date.now() + remaining + ARRIVAL_MARGIN_MS,
        journeysUsed: usage?.used || readState().journeysUsed || 1,
        journeyLimit: usage?.limit || readState().journeyLimit || 2,
      };
      try { win.localStorage.setItem(STATE_KEY, JSON.stringify(value)); } catch {}
      return value;
    }

    function closeCaravanPanel(panel) {
      const dialog = panel?.closest?.('dialog') || doc.getElementById('destination');
      const returnButton = dialog?.querySelector?.('#return, .return');
      const closeButton = dialog?.querySelector?.('#close, .close');
      if (returnButton && !returnButton.disabled) returnButton.click();
      else if (closeButton && !closeButton.disabled) closeButton.click();
      else if (dialog?.open && typeof dialog.close === 'function') dialog.close();
    }

    function act(key, form, prepare) {
      const now = Date.now();
      if (now < busyUntil || (key === lastAction && now < busyUntil + 4_000)) return;
      prepare?.();
      if (!submit(form)) return;
      lastAction = key;
      busyUntil = now + 1_500;
      report('working', 'Trade caravan request submitted…');
    }

    function tick() {
      const control = managed();
      if (stopped || !control) return;
      // Once this module has reported done/error for the current managed
      // visit, leave the event UI alone. In particular, do not reopen the
      // Stables after the worker has moved on to the expedition iframe.
      if (control.isModuleSettled?.('caravan')) return;
      if (control.settings.gachaEnabled && !control.isModuleSettled?.('gacha')) return;
      const panel = doc.querySelector('.sc-service.sc-view-caravan');
      if (!panel) {
        // The first generic [data-location="stables"] node is a decorative
        // SVG lift with pointer-events disabled. Desktop sometimes recovered
        // through the location dialog, while mobile kept clicking that inert
        // layer. Select only the actual keyboard/click hotspot.
        const opener = stablesOpener(doc);
        if (Date.now() >= busyUntil) {
          const gachaDialog = doc.querySelector('#ecDialog[open]');
          doc.getElementById('ecClose')?.click?.();
          if (gachaDialog?.open && typeof gachaDialog.close === 'function') gachaDialog.close();
          if (opener) {
            opener.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            opener.click?.();
          } else {
            doc.getElementById('location-list')?.click?.();
            [...doc.querySelectorAll('.location-choice')].find((item) => /Stables\s*&\s*Caravans/i.test(item.textContent || ''))?.click?.();
          }
          openAttempts += 1;
          busyUntil = Date.now() + 1_500;
        }
        if (openAttempts >= 15) return report('error', 'Stables & Caravans could not be opened.');
        return report('working', 'Opening Stables & Caravans…');
      }
      openAttempts = 0;

      if (panel.querySelector('.sc-journey') || /CARAVAN IN TRANSIT/i.test(panel.textContent || '')) {
        const state = saveDeparture(panel);
        const anotherJourney = state.journeysUsed < state.journeyLimit && state.retryAt > Date.now();
        closeCaravanPanel(panel);
        return report('done', 'Trade caravan departed.', anotherJourney ? { retryAt: state.retryAt } : null);
      }

      const usage = journeyUsage(panel.textContent);
      if (usage?.used >= usage?.limit) {
        closeCaravanPanel(panel);
        return report('done', 'All caravan journeys for today have been used.');
      }
      if (usage && usage.used < usage.limit) {
        // Availability shown by the live panel is authoritative. A missing or
        // expired travel countdown must never suppress the remaining journey.
        const state = readState();
        if (state.retryAt) {
          try { win.localStorage.setItem(STATE_KEY, JSON.stringify({ ...state, retryAt: 0, journeysUsed: usage.used, journeyLimit: usage.limit })); } catch {}
        }
      }

      const mountCards = [...panel.querySelectorAll('.sc-mount-card')];
      if (mountCards.length) {
        const mountName = MOUNT_NAMES[managed().settings.caravanMount] || MOUNT_NAMES.buffalo;
        const card = mountCards.find((entry) => entry.querySelector('h3')?.textContent.trim() === mountName);
        if (!card) return report('error', `${mountName} is not available.`);
        act(`mount:${mountName}`, card.querySelector('form'));
        return report('working', `Selecting ${mountName}…`);
      }

      const cargo = panel.querySelector('.sc-cargo-hold');
      if (cargo) {
        const routes = [...panel.querySelectorAll('.sc-route')];
        const route = routes.find((entry) => {
          const profit = [...entry.querySelectorAll('p')].find((item) => /Expected profit:/i.test(item.textContent || ''));
          return profit && parseNumber(profit.textContent) > 0 && entry.querySelector('form');
        });
        if (!route) return report('error', 'No profitable caravan destination is available.');
        const name = route.querySelector('h3')?.textContent.trim() || 'destination';
        act(`route:${name}`, route.querySelector('form'));
        return report('working', `Departing for ${name}…`);
      }

      const goods = [...panel.querySelectorAll('.sc-good')].map((card, index) => ({
        card,
        index,
        price: parseNumber(card.querySelector('.sc-price')?.textContent),
      })).filter((item) => Number.isFinite(item.price) && item.card.querySelector('form input[name="quantity"]'));
      if (!goods.length) return report('done', 'No caravan cargo can be loaded.');
      goods.sort((a, b) => a.price - b.price || a.index - b.index);
      const choice = goods[0];
      const input = choice.card.querySelector('input[name="quantity"]');
      const maximum = Number(input.max);
      if (!Number.isFinite(maximum) || maximum <= 0) return report('done', 'The selected mount has no cargo room.');
      const name = choice.card.querySelector('h3')?.textContent.trim() || 'cargo';
      act(`cargo:${name}:${maximum}`, choice.card.querySelector('form'), () => {
        input.value = String(maximum);
        input.dispatchEvent(new win.Event('input', { bubbles: true }));
        input.dispatchEvent(new win.Event('change', { bubbles: true }));
      });
      report('working', `Loading ${maximum} ${name}…`);
    }

    const interval = win.setInterval(tick, 500);
    tick();
    return () => { stopped = true; win.clearInterval(interval); };
  },
  _test: { journeyUsage, parseNumber, remainingTravelMs, stablesOpener },
});
