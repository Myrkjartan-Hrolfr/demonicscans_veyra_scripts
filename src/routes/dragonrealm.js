'use strict';

const CLASSES = Object.freeze(['', 'tank', 'warrior', 'mage', 'archer', 'assassin', 'healer']);
const POWERS = Object.freeze(['deep_reserves', 'sharpened_instinct', 'steadfast']);
const CARAVAN_MOUNTS = Object.freeze(['foot', 'horse', 'buffalo']);

function integer(value, fallback, min, max) {
  const parsed = Math.round(Number(value));
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function normalizeSettings(value) {
  const npcCount = integer(value?.npcCount, 9, 0, 9);
  const counts = {};
  const npcClasses = Array.from({ length: npcCount }, (_, index) => {
    const selected = String(value?.npcClasses?.[index] || '').toLowerCase();
    if (!CLASSES.includes(selected) || !selected || (counts[selected] || 0) >= 2) return '';
    counts[selected] = (counts[selected] || 0) + 1;
    return selected;
  });
  const preferredClass = String(value?.preferredClass || 'mage').toLowerCase();
  const preferredPower = String(value?.preferredPower || 'sharpened_instinct').toLowerCase();
  return {
    expeditionEnabled: value?.expeditionEnabled === true,
    gachaEnabled: value?.gachaEnabled === true,
    caravanEnabled: value?.caravanEnabled === true,
    caravanMount: CARAVAN_MOUNTS.includes(value?.caravanMount) ? value.caravanMount : 'buffalo',
    autoStart: value?.autoStart !== false,
    fillWithNpcs: value?.fillWithNpcs !== false,
    npcCount,
    npcClasses,
    preferredClass: CLASSES.includes(preferredClass) && preferredClass ? preferredClass : 'mage',
    preferredPower: POWERS.includes(preferredPower) ? preferredPower : 'sharpened_instinct',
    routeChoice: value?.routeChoice === 'right' ? 'right' : 'left',
    claimRareLoot: value?.claimRareLoot !== false,
    autoRescue: value?.autoRescue !== false,
    disabledSkills: value?.disabledSkills && typeof value.disabledSkills === 'object' ? value.disabledSkills : {},
  };
}

function addSelect(ctx, id, label, value, options, onChange) {
  const row = ctx.make('div', { className: ctx.cls('setting') });
  const inputId = `${ctx.idPrefix}-${id}`;
  const title = ctx.make('label', { text: label });
  title.setAttribute?.('for', inputId);
  const select = ctx.make('select', { id: inputId, className: ctx.cls('input') });
  for (const option of options) {
    const element = ctx.make('option', { text: option.label });
    element.value = option.value;
    select.appendChild(element);
  }
  select.value = String(value ?? '');
  select.addEventListener('change', () => {
    const shown = onChange(select.value);
    if (shown !== undefined) select.value = String(shown);
  });
  row.append(title, select);
  ctx.container.appendChild(row);
}

const classOptions = CLASSES.map((value) => ({
  value,
  label: value ? value[0].toUpperCase() + value.slice(1) : 'Automatic',
}));

module.exports = Object.freeze({
  id: 'dragonrealm',
  label: 'Dragon Realm',
  menuGroup: 'events',
  // Always enter through the neutral map. Opening the expedition iframe via
  // URL would cover the map before Gacha and the caravan can be opened,
  // especially in mobile browsers.
  path: '/event_page.php?event=13&map=24',
  defaultEnabled: false,
  defaultLoopMinutes: 30,
  maxVisitMs: 2 * 60 * 60_000,
  initialDelayMs: 30_000,
  showPotions: false,
  matchesUrl(url) {
    return /\/event_(?:page|hunt)\.php\/?$/i.test(url.pathname) && url.searchParams.get('event') === '13';
  },
  createDefaultSettings: normalizeSettings,
  normalizeSettings,
  renderSettings(ctx) {
    const updateBoolean = (key) => (checked) => {
      ctx.settings = ctx.updateSettings((settings) => { settings[key] = checked; });
    };
    ctx.addSectionTitle('Dragoncall Gacha');
    ctx.addCheckbox({ id: 'gacha', label: 'Use all Dragoncall Coins', checked: ctx.settings.gachaEnabled, onChange: updateBoolean('gachaEnabled') });
    ctx.addSectionTitle('Trade caravan');
    ctx.addCheckbox({ id: 'caravan', label: 'Run a profitable trade caravan', checked: ctx.settings.caravanEnabled, onChange: updateBoolean('caravanEnabled') });
    addSelect(ctx, 'caravan-mount', 'Mount', ctx.settings.caravanMount, [
      { value: 'foot', label: 'Travel on foot' },
      { value: 'horse', label: 'Sanctuary Riding Horse' },
      { value: 'buffalo', label: 'Sanctuary Pack Buffalo' },
    ], (value) => { ctx.settings = ctx.updateSettings((settings) => { settings.caravanMount = value; }); return ctx.settings.caravanMount; });
    ctx.addSectionTitle('Private expeditions');
    ctx.addCheckbox({ id: 'expedition', label: 'Run private expeditions', checked: ctx.settings.expeditionEnabled, onChange: updateBoolean('expeditionEnabled') });
    ctx.addCheckbox({ id: 'auto-start', label: 'Create and start private expeditions automatically', checked: ctx.settings.autoStart, onChange: updateBoolean('autoStart') });
    ctx.addCheckbox({ id: 'npcs', label: 'Add NPC companions', checked: ctx.settings.fillWithNpcs, onChange: updateBoolean('fillWithNpcs') });
    const npcCount = ctx.addTextInput({ id: 'npc-count', label: 'Number of NPCs', value: ctx.settings.npcCount, type: 'number', inputMode: 'numeric', onChange(value) { ctx.settings = ctx.updateSettings((settings) => { settings.npcCount = value; }); ctx.rerender(); return ctx.settings.npcCount; } });
    npcCount.min = '0'; npcCount.max = '9'; npcCount.step = '1';
    for (let index = 0; index < ctx.settings.npcCount; index += 1) {
      addSelect(ctx, `npc-${index}`, `NPC ${index + 1} class`, ctx.settings.npcClasses[index], classOptions, (value) => {
        ctx.settings = ctx.updateSettings((settings) => { const next = [...settings.npcClasses]; next[index] = value; settings.npcClasses = next; });
        return ctx.settings.npcClasses[index];
      });
    }
    addSelect(ctx, 'class', 'Preferred class', ctx.settings.preferredClass, classOptions.slice(1), (value) => { ctx.settings = ctx.updateSettings((settings) => { settings.preferredClass = value; }); return ctx.settings.preferredClass; });
    addSelect(ctx, 'route', 'Preferred route', ctx.settings.routeChoice, [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }], (value) => { ctx.settings = ctx.updateSettings((settings) => { settings.routeChoice = value; }); return ctx.settings.routeChoice; });
    addSelect(ctx, 'power', 'Preferred power', ctx.settings.preferredPower, [{ value: 'deep_reserves', label: 'Deep Reserves' }, { value: 'sharpened_instinct', label: 'Sharpened Instinct' }, { value: 'steadfast', label: 'Steadfast' }], (value) => { ctx.settings = ctx.updateSettings((settings) => { settings.preferredPower = value; }); return ctx.settings.preferredPower; });
    ctx.addCheckbox({ id: 'loot', label: 'Claim contested rare drops', checked: ctx.settings.claimRareLoot, onChange: updateBoolean('claimRareLoot') });
    ctx.addCheckbox({ id: 'rescue', label: 'Rescue fallen party members', checked: ctx.settings.autoRescue, onChange: updateBoolean('autoRescue') });
  },
});
