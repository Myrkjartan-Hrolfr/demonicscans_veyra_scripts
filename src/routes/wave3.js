'use strict';

const { potionsOfType } = require('../core/potions');
const { normalizeBossSettings, renderBossSettings } = require('./boss-settings');
const {
  normalizeMonsterFarmingSettings,
  renderMonsterFarmingSettings,
} = require('./monster-farming-settings');

// Boss names identify the bosses on the page and must not be editable
// through persisted data.
const WAVE3_BOSSES = Object.freeze({
  skarn: Object.freeze({
    id: 'skarn',
    name: 'General Skarn the Radiant Bastion',
    aliases: Object.freeze(['Skarn, The Molten General']),
    defaultDamage: '3b',
    phase2: true,
    defaultPhase2Damage: '0',
  }),
  vessir: Object.freeze({
    id: 'vessir',
    name: 'General Vessir the Sunfang Duelist',
    aliases: Object.freeze(['Vessir, The Solar Inferna Empress']),
    defaultDamage: '3b',
    phase2: true,
    defaultPhase2Damage: '0',
  }),
  hrazz: Object.freeze({
    id: 'hrazz',
    name: 'General Hrazz the Dawnflame Oathkeeper',
    aliases: Object.freeze(['Hrazz The Dawnflame Seraph']),
    defaultDamage: '3b',
    phase2: true,
    defaultPhase2Damage: '0',
  }),
  drakzareth: Object.freeze({
    id: 'drakzareth',
    name: 'Drakzareth The Tyrant Lizard King',
    aliases: Object.freeze(['Drakzareth The Cataclysmic Half Dragon King']),
    defaultDamage: '3b',
    phase2: true,
    defaultPhase2Damage: '0',
  }),
});

const BOSS_LIST = Object.freeze(Object.values(WAVE3_BOSSES));
const WAVE1_MONSTERS = Object.freeze([
  ['goblin-skirmisher', 'Goblin Skirmisher'],
  ['goblin-slinger', 'Goblin Slinger'],
  ['hobgoblin-spearman', 'Hobgoblin Spearman'],
  ['orc-bonecrusher', 'Orc Bonecrusher'],
  ['orc-grunt', 'Orc Grunt'],
].map(([id, name]) => Object.freeze({ id, name, defaultDamage: '1m' })));
const WAVE2_MONSTERS = Object.freeze([
  ['lizardman-flamecaster', 'Lizardman Flamecaster'],
  ['lizardman-shadowclaw', 'Lizardman Shadowclaw'],
  ['troll-brawler', 'Troll Brawler'],
  ['troll-ravager', 'Troll Ravager'],
].map(([id, name]) => Object.freeze({ id, name, defaultDamage: '1m' })));
const WAVE3_STAGE_MONSTERS = Object.freeze([
  ['lizardman-bloodpriest', 'Lizardman Bloodpriest'],
  ['lizardman-dreadblade', 'Lizardman Dreadblade'],
  ['lizardman-guardian', 'Lizardman Guardian'],
  ['lizardman-juggernaut', 'Lizardman Juggernaut'],
  ['lizardman-vanguard', 'Lizardman Vanguard'],
  ['lizardman-warmage', 'Lizardman Warmage'],
].map(([id, name]) => Object.freeze({ id, name, defaultDamage: '1m' })));
const WAVE3_DOMAINS = Object.freeze([
  Object.freeze({ id: 'wave1', label: 'Grakthar — Wave 1', wave: 3, bosses: Object.freeze([]), monsters: WAVE1_MONSTERS }),
  Object.freeze({ id: 'wave2', label: 'Grakthar — Wave 2', wave: 5, bosses: Object.freeze([]), monsters: WAVE2_MONSTERS }),
  Object.freeze({ id: 'wave3', label: 'Grakthar — Wave 3', wave: 8, bosses: BOSS_LIST, monsters: WAVE3_STAGE_MONSTERS }),
]);
const WAVE3_MONSTERS = Object.freeze(WAVE3_DOMAINS.flatMap((domain) => domain.monsters));

function domainPath(domain) {
  return `/active_wave.php?gate=3&wave=${domain.wave}`;
}

function domainForUrl(url) {
  if (!/\/active_wave\.php\/?$/i.test(url.pathname) || url.searchParams.get('gate') !== '3') return null;
  const wave = Number(url.searchParams.get('wave'));
  return WAVE3_DOMAINS.find((domain) => domain.wave === wave) || null;
}

function normalizeSettings(value) {
  // useStaminaPotions is kept for wave_3_boss_manager.js and is derived from
  // the page's potion selection in finalizeRouteConfig.
  return {
    useStaminaPotions: false,
    ...normalizeBossSettings(value, BOSS_LIST),
    ...normalizeMonsterFarmingSettings(value, WAVE3_MONSTERS),
  };
}

module.exports = Object.freeze({
  id: 'wave3',
  label: 'Wave 3',
  path: '/active_wave.php?gate=3&wave=8',
  visitPathnames: Object.freeze(['/battle.php']),
  defaultLoopMinutes: 30,
  maxVisitMs: 15 * 60_000,
  initialDelayMs: 30 * 60_000,
  WAVE3_BOSSES,
  WAVE3_DOMAINS,
  WAVE3_MONSTERS,
  domainForUrl,
  domainPath,

  matchesUrl(url) {
    return Boolean(domainForUrl(url));
  },

  createDefaultSettings() {
    return normalizeSettings(null);
  },

  normalizeSettings,

  // Configs saved before per-page potions existed are migrated once.
  finalizeRouteConfig(routeConfig, savedRoute) {
    const hasPotionList = Array.isArray(savedRoute?.potions?.stamina);
    if (!hasPotionList && savedRoute?.settings?.useStaminaPotions === true) {
      routeConfig.potions.stamina = potionsOfType('stamina').map((potion) => potion.itemId);
    }
    routeConfig.settings.useStaminaPotions = routeConfig.potions.stamina.length > 0;
  },

  renderSettings(ctx) {
    renderBossSettings(ctx, [{ title: 'Bosses', bosses: BOSS_LIST }]);
    renderMonsterFarmingSettings(
      ctx,
      WAVE3_DOMAINS.map((domain) => ({ title: domain.label, monsters: domain.monsters })),
    );
  },
});
