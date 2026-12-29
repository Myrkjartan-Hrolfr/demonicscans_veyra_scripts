'use strict';

const { normalizeProfile } = require('../automation/pvp-logic');

// Older scheduler tabs rewrite the shared configuration without PvP profiles.
// Keep each character's strategy independent of those writes.
function profileKey(player) {
  return 'veyra:pvp:solo-strategies:v1:' + player;
}

function readProfile(store, player, settings) {
  const saved = player && store?.read?.(profileKey(player));
  const fallback = settings?.profiles?.[player];
  if (Array.isArray(saved?.strategies)) return normalizeProfile(saved);
  return normalizeProfile(fallback);
}

function saveProfile(store, player, profile) {
  if (!player || !store?.write) return false;
  return store.write(profileKey(player), normalizeProfile(profile));
}

module.exports = { readProfile, saveProfile };
