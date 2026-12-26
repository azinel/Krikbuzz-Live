# Krikbuzz Live — Architecture Reference

This document describes the **actual implemented architecture** of Krikbuzz Live across the React/Vite PWA frontend, Express/Node.js backend, MongoDB data layer, WebSocket server, Redis scaling layer, Gemini AI integrations, Web Push notifications, and service worker.

> For quickstart instructions, deployed URLs, and environment variables, see [README.md](./README.md).

---

## 1. System Architecture

```mermaid
flowchart TB
    subgraph ClientLayer["Client Browser / PWA"]
        UI["React 19 UI (Hash Routing)"]
        Hooks["useMatchSocket / useOnlineStatus"]
        Cache["offlineCache.js (localStorage)"]
        SW["public/sw.js (Shell + Scorecard + Push)"]
    end

    subgraph ServerLayer["Backend Instance (Node.js + Express)"]
        App["app.js (CORS, JSON, Routes, Error Handler)"]
        WS["wsServer.js (/ws Auth, Chunked Replay, Broadcast)"]
        Sim["simulatorService.js (2.5s ball cadence)"]
        Pred["predictionService.js"]
        Chat["chatService.js + moderationService.js"]
        Comm["commentaryService.js"]
        Sum["inningsSummaryService.js"]
        Ask["askMatchService.js"]
        Push["pushService.js (web-push + VAPID)"]
        Redis["config/redis.js (Pub/Sub + Leader Lease)"]
    end

    subgraph ExternalLayer["Data & External Services"]
        Mongo["MongoDB (8 Mongoose Models)"]
        RedisSvc["Redis Server (Optional)"]
        Gemini["Google Gemini REST API"]
        PushSvc["Browser Push Endpoints"]
    end

    UI -->|"REST + Bearer JWT"| App
    Hooks -->|"WSS /ws?matchId&since"| WS
    UI <--> Cache
    UI <--> SW
    App --> Pred
    App --> Chat
    App --> Ask
    App --> Push
    Sim --> Mongo
    Sim --> Pred
    Sim --> Comm
    Sim --> Sum
    Sim --> Push
    Sim -.->|"Leader lease"| Redis
    Chat --> Gemini
    Comm --> Gemini
    Sum --> Gemini
    Ask --> Gemini
    Pred --> Mongo
    Chat --> Mongo
    Sum --> Mongo
    Ask --> Mongo
    WS --> Mongo
    WS <--> Redis
    Redis <--> RedisSvc
    Push -.-> PushSvc
    PushSvc -.-> SW
```

### Startup & Shutdown Lifecycle (`server/src/server.js`)

Startup executes strictly in order so traffic is never accepted before dependencies are ready:

1. Load environment variables (`server/src/config/env.js`).
2. Connect to MongoDB (`connectDB()` in `server/src/config/db.js`, `serverSelectionTimeoutMS: 5000`). Credentials are redacted in all logs.
3. Run `ensurePredictionIndexes()` to backfill legacy `Prediction` documents lacking `cycleStartSeq` and replace legacy indexes safely.
4. Call `ensureDemoMatch()` to idempotently upsert the `demo` match document.
5. Connect the Redis hub (`createRedisHub({ allowDisconnectedStart: true })`) and log `realtime_hub_status` (`mode`, `multiInstanceReady`, `instanceId`).
6. Start the HTTP listener (`app.listen(PORT)`) and attach the native WebSocket server (`attachWebSocketServer(server)`).
7. Register Redis event handlers (`ball`, `chat`, `commentary`, `innings_summary`, `wicket`), leader coordinator (when `REDIS_URL` is configured), and service commit callbacks.
8. Call `startSimulator('demo')`.

On `SIGINT` / `SIGTERM`, `shutdown()` clears commit handlers, stops all active and in-flight simulators (`stopAllSimulators()`), releases Redis leader leases and closes Redis connections, closes WebSocket connections (terminating heartbeat timers), closes the HTTP server, and disconnects Mongoose before exiting `0` (`1` on failure).

---

## 2. Frontend Architecture (`client/src/`)

### Routing & State

- **`App.jsx`** uses hash routing (`#/matches/:matchId`) so deep links (including Web Push `notificationclick` targets) work on static hosting without server rewrites.
- **`AuthContext.jsx` + `services/authStorage.js`** persist `{ token, user }` in `localStorage` under `krikbuzz_live_auth`. On load, expired JWTs are detected locally via `isJwtExpired()` and cleared with a session-expired notice. Any `401` on an authenticated REST call or WebSocket close code `1008` triggers automatic sign-out and prompts re-authentication.

### Components & Responsibilities

