'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { _test: helpers } = require('../src/features/event/caravan-auto');

test('mobile caravan opener ignores the decorative stables SVG layer', () => {
  const hotspot = { id: 'real-mobile-hotspot' };
  const doc = {
    querySelector(selector) {
      if (selector === '#hotspots [data-location="stables"]') return hotspot;
      throw new Error(`unexpected fallback selector: ${selector}`);
    },
  };
  assert.equal(helpers.stablesOpener(doc), hotspot);
});

test('one remaining caravan journey is recognized without a countdown', () => {
  assert.deepEqual(
    helpers.journeyUsage('Personal and guild caravans share 2 journeys per day; 1 used today.'),
    { used: 1, limit: 2 },
  );
  assert.equal(helpers.remainingTravelMs('1 of 2 journeys remains available.'), 0);
});
