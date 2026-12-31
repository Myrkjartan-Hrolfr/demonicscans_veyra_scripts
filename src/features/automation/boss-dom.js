'use strict';

// Reads the boss hub (active_wave.php) and battle page (battle.php) into the
// plain objects boss-logic.js works with. Null safe throughout.

const { parseFraction, parseGameNumber } = require('../../core/numbers');

const SELECTORS = Object.freeze({
  summonCard: '.auto-summon-card',
  summonName: '.auto-summon-name',
  summonLink: 'a[href*="battle.php"]',
  monsterCard: '.monster-card[data-monster-id]',
  monsterContainer: '.monster-container',
  battleJoin: '#join-battle',
  battleCard: '.battle-card.monster-card[data-monster-id]',
  battleTitle: '.battle-card.monster-card .card-title',
  monsterImage: '#monsterImage',
  activeDamagePhase: '.monster-hp-wrap--gold',
  playerHp: '#pHpText',
  playerDamage: '#yourDamageValue',
  phaseDamageChip: '.phase-loot-section .chip',
  phaseDuel: 'a[href*="pvp_style_battle.php"][href*="source=monster_phase"]',
});

function attr(element, name) {
  const value = element?.getAttribute?.(name);
  return value === null || value === undefined ? '' : String(value);
}

function monsterIdFromHref(href, base = 'https://demonicscans.org') {
  if (!href) return '';
  try {
    const url = new URL(href, base);
    return String(url.searchParams.get('id') || url.searchParams.get('monster_id') || '').trim();
  } catch {
    return '';
  }
}

function readSummons(doc) {
  const summons = [];
  for (const card of doc?.querySelectorAll?.(SELECTORS.summonCard) || []) {
    const name = String(card.querySelector?.(SELECTORS.summonName)?.textContent || '').trim();
    if (!name) continue;
    const link = card.querySelector?.(SELECTORS.summonLink);
    summons.push({
      name,
      alive: attr(card, 'data-alive') === '1',
      monsterId: monsterIdFromHref(attr(link, 'href')),
    });
  }
  return summons;
}

function joinedFlag(value) {
  if (value === '1') return true;
  if (value === '0') return false;
  return null;
}

function readMonsterCards(doc) {
  const cards = [];
  for (const card of doc?.querySelectorAll?.(SELECTORS.monsterCard) || []) {
    const monsterId = attr(card, 'data-monster-id').trim();
    if (!monsterId) continue;
    const expire = Number(attr(card, 'data-expire'));
    cards.push({
      monsterId,
      name: attr(card, 'data-name') || String(card.querySelector?.('h3')?.textContent || '').trim(),
      dead: attr(card, 'data-dead') === '1',
      joined: joinedFlag(attr(card, 'data-joined')),
      userDamage: parseGameNumber(attr(card, 'data-userdmg')),
      expire: attr(card, 'data-expire') && Number.isFinite(expire) ? expire : null,
    });
  }
  return cards;
}

function hasBossList(doc) {
  return Boolean(
    doc?.querySelector?.(SELECTORS.monsterContainer) ||
      (doc?.querySelectorAll?.(SELECTORS.summonCard) || []).length > 0,
  );
}

// The monster id of the open battle; '' when the sources disagree.
function battleMonsterId(url, doc) {
  const ids = [
    url?.searchParams?.get('id') || url?.searchParams?.get('monster_id') || '',
    attr(doc?.querySelector?.(SELECTORS.battleCard), 'data-monster-id'),
  ]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  if (ids.length === 0) return '';
  return new Set(ids).size === 1 ? ids[0] : '';
}

function findBattleJoinControl(doc) {
  return doc?.querySelector?.(SELECTORS.battleJoin) || null;
}

function readPlayerHealth(doc) {
  return parseFraction(doc?.querySelector?.(SELECTORS.playerHp)?.textContent);
}

function readPlayerDamage(doc) {
  return parseGameNumber(doc?.querySelector?.(SELECTORS.playerDamage)?.textContent);
}

