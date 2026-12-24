# Architecture

## Data Models (`server/src/models/`)

Krikbuzz Live uses MongoDB with Mongoose (ES modules). All models include `timestamps: true` (`createdAt`, `updatedAt`) and strip internal `__v` fields in JSON serialization.

### Relationships

```text
User  1 ───< Prediction >─── 1  Match
User  1 ───< Chat       >─── 1  Match
Match 1 ───< Ball
```

- **`User`** is referenced by `Prediction.user` and `Chat.user`.
- **`Match`** is referenced by `Ball.match`, `Prediction.match`, and `Chat.match`.

### Models Summary

| Model | Purpose | Key Fields & Constraints |
| --- | --- | --- |
| `User` | Accounts and roles | `name`, `email` (unique, lowercase), `passwordHash` (`select: false` and stripped in `toJSON`/`toObject`), `role` (`fan` \| `admin`, default `fan`). |
| `Match` | Match metadata & live scoreboard snapshot | `matchId` (unique slug, e.g. `demo`), `title`, `teams.home` / `teams.away` (`name`, `shortName`), `status` (`upcoming` \| `live` \| `innings_break` \| `completed` \| `abandoned`), `format` (`T20` \| `ODI` \| `TEST`), `totalOvers`, `currentInnings`, `cycleStartSeq` (sequence watermark isolating the current match cycle), `scoreboard` (`battingTeam`, `bowlingTeam`, `runs`, `wickets`, `overs`, `balls`, `target`, `lastSeq`, `result`), `startedAt`, `completedAt`. |
| `Ball` | Ordered ball-by-ball event log | `match` (ref `Match`), `seq` (int >= 1, unique per match), `innings`, `over`, `ball` (1–6), `runs` (0–7), `extras` (`type`, `runs`), `wicket` (`isWicket`, `kind`, `playerOut`), `commentary`, `timestamp`. |
| `Prediction` | Per-over fan run-bucket predictions | `user` (ref `User`), `match` (ref `Match`), `cycleStartSeq` (match cycle watermark copied from `Match.cycleStartSeq`), `innings`, `over`, `bucket` (`0-5` \| `6-10` \| `11+`), `points`, `status` (`pending` \| `won` \| `lost` \| `void`). |
| `Chat` | Per-match live chat messages | `user` (ref `User`), `match` (ref `Match`), `text` (1–500 chars), `moderationStatus` (`visible` \| `pending` \| `flagged` \| `hidden` \| `deleted`, default `visible`), `timestamp`. |

### Important Indexes

| Model | Index | Options | Purpose |
| --- | --- | --- | --- |
| `User` | `{ email: 1 }` | `unique` | Prevents duplicate accounts and speeds up email lookup. |
| `Match` | `{ matchId: 1 }` | `unique` | Prevents duplicate match slugs and enables direct slug lookup. |
| `Match` | `{ status: 1 }` | — | Filters matches by lifecycle state (e.g., live vs upcoming). |
| `Ball` | `{ match: 1, seq: 1 }` | `unique` | Guarantees unique sequence numbers per match and serves ordered replay queries (`seq > lastSeq`, sorted ascending). |
| `Ball` | `{ match: 1, innings: 1, over: 1, ball: 1 }` | — | Supports per-over aggregation and lookup. |
| `Prediction` | `{ user: 1, match: 1, cycleStartSeq: 1, innings: 1, over: 1 }` | `unique` | Enforces exactly one prediction per user per match cycle, innings, and over (allowing new predictions in subsequent demo match cycles). |
| `Prediction` | `{ match: 1, cycleStartSeq: 1, innings: 1, over: 1, status: 1 }` | — | Speeds up cycle-scoped settlement queries when an over completes. |
| `Chat` | `{ match: 1, timestamp: 1 }` | — | Chronological retrieval of all chat messages for a match. |
| `Chat` | `{ match: 1, moderationStatus: 1, timestamp: 1 }` | — | Chronological retrieval filtered by moderation state. |

### Prediction Index Migration