| Component | Responsibility |
| --- | --- |
| `Header.jsx` | Sticky broadcast header, back navigation, online/offline indicator pill, auth controls |
| `AuthModal.jsx` | Login / signup modal with validation and error feedback |
| `MatchCentre.jsx` | Lobby listing matches from `GET /api/matches` with offline cached-list fallback |
| `MatchDetail.jsx` | Live match coordinator: fetches match/balls/summaries, manages WebSocket hook, sticky mobile quick-access navigation (`Chat`, `Predictions`, `Ask AI`), offline stale banners, and match-switch request guards |
| `Scoreboard.jsx` | Two-column responsive scoreboard (left: match/team info & target; right: score, overs & `seq`) plus recent-deliveries ticker |
| `BallFeed.jsx` | Reverse-chronological ball-by-ball feed with delivery badges, inline AI commentary states, and **Load older** backward pagination |
| `InningsSummaryPanel.jsx` | Displays persisted AI innings summaries (overview + `3` highlights), pending indicator, and honest failure messages |
| `PredictionsPanel.jsx` | Over prediction form (`0-5`, `6-10`, `11+`), locking/status display, and match leaderboard |
| `ChatPanel.jsx` | Fan chat stream and composer handling `429` (rate limit), `422` (moderation reject), and `503` (unavailable) responses clearly |
| `AskMatchPanel.jsx` | Data-grounded Q&A panel with icon-only mic button (`aria-label="Speak question"`) and opt-in speech playback |
| `WicketAlertsButton.jsx` | Explicit opt-in toggle for Web Push wicket notifications with permission/unsupported state messages |

### Client Services, Hooks & Utilities

- **`services/api.js`:** Fetch wrapper injecting `Authorization: Bearer`, parsing structured `{ error: { message, details } }` errors and `Retry-After` headers, and building WebSocket URLs (`buildWebSocketUrl`).
- **`hooks/useMatchSocket.js`:** Manages WebSocket lifecycle, tracks `lastSeqRef`, dispatches `ball`/`chat`/`commentary`/`innings_summary`, handles exponential-backoff reconnect (`1s`–`10s`), and treats close code `1008` (or expired JWT on failed open) as an auth error.
- **`hooks/useOnlineStatus.js`:** Tracks `navigator.onLine` and browser `online`/`offline` events.
- **`services/offlineCache.js`:** Reads/writes sanitized public scoreboard snapshots in `localStorage` with bounded eviction.
- **`services/swRegistration.js`:** Safe service worker registration failing gracefully if unsupported or blocked.
- **`services/pushNotifications.js`:** Subscribes/unsubscribes browser `PushManager` subscriptions using the backend's VAPID public key.
- **`services/voiceService.js`:** Feature detection, session wrapper, error mapping, and cleanup for `SpeechRecognition` / `webkitSpeechRecognition` and `SpeechSynthesis`.
- **`utils/matchState.js`:** Pure state helpers for scoreboard updates, ball/chat/summary deduplication, bounded memory caps, and backward-pagination cursor safety.

### Visual Layout & Broadcast Theme

- Dark sports-broadcast tokens (`#080F1C` canvas, `#111D30` cards, `#1C2B42` secondary surfaces, `#10B981` primary green, `#F8FAFC` / `#94A3B8` text) with distinct accents on **Chat**, **Predictions**, and **Ask AI**.
- On viewports `< 960px`, `.detail-secondary` renders above `.detail-primary` and a sticky `.mobile-quick-nav` bar provides one-tap scrolling to Chat, Predictions, and Ask AI while hiding the duplicate in-panel `.side-tabs`.

---

## 3. Backend Layering (`server/src/`)

| Directory | Responsibility |
| --- | --- |
| `config/` | `env.js` (dotenv loader), `db.js` (Mongoose connect/disconnect + URI redaction), `redis.js` (pub/sub hub + leader lease) |
| `models/` | 8 Mongoose schemas (`User`, `Match`, `Ball`, `Prediction`, `Chat`, `InningsSummary`, `PushSubscription`, `WicketEvent`) |
| `routes/` | Express routers: `authRoutes.js`, `matchRoutes.js`, `pushRoutes.js` |
| `controllers/` | Thin HTTP request/response adapters (`auth`, `match`, `prediction`, `chat`, `ask`, `inningsSummary`, `push`) |
| `middleware/` | `auth.js` (`authenticate`, `requireAdmin`), `rateLimit.js` (`createUserRateLimiter`), `errorHandler.js` (`notFoundHandler`, `errorHandler`) |
| `services/` | Business logic decoupled from HTTP and WebSockets |
| `websocket/` | `wsServer.js` (upgrade auth, chunked replay, live buffering, broadcasting, heartbeats, backpressure) |
| `utils/` | `AppError.js` (operational HTTP error class) |

---

## 4. MongoDB Data Models & Indexes

