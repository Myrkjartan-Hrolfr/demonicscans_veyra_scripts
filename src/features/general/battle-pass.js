'use strict';

// From veyra-hud ui-improvements (Battle Pass): scrolls the reward tracks to
// the highest reached level and keeps the free/premium tracks scrolled
// together. Changes: only runs on battle_pass.php (the original ran on every
// page), syncing works even when no level is reached yet, and a track
// without the target card no longer stops the others.

const { textOf } = require('./dom');
const { sleep } = require('../../core/time');

const SCROLL_DELAY_MS = 1_300;

function parseNumber(text) {
  const match = String(text ?? '').replace(/,/g, '').match(/\d+/);
  return match ? Number(match[0]) : null;
}

function parseRemainingSeconds(text) {
  const source = String(text ?? '').toLowerCase();
  const units = { d: 86_400, h: 3_600, m: 60, s: 1 };
  let seconds = 0;
  let found = false;
  for (const match of source.matchAll(/(\d+)\s*([dhms])\b/g)) {
    seconds += Number(match[1]) * units[match[2]];
    found = true;
  }
  return found ? seconds : null;
}

function dailyQuestForecast({ totalPoints, totalLevels, pointsPerLevel, questPoints, completedQuests, remainingSeconds }) {
  const points = (questPoints || []).filter((value) => Number.isFinite(value) && value > 0);
  if (![totalPoints, totalLevels, pointsPerLevel, remainingSeconds].every(Number.isFinite) || !points.length) return null;
  const pointsPerQuest = points.reduce((sum, value) => sum + value, 0) / points.length;
  const pointsMissing = Math.max(0, totalLevels * pointsPerLevel - totalPoints);
  const questsNeeded = Math.ceil(pointsMissing / pointsPerQuest);
  const incompleteToday = Math.max(0, points.length - (completedQuests || 0));
  const futureFullDays = Math.max(0, Math.floor(remainingSeconds / 86_400));
  return {
    questsRemaining: incompleteToday + futureFullDays * points.length,
    questsNeeded,
    pointsMissing,
    pointsPerQuest,
  };
}

// badgeGroups: for every element that has a "Reached" badge, the texts of all
// badges in it, e.g. [['L12', 'Reached'], ['L13', 'Reached']] -> 13.
function highestReachedLevel(badgeGroups) {
  let highest = null;
  for (const texts of badgeGroups || []) {
    const normalized = (texts || []).map((text) => String(text ?? '').trim());
    if (!normalized.some((text) => /^reached$/i.test(text))) continue;
    for (const text of normalized) {
      const match = text.match(/^L(\d+)$/i);
      if (match) highest = Math.max(highest ?? 0, Number(match[1]));
    }
  }
  return highest;
}

// Horizontal offset that centres a card in its scroll container.
function centeredScrollLeft(cardOffsetLeft, cardWidth, containerWidth) {
  return Math.max(0, Math.round(cardOffsetLeft - containerWidth / 2 + cardWidth / 2));
}

function readBadgeGroups(doc) {
  const parents = new Set();
  for (const badge of doc.querySelectorAll?.('.lvl-badge') || []) {
    if (/^reached$/i.test(textOf(badge)) && badge.parentElement) parents.add(badge.parentElement);
  }
  return [...parents].map((parent) => [...parent.querySelectorAll('.lvl-badge')].map(textOf));
}

function scrollToLevel(doc, level) {
  for (const container of doc.querySelectorAll?.('.bp-scroll') || []) {
    const card = [...container.querySelectorAll('.level-card')].find(
      (candidate) => textOf(candidate.querySelector('.lvl-top .lvl-badge')) === `L${level}`,
    );
    if (!card) continue;
    const left = centeredScrollLeft(card.offsetLeft, card.clientWidth, container.clientWidth);
    if (typeof container.scrollTo === 'function') container.scrollTo({ left, behavior: 'smooth' });
    else container.scrollLeft = left;
  }
}

function syncScrollbars(doc) {
  const containers = [...(doc.querySelectorAll?.('.bp-scroll') || [])];
  if (containers.length < 2) return;
  for (const container of containers) {
    container.addEventListener(
      'scroll',
      () => {
        const left = container.scrollLeft;
        for (const other of containers) {
          // Skipping equal values stops the scroll events ping-ponging.
          if (other !== container && Math.abs(other.scrollLeft - left) > 1) other.scrollLeft = left;
        }
      },
      { passive: true },
    );
  }
}

