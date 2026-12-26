import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

function readClientFile(relPath) {
  return fs.readFileSync(path.join(clientRoot, relPath), 'utf8');
}

test('AskMatchPanel replaces visible "Speak question" label with accessible mic/stop icon button', () => {
  const src = readClientFile('src/components/AskMatchPanel.jsx');

  // Visible text button labels replaced by icon-only button.
  assert.equal(src.includes("? 'Stop listening' : 'Speak question'"), false);
  assert.match(src, /className=\{`btn btn-ghost voice-btn voice-icon-btn/);
  assert.match(src, /<svg[\s\S]*?aria-hidden="true"/);
  assert.match(src, /aria-label=\{isListening \? 'Stop voice recording' : 'Speak question'\}/);
  assert.match(src, /title=\{/);
  assert.match(src, /aria-pressed=\{isListening\}/);
  assert.match(src, /disabled=\{loading \|\| !isOnline \|\| !recognitionSupported\}/);
  assert.match(src, /onClick=\{handleToggleVoiceInput\}/);
});

test('MatchDetail adds sticky mobile quick-access nav immediately below Scoreboard with stable section IDs', () => {
  const detailSrc = readClientFile('src/components/MatchDetail.jsx');
  const chatSrc = readClientFile('src/components/ChatPanel.jsx');
  const predSrc = readClientFile('src/components/PredictionsPanel.jsx');
  const askSrc = readClientFile('src/components/AskMatchPanel.jsx');
  const summarySrc = readClientFile('src/components/InningsSummaryPanel.jsx');
  const feedSrc = readClientFile('src/components/BallFeed.jsx');

  const scoreboardIdx = detailSrc.indexOf('<Scoreboard');
  const quickNavIdx = detailSrc.indexOf('<nav className="mobile-quick-nav"');
  const alertsIdx = detailSrc.indexOf('<div className="alerts-bar">');
  assert.ok(scoreboardIdx !== -1 && quickNavIdx > scoreboardIdx && quickNavIdx < alertsIdx);

  // Required quick-nav items & order.
  assert.match(detailSrc, /label:\s*'Chat',\s*sectionId:\s*'match-chat-section'/);
  assert.match(detailSrc, /label:\s*'Predictions',\s*sectionId:\s*'match-predictions-section'/);
  assert.match(detailSrc, /label:\s*'Ask AI',\s*sectionId:\s*'match-ask-section'/);

  // All target panels have matching stable IDs and no panel duplication.
  assert.match(chatSrc, /id="match-chat-section"/);
  assert.match(predSrc, /id="match-predictions-section"/);
  assert.match(askSrc, /id="match-ask-section"/);
  assert.match(summarySrc, /id="match-summary-section"/);
  assert.match(feedSrc, /id="match-feed-section"/);
  assert.equal((detailSrc.match(/<ChatPanel/g) || []).length, 1);
  assert.equal((detailSrc.match(/<PredictionsPanel/g) || []).length, 1);
  assert.equal((detailSrc.match(/<AskMatchPanel/g) || []).length, 1);
  assert.equal((detailSrc.match(/<InningsSummaryPanel/g) || []).length, 1);
  assert.equal((detailSrc.match(/<BallFeed/g) || []).length, 1);

  // Reduced-motion aware smooth scroll.
  assert.match(detailSrc, /prefers-reduced-motion:\s*reduce/);
  assert.match(detailSrc, /scrollIntoView\(/);
});

test('CSS configures sticky quick-access nav, scroll-margin-top, mobile order, and preserves desktop layout', () => {
  const css = readClientFile('src/index.css');
  const headerSrc = readClientFile('src/components/Header.jsx');

  // Dynamic header height prevents overlap even when header wraps on narrow screens.
  assert.match(headerSrc, /--topbar-height/);
  assert.match(css, /--bg:\s*#080f1c;/i);
  assert.match(css, /--bg-card:\s*#111d30;/i);
  assert.match(css, /--bg-soft:\s*#1c2b42;/i);
  assert.match(css, /--emerald:\s*#10b981;/i);
  assert.match(css, /--text:\s*#f8fafc;/i);
  assert.match(css, /--text-muted:\s*#94a3b8;/i);
  assert.match(css, /\.mobile-quick-nav\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?top:\s*var\(--topbar-height/);
  assert.match(css, /\.mobile-quick-nav\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*0\.95fr\)\s+minmax\(0,\s*1\.25fr\)\s+minmax\(0,\s*0\.95fr\);/);
  assert.match(css, /\.quick-nav-chat\.active/);
  assert.match(css, /\.quick-nav-predict\.active/);
  assert.match(css, /\.quick-nav-ask\.active/);
  assert.match(css, /\.match-anchor-section\s*\{[\s\S]*?scroll-margin-top:\s*calc\(var\(--topbar-height/);
  assert.match(css, /\.detail-secondary\s*\{\s*order:\s*1;\s*\}/);
  assert.match(css, /\.detail-primary\s*\{\s*order:\s*2;\s*\}/);
  assert.match(css, /@media \(max-width:\s*959px\)\s*\{[\s\S]*?\.side-tabs\s*\{\s*display:\s*none;\s*\}/);
  const sideTabsGridIdx = css.indexOf('.side-tabs {\n  display: grid;');
  const sideTabsHideIdx = css.indexOf('@media (max-width: 959px)');
  assert.ok(sideTabsGridIdx !== -1 && sideTabsHideIdx > sideTabsGridIdx, 'mobile .side-tabs hide rule must come after base display: grid rule');
  assert.match(css, /\.global-notice \.btn\s*\{[\s\S]*?white-space:\s*nowrap;/);
  assert.match(css, /@media \(max-width:\s*399px\)\s*\{[\s\S]*?\.quick-nav-btn\s*\{[\s\S]*?min-height:\s*40px;/);
  assert.match(css, /@media \(min-width:\s*960px\)\s*\{[\s\S]*?\.mobile-quick-nav\s*\{\s*display:\s*none;\s*\}/);
  assert.match(css, /@media \(min-width:\s*960px\)\s*\{[\s\S]*?\.detail-primary\s*\{\s*order:\s*1;\s*\}[\s\S]*?\.detail-secondary\s*\{\s*order:\s*2;\s*\}/);
  assert.match(css, /\.voice-icon-btn\s*\{[\s\S]*?min-width:\s*3[68]px;[\s\S]*?min-height:\s*3[68]px;/);
});

test('Scoreboard uses a two-column grid layout with right-aligned score and safe wrapping', () => {
  const css = readClientFile('src/index.css');
  assert.match(css, /\.scoreboard-main\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto;[\s\S]*?align-items:\s*center;/);
  assert.match(css, /\.scoreboard-teams\s*\{[\s\S]*?min-width:\s*0;/);
  assert.match(css, /\.scoreboard-score\s*\{[\s\S]*?text-align:\s*right;[\s\S]*?justify-self:\s*end;/);
  assert.match(css, /\.score-overs\s*\{[\s\S]*?white-space:\s*nowrap;/);
  assert.match(css, /\.target-badge\s*\{[\s\S]*?white-space:\s*nowrap;/);
});