| Model | Key Fields | Important Indexes & Constraints |
| --- | --- | --- |
| `User` | `name`, `email`, `passwordHash` (`select: false`), `role` (`fan` \| `admin`) | `unique` on `email`; `toJSON`/`toObject` strip `passwordHash` and `__v` |
| `Match` | `matchId`, `title`, `teams.{home,away}`, `status` (`upcoming` \| `live` \| `innings_break` \| `completed` \| `abandoned`), `format`, `totalOvers`, `currentInnings`, `cycleStartSeq`, `scoreboard`, `startedAt`, `completedAt` | `unique` on `matchId`; index on `status` |
| `Ball` | `match` (ref `Match`), `seq` (≥ 1), `innings`, `over`, `ball` (1–6), `runs` (0–7), `extras.{type,runs}`, `wicket.{isWicket,kind,playerOut}`, `commentary`, `timestamp` | `unique` `{ match: 1, seq: 1 }` (ordered replay & duplicate prevention); `{ match: 1, innings: 1, over: 1, ball: 1 }` |
| `Prediction` | `user` (ref `User`), `match` (ref `Match`), `cycleStartSeq`, `innings`, `over`, `bucket` (`0-5` \| `6-10` \| `11+`), `points`, `status` (`pending` \| `won` \| `lost` \| `void`) | `unique` `{ user: 1, match: 1, cycleStartSeq: 1, innings: 1, over: 1 }`; settlement index `{ match: 1, cycleStartSeq: 1, innings: 1, over: 1, status: 1 }` |
| `Chat` | `user` (ref `User`), `match` (ref `Match`), `text` (1–500), `moderationStatus`, `timestamp` | `{ match: 1, timestamp: 1 }`; `{ match: 1, moderationStatus: 1, timestamp: 1 }` |
| `InningsSummary` | `match` (ref `Match`), `matchId`, `cycleStartSeq`, `innings`, `status` (`pending` \| `completed` \| `failed`), scoreboard snapshot, `totalBallsRecorded`, `overview`, `highlights`, `failureReason`, `generatedAt` | `unique` `{ match: 1, cycleStartSeq: 1, innings: 1 }`; `{ match: 1, cycleStartSeq: -1, innings: 1 }`; schema validator enforces **exact 3 distinct non-empty highlights** when `status === 'completed'` |
| `PushSubscription` | `user` (ref `User`), `matchId`, `endpoint` (HTTPS or loopback HTTP), `keys.{p256dh,auth}`, `expirationTime`, `userAgent` | `unique` `{ endpoint: 1, matchId: 1 }`; `{ user: 1, matchId: 1 }`; index on `user` and `matchId` |
| `WicketEvent` | `matchId`, `seq`, `claimedBy`, `createdAt` | `unique` `{ matchId: 1, seq: 1 }`; TTL `expires: 604800` (7 days) |

Historical `Ball` documents are **never deleted** on cycle rollover.

---

## 5. Simulator, Scoring & Event Flow

### Match Lifecycle & Timing (`server/src/services/simulatorService.js`)

- **Seed:** `matchId: 'demo'`, `Krikbuzz Live Demo T20`, `India (IND)` vs `Australia (AUS)`, `totalOvers: 5`.
- **Delivery cadence:** `DEFAULT_INTERVAL_MS = 2500` (2.5 s, ≤ 3 s), scheduled against a **fixed-cadence anchor** (`state.nextDueAtMs`) so normal DB/Redis/settlement latency is absorbed within the slot rather than drifting every ball. If a tick overruns the interval, the next tick schedules at `0` ms after the in-flight tick finishes — never overlapping or duplicating sequence numbers.
- **Over break:** `DEFAULT_OVER_BREAK_MS = 0` (no over break by default). When an optional positive `overBreakMs` override is provided, it applies only when `isLegalDelivery(lastBall) && scoreboard.overs > 0 && scoreboard.balls === 0` so an extra at the start of a new over never triggers a second break; `getNextDeliveryDelayMs` uses `Math.max(intervalMs, overBreakMs)` on completed overs so default `overBreakMs = 0` preserves the 2.5 s cadence.
- **Fast-path tick reads & telemetry:** On steady-state leader delivery ticks, `acquireOrRenew`, `Match.findOne`, and `Ball.findOne` execute in parallel and are passed into `runSimulationStep()` (`prefetchedMatch`, `prefetchedLastBall`), skipping duplicate `Match.findOne`, `Ball.findOne`, and empty `reconcileMatchState()` scans when `lastBall.seq <= scoreboard.lastSeq`. Standby non-leader ticks and mid-interval lease-renewal wakes skip MongoDB reads completely. Structured logs include `timingMs` (`leaseMs`, `fetchMs`, `reconcileMs`, `ballWriteMs`, `matchUpdateMs`, `settleMs`, `totalTickMs`, `scheduleDelayMs`, `driftMs`).
- **State transitions:**
  - `live` (innings 1) → `innings_break` when all out (`wickets >= 10`) or `overs >= totalOvers` (`target = runs + 1`).
  - `innings_break` → `live` (innings 2) with teams swapped and innings counters reset.
  - `live` (innings 2) → `completed` on chase complete (`runs >= target`), all out, or `overs >= totalOvers`.
  - `completed` / `abandoned` → voids pending predictions for the finished cycle and starts a new cycle in `live` innings 1 with `cycleStartSeq = prevLastSeq` (global `seq` keeps rising).
- **Concurrent start & shutdown safety:** `startingSimulators` stores `{ promise, cancelled }` per match. Simultaneous `startSimulator()` calls await the same promise instead of creating duplicate timers, and `stopSimulator()` / `stopAllSimulators()` cancel an in-flight startup so it never registers active state or schedules timers after awaiting MongoDB.

### Ball Persistence, Sequence Numbers & Reconciliation

No MongoDB multi-document transactions are required (compatible with standalone MongoDB):