function addStyle(doc) {
  if (doc.getElementById?.('veyra-battle-pass-style')) return;
  if (!doc.head && !doc.documentElement) return;
  const style = doc.createElement('style');
  style.id = 'veyra-battle-pass-style';
  style.textContent = `
    .veyra-bp-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:14px}
    .veyra-bp-stat{padding:11px 13px;border:1px solid #34415a;border-radius:12px;background:#101722;color:#cbd5e1;font-size:12px}
    .veyra-bp-stat strong{display:block;margin-top:3px;color:#fff;font-size:18px;font-variant-numeric:tabular-nums}
    .veyra-bp-navigator{position:sticky;top:58px;z-index:20;margin:14px 0;padding:10px 14px;border:1px solid #40506b;border-radius:14px;background:rgba(15,20,30,.94);box-shadow:0 8px 22px rgba(0,0,0,.35);backdrop-filter:blur(8px)}
    .veyra-bp-navrow{display:flex;align-items:center;gap:10px}
    .veyra-bp-navrow input{flex:1;min-width:100px;accent-color:#6ee7ff;cursor:pointer}
    .veyra-bp-navlevel{min-width:72px;text-align:center;font-weight:900;font-variant-numeric:tabular-nums}
    .veyra-bp-navigator button{min-width:42px;padding:8px}
    .veyra-bp-track-card .track-head{position:sticky;left:0;z-index:3;padding:5px 8px;border-radius:9px;background:#151922}
    .veyra-bp-track-card .level-card{width:156px;min-width:156px;padding:10px}
    .veyra-bp-track-card .lvl-badge{max-width:none;overflow:visible;font-size:12px}
    .veyra-bp-track-card .item-tile{width:116px;min-width:116px;height:104px}
    .veyra-bp-track-card .bp-scroll{gap:12px;scrollbar-width:auto;scrollbar-color:#61708c #10151e;padding-bottom:14px}
    .veyra-bp-track-card .bp-scroll::-webkit-scrollbar{height:14px}
    .veyra-bp-track-card .bp-scroll::-webkit-scrollbar-track{background:#10151e;border-radius:9px}
    .veyra-bp-track-card .bp-scroll::-webkit-scrollbar-thumb{background:#61708c;border:3px solid #10151e;border-radius:9px}
    @media(max-width:640px){.veyra-bp-stats{grid-template-columns:1fr}.veyra-bp-navigator{top:8px}.veyra-bp-navigator button[data-wide]{display:none}.veyra-bp-track-card .level-card{width:142px;min-width:142px}}
  `;
  (doc.head || doc.documentElement).appendChild(style);
}

function findCardByTitle(doc, pattern) {
  return [...(doc.querySelectorAll?.('.card') || [])].find((card) =>
    [...card.querySelectorAll('.title')].some((title) => pattern.test(textOf(title))),
  );
}

function addQuestForecast(doc) {
  if (doc.getElementById?.('veyra-bp-stats')) return;
  const progressCard = findCardByTitle(doc, /^Your Progress$/i);
  const dailyCard = findCardByTitle(doc, /^Daily Quests/i);
  const heroText = textOf(doc.querySelector?.('.bp-hero'));
  if (!progressCard || !dailyCard) return;

  const totalPointsMatch = textOf(progressCard).match(/Total Points:\s*([\d,]+)/i);
  const levelsMatch = heroText.match(/Levels\s*(\d+)/i);
  const perLevelMatch = heroText.match(/([\d,]+)\s*pts\s*\/\s*level/i);
  const endsMatch = heroText.match(/Ends in\s*([^•]+)/i);
  const quests = [...dailyCard.querySelectorAll('.quest')];
  const questPoints = quests.map((quest) => {
    const match = textOf(quest).match(/Points:\s*([\d,]+)/i);
    return match ? parseNumber(match[1]) : null;
  });
  const completedQuests = quests.filter((quest) => /Completed|✅/i.test(textOf(quest))).length;
  const forecast = dailyQuestForecast({
    totalPoints: parseNumber(totalPointsMatch?.[1]),
    totalLevels: parseNumber(levelsMatch?.[1]),
    pointsPerLevel: parseNumber(perLevelMatch?.[1]),
    questPoints,
    completedQuests,
    remainingSeconds: parseRemainingSeconds(endsMatch?.[1]),
  });
  if (!forecast) return;

  const panel = doc.createElement('div');
  panel.id = 'veyra-bp-stats';
  panel.className = 'veyra-bp-stats';
  const stat = (label, value) => {
    const box = doc.createElement('div');
    box.className = 'veyra-bp-stat';
    box.textContent = label;
    const strong = doc.createElement('strong');
    strong.textContent = value;
    box.appendChild(strong);
    return box;
  };
  panel.appendChild(stat('Daily Quests remaining until season end', String(forecast.questsRemaining)));
  panel.appendChild(stat('Daily Quests needed for all rewards', String(forecast.questsNeeded)));
  panel.appendChild(stat('Battle Pass points still needed', forecast.pointsMissing.toLocaleString('en-US')));
  progressCard.appendChild(panel);
}

