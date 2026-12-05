'use strict';

const { normalizeDamageTarget } = require('../core/numbers');
const {
  STANDARD_SKILLS,
  normalizeSkills,
} = require('./boss-settings');
const {
  attackSettingsForStore,
  availableAttacks,
  normalizePattern,
  renderPatternEditor,
} = require('../scheduler/attack-settings');

function normalizeMonsterFarmingSettings(value, monsters) {
  const result = {};
  for (const monster of monsters) {
    const saved = value?.monsters?.[monster.id];
    result[monster.id] = {
      name: monster.name,
      enabled: saved?.enabled === true,
      damage: normalizeDamageTarget(saved?.damage, monster.defaultDamage || '1m'),
      specificPatternEnabled: saved?.specificPatternEnabled === true,
      specificPattern: normalizePattern(saved?.specificPattern),
    };
  }
  return {
    monsters: result,
    monsterSkills: normalizeSkills(value?.monsterSkills),
    monsterUseGlobalPattern: value?.monsterUseGlobalPattern === true,
  };
}

function renderMonsterFarmingSettings(ctx, sections) {
  ctx.addSectionTitle('Monster farming attacks');
  const skillGroup = ctx.make('div', { className: ctx.cls('setting') });
  ctx.addCheckbox({
    id: 'monster-use-global-pattern',
    label: 'Global attack pattern for normal monsters',
    checked: ctx.settings.monsterUseGlobalPattern,
    parent: skillGroup,
    onChange(checked) {
      ctx.settings = ctx.updateSettings((settings) => {
        settings.monsterUseGlobalPattern = checked;
      });
    },
  });
  for (const skill of STANDARD_SKILLS) {
    ctx.addCheckbox({
      id: `monster-skill-${skill.id}`,
      label: `${skill.name} (${skill.cost.toLocaleString('en-US')} stamina)`,
      checked: ctx.settings.monsterSkills.includes(skill.id),
      parent: skillGroup,
      onChange(checked) {
        ctx.settings = ctx.updateSettings((settings) => {
          const selected = new Set(settings.monsterSkills);
          if (checked) selected.add(skill.id);
          else selected.delete(skill.id);
          settings.monsterSkills = [...selected];
        });
      },
    });
  }
  skillGroup.appendChild(ctx.make('div', {
    className: ctx.cls('hint'),
    text: 'These attacks and patterns are independent from the boss settings.',
  }));
  ctx.container.appendChild(skillGroup);

  for (const section of sections) {
    ctx.addSectionTitle(`${section.title} — monsters`);
    for (const monster of section.monsters) {
      const saved = ctx.settings.monsters[monster.id];
      ctx.addCheckbox({
        id: `monster-${monster.id}-enabled`,
        label: `Farm all ${monster.name}`,
        checked: saved.enabled,
        onChange(checked) {
          ctx.settings = ctx.updateSettings((settings) => {
            settings.monsters[monster.id].enabled = checked;
          });
        },
      });
      const patternHost = ctx.make('div', { className: ctx.cls('setting') });
      ctx.addCheckbox({
        id: `monster-${monster.id}-specific-pattern`,
        label: `Use specific attack pattern for ${monster.name}`,
        checked: saved.specificPatternEnabled,
        parent: patternHost,
        onChange(checked) {
          ctx.settings = ctx.updateSettings((settings) => {
            settings.monsters[monster.id].specificPatternEnabled = checked;
          });
        },
      });
      renderPatternEditor(
        { ...ctx, container: patternHost },
        {
          id: `monster-${monster.id}-pattern`,
          title: 'Specific attack pattern',
          pattern: normalizePattern(saved.specificPattern),
          attacks: availableAttacks(attackSettingsForStore(ctx.loadConfig?.()?.attack || {}, ctx.store)),
          onChange(next, rerender) {
            ctx.settings = ctx.updateSettings((settings) => {
              settings.monsters[monster.id].specificPattern = next;
            });
            if (rerender) ctx.rerender?.();
          },
        },
      );
      ctx.container.appendChild(patternHost);
      ctx.addTextInput({
        id: `monster-${monster.id}-damage`,
        label: 'Damage target per monster (e.g. 1m, 500m)',
        value: saved.damage,
        placeholder: monster.defaultDamage || '1m',
        inputMode: 'decimal',
        onChange(value) {
          const next = ctx.updateSettings((settings) => {
            settings.monsters[monster.id].damage = normalizeDamageTarget(
              value,
              monster.defaultDamage || '1m',
            );
          });
          ctx.settings = next;
          return next.monsters[monster.id].damage;
        },
      });
    }
  }
}

module.exports = { normalizeMonsterFarmingSettings, renderMonsterFarmingSettings };