1. `reconcileMatchState()` checks for any `Ball` documents with `seq > match.scoreboard.lastSeq` and replays them onto `Match` via compare-and-swap (`findOneAndUpdate` guarded by `'scoreboard.lastSeq': current.scoreboard.lastSeq`).
2. The new `Ball` is inserted with `seq = prevLastSeq + 1` (protected by the unique `{ match, seq }` index).
3. `Match` is updated with CAS on `scoreboard.lastSeq === prevLastSeq`.
4. Only **after** both MongoDB writes succeed does the simulator settle predictions and emit `onBallCommitted` (broadcasting WS, publishing Redis, queuing async commentary, and triggering wicket push alerts if applicable) and `onInningsCompleted` (queuing async innings summary).

### Legal-Ball & Extras Calculation

- **Legal deliveries** (`none`, `bye`, `leg_bye`): increment `balls` (`0`–`5`). Reaching `6` resets `balls` to `0` and increments `overs`.
- **Illegal deliveries** (`wide`, `no_ball`, `penalty`): add runs (`ball.runs + ball.extras.runs`) to the team total **without** incrementing `balls` or `overs`.

### Ball Delivery & Realtime Event Flow

```mermaid
sequenceDiagram
    participant Sim as simulatorService
    participant DB as MongoDB
    participant Pred as predictionService
    participant WS as wsServer (Origin)
    participant Redis as Redis Pub/Sub
    participant Other as Peer Instance WS
    participant AI as Commentary / Summary
    participant Push as pushService

    Sim->>DB: Insert Ball (seq = prevLastSeq + 1)
    Sim->>DB: CAS update Match.scoreboard (lastSeq == prevLastSeq)
    Sim->>Pred: Settle completed over / void unreachable overs
    Sim->>WS: broadcastBall(matchId, ball)
    Sim-->>Redis: publishBallEvent(matchId, ball)
    Redis-->>Other: Deliver ball (origin suppressed)
    Other->>Other: broadcastBall(matchId, ball)
    Sim-->>AI: setImmediate queueBallCommentary(match, ball)
    opt Wicket fell
        Sim-->>Redis: publishWicketEvent(matchId, wicketEvent)
        Sim-->>Push: setImmediate queueWicketNotifications
        Push->>DB: Atomic claim WicketEvent (matchId, seq)
    end
    opt Innings ended
        Sim-->>AI: setImmediate queueInningsSummary(match, innings)
    end
```

---

## 6. WebSocket Protocol, Replay & Backpressure (`server/src/websocket/wsServer.js`)

- **Endpoint:** `GET /ws?matchId=<id>&since=<seq>` (non-negative integer `since`, validated `matchId` existing in MongoDB).
- **Authentication:** JWT verified during HTTP upgrade from `Authorization: Bearer <token>` or `?token=<jwt>`. Query-string tokens are **never** written to logs or error responses.
- **Event envelopes:**
  - `{ "type": "ball", "seq": 12, "ball": { ... } }`
  - `{ "type": "chat", "chat": { ... } }`
  - `{ "type": "commentary", "seq": 12, "commentary": "..." }`
  - `{ "type": "innings_summary", "summary": { ... } }`
- **Constants:**
  - `DEFAULT_REPLAY_CHUNK_SIZE = 100`
  - `MAX_BUFFERED_BYTES = 1 MiB` (terminates slow clients exceeding limit)
  - `replayHighWaterBytes = floor(maxBufferedBytes / 2)`
  - `DEFAULT_REPLAY_DRAIN_TIMEOUT_MS = 5000` (`REPLAY_DRAIN_POLL_MS = 20`)
  - `MAX_LIVE_BUFFER_MESSAGES = 1000`
  - `DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000`

### Cross-Cycle Reconnect & Replay Flow

```mermaid
flowchart TD
    Connect["Client upgrades /ws?matchId&since"] --> Auth["Verify JWT & match exists"]
    Auth -->|"Invalid"| Reject["Reject HTTP upgrade (401 / 400 / 404)"]
    Auth -->|"Valid"| Buffer["Register client with replaying=true & liveBuffer"]
    Buffer --> Snapshot["Query highest persisted Ball seq (upToSeq)"]
    Snapshot --> Chunk["Replay Ball where seq > cursorSeq AND seq <= upToSeq (limit 100, asc)"]
    Chunk --> DrainWait{"ws.bufferedAmount > highWater?"}
    DrainWait -->|"Yes"| Wait["Poll drain up to 5000ms (terminate if > 1 MiB)"]
    Wait --> Send["Send ball message & advance lastSentSeq"]
    DrainWait -->|"No"| Send
    Send --> More{"More balls <= upToSeq?"}
    More -->|"Yes"| Chunk
    More -->|"No"| DrainLive["Drain buffered live messages (skip seq <= lastSentSeq)"]
    DrainLive --> Live["Set replaying=false; stream live events"]
```

Because replay queries `{ match: matchObjectId, seq: { $gt: cursorSeq, $lte: upToSeq } }` **without** filtering by `cycleStartSeq`, reconnecting clients recover every missed persisted delivery across simulator cycle rollovers.

---

## 7. Redis Scaling & Leader Election (`server/src/config/redis.js`)

When `REDIS_URL` is configured, each backend instance runs dedicated Redis clients for publishing, subscribing, and leader leasing:

- **Pub/sub channels:**
  - `krikbuzz:events:ball`
  - `krikbuzz:events:chat`
  - `krikbuzz:events:commentary`
  - `krikbuzz:events:innings_summary`
  - `krikbuzz:events:wicket`
