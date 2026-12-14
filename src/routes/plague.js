'use strict';

function normalizeSettings(value) {
  return { rouletteEnabled: value?.rouletteEnabled === true };
}

module.exports = Object.freeze({
  id: 'plague',
  label: 'The Plague',
  menuGroup: 'events',
  path: '/event_page.php?event=14',
  defaultEnabled: false,
  defaultLoopMinutes: 30,
  maxVisitMs: 30 * 60_000,
  initialDelayMs: 30_000,
  showPotions: false,
  matchesUrl(url) {
    return /\/event_page\.php\/?$/i.test(url.pathname) && url.searchParams.get('event') === '14';
  },
  createDefaultSettings: normalizeSettings,
  normalizeSettings,
  renderSettings(ctx) {
    ctx.addSectionTitle('Venom Circuit');
    ctx.addCheckbox({
      id: 'roulette',
      label: 'Use all captured rats (roulette)',
      checked: ctx.settings.rouletteEnabled,
      onChange(checked) {
        ctx.settings = ctx.updateSettings((settings) => { settings.rouletteEnabled = checked; });
      },
    });
  },
});
