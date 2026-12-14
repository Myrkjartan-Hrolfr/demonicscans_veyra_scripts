'use strict';

// build.js replaces this adapter with the maintained standalone implementation.
module.exports = Object.freeze({
  id: 'dragoncall-coin-auto',
  group: 'Dragon Realm event',
  settings: [],
  matches(url) {
    return (
      /\/event_page\.php\/?$/i.test(url.pathname) &&
      url.searchParams.get('event') === '13' &&
      url.searchParams.get('map') === '24'
    );
  },
  run() {},
});
