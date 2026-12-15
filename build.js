'use strict';

// Bundles every CommonJS module below src/ into one userscript.
// Usage: node build.js

const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const SRC_DIR = path.join(ROOT, 'src');
const HEADER_FILE = path.join(SRC_DIR, 'userscript.header');
const COMUNITY_VERSION_HEADER_FILE = path.join(SRC_DIR, 'userscript.comunity-version.header');
const AUTO_BATTLE_EXTRAS_FILE = path.join(ROOT, 'Auto Battle Extras.user.js');
const AUTO_BATTLE_EXTRAS_MODULE = 'features/general/auto-battle-extras.js';
const EXPEDITION_AUTO_FILE = path.join(ROOT, 'expedition-auto.js');
const EXPEDITION_AUTO_MODULE = 'features/event/expedition-auto.js';
const DRAGONCALL_COIN_AUTO_FILE = path.join(ROOT, 'dragoncall-coin-auto.js');
const DRAGONCALL_COIN_AUTO_MODULE = 'features/event/dragoncall-coin-auto.js';
const PLAGUE_CIRCUIT_AUTO_FILE = path.join(ROOT, 'the-plague-circuit-auto.user.js');
const PLAGUE_CIRCUIT_AUTO_MODULE = 'features/event/plague-circuit-auto.js';
const BUILD_PROFILE_MODULE = 'build-profile.js';
const ENTRY = 'main.js';
const OUT_FILE = path.join(ROOT, 'dist', 'veyra_automation.user.js');
const COMUNITY_VERSION_OUT_FILE = path.join(ROOT, 'dist', 'veyra_automation_comunity_version.user.js');

function collectModules(dir) {
  const modules = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      modules.push(...collectModules(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      modules.push(fullPath);
    }
  }
  return modules;
}

function moduleId(fullPath) {
  return path.relative(SRC_DIR, fullPath).split(path.sep).join('/');
}

function indent(text, prefix) {
  return text
    .split('\n')
    .map((line) => (line ? prefix + line : line))
    .join('\n');
}

function autoBattleExtrasModuleSource() {
  const legacy = fs
    .readFileSync(AUTO_BATTLE_EXTRAS_FILE, 'utf8')
    .replace(/^\s*\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*/, '')
    .trim();
  return `'use strict';

module.exports = Object.freeze({
  id: 'auto-battle-extras',
  group: 'Castle event',
  settings: [],

  matches(url) {
    return /\\/occurrence_castle\\.php\\/?$/i.test(url.pathname);
  },

  run(ctx) {
    const win = ctx.win;
    if (!win || win.__veyraAutoBattleExtrasLoaded) return;
    win.__veyraAutoBattleExtrasLoaded = true;
    const window = win;
    const document = ctx.doc;
${indent(legacy, '    ')}
  },
});`;
}

function stripUserscriptHeader(source) {
  return source.replace(/^\s*\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*/, '').trim();
}

function expeditionAutoModuleSource() {
  let source = stripUserscriptHeader(fs.readFileSync(EXPEDITION_AUTO_FILE, 'utf8'));
  source = source.replace(
    /^\(function bootstrap\(factory\) \{[\s\S]*?\}\)\(function expeditionAutoFactory\(\) \{/,
    'const expeditionAuto = (function expeditionAutoFactory() {',
  );
  source = source.replace(/\}\);\s*$/, '})();');
  return `'use strict';

${source}

module.exports = Object.freeze({
  id: 'dragon-realm-expedition-auto',
  group: 'Dragon Realm event',
  settings: [],
  matches(url) {
    return /\\/event_(?:page|hunt)\\.php\\/?$/i.test(url.pathname) && url.searchParams.get('event') === '13';
  },
  run(ctx) {
    ctx.win.__veyraEmbeddedEvents = true;
    const startFrame = (frame) => {
      try {
        const frameWin = frame?.contentWindow;
        if (!frameWin?.document?.getElementById('huntBootstrap')) return false;
        frameWin.__veyraEmbeddedEvents = true;
        frameWin.__veyraManagedEvent = ctx.win.__veyraManagedEvent;
        expeditionAuto.start(frameWin);
        return true;
      } catch {
        return false;
      }
    };
    if (/\\/event_hunt\\.php\\/?$/i.test(ctx.url.pathname)) {
      expeditionAuto.start(ctx.win);
      return;
    }
    const attach = () => {
      const frame = ctx.doc.querySelector('iframe.hunt-frame');
      if (!frame) return;
      startFrame(frame);
      if (!frame.__veyraExpeditionLoadBound) {
        frame.__veyraExpeditionLoadBound = true;
        frame.addEventListener('load', () => startFrame(frame));
      }
    };
    attach();
    const observer = typeof ctx.win.MutationObserver === 'function'
      ? new ctx.win.MutationObserver(attach)
      : null;
    observer?.observe(ctx.doc.documentElement, { childList: true, subtree: true });
    return () => observer?.disconnect();
  },
});`;
}