Earlier versions lacked `cycleStartSeq` and used the unique index `{ user: 1, match: 1, innings: 1, over: 1 }`. On server startup, `ensurePredictionIndexes()` idempotently:

1. Backfills existing documents missing `cycleStartSeq` by setting `cycleStartSeq: 0` (preserving all other fields).
2. Drops the legacy `{ user, match, innings, over }` and `{ match, innings, over, status }` indexes if present (leaving any unrelated indexes untouched).
3. Creates the new cycle-scoped indexes via `Prediction.createIndexes()`.

If migrating manually in `mongosh`:

```js
db.predictions.updateMany(
  { cycleStartSeq: { $exists: false } },
  { $set: { cycleStartSeq: 0 } }
);
db.predictions.dropIndex("user_1_match_1_innings_1_over_1");
db.predictions.dropIndex("match_1_innings_1_over_1_status_1");
```

## Real-Time Chat & AI Moderation Flow

1. `POST /api/matches/:id/chat` passes through `authenticate` (JWT) → `createUserRateLimiter` (in-memory sliding window, max `5` messages per user per `10s`, returning `429` with `Retry-After`) → `chatController.createChatMessage`.
2. `chatService.postChatMessage()` verifies the match exists (`404`), validates trimmed `text` length (`1–500` chars, `400`), and calls `moderationService.moderateChatMessage(text)`.
3. `moderationService` calls the Gemini REST API (`x-goog-api-key` header, never in the URL) with a configurable timeout (`MODERATION_TIMEOUT_MS`, default `5000ms`):
   - `allowed: true` → persists to `Chat`, builds a sanitized payload (`user: { id, name }`), and broadcasts `{ "type": "chat", "chat": { ... } }` to WebSocket clients subscribed to that match.
   - `allowed: false` or Gemini `blockReason: "SAFETY"` → rejects with `422` without persisting or broadcasting.
   - Missing key, timeout, HTTP error, or malformed response → fails safely with `503` without persisting, broadcasting, or exposing provider errors or API keys.
4. `wsServer.broadcastChat()` is kept strictly separate from `broadcastBall()` and `replayAndGoLive()` so chat messages never interfere with ball `seq` replay/ordering.

## AI Commentary & Ask the Match

- **`geminiClient.js`** centralizes Gemini REST transport (`x-goog-api-key` header, `GEMINI_MODEL`, `AbortController` timeout, safe `503` failures, zero key/provider-error exposure) for `moderationService`, `commentaryService`, and `askMatchService`.
- **AI Ball-by-Ball Commentary (`commentaryService.js`):**
  - Triggered asynchronously via `queueBallCommentary()` from `server.js` after `wsManager.broadcastBall()` so it never blocks simulator ticks, HTTP responses, or live ball delivery.
  - Uses only persisted `Match` and `Ball` facts (no invented players/events).
  - Deduplicates per `(matchId, seq)` with bounded `completedKeys` and `inFlightKeys` sets.
  - Failures (missing key, timeout, HTTP error, malformed JSON) are logged safely and skipped without affecting ball persistence or live delivery.
  - Delivered via a separate WebSocket event: `{ "type": "commentary", "seq": <seq>, "commentary": "..." }`.
- **Ask the Match (`askMatchService.js` / `POST /api/matches/:id/ask`):**
  - Authenticated endpoint validating `question` (`2–300` chars).
  - Loads persisted `Match`, current-cycle aggregate stats, and up to the last `24` `Ball` documents before calling Gemini.
  - System grounding instructions forbid inventing facts and explicitly instruct the model to state when requested information is unavailable; user questions are treated as untrusted data.
  - Fails safely with `503` when Gemini is unavailable or returns malformed output (no fabricated fallback answers).

## Multi-Instance WebSocket Scaling (Redis Pub/Sub)