- **Origin suppression & deduplication:** Events include origin `instanceId` and `eventId`. Receiving instances ignore their own events and track up to `5000` seen event IDs and delivery keys (`MAX_SEEN_EVENT_IDS`, `MAX_SEEN_DELIVERY_KEYS`).
- **Simulator leader lease:** Key `krikbuzz:sim:leader:<matchId>` with TTL `DEFAULT_LEADER_LEASE_MS = 10_000` ms, renewed every `min(4000, max(20, floor(intervalMs / 2)))` ms (`1250` ms at the default `2500` ms cadence). Only the lease holder advances deliveries.
- **Disconnection behavior:** Reconnects with capped backoff (`MAX_RECONNECT_DELAY_MS = 5000`). If Redis is absent or disconnected, single-instance local delivery continues without corrupting MongoDB, and `multiInstanceReady` accurately reports `false`.

---

## 8. Predictions & Leaderboard (`server/src/services/predictionService.js`)

- **Buckets:** `"0-5"`, `"6-10"`, `"11+"`.
- **Locking:** Server compares requested `(innings, over)` against persisted `Match` state — rejects submissions once the over has started or completed. Client timestamps are ignored.
- **Cycle isolation:** `submitPrediction` records `match.cycleStartSeq`. Duplicate checks, `E11000` handling, settlement, and voiding are scoped to `(user, match, cycleStartSeq, innings, over)`.
- **Legacy migration:** `ensurePredictionIndexes()` runs at startup, backfilling `cycleStartSeq: 0` on pre-cycle documents before dropping legacy unique/settlement indexes and creating the cycle-scoped indexes.
- **Scoring:** Total runs in the over (including extras) map to the actual bucket:
  - Exact match → **10 points** (`won`)
  - Adjacent bucket → **3 points** (`won`)
  - Otherwise → **0 points** (`lost`)
  - Innings/cycle ends before over finishes → **0 points** (`void`)
- **Leaderboard:** Aggregates points across **all cycles** for a match, exposing only `rank`, `name`, `points`, and `predictionCount` (never email or `passwordHash`). Ties break deterministically by `points` descending, then `name` ascending.

```mermaid
stateDiagram-v2
    [*] --> Pending: POST /predictions (before over starts)
    Pending --> Won: Over completes (exact 10 pts / adjacent 3 pts)
    Pending --> Lost: Over completes (non-adjacent 0 pts)
    Pending --> Void: Innings or cycle ends before over completes
    Won --> [*]
    Lost --> [*]
    Void --> [*]
```

---

## 9. Chat Rate Limiting & AI Moderation

- **Rate limiter (`server/src/middleware/rateLimit.js`):** Sliding window per authenticated `user.id` — `5` messages per `10_000 ms` (`Retry-After` header + HTTP `429`).
- **Gemini moderation (`server/src/services/moderationService.js`):**
  - Uses `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-2.5-flash`), and `MODERATION_TIMEOUT_MS` (default `5000 ms`) via shared `geminiClient.js` (`x-goog-api-key` header, AbortController timeout, secret redaction in logs).
  - **Fail-closed:** Rejected verdicts (`allowed: false` or `promptFeedback.blockReason === 'SAFETY'`) return HTTP `422` and are never persisted or broadcast. Timeouts, malformed JSON, missing API keys, and upstream errors return HTTP `503`.
  - **HTTP `429` cooldown:** Activates a global per-instance cooldown (`DEFAULT_MODERATION_COOLDOWN_MS = 30_000 ms`, honoring `Retry-After` capped at `MAX_RETRY_AFTER_MS = 120_000 ms`) during which requests fail immediately with `503` without calling Gemini.
- **Persistence before broadcast:** `chatService.js` saves accepted messages to MongoDB before emitting `onChatCommitted` to local WebSockets and Redis.

---

## 10. AI Commentary, Ask the Match & Innings Summaries

### Per-Delivery AI Commentary (`server/src/services/commentaryService.js`)

- Triggered asynchronously via `setImmediate` for **every persisted ball** (`seq >= 1`). Never blocks simulator ticks or live ball WebSocket broadcasts.
- Uses strictly the persisted match snapshot and ball JSON (no invented player names or speeds).
- **Controlled retries:** `DEFAULT_MAX_ATTEMPTS = 3`, exponential backoff from `DEFAULT_RETRY_BASE_MS = 2000 ms` capped at `MAX_RETRY_DELAY_MS = 30_000 ms` (honoring `retryAfterMs`). Retryable failures: network/timeout (`httpStatus === null`), `408`, `429`, `>= 500`, and malformed responses. Retry timers call `.unref()` so shutdown is never stalled.
- **Deduplication & bounds:** `inFlightKeys`, `completedKeys`, `attemptCounts`, and `retryTimers` are keyed by `${matchId}:${seq}` and bounded at `MAX_TRACKED_KEYS = 5000` (FIFO eviction).