function dragoncallCoinAutoModuleSource() {
  let source = stripUserscriptHeader(fs.readFileSync(DRAGONCALL_COIN_AUTO_FILE, 'utf8'));
  source = source.replace(/^\(\(\) => \{\s*['"]use strict['"];?/, '').replace(/\}\)\(\);\s*$/, '').trim();
  return `'use strict';

module.exports = Object.freeze({
  id: 'dragoncall-coin-auto',
  group: 'Dragon Realm event',
  settings: [],
  matches(url) {
    return /\\/event_page\\.php\\/?$/i.test(url.pathname) && url.searchParams.get('event') === '13' && url.searchParams.get('map') === '24';
  },
  run(ctx) {
    const window = ctx.win;
    window.__veyraEmbeddedEvents = true;
    const document = ctx.doc;
    const location = window.location;
    const Event = window.Event;
    const MutationObserver = window.MutationObserver;
    const confirm = window.confirm?.bind(window) || (() => false);
${indent(source, '    ')}
  },
});`;
}

function plagueCircuitAutoModuleSource() {
  let source = stripUserscriptHeader(fs.readFileSync(PLAGUE_CIRCUIT_AUTO_FILE, 'utf8'));
  source = source.replace(/^\(\(\) => \{\s*['"]use strict['"];?/, '').replace(/\}\)\(\);\s*$/, '').trim();
  return `'use strict';

module.exports = Object.freeze({
  id: 'plague-circuit-auto',
  group: 'The Plague event',
  settings: [],
  matches(url) {
    return /\\/event_page\\.php\\/?$/i.test(url.pathname) && url.searchParams.get('event') === '14';
  },
  run(ctx) {
    const window = ctx.win;
    window.__veyraEmbeddedEvents = true;
    const document = ctx.doc;
    const location = window.location;
    const MutationObserver = window.MutationObserver;
    const confirm = window.confirm?.bind(window) || (() => false);
    const fetch = window.fetch?.bind(window);
${indent(source, '    ')}
  },
});`;
}

// The runtime resolves relative require() calls against the requiring module,
// exactly like Node does for the tests.
const RUNTIME = `
  const __cache = Object.create(null);

  function __resolve(fromId, request) {
    if (!request.startsWith('.')) throw new Error('Only relative requires are bundled: ' + request);
    const parts = fromId.split('/').slice(0, -1);
    for (const segment of request.split('/')) {
      if (segment === '..') parts.pop();
      else if (segment && segment !== '.') parts.push(segment);
    }
    const id = parts.join('/');
    if (__modules[id]) return id;
    if (__modules[id + '.js']) return id + '.js';
    if (__modules[id + '/index.js']) return id + '/index.js';
    throw new Error('Module not found: ' + request + ' (from ' + fromId + ')');
  }

  function __require(id) {
    if (__cache[id]) return __cache[id].exports;
    const module = { exports: {} };
    __cache[id] = module;
    __modules[id].call(module.exports, module, module.exports, (request) =>
      __require(__resolve(id, request)),
    );
    return module.exports;
  }
`;

function buildBundle({ headerFile, outFile, profile }) {
  const header = fs.readFileSync(headerFile, 'utf8').trimEnd();
  const files = collectModules(SRC_DIR).sort();
  const ids = files.map(moduleId);
  if (!ids.includes(ENTRY)) throw new Error(`Entry module src/${ENTRY} is missing.`);

  const moduleSources = files.map((file) => {
    const id = moduleId(file);
    let source;
    if (id === AUTO_BATTLE_EXTRAS_MODULE) source = autoBattleExtrasModuleSource();
    else if (id === EXPEDITION_AUTO_MODULE) source = expeditionAutoModuleSource();
    else if (id === DRAGONCALL_COIN_AUTO_MODULE) source = dragoncallCoinAutoModuleSource();
    else if (id === PLAGUE_CIRCUIT_AUTO_MODULE) source = plagueCircuitAutoModuleSource();
    else if (id === BUILD_PROFILE_MODULE) {
      source = `'use strict';\n\nmodule.exports = Object.freeze(${JSON.stringify(profile)});`;
    } else source = fs.readFileSync(file, 'utf8').trimEnd();
    return `  ${JSON.stringify(id)}: function (module, exports, require) {\n${indent(source, '    ')}\n  },`;
  });

  const output = [
    header,
    '',
    '// Generated by build.js from src/. Do not edit this file directly.',
    '(() => {',
    "  'use strict';",
    '',
    '  const __modules = {',
    ...moduleSources,
    '  };',
    RUNTIME,
    `  __require(${JSON.stringify(ENTRY)});`,
    '})();',
    '',
  ].join('\n');

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, output);
  return { outFile, modules: ids, profile };
}

function build() {
  return buildBundle({
    headerFile: HEADER_FILE,
    outFile: OUT_FILE,
    profile: { variant: 'full', includeShadowbridge: true },
  });
}

function buildComunityVersion() {
  return buildBundle({
    headerFile: COMUNITY_VERSION_HEADER_FILE,
    outFile: COMUNITY_VERSION_OUT_FILE,
    profile: { variant: 'comunity-version', includeShadowbridge: false },
  });
}

if (require.main === module) {
  for (const result of [build(), buildComunityVersion()]) {
    console.log(`Built ${path.relative(ROOT, result.outFile)} from ${result.modules.length} modules (${result.profile.variant}).`);
  }
}

module.exports = { build, buildBundle, buildComunityVersion };
