'use strict';

const { normalizeBossSettings, renderBossSettings } = require('./boss-settings');
const {
  normalizeMonsterFarmingSettings,
  renderMonsterFarmingSettings,
} = require('./monster-farming-settings');

const boss = (id, name, options = {}) => Object.freeze({
  id,
  name,
  defaultDamage: '1b',
  defaultEnabled: false,
  ...options,
});
const phasedBoss = (id, name) => boss(id, name, { phase3: true, defaultPhase3Damage: '0' });
const monster = (id, name) => Object.freeze({ id, name, defaultDamage: '1m' });

// One scheduler page for all Olympus domains; a visit walks through them in
// this order. Each domain has a herald and its god.
const OLYMPUS_DOMAINS = Object.freeze([
  Object.freeze({
    id: 'outer',
    label: 'Olympus (outer)',
    wave: 9,
    bosses: Object.freeze([
      boss('oceanus', 'Oceanus The Water Titan'),
      boss('poseidon-emperor', 'Poseidon, The Sea Emperor'),
    ]),
    monsters: Object.freeze([
      monster('dark-siren', 'Dark Siren'), monster('deep-sea-beast', 'Deep Sea Beast'),
      monster('kraken', 'Kraken'), monster('merfolk', 'Merfolk'),
      monster('scylla', 'Scylla, Devourer of Sailors'), monster('crab-king', 'The Crab King'),
      monster('triton-warrior', 'Triton Warrior'), monster('water-nymph', 'Water Nymph'),
      monster('charybdis', 'Charybdis, Living Maelstrom'),
    ]),
  }),
  Object.freeze({
    id: 'hermes',
    label: 'Hermes',
    wave: 10,
    bosses: Object.freeze([
      boss('pan', 'Pan, Wild Herald of Hermes'),
      phasedBoss('hermes', 'Hermes, Divine Herald of the Endless Road'),
    ]),
    monsters: Object.freeze([
      monster('caduceus-acolyte', 'Caduceus Acolyte'), monster('gilded-trickster', 'Gilded Trickster'),
      monster('market-shadow', 'Market Shadow'), monster('roadside-bandit', 'Roadside Bandit'),
      monster('silver-sandal-runner', 'Silver Sandal Runner'), monster('winged-courier', 'Winged Courier'),
    ]),
  }),
  Object.freeze({
    id: 'artemis',
    label: 'Artemis',
    wave: 11,
    bosses: Object.freeze([
      boss('orion', 'Orion, Eternal Hunter of Artemis'),
      phasedBoss('artemis', 'Artemis, Divine Huntress of the Moonlit Wilds'),
    ]),
    monsters: Object.freeze([
      monster('forest-nymph-archer', 'Forest Nymph Archer'), monster('lunar-wolf', 'Lunar Wolf'),
      monster('moonlit-huntress', 'Moonlit Huntress'), monster('sacred-bear', 'Sacred Bear'),
      monster('silver-stag-guardian', 'Silver Stag Guardian'), monster('twilight-tracker', 'Twilight Tracker'),
    ]),
  }),
  Object.freeze({
    id: 'poseidon',
    label: 'Poseidon',
    wave: 12,
    bosses: Object.freeze([
      boss('triton', 'Triton, Herald of the Deep Crown'),
      phasedBoss('poseidon', 'Poseidon, Sovereign of the Drowned Steps'),
    ]),
    monsters: Object.freeze([
      monster('abyssal-hoplite', 'Abyssal Hoplite'), monster('coral-gorgon', 'Coral Gorgon'),
      monster('leviathan-warden', 'Leviathan Warden'), monster('maelstrom-cavalier', 'Maelstrom Cavalier'),
      monster('tideglass-magus', 'Tideglass Magus'), monster('trenchborn-oracle', 'Trenchborn Oracle'),
    ]),
  }),
  Object.freeze({
    id: 'ares',
    label: 'Ares',
    wave: 13,
    bosses: Object.freeze([
      boss('deimos', 'Deimos, Herald of Panic'),
      phasedBoss('ares', 'Ares, Sovereign of the Red Bastion'),
    ]),
    monsters: Object.freeze([
      monster('ashen-chariot-raider', 'Ashen Chariot Raider'), monster('blood-oath-myrmidon', 'Blood-Oath Myrmidon'),
      monster('bronze-legionnaire', 'Bronze Legionnaire'), monster('fury-touched-champion', 'Fury-Touched Champion'),
      monster('spearwall-hoplite', 'Spearwall Hoplite'), monster('warhound-of-enyo', 'Warhound of Enyo'),
    ]),
  }),
  Object.freeze({
    id: 'apollo',
    label: 'Apollo',
    wave: 14,
    bosses: Object.freeze([
      boss('asclepius', 'Asclepius, Herald of Golden Mercy'),
      phasedBoss('apollo', 'Apollo, Sovereign of the Sun Basilica'),
    ]),
    monsters: Object.freeze([
      monster('basilica-exorcist', 'Basilica Exorcist'), monster('dawn-choir-acolyte', 'Dawn Choir Acolyte'),
      monster('golden-lyrist', 'Golden Lyrist'), monster('laurel-flamekeeper', 'Laurel Flamekeeper'),
      monster('radiant-python', 'Radiant Python'), monster('sun-lance-centaur', 'Sun-Lance Centaur'),
    ]),
  }),
  Object.freeze({
    id: 'athena',
    label: 'Athena',
    wave: 15,
    bosses: Object.freeze([
      boss('nike', 'Nike, Herald of Unbroken Victory'),
      phasedBoss('athena', 'Athena, Sovereign of the Ivory War Library'),
    ]),
    monsters: Object.freeze([
      monster('aegis-hoplite', 'Aegis Hoplite'), monster('bronze-automaton', 'Bronze Automaton'),
      monster('gorgon-sigil-warden', 'Gorgon-Sigil Warden'), monster('ivory-spearmaster', 'Ivory Spearmaster'),
      monster('owl-eyed-scribe', 'Owl-Eyed Scribe'), monster('strategy-shade', 'Strategy Shade'),
    ]),
  }),
  Object.freeze({
    id: 'hera',
    label: 'Hera',
    wave: 16,
    bosses: Object.freeze([
      boss('nemesis', 'Nemesis, Herald of Reckoning'),
      phasedBoss('hera', 'Hera, Sovereign of the Crown Court'),
    ]),
    monsters: Object.freeze([
      monster('argive-lion', 'Argive Lion'), monster('crowned-handmaiden', 'Crowned Handmaiden'),
      monster('oathbound-judge', 'Oathbound Judge'), monster('peacock-sentinel', 'Peacock Sentinel'),
      monster('royal-scepter-mage', 'Royal Scepter Mage'), monster('vowbreaker-shade', 'Vowbreaker Shade'),
    ]),
  }),
  Object.freeze({
    id: 'zeus',
    label: 'Zeus',
    wave: 17,
    bosses: Object.freeze([
      boss('aeolus', 'Aeolus, Herald of Bound Winds'),
      phasedBoss('zeus', 'Zeus, Sovereign of the Storm Throne'),
    ]),
    monsters: Object.freeze([
      monster('aetheric-cyclops', 'Aetheric Cyclops'), monster('lightning-hoplite', 'Lightning Hoplite'),
      monster('oracle-of-dodona', 'Oracle of Dodona'), monster('skyfire-giant', 'Skyfire Giant'),
      monster('storm-eagle', 'Storm Eagle'), monster('thundercloud-harpy', 'Thundercloud Harpy'),
    ]),
  }),
]);