```mermaid
flowchart TD
    BallOK["Ball persisted & scoreboard updated"] --> Queue["setImmediate queueBallCommentary"]
    Queue --> Guard{"In-flight / completed / attempts > 3?"}
    Guard -->|"Yes"| Skip["Skip"]
    Guard -->|"No"| Call["Call Gemini (JSON commentary <= 300 chars)"]
    Call -->|"Valid"| Done["Mark completed & broadcast commentary + Redis"]
    Call -->|"Retryable error / malformed"| RetryCheck{"attempt < maxAttempts (3)?"}
    RetryCheck -->|"Yes"| Timer["Schedule unref'd exponential retry (2s..30s)"]
    Timer --> Call
    RetryCheck -->|"No"| Drop["Log exhausted (ball remains live)"]
    Call -->|"Non-retryable 4xx"| Stop["Log failure (no retry)"]
```

> **Known limitations:** Commentary lines are not persisted in MongoDB, so late-joining clients only receive commentary emitted while connected, and in-memory retry queues are lost on server restart or leader failover. Non-retryable `4xx` responses leave `attemptCounts` below `maxAttempts`, and a final malformed JSON response does not currently emit `commentary_retries_exhausted`.

### Ask the Match (`server/src/services/askMatchService.js`)

- Authenticated `POST /api/matches/:id/ask`, validated to `2`–`300` characters (`MAX_ANSWER_LENGTH = 1000`).
- Retrieves **only**: match metadata/scoreboard, current-cycle summary aggregation, and the latest `RECENT_BALLS_LIMIT = 24` persisted balls.
- Prompt instructs Gemini to treat the question and data strictly as untrusted input/facts and explicitly refuse questions whose answers are unavailable in stored data. Failures return HTTP `503` with no fabricated fallback.

### Innings Summaries (`server/src/services/inningsSummaryService.js`)

- Triggered asynchronously when `detectCompletedInnings()` observes a transition out of a live innings.
- Atomically claims `(match, cycleStartSeq, innings)` in `InningsSummary` with `status: 'pending'` (stale claims reclaimable after `PENDING_STALE_MS = 60_000 ms`).
- Timeout defaults to `DEFAULT_SUMMARY_TIMEOUT_MS = 10_000 ms` (overridable via `GEMINI_SUMMARY_TIMEOUT_MS`).
- Strictly validates an overview (`10`–`600` chars) and **exactly `3` distinct highlights** (`5`–`240` chars each), both in service parsing and in the Mongoose schema validator.
- Failures transition the document to `status: 'failed'` with a safe `failureReason` (`ai_rate_limited`, `ai_timeout`, `insufficient_data`, `invalid_response`). Both state updates and completions broadcast over WebSockets and Redis.

---

## 11. Wicket Web Push Notifications (`server/src/services/pushService.js`)

- **Endpoints:** `GET /api/push/vapid-public-key` (public), `GET /api/matches/:id/push/status`, `POST /api/matches/:id/push/subscribe`, `DELETE /api/matches/:id/push/subscribe` (authenticated).
- **Security:** `VAPID_PRIVATE_KEY` stays server-side only. Subscriptions must use `https://` (or loopback HTTP in dev/test). Ownership is enforced so one user can never overwrite or delete another user's endpoint.
- **Cross-instance dedup:** On a persisted wicket, the event is published to `krikbuzz:events:wicket` and queued locally. Dispatch atomically inserts a `WicketEvent` (`{ matchId, seq }` unique index, 7-day TTL) so exactly one instance fans out notifications.
- **Cleanup:** Push providers returning `404` or `410` trigger automatic deletion of the expired `PushSubscription`. Provider failures never block the simulator or WebSocket delivery.
- **Notification click:** `client/public/sw.js` opens or focuses `/#/matches/<matchId>`.

---

## 12. Offline PWA & Service Worker (`client/public/sw.js`)

- **Manifest:** `client/public/manifest.webmanifest` (`display: standalone`, `theme_color` / `background_color` `#080F1C`, SVG + 192/512 PNG icons).
- **Cache versioning & caps:**
  - `SHELL_CACHE = 'krikbuzz-shell-v1'` (`MAX_SHELL_ENTRIES = 60`) — static assets & `/index.html`.
  - `SCORECARD_CACHE = 'krikbuzz-scorecard-v1'` (`MAX_SCORECARD_ENTRIES = 20`) — network-first cache for **only** `GET /api/matches` and `GET /api/matches/:id` without an `Authorization` header.
  - Obsolete cache names are deleted on `activate`.
- **Never cached:** `/api/auth/*`, `/api/push/*`, `/balls`, `/chat`, `/predictions`, `/ask`, `/leaderboard`, `/summaries`, `/simulate`, and any request carrying `Authorization`.
- **Client-side offline fallback (`offlineCache.js`):** Stores sanitized public scoreboard snapshots in `localStorage` (`krikbuzz_offline_scorecards_v1`, `krikbuzz_offline_matches_v1`, capped at `MAX_CACHED_SCORECARDS = 10` oldest-first). When offline, cached scorecards are explicitly labeled with their last-updated timestamp, missing caches display a helpful empty state, and mutations (predictions, chat, Ask Match, voice) are disabled.
- **Push coexistence:** Existing `push` and `notificationclick` listeners are preserved unchanged in `public/sw.js`.

---

## 13. Voice Input & Output (`client/src/services/voiceService.js`)

