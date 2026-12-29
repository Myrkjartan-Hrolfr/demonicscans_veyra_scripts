'use strict';

const { readUserIdFromDocument } = require('../../core/game');
const { validSkillId } = require('../automation/pvp-logic');

function playerKey(doc, win) {
  return String(readUserIdFromDocument(doc, win) || '');
}

function readCatalog(doc) {
  const entries = new Map();
  function add(id, name, cost) {
    if (!validSkillId(id) || !name) return;
    entries.set(String(id), { name, cost });
  }
  // Read only available options, never the game's selected strategy.
  const select = doc?.querySelector?.('#pattern-solo select[name="pattern_skill_id[]"]');
  for (const option of select?.options || []) {
    const text = option.textContent || '';
    if (option.disabled || /\b(?:revive|heal ally|ally_alive|ally_dead)\b/i.test(text.split('·').slice(1).join(' '))) continue;
    add(option.value, text.split('·')[0].trim(), text.match(/Cost\s+(\d+)/i)?.[1]);
  }
  for (const button of doc?.querySelectorAll?.('#skillsGrid button.skillCard[data-skill-id]') || []) {
    add(button.dataset.skillId, button.querySelector('.skillName')?.textContent?.trim(), button.dataset.cost);
  }
  return entries;
}

function skillOptions(catalog) {
  const skills = new Map([
    ['0', { name: 'Slash', cost: 0 }],
    ['-1', { name: 'Power Slash', cost: 9 }],
    ...catalog,
  ]);
  return [...skills].map(([id, { name, cost }]) => ({
    id,
    label: id === '0' ? 'Slash · +3 tokens' : name + (cost != null ? ' · ' + cost + ' tokens' : ''),
  }));
}

module.exports = { playerKey, readCatalog, skillOptions };