const OLYMPUS_GATE = '5';
const OLYMPUS_BOSSES = Object.freeze(OLYMPUS_DOMAINS.flatMap((domain) => domain.bosses));
const OLYMPUS_MONSTERS = Object.freeze(OLYMPUS_DOMAINS.flatMap((domain) => domain.monsters));

function domainPath(domain) {
  return `/active_wave.php?gate=${OLYMPUS_GATE}&wave=${domain.wave}`;
}

function domainForUrl(url) {
  if (!/\/active_wave\.php\/?$/i.test(url.pathname) || url.searchParams.get('gate') !== OLYMPUS_GATE) {
    return null;
  }
  const wave = Number(url.searchParams.get('wave'));
  return OLYMPUS_DOMAINS.find((domain) => domain.wave === wave) || null;
}

module.exports = Object.freeze({
  id: 'olympus',
  label: 'Olympus',
  path: domainPath(OLYMPUS_DOMAINS[0]),
  visitPathnames: Object.freeze(['/battle.php', '/pvp_style_battle.php']),
  defaultLoopMinutes: 30,
  maxVisitMs: 45 * 60_000,
  initialDelayMs: 5 * 60_000,
  OLYMPUS_DOMAINS,
  OLYMPUS_BOSSES,
  OLYMPUS_MONSTERS,
  domainForUrl,
  domainPath,

  matchesUrl(url) {
    return Boolean(domainForUrl(url));
  },

  createDefaultSettings() {
    return {
      ...normalizeBossSettings(null, OLYMPUS_BOSSES),
      ...normalizeMonsterFarmingSettings(null, OLYMPUS_MONSTERS),
    };
  },

  normalizeSettings(value) {
    return {
      ...normalizeBossSettings(value, OLYMPUS_BOSSES),
      ...normalizeMonsterFarmingSettings(value, OLYMPUS_MONSTERS),
    };
  },

  renderSettings(ctx) {
    renderBossSettings(
      ctx,
      OLYMPUS_DOMAINS.map((domain) => ({ title: domain.label, bosses: domain.bosses })),
    );
    renderMonsterFarmingSettings(
      ctx,
      OLYMPUS_DOMAINS.map((domain) => ({ title: domain.label, monsters: domain.monsters })),
    );
  },
});