- **`server/src/config/redis.js`** enables horizontal scaling across multiple backend instances when `REDIS_URL` is configured (and degrades cleanly to `single-instance` mode when unset, never claiming `multiInstanceReady: true` unless both pub and sub clients are connected and subscribed to all channels).
- **Distributed event channels:**
  - `krikbuzz:events:ball` — Published after MongoDB persistence (`Ball.create` + `Match.findOneAndUpdate`) and prediction settlement succeed. Envelope: `{ eventId, originInstanceId, type: "ball", matchId, seq, ball, publishedAt }`.
  - `krikbuzz:events:chat` — Published only after AI moderation passes and MongoDB `Chat.create` succeeds (`moderationStatus: "visible"` enforced both in `chatService` and as defense-in-depth in `publishChatEvent`). Envelope: `{ eventId, originInstanceId, type: "chat", matchId, chat, publishedAt }`.
  - `krikbuzz:events:commentary` — Published after asynchronous AI commentary generation succeeds and passes validation. Envelope: `{ eventId, originInstanceId, type: "commentary", matchId, seq, commentary, publishedAt }`.
- **Origin-echo and duplicate prevention:**
  - Subscriber instances share one envelope validation and deduplication pipeline: messages matching `originInstanceId`, already-seen `eventId`, or already-seen entity delivery keys (`chat:<id>`, `commentary:<matchId>:<seq>`) are dropped before invoking local `wsManager` broadcasts.
  - `wsServer` preserves exact client event schemas (`ball`, `chat`, `commentary`), continues deduplicating balls by `client.lastSentSeq`, and replays missed balls from MongoDB in ascending `seq` order before draining live events.
- **Single-leader simulator coordination:**
  - In Redis mode, `simulatorService` acquires/renews an atomic Redis lease (`krikbuzz:sim:leader:<matchId>`, `SET NX PX` + Lua compare-and-pexpire/del) before each tick so only one backend instance advances the demo match.
  - On Redis outage, Redis-configured instances pause simulator advancement rather than racing independently, and Redis publish failures never corrupt MongoDB data or sequence ordering.

## AI Innings Summaries (G2)

- **`server/src/models/InningsSummary.js`** persists one summary document per `(match, cycleStartSeq, innings)` enforced by a unique compound index.
  - Status lifecycle: `pending` → `completed` (with concise `overview` and **exactly 3 distinct** `highlights`) or `failed` (with safe `failureReason`: `ai_rate_limited`, `ai_timeout`, `ai_unavailable`, `invalid_response`, or `insufficient_data`).
- **`server/src/services/inningsSummaryService.js`** detects innings transitions via `detectCompletedInnings(prevMatch, updatedMatch)`, atomically claims generation slots in MongoDB to prevent duplicate/concurrent generation across instances, builds deterministic facts strictly from persisted `Ball` documents (explicitly noting that only `wicketsList[].playerOut` contains player names), and calls Gemini asynchronously (`setImmediate`) so simulator ticks and live WebSocket delivery are never blocked.
- **API:** `GET /api/matches/:id/summaries` (supports optional `cycleStartSeq` and `limit`).
- **Realtime:** WebSocket event `{ "type": "innings_summary", "summary": { ... } }`, distributed across instances via Redis channel `krikbuzz:events:innings_summary` with status-scoped deduplication (`summary:<matchId>:<cycleStartSeq>:<innings>:<status>`).

## Browser Web Push Wicket Notifications (Bonus 1)

- **Setup:** Generate VAPID keys with `npx web-push generate-vapid-keys` and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` in `server/.env`. Only the public key is exposed via `GET /api/push/vapid-public-key`.
- **Models:**
  - `server/src/models/PushSubscription.js` — Associates browser push endpoints (`keys.p256dh`, `keys.auth`) with an authenticated `User` and `matchId`. Compound unique index `(endpoint, matchId)` prevents duplicates while allowing multiple devices per user.
  - `server/src/models/WicketEvent.js` — TTL-backed atomic claim (`matchId`, `seq` unique index) guaranteeing one wicket never triggers duplicate notifications across backend instances.
- **Endpoints:**
  - `GET /api/push/vapid-public-key` — Public VAPID key and enabled flag (never exposes private key).
  - `GET /api/matches/:id/push/status` — Authenticated check of the current user's subscription state for a match.
  - `POST /api/matches/:id/push/subscribe` — Authenticated registration/update (returns `409` if endpoint+match belongs to another user).
  - `DELETE /api/matches/:id/push/subscribe` — Authenticated removal strictly scoped to `req.user.id`.
- **Cross-instance delivery:** After a wicket ball is persisted and scoreboard updated, the event is published on Redis channel `krikbuzz:events:wicket` and dispatched asynchronously via `web-push`. Expired subscriptions returning `404` or `410` are automatically removed, and provider errors never block the simulator or live feed.
- **Frontend:** `client/public/sw.js` handles incoming push messages and opens the target match (`/#/matches/<matchId>`) on click. `WicketAlertsButton` requests notification permission only on explicit user click and handles unsupported/denied/unconfigured states cleanly.

