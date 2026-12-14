'use strict';

// build.js replaces this adapter with the maintained standalone implementation.
module.exports = Object.freeze({
  id: 'dragon-realm-expedition-auto',
  group: 'Dragon Realm event',
  settings: [],
  matches(url) {
    return /\/event_(?:page|hunt)\.php\/?$/i.test(url.pathname) && url.searchParams.get('event') === '13';
  },
  run() {},
});