- **Input:** `SpeechRecognition` / `webkitSpeechRecognition` (`continuous: false`, `interimResults: true`, max length `300` chars). Triggered only by an explicit click on the icon-only mic button in `AskMatchPanel.jsx`. Transcript fills the editable text input before submission; **no raw audio is sent to Gemini**.
- **Output:** `SpeechSynthesis` with explicit play/stop toggle (**no autoplay**).
- **Lifecycle & accessibility:** Recognition aborts and speech cancels on component unmount or when going offline. Clear fallback messages appear for permission denial, no speech, network errors, and unsupported browsers. All voice controls are disabled while offline.

---

## 14. Pagination, Bounded Memory & Error Handling

### REST Ball Pagination (`server/src/services/matchService.js`)

- `GET /api/matches/:id/balls` supports `since`, `before`, `limit` (`DEFAULT_BALLS_LIMIT = 100`, `MAX_BALLS_LIMIT = 200`), and `cycleOnly` (defaults to `false`, so `since=N` replays across all cycles). Pass `cycleOnly=true` explicitly to clamp queries to `cycleStartSeq` (used by `MatchDetail.jsx` for the active-cycle match feed).
- Returns `{ balls, hasMore, nextBefore, nextSince, cycleStartSeq }` in ascending `seq` order.

### Bounded Frontend State (`client/src/utils/matchState.js`)

| Constant | Cap | Purpose |
| --- | --- | --- |
| `INITIAL_BALLS_LIMIT` | `100` | Initial balls fetched on match open |
| `OLDER_BALLS_PAGE_SIZE` | `50` | Page size for **Load older** backward pagination |
| `MAX_BALLS_IN_STATE` | `300` | Maximum balls retained in memory |
| `MAX_CHATS_IN_STATE` | `200` | Maximum chat messages retained in memory |
| `MAX_COMMENTARY_IN_STATE` | `300` | Maximum commentary entries retained in memory |
| `MAX_SUMMARIES_IN_STATE` | `20` | Maximum innings summaries retained in memory |
| `MAX_PREDICTIONS_IN_STATE` | `50` | Maximum user predictions retained in memory |
| `MAX_ASK_HISTORY` | `20` | Maximum Ask the Match Q&A entries retained |

- `resolveBackwardPaginationState()` ensures forward `since` catch-up responses never overwrite `hasMore` / `nextBefore` backward-pagination cursors.
- `applyOlderBallsResult()` guards stale **Load older** responses when switching between matches.

### Error Handling

- Centralized `errorHandler.js` normalizes JSON parse failures (`400`), MongoDB duplicate keys (`409`), Mongoose validation errors (`400`), JWT expiry/invalidity (`401`), and unexpected non-operational errors (`500` without leaking internals) into `{ error: { message, details? } }`.

---

## 15. Architecture Trade-Offs

| Area | Implemented Choice | Trade-Off & Rationale |
| --- | --- | --- |
| **MongoDB write consistency** | Compare-and-swap (`scoreboard.lastSeq`) + startup reconciliation, no transactions | Works on standalone local MongoDB without replica-set setup, while preventing duplicate/partial state updates; rare crash between `Ball` insert and `Match` update heals on the next tick via `reconcileMatchState()`. |
| **AI commentary reliability** | Asynchronous `setImmediate` + bounded in-memory retries (`3` attempts), non-persisted | Keeps live ball broadcasts completely unblocked and avoids extra DB writes per commentary line; trade-off is that late joiners don't see past commentary and retries are lost on restart or failover. |
| **Chat moderation** | Fail-closed Gemini check (`422` reject, `503` on outage/`429` cooldown) | Protects community safety so unmoderated text is never published; trade-off is chat becomes temporarily unavailable during Gemini outages or free-tier quota saturation. |
| **Rate limit & moderation cooldown** | Per-process `Map` / module timestamp | Zero extra infrastructure required for single-instance runs; trade-off is limits and cooldowns reset on restart and are not shared across multiple backend instances. |
| **Client memory vs history** | Unbounded chunked WS replay + bounded React state (`MAX_BALLS_IN_STATE = 300`) + REST pagination | Protects browser memory during endless demo loops while still letting `GET /api/matches/:id/balls?since=N` recover all cycles server-side. |
| **Frontend routing** | Hash routing (`#/matches/:matchId`) | Deep links and Web Push `notificationclick` targets work on static hosts without custom rewrite rules; trade-off is `#` in URLs. |
| **Match data source** | Built-in `2.5s` simulator (synthetic deliveries) | Guarantees a persistent, always-live demo without paid cricket API keys or external rate limits; not real match data. |

---

## 16. Scaling Discussion: 50 vs 100,000 Concurrent Fans

This section clearly distinguishes **currently implemented behavior** from **proposed improvements** that are not yet built.

### 50 Concurrent Fans *(Architectural Estimate — Not a Production Capacity Benchmark)*

These notes are an architectural estimate for single-match fanout rather than a live Render/Atlas benchmark (only an isolated local loopback 50-client test has been measured in `server/tests/wsLoadReconnect.test.js`):