## Offline PWA Scorecard (Bonus 2)

- **Installability:** `client/public/manifest.webmanifest` defines the app name, short name, standalone display mode, theme/background colors, `start_url: "/"`, and icons (`icon.svg`, `icon-192.png`, `icon-512.png`). Linked from `client/index.html`.
- **Service worker registration:** `client/src/services/swRegistration.js` safely registers `/sw.js` on startup without requesting notification permission and catches registration failures gracefully. Existing `push` and `notificationclick` listeners are preserved unchanged.
- **Caching strategy (bounded & versioned):**
  - `krikbuzz-shell-v1` (max 60 entries) — Caches the essential static app shell and built Vite assets (`/assets/*`, manifest, icons). Navigation requests use network-first with cached `/index.html` fallback.
  - `krikbuzz-scorecard-v1` (max 20 entries) — Network-first cache strictly for **public** `GET /api/matches` and `GET /api/matches/:id` responses without an `Authorization` header. Obsolete cache versions are deleted on `activate`.
  - **Never cached:** `/api/auth/*`, `/api/push/*`, `/balls`, `/predictions`, `/chat`, `/ask`, `/leaderboard`, `/summaries`, `/simulate`, or any request carrying an `Authorization` header.
- **Client scorecard cache:** `client/src/services/offlineCache.js` stores sanitized public match snapshots in `localStorage` (`krikbuzz_offline_scorecards_v1`, max 10 matches, FIFO eviction). Sensitive fields (tokens, emails, user objects) are stripped before writing.
- **Offline UX & safety:**
  - `Header` displays an accessible `Online` / `Offline` status pill (`role="status"`).
  - When offline or unreachable, `MatchDetail` and `MatchCentre` display the cached scorecard with an `OFFLINE • CACHED` badge and `"Offline — last updated [time]"` banner (never presenting stale data as `LIVE`), or a helpful empty state if no cache exists.
  - Predictions, fan chat, Ask the Match, and notification toggles are disabled while offline and reject submissions immediately so offline mutations never appear successful.
- **Installation:** Open the deployed HTTPS site (or `http://localhost` in development) in Chrome/Edge/Safari and use the browser's **Install app** / **Add to Home Screen** prompt.
- **Limitations:** Full offline ball-by-ball replay, live WebSocket streams, chat history, AI summaries, predictions, and Ask the Match require network connectivity.

## Voice Ask the Match (Bonus 3)

- **`client/src/services/voiceService.js`** wraps browser Web Speech APIs (`SpeechRecognition` / `webkitSpeechRecognition` and `SpeechSynthesis`) with zero new backend endpoints and no raw audio sent to Gemini.
- **Voice input (`AskMatchPanel`):** Starts only after an explicit click on **Speak question**, populates the existing editable question textarea so users can review/edit before submitting, handles permission denial / unsupported browsers / no-speech / errors clearly, and aborts recognition on unmount or going offline.
- **Voice output:** Provides explicit **Listen** / **Stop** controls per AI answer via `SpeechSynthesis` (no autoplay), cancels prior speech before starting a new answer, and cancels speech cleanly on unmount.
- **Limitations:** Browser `SpeechRecognition` support varies (best supported in Chrome/Edge over HTTPS or `localhost`; limited/unavailable in some Firefox and mobile browsers). Voice input and Ask the Match API submission are disabled while offline.
