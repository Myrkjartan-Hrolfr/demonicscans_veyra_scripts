'use strict';

// The page supplies the player's skill IDs and live costs. Never infer a
// class skill from its position in the grid or from the game's saved pattern.
const STRATEGY_COUNT = 3;
const SLOT_COUNT = 6;

function validSkillId(value) {
  return /^(?:-1|0|(?:adv:)?[1-9]\d*)$/.test(String(value ?? '').trim());
}

function normalizeProfile(value) {
  const active = Number(value?.active);
  return {
    active: Number.isInteger(active) && active >= 0 && active < STRATEGY_COUNT ? active : 0,
    strategies: Array.from({ length: STRATEGY_COUNT }, (_, index) => {
      const strategy = value?.strategies?.[index];
      return {
        fallback: strategy?.fallback === 'wait' ? 'wait' : 'skip',
        slots: Array.from({ length: SLOT_COUNT }, (_, slot) => {
          const id = Array.isArray(strategy?.slots) ? strategy.slots[slot] : '';
          return validSkillId(id) ? String(id).trim() : '';
        }),
      };
    }),
  };
}

function finiteNumber(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseInteger(value) {
  const match = String(value ?? '').match(/-?\d[\d.,\s]*/);
  if (!match) return null;
  const number = Number.parseInt(match[0].replace(/\D/g, ''), 10);
  if (!Number.isFinite(number)) return null;
  return match[0].trim().startsWith('-') ? -number : number;
}

function parseFraction(value) {
  const match = String(value ?? '').match(/(\d[\d.,\s]*)\s*\/\s*(\d[\d.,\s]*)/);
  if (!match) return null;
  const current = parseInteger(match[1]);
  const maximum = parseInteger(match[2]);
  return current === null || maximum === null ? null : { current, maximum };
}

function normalizeText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function canUseSkill(skill, snapshot) {
  if (!skill?.available || snapshot.tokens === null || skill.cost > snapshot.tokens) return false;
  if (skill.requiresFullResource && !(snapshot.resourceMaximum > 0 && snapshot.resource >= snapshot.resourceMaximum)) return false;
  return skill.resourceCost === 0 || (snapshot.resource !== null && snapshot.resource >= skill.resourceCost);
}

// Only a configured step advances the rotation. An implicit Slash leaves the
// cursor on the same step, including when a full pass found nothing usable.
function chooseAttackPlan(snapshot, rotation, fallback, cursor, rejected) {
  const usable = (id) => !rejected.has(id) && canUseSkill(snapshot.skills.get(id), snapshot);
  const attempts = fallback === 'wait' ? Math.min(1, rotation.length) : rotation.length;
  for (let offset = 0; offset < attempts; offset += 1) {
    const index = (cursor + offset) % rotation.length;
    const id = rotation[index];
    if (usable(id)) return { id, next: (index + 1) % rotation.length };
  }
  return usable('0') ? { id: '0', next: cursor } : null;
}

function isConfirmedSkillUse(logText, actorName, skillName) {
  const text = normalizeText(logText);
  const actor = normalizeText(actorName);
  const skill = normalizeText(skillName);
  if (!text || !actor || !skill) return false;
  const prefix = `${actor} used ${skill}`;
  if (!text.startsWith(prefix)) return false;
  const boundary = text.charAt(prefix.length);
  return boundary === '' || /[\s.,!?:;()-]/.test(boundary);
}

function isFinishedBattleState({ statusText, rewardsVisible, allyAlive, enemyAlive }) {
  const status = normalizeText(statusText);
  if (/victory|defeat|draw|battle ended|match ended|finished/.test(status) || rewardsVisible) {
    return true;
  }
  if (/battle in progress|match in progress/.test(status)) return false;
  return allyAlive === false || enemyAlive === false;
}

module.exports = {
  STRATEGY_COUNT,
  SLOT_COUNT,
  validSkillId,
  normalizeProfile,
  chooseAttackPlan,
  finiteNumber,
  isConfirmedSkillUse,
  isFinishedBattleState,
  normalizeText,
  parseFraction,
  parseInteger,
};