function addTrackNavigator(doc) {
  if (doc.getElementById?.('veyra-bp-navigator')) return;
  const tracks = [...(doc.querySelectorAll?.('.bp-scroll') || [])];
  if (!tracks.length) return;
  const trackCards = tracks.map((track) => track.closest?.('.card')).filter(Boolean);
  trackCards.forEach((card) => card.classList.add('veyra-bp-track-card'));
  const maxLevel = Math.max(1, ...tracks.flatMap((track) =>
    [...track.querySelectorAll('.level-card')].map((card) => parseNumber(textOf(card.querySelector('.lvl-badge'))) || 0),
  ));
  const reached = highestReachedLevel(readBadgeGroups(doc)) || 1;
  const nav = doc.createElement('div');
  nav.id = 'veyra-bp-navigator';
  nav.className = 'veyra-bp-navigator';
  const row = doc.createElement('div');
  row.className = 'veyra-bp-navrow';
  const range = doc.createElement('input');
  range.type = 'range'; range.min = '1'; range.max = String(maxLevel); range.value = String(reached); range.step = '1';
  const label = doc.createElement('span');
  label.className = 'veyra-bp-navlevel';
  const jump = (level) => {
    const next = Math.max(1, Math.min(maxLevel, Number(level)));
    range.value = String(next); label.textContent = `Level ${next}`; scrollToLevel(doc, next);
  };
  const button = (text, delta, wide = false) => {
    const element = doc.createElement('button');
    element.type = 'button'; element.textContent = text;
    if (wide) element.dataset.wide = 'true';
    element.addEventListener('click', () => jump(Number(range.value) + delta));
    return element;
  };
  row.appendChild(button('−10', -10, true)); row.appendChild(button('−1', -1));
  row.appendChild(range); row.appendChild(label);
  row.appendChild(button('+1', 1)); row.appendChild(button('+10', 10, true));
  const currentButton = doc.createElement('button');
  currentButton.type = 'button';
  currentButton.textContent = 'Current Level';
  currentButton.title = `Jump to current level (${reached})`;
  currentButton.addEventListener('click', () => jump(reached));
  row.appendChild(currentButton);
  range.addEventListener('input', () => jump(range.value));
  nav.appendChild(row);
  trackCards[0].parentElement.insertBefore(nav, trackCards[0]);
  jump(reached);
}

module.exports = Object.freeze({
  id: 'battle-pass',
  group: 'Battle Pass',
  settings: [
    {
      key: 'ui-improvements:improveBattlePassOverview',
      label: 'Improved Battle Pass overview',
      type: 'checkbox',
      default: true,
      hint: 'Adds larger reward tracks, level navigation and the Daily Quest forecast.',
    },
    {
      key: 'ui-improvements:scrollToCurrentLevel',
      label: 'Auto scroll to current level',
      type: 'checkbox',
      default: true,
    },
    {
      key: 'ui-improvements:syncBattlePassScrollbars',
      label: 'Sync scrollbars',
      type: 'checkbox',
      default: true,
      hint: 'Scrolling one reward track scrolls the other one too.',
    },
  ],
  centeredScrollLeft,
  dailyQuestForecast,
  highestReachedLevel,
  parseRemainingSeconds,

  matches(url) {
    return /\/battle_pass\.php$/i.test(url.pathname);
  },

  async run(ctx) {
    if (ctx.setting('ui-improvements:improveBattlePassOverview')) {
      addStyle(ctx.doc);
      addQuestForecast(ctx.doc);
      addTrackNavigator(ctx.doc);
    }
    if (ctx.setting('ui-improvements:syncBattlePassScrollbars')) syncScrollbars(ctx.doc);
    if (!ctx.setting('ui-improvements:scrollToCurrentLevel')) return;
    // The tracks are laid out after load; scrolling earlier lands off target.
    await sleep(SCROLL_DELAY_MS);
    const level = highestReachedLevel(readBadgeGroups(ctx.doc));
    if (level) scrollToLevel(ctx.doc, level);
  },
});