- **Compute & sockets:** One Node.js backend instance is expected to handle 50 WebSocket connections (or 2+ instances coordinated via the existing Redis pub/sub hub and leader lease). At `2.5s`/ball (`24` balls/min), live ball fanout is ~`1,200` outbound WebSocket frames/min.
- **Database:** MongoDB Atlas (free/shared tier) is expected to handle ~`0.4` ball writes/sec plus occasional predictions, chat, and leaderboard aggregations.
- **Primary bottleneck at 50 fans:** **Google Gemini API quota**, not CPU or MongoDB. Per-ball commentary generates ~`24` calls/min per active match regardless of fan count, while concurrent chat moderation and Ask the Match requests can trigger HTTP `429` cooldowns on low-quota tiers.

### 100,000 Concurrent Fans *(Proposed Scaling Requirements — Not Currently Deployed)*

The items below describe proposed scaling requirements and infrastructure upgrades — none are currently deployed in production. Scaling the current codebase to 100k concurrent fans exposes concrete bottlenecks:

1. **WebSocket Gateway Tier & Backpressure (Bottleneck: single-process sockets & OS limits)**
   - *Current:* Each Express process terminates HTTP and WebSockets directly in `wsServer.js`.
   - *Proposed:* Split stateless REST APIs from horizontally scaled WebSocket gateway nodes (e.g., 10–25 pods behind an L4/L7 load balancer with TLS termination, tuned OS file descriptors, and keepalive limits). Move cross-node fanout to sharded Redis Streams, NATS, or Kafka to avoid classic Redis pub/sub single-channel fanout saturation.
2. **Reconnect Replay Storms (Bottleneck: direct MongoDB reads per WS upgrade)**
   - *Current:* Every reconnecting client triggers `Ball.find` chunks directly against MongoDB inside `replayRangeInChunks()`.
   - *Proposed:* Add randomized exponential jitter on client reconnects, cache the last `N` deliveries per match in Redis (hot replay tier), serve read-heavy REST endpoints (`GET /api/matches`, `GET /api/matches/:id/balls`, `GET /api/matches/:id/summaries`, `GET /api/matches/:id/leaderboard`) through MongoDB read replicas + edge/CDN short-TTL caching (`1–5s`), and reserve MongoDB writes strictly for primary persistence.
3. **Shared State for Rate Limits & Moderation (Bottleneck: per-process memory)**
   - *Current:* `rateLimit.js` (`5` msg / `10s`) and `moderationService.js` `429` cooldowns live in process memory.
   - *Proposed:* Move sliding-window rate limits and circuit-breaker cooldowns to Redis (atomic Lua scripts), add lightweight deterministic pre-filters before calling Gemini, and route accepted chat fanout through batched micro-frames (e.g., `100–250ms` coalescing) so hot chat rooms don't overwhelm clients.
4. **AI Persistence, Queues & Caching (Bottleneck: ephemeral retries & per-user LLM cost)**
   - *Current:* Commentary retries live in memory and are not persisted; Ask the Match calls Gemini per request.
   - *Proposed:* Persist commentary on `Ball` (or a dedicated collection), enqueue commentary/innings summaries/Ask requests onto durable workers (BullMQ/SQS) with backpressure and dead-letter visibility, and cache common Ask the Match answers keyed by `(matchId, lastSeq, normalizedQuestion)`.
5. **Web Push Fanout (Bottleneck: single-callback `Promise.allSettled`)**
   - *Current:* `pushService.js` fetches all `PushSubscription` docs for a match and fans out concurrently inside one `setImmediate` callback.
   - *Proposed:* Chunk subscriptions (e.g., `500–1,000` per job) through a bounded background worker pool with per-provider retry/throttling so a wicket alert doesn't spike process memory or outbound sockets.
6. **Historical Data Growth (Bottleneck: unbounded `Ball` collection)**
   - *Current:* Endless demo cycles append to `Ball` indefinitely (never deleted).
   - *Proposed:* Archive completed cycles to cold object storage (or separate collections partitioned by match/cycle) while retaining hot active-cycle and recent-history data in MongoDB + Redis.

---

## 17. Known Engineering Limitations

1. **In-memory rate limiting & moderation cooldown:** Chat rate limits (`5` / `10s`) and Gemini `429` moderation cooldowns are per-process and not shared across instances via Redis.
2. **Ephemeral AI commentary:** Commentary is not persisted in MongoDB; retry queues live in memory and are lost on restart or leader failover.
3. **Cross-cycle REST replay pagination:** `GET /api/matches/:id/balls?since=N` defaults to `cycleOnly=false` and bounds each response to `limit` (max `200`), returning `hasMore` and `nextSince` so callers page through large gaps cleanly. `MatchDetail.jsx` explicitly passes `cycleOnly: true`.
4. **Ask the Match context window:** Answers are grounded in match metadata, current-cycle aggregates, and the last `24` balls only.
5. **WebSocket `liveBuffer` drain nuance:** If `liveBuffer` fills during a slow replay, oldest buffered live entries could theoretically hit `MAX_LIVE_BUFFER_MESSAGES = 1000`, though normal simulator pacing (`2.5s`/ball) makes this unlikely in typical play.
6. **Minor frontend state polish:** `BallFeed` does not reset its local `visibleLimit` on match switch, and `syncMatch` in `MatchDetail.jsx` omits `signal` at its call site on line 455.
7. **Simulated match data:** No external live cricket data provider is connected.
