'use strict';

const { normalizeProfile } = require('../features/automation/pvp-logic');
const { playerKey, readCatalog, skillOptions } = require('../features/pvp/skill-catalog');

const DEFAULT_MODE = 'autoplay';
const MODES = Object.freeze([
  Object.freeze({ id: 'autoplay', label: 'Game Auto Play' }),
  Object.freeze({ id: 'skill-planner', label: 'Custom rotation · Button clicks' }),
]);

function normalizeSettings(value) {
  const mode = MODES.some((candidate) => candidate.id === value?.mode) ? value.mode : DEFAULT_MODE;
  const profiles = {};
  for (const [id, profile] of Object.entries(value?.profiles || {})) {
    if (/^[1-9]\d*$/.test(id)) profiles[id] = normalizeProfile(profile);
  }
  return { mode, profiles };
}

function addSelect(ctx, parent, id, label, options, value, change) {
  const field = ctx.make('select', { id: ctx.idPrefix + '-' + id, className: ctx.cls('select') });
  const title = ctx.make('label', { text: label });
  title.setAttribute('for', field.id);
  field.style.minWidth = '0';
  for (const option of options) {
    const item = ctx.make('option', { text: option.label });
    item.value = option.id;
    field.appendChild(item);
  }
  field.value = value;
  field.addEventListener('change', () => change(field.value));
  parent.appendChild(title);
  parent.appendChild(field);
}

function renderStrategies(ctx) {
  ctx.addSectionTitle('Solo strategies');
  const card = ctx.make('div', { className: ctx.cls('setting') });
  ctx.container.appendChild(card);
  const hint = (text) => card.appendChild(ctx.make('div', { className: ctx.cls('hint'), text }));
  const player = playerKey(ctx.doc, ctx.win) || ctx.pvpCatalog?.player;
  if (!player) {
    hint('Waiting for player details. Open the PvP lobby to configure this character.');
    return;
  }
  const profile = normalizeProfile(ctx.settings.profiles?.[player]);
  const strategy = profile.strategies[profile.active];
  const save = (mutate) => {
    ctx.settings = ctx.updateSettings((settings) => {
      const current = normalizeProfile(settings.profiles[player]);
      mutate(current);
      settings.profiles[player] = current;
    });
  };
  addSelect(ctx, card, 'strategy', 'Active strategy', profile.strategies.map((_, index) => ({
    id: String(index),
    label: 'Strategy ' + (index + 1),
  })), String(profile.active), (value) => {
    save((current) => { current.active = Number(value); });
    ctx.rerender();
  });
  hint('Saved automatically for this character. Each fight starts at the first filled slot. An empty rotation uses Slash.');
  addSelect(ctx, card, 'fallback', 'When a skill is unavailable', [
    { id: 'skip', label: 'Try next skills, then Slash' },
    { id: 'wait', label: 'Use Slash until this skill is ready' },
  ], strategy.fallback, (value) => {
    save((current) => { current.strategies[profile.active].fallback = value; });
  });
  const live = readCatalog(ctx.doc);
  const cached = ctx.pvpCatalog;
  const skills = live.size ? live : cached?.player === player ? cached.skills : new Map();
  const options = skillOptions(skills);
  if (!skills.size) hint('Class skills are loaded from the Solo PvP lobby or battle.');
  strategy.slots.forEach((value, index) => {
    const choices = [{ id: '', label: 'Empty slot' }, ...options];
    if (!choices.some((option) => option.id === value)) choices.push({ id: value, label: 'Unavailable · ' + value });
    addSelect(ctx, card, 'skill-' + index, 'Skill ' + (index + 1), choices, value, (id) => {
      save((current) => { current.strategies[profile.active].slots[index] = id; });
    });
  });
}

module.exports = Object.freeze({
  id: 'pvp',
  label: 'PvP',
  path: '/pvp.php',
  defaultLoopMinutes: 5,
  maxVisitMs: 30 * 60_000,
  initialDelayMs: 0,

  matchesUrl(url) {
    return /\/(?:pvp|pvp_battle)\.php\/?$/i.test(url.pathname);
  },

  createDefaultSettings() {
    return normalizeSettings(null);
  },

  normalizeSettings,

  renderSettings(ctx) {
    ctx.addSectionTitle('Battle mode');
    const group = ctx.make('div', { className: ctx.cls('setting') });
    const hintId = `${ctx.idPrefix}-mode-hint`;

    for (const mode of MODES) {
      const label = ctx.make('label', { className: ctx.cls('check') });
      const input = ctx.make('input', {
        id: `${ctx.idPrefix}-mode-${mode.id}`,
        type: 'radio',
      });
      input.name = `${ctx.idPrefix}-mode`;
      input.value = mode.id;
      input.checked = ctx.settings.mode === mode.id;
      input.setAttribute?.('aria-describedby', hintId);
      if (label.style) label.style.minHeight = '44px';
      input.addEventListener('change', () => {
        if (!input.checked) return;
        const next = ctx.updateSettings((settings) => {
          settings.mode = mode.id;
        });
        ctx.settings = next;
      });
      label.appendChild(input);
      label.appendChild(ctx.make('span', { text: mode.label }));
      group.appendChild(label);
    }

    group.appendChild(
      ctx.make('div', {
        id: hintId,
        className: ctx.cls('hint'),
        text: "Game Auto Play uses the game's own strategy. Custom rotation enables Enemy Turns 1s and clicks skill buttons using the strategy below.",
      }),
    );
    ctx.container.appendChild(group);
    renderStrategies(ctx);
  },
});
