'use strict';

const {
  normalizeMonsterFarmingSettings,
  renderMonsterFarmingSettings,
} = require('./monster-farming-settings');

const EVENT_MONSTERS = Object.freeze([
  ['fernfang-goblin', 'Fernfang Goblin'],
  ['broodchain-kobold', 'Broodchain Kobold'],
  ['mossjaw-grove-troll', 'Mossjaw Grove Troll'],
  ['blightwing-drake', 'Blightwing Drake'],
  ['glassweb-spinner', 'Glassweb Spinner'],
  ['scalehide-poacher', 'Scalehide Poacher'],
  ['hollowcrest-hexer', 'Hollowcrest Hexer'],
  ['gilded-talon-enforcer', 'Gilded Talon Enforcer'],
  ['brakkul-nestbreaker', 'Brakkul, The Nestbreaker'],
  ['vessira-broodflayer', 'Vessira, The Broodflayer'],
].map(([id, name]) => Object.freeze({ id, name, defaultDamage: '1m' })));

const EVENT_DOMAIN = Object.freeze({
  id: 'dragon-realm',
  label: 'Dragon Realm Wilderness',
  path: '/active_wave.php?event=13&wave=116',
  bosses: Object.freeze([]),
  monsters: EVENT_MONSTERS,
});

function matchesUrl(url) {
  return (
    /\/active_wave\.php\/?$/i.test(url.pathname) &&
    url.searchParams.get('event') === '13' &&
    url.searchParams.get('wave') === '116'
  );
}

function normalizeSettings(value) {
  return normalizeMonsterFarmingSettings(value, EVENT_MONSTERS);
}

module.exports = Object.freeze({
  id: 'eventmobs',
  label: 'Event Mobs — Dragon Realm',
  path: EVENT_DOMAIN.path,
  visitPathnames: Object.freeze(['/battle.php']),
  defaultEnabled: false,
  defaultLoopMinutes: 30,
  maxVisitMs: 30 * 60_000,
  initialDelayMs: 5 * 60_000,
  EVENT_DOMAIN,
  EVENT_MONSTERS,
  matchesUrl,
  createDefaultSettings() {
    return normalizeSettings(null);
  },
  normalizeSettings,
  renderSettings(ctx) {
    renderMonsterFarmingSettings(ctx, [{ title: EVENT_DOMAIN.label, monsters: EVENT_MONSTERS }]);
  },
});