function isDeadBattle(doc) {
  const card = doc?.querySelector?.('.battle-card.monster-card') || null;
  if (!card) return false;
  const hpSources = [
    card.querySelector?.('#hpText'),
    card.querySelector?.('.hp-text'),
    card.querySelector?.('.card-sub'),
  ];
  for (const source of hpSources) {
    const hp = parseFraction(source?.textContent);
    if (hp?.current === 0) return true;
  }
  if (card.querySelector?.('.monster_image.grayscale, .monster-img.grayscale')) return true;
  const cardText = String(card.textContent || '').replace(/\s+/g, ' ').toLowerCase();
  return /\bmonster (?:is )?(?:dead|defeated)\b|\bbattle (?:has )?ended\b/.test(cardText);
}

function readPhaseDamage(doc, phase) {
  const labeled = new Set();
  const unlabeled = new Set();
  for (const chip of doc?.querySelectorAll?.(SELECTORS.phaseDamageChip) || []) {
    const match = String(chip?.textContent || '').match(/Phase\s*(\d+)?\s*DMG\s*:\s*([\d.,]+\s*[kmbtq]?)/i);
    if (!match) continue;
    const value = parseGameNumber(match[2]);
    if (value === null) continue;
    const heading = chip.closest?.('.phase-loot-section')?.querySelector?.('.phase-loot-head')?.textContent;
    const number = match[1] || heading?.match(/Phase\s*(\d+)/i)?.[1];
    if (Number(number) === phase) labeled.add(value);
    else if (!number && phase !== 1) unlabeled.add(value);
  }
  // Several different unlabelled chips cannot reliably identify a phase.
  const values = labeled.size ? labeled : unlabeled;
  return values.size === 1 ? [...values][0] : null;
}

function readActualPhaseOneDamage(doc, phase) {
  const total = readPlayerDamage(doc);
  const first = readPhaseDamage(doc, 1);
  if (first !== null && (total === null || first <= total)) return first;
  if (total === null) return null;
  const current = readPhaseDamage(doc, phase);
  return current !== null && current <= total ? total - current : null;
}

function findPhaseDuelControl(doc, base = 'https://demonicscans.org') {
  const element = doc?.querySelector?.(SELECTORS.phaseDuel) || null;
  const href = attr(element, 'href');
  if (!element || !href) return null;
  try {
    const url = new URL(href, base);
    const activeId = String(url.searchParams.get('active_id') || '').trim();
    if (
      !/\/pvp_style_battle\.php\/?$/i.test(url.pathname) ||
      url.searchParams.get('source') !== 'monster_phase' ||
      !activeId
    ) {
      return null;
    }
    return { element, href: `${url.pathname}${url.search}`, activeId };
  } catch {
    return null;
  }
}

function monsterImageSource(doc) {
  return attr(doc?.querySelector?.(SELECTORS.monsterImage), 'src').trim();
}

function isAscendedBattle(doc, previousImage = '') {
  const title = String(doc?.querySelector?.(SELECTORS.battleTitle)?.textContent || '').toLowerCase();
  const image = monsterImageSource(doc);
  const normalizedImage = image.toLowerCase();
  return Boolean(
    doc?.querySelector?.(SELECTORS.activeDamagePhase) ||
    title.includes('ascended') ||
    normalizedImage.includes('ascended pve') ||
    (previousImage && image && image !== previousImage)
  );
}

function setCookie(doc, name, value, days = 30) {
  try {
    doc.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${days * 86_400}; Path=/; SameSite=Lax`;
    return true;
  } catch {
    return false;
  }
}

function readCookieText(doc) {
  try {
    return String(doc?.cookie || '');
  } catch {
    return '';
  }
}

module.exports = {
  SELECTORS,
  battleMonsterId,
  findBattleJoinControl,
  findPhaseDuelControl,
  hasBossList,
  isAscendedBattle,
  monsterImageSource,
  monsterIdFromHref,
  readCookieText,
  readActualPhaseOneDamage,
  readMonsterCards,
  readPhaseDamage,
  readPlayerDamage,
  readPlayerHealth,
  isDeadBattle,
  readSummons,
  setCookie,
};
