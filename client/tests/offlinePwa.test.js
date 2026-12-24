import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_CACHED_SCORECARDS,
  formatOfflineTimestamp,
  isCacheablePublicApiPath,
  loadCachedMatchList,
  loadCachedScorecard,
  sanitizePublicMatch,
  saveCachedMatchList,
  saveCachedScorecard,
} from '../src/services/offlineCache.js';
import { registerServiceWorker } from '../src/services/swRegistration.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    keys: () => Array.from(store.keys()),
  };
}

test('manifest.webmanifest is valid and defines required PWA install fields and icons', () => {
  const raw = fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.webmanifest'), 'utf8');
  const manifest = JSON.parse(raw);
  assert.equal(manifest.name, 'Krikbuzz Live');
  assert.equal(manifest.short_name, 'Krikbuzz');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.ok(manifest.theme_color);
  assert.ok(manifest.background_color);
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(PUBLIC_DIR, icon.src.replace(/^\//, ''))), `Missing icon ${icon.src}`);
  }
});

test('index.html links the web app manifest and icons', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
  assert.match(html, /rel="manifest"\s+href="\/manifest\.webmanifest"/);
  assert.match(html, /rel="icon"/);
});

test('sw.js preserves push and notificationclick handlers and excludes auth/private APIs', () => {
  const swSource = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
  assert.match(swSource, /addEventListener\('push'/);
  assert.match(swSource, /addEventListener\('notificationclick'/);
  assert.match(swSource, /addEventListener\('install'/);
  assert.match(swSource, /addEventListener\('activate'/);
  assert.match(swSource, /addEventListener\('fetch'/);
  assert.match(swSource, /caches\.delete/);
  assert.match(swSource, /authorization/i);
  assert.match(swSource, /MAX_SHELL_ENTRIES/);
  assert.match(swSource, /MAX_SCORECARD_ENTRIES/);
});

test('registerServiceWorker handles unsupported, success, and failure gracefully', async () => {
  assert.deepEqual(await registerServiceWorker(null), {
    registered: false,
    reason: 'unsupported',
  });

  const okReg = { scope: '/' };
  let registeredUrl = '';
  const ok = await registerServiceWorker({
    serviceWorker: {
      register: async (url) => {
        registeredUrl = url;
        return okReg;
      },
    },
  });
  assert.equal(ok.registered, true);
  assert.equal(registeredUrl, '/sw.js');

  const fail = await registerServiceWorker({
    serviceWorker: {
      register: async () => {
        throw new Error('Blocked');
      },
    },
  });
  assert.equal(fail.registered, false);
  assert.equal(fail.reason, 'failed');
});

test('isCacheablePublicApiPath strictly allows public match reads and rejects auth/private routes', () => {
  assert.equal(isCacheablePublicApiPath('/api/matches', false), true);
  assert.equal(isCacheablePublicApiPath('/api/matches/demo', false), true);
  assert.equal(isCacheablePublicApiPath('/api/matches/demo', true), false); // auth header
  assert.equal(isCacheablePublicApiPath('/api/auth/login', false), false);
  assert.equal(isCacheablePublicApiPath('/api/auth/signup', false), false);
  assert.equal(isCacheablePublicApiPath('/api/push/vapid-public-key', false), false);
  assert.equal(isCacheablePublicApiPath('/api/matches/demo/push/status', false), false);
  assert.equal(isCacheablePublicApiPath('/api/matches/demo/predictions', false), false);
  assert.equal(isCacheablePublicApiPath('/api/matches/demo/chat', false), false);
  assert.equal(isCacheablePublicApiPath('/api/matches/demo/ask', false), false);
  assert.equal(isCacheablePublicApiPath('/api/matches/demo/balls', false), false);
});

test('offlineCache stores sanitized public scorecards, enforces bounds, and handles missing cache', () => {
  const storage = createMemoryStorage();
  assert.equal(loadCachedScorecard('demo', { storage }), null);

  const dirtyMatch = {
    matchId: 'demo',
    title: 'Demo Match',
    status: 'live',
    format: 'T20',
    totalOvers: 5,
    currentInnings: 1,
    cycleStartSeq: 0,
    teams: { home: { name: 'India', shortName: 'IND' }, away: { name: 'Australia', shortName: 'AUS' } },
    scoreboard: { battingTeam: 'IND', bowlingTeam: 'AUS', runs: 42, wickets: 2, overs: 3, balls: 4, target: null, lastSeq: 22, result: '' },
    token: 'secret-jwt-must-not-be-saved',
    user: { email: 'private@test.dev' },
  };
  const clean = sanitizePublicMatch(dirtyMatch);
  assert.equal(clean.token, undefined);
  assert.equal(clean.user, undefined);

  assert.equal(saveCachedScorecard(dirtyMatch, { storage, nowMs: 1_700_000_000_000 }), true);
  const loaded = loadCachedScorecard('demo', { storage });
  assert.ok(loaded);
  assert.equal(loaded.match.scoreboard.runs, 42);
  assert.equal(loaded.cachedAt, 1_700_000_000_000);
  assert.equal(loaded.match.token, undefined);
  assert.ok(formatOfflineTimestamp(loaded.cachedAt).length > 0);

  // Enforce MAX_CACHED_SCORECARDS bound (newer writes evict older entries).
  for (let i = 0; i < MAX_CACHED_SCORECARDS + 5; i++) {
    saveCachedScorecard({ ...dirtyMatch, matchId: `m-${i}` }, { storage, nowMs: 1_700_000_000_001 + i });
  }
  assert.equal(loadCachedScorecard('demo', { storage }), null);
  assert.ok(loadCachedScorecard(`m-${MAX_CACHED_SCORECARDS + 4}`, { storage }));

  // Match list caching.
  assert.equal(saveCachedMatchList([dirtyMatch], { storage, nowMs: 5000 }), true);
  const list = loadCachedMatchList({ storage });
  assert.equal(list.matches.length, 1);
  assert.equal(list.matches[0].token, undefined);
});

test('offlineCache handles throwing storage gracefully without breaking the app', () => {
  const brokenStorage = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('quota'); },
  };
  assert.equal(saveCachedScorecard({ matchId: 'demo' }, { storage: brokenStorage }), false);
  assert.equal(loadCachedScorecard('demo', { storage: brokenStorage }), null);
  assert.equal(saveCachedMatchList([{ matchId: 'demo' }], { storage: brokenStorage }), false);
  assert.equal(loadCachedMatchList({ storage: brokenStorage }), null);
});
