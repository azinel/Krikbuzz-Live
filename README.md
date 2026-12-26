# Krikbuzz Live

A real-time cricket match centre featuring a live ball-by-ball scoreboard, authenticated fan chat with fail-closed AI moderation, per-delivery AI commentary, data-grounded **Ask the Match** Q&A, over predictions with a leaderboard, AI innings summaries, Redis multi-instance scaling, Web Push wicket alerts, an offline-capable PWA scorecard, and browser voice support.

> **Important:** The live demo match (`demo`) is driven by a **built-in server-side match simulator** — not a real external live cricket data feed.

## Live Deployment

- **Frontend:** https://krikbuzzlive.netlify.app
- **Backend:** https://krikbuzz-live-hh9p.onrender.com
- **Repository:** https://github.com/azinel/Krikbuzz-Live

## Screenshots

> Screenshot image files are not currently committed in this repository. Add captured assets under a `docs/screenshots/` directory (or link hosted images) and replace the placeholders below.

- _Placeholder: Match centre lobby (desktop and mobile)_
- _Placeholder: Live match scoreboard, recent deliveries, and quick-access navigation (360×800 / 390×844 / 1280×800)_
- _Placeholder: Predictions, AI-moderated chat, and Ask the Match panels_
- _Placeholder: AI innings summary with 3 highlights and offline scorecard banner_

## Features

- **Real-time scoreboard & ball-by-ball feed:** Live updates over native WebSockets with a two-column scoreboard, recent-delivery ticker, and bounded client-side ball history with **Load older** pagination.
- **WebSocket reconnect & complete replay:** JWT-authenticated WebSocket connections replay every missed persisted delivery across simulator cycles in bounded MongoDB chunks before transitioning to live events, without gaps or duplicates.
- **Authentication & role-based access:** Email/password signup and login using `bcryptjs` password hashes and JWT Bearer tokens. Public signup always assigns role `fan`; simulator start/resume (`POST /api/matches/:id/simulate`) is enforced server-side as `admin`-only.
- **Over predictions & leaderboard:** Fans predict total runs per over (`0-5`, `6-10`, `11+`) before the over starts. Predictions lock against persisted match state, settle automatically (`10` exact / `3` adjacent / `0` otherwise) with cycle-scoped uniqueness, void when an innings terminates early, and rank users deterministically on the match leaderboard.
- **Real-time AI-moderated fan chat:** Authenticated chat messages (1–500 chars) pass through a per-user rate limiter (`5` messages per `10` seconds) and **fail-closed** Gemini moderation before persistence and broadcast. Rejected content returns `422`; provider outages or HTTP `429` cooldowns return `503`.
- **AI commentary for every delivery:** Every persisted ball triggers an asynchronous Gemini commentary request (non-blocking, with bounded in-memory retries up to `3` attempts). Because retry state is held in memory per instance, delivery is not guaranteed across sustained Gemini outages or process restarts.
- **Ask the Match:** Authenticated Q&A grounded strictly in persisted match data (match metadata/scoreboard, current-cycle summary aggregation, and the latest `24` balls). Questions unsupported by stored data are refused rather than fabricated.
- **AI innings summaries (3 highlights):** When an innings ends, an asynchronous job atomically claims the `(match, cycleStartSeq, innings)` summary slot in MongoDB, persists an overview plus exactly `3` distinct highlights (or a failure state — never a fabricated fallback), and broadcasts updates over WebSockets.
- **Redis multi-instance coordination:** Optional Redis pub/sub fans out `ball`, `chat`, `commentary`, `innings_summary`, and `wicket` events across backend instances with origin suppression, alongside a distributed simulator leader lease (`krikbuzz:sim:leader:<matchId>`). Single-instance local development works without Redis.
- **Wicket push notifications:** Standard Web Push (VAPID) sends alerts only to fans who explicitly enable notifications for a match. A MongoDB `WicketEvent` unique claim prevents duplicate fanouts across instances, and expired subscriptions (`404`/`410`) are removed automatically.
- **Offline PWA scorecard:** Installable web app manifest and versioned service worker caching the static app shell and public match/scoreboard responses only. Authenticated/private API responses are never cached, cached scorecards are clearly labeled with their last-updated timestamp, and offline mutations are disabled.
- **Voice input & playback:** In **Ask the Match**, browsers supporting the Web Speech API provide an icon-only microphone button (`SpeechRecognition`/`webkitSpeechRecognition`) to transcribe questions into the editable input, and a speaker button (`SpeechSynthesis`) for opt-in answer playback.

## Architecture Overview

```mermaid
flowchart LR
    Client["React + Vite PWA (Netlify)"]
    SW["Service Worker (Shell + Public Scorecard + Push)"]
    API["Express REST API (Render)"]
    WS["Native WebSocket Server (/ws)"]
    Sim["Demo Match Simulator (2.5s ball cadence)"]
    Mongo["MongoDB + Mongoose (Source of Truth)"]
    Redis["Redis Pub/Sub + Leader Lease (Optional)"]
    Gemini["Gemini REST API (Moderation / Commentary / Ask / Summaries)"]
    Push["Browser Push Services (VAPID)"]

    Client -->|"HTTPS REST"| API
    Client -->|"WSS live + replay"| WS
    Client <--> SW
    API --> Mongo
    WS -->|"Chunked seq replay"| Mongo
    Sim -->|"Persist ball then scoreboard"| Mongo
    Sim -.->|"Leader lease"| Redis
    API <--> Redis
    WS <--> Redis
    API --> Gemini
    Sim -.->|"Async commentary & summaries"| Gemini
    API -.->|"Wicket fanout"| Push
    Push -.-> SW
```

For full data models, indexes, sequence diagrams, WebSocket replay mechanics, and engineering trade-offs, see [ARCHITECTURE.md](./ARCHITECTURE.md).

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, Vite 6, ES Modules, CSS custom properties, Web App Manifest, Service Worker, Web Speech API |
| **Backend** | Node.js (tested on v22), Express 4, ES Modules, `cors`, `dotenv`, `bcryptjs`, `jsonwebtoken` |
| **Database** | MongoDB, Mongoose 9 (`mongodb` driver) |
| **Realtime & Scaling** | Native WebSockets (`ws` 8), Redis 6 pub/sub and leader lease (optional for single-instance) |
| **AI** | Google Gemini REST API (`v1beta/models/:model:generateContent`, default `gemini-2.5-flash`) |
| **Notifications** | Web Push (`web-push` 4) with VAPID |
| **Hosting** | Netlify (frontend), Render (backend) |

## Local Development Setup

### Prerequisites

- **Node.js** 18+ (verified on `v22.16.0`) and `npm`
- **MongoDB** running locally (`mongodb://127.0.0.1:27017`) or a MongoDB Atlas connection URI
- **Redis** *(optional for single-instance dev; required to test multi-instance WebSocket scaling and distributed simulator leadership)*
- **Gemini API key** *(required for chat moderation, ball commentary, Ask the Match, and innings summaries)*

### 1. Clone and install dependencies

```bash
git clone https://github.com/azinel/Krikbuzz-Live.git
cd Krikbuzz-Live

cd server && npm install
cd ../client && npm install
```

### 2. Configure environment variables

Copy the relevant keys from the root [`.env.example`](./.env.example) into `server/.env` and `client/.env` (both are gitignored). Never commit real secrets.

Minimal `server/.env`:

```env
PORT=5000
NODE_ENV=development
CLIENT_URL=http://localhost:5173
MONGODB_URI=mongodb://127.0.0.1:27017/krikbuzz-live
JWT_SECRET=replace-with-a-strong-random-secret
JWT_EXPIRES_IN=7d
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash
MODERATION_TIMEOUT_MS=5000
```

Minimal `client/.env`:

```env
VITE_API_URL=http://localhost:5000
VITE_WS_URL=ws://localhost:5000
```

To enable Web Push wicket notifications locally, generate VAPID keys and add them to `server/.env`:

```bash
npx web-push generate-vapid-keys
```

### 3. Run the backend and frontend

In separate terminals:

```bash
# Terminal 1 — Backend (starts only after MongoDB connects)
cd server
npm run dev
```

```bash
# Terminal 2 — Frontend (http://localhost:5173)
cd client
npm run dev
```

Optional local Redis (Docker example):

```bash
docker run --rm -p 6379:6379 redis:7-alpine
```

Then set `REDIS_URL=redis://127.0.0.1:6379` in `server/.env`.

## Environment Variable Reference

Sourced from [`.env.example`](./.env.example):

### Server (`server/.env`)

| Variable | Required | Default / Example | Purpose |
| --- | --- | --- | --- |
| `PORT` | Optional | `5000` | HTTP and WebSocket server port |
| `NODE_ENV` | Optional | `development` | Runtime environment |
| `CLIENT_URL` | Optional | `http://localhost:5173` | Allowed CORS origin for the frontend |
| `MONGODB_URI` | **Required** | `mongodb://127.0.0.1:27017/krikbuzz-live` | MongoDB connection string |
| `REDIS_URL` | Optional | *(empty)* | Redis URL for multi-instance pub/sub and simulator leader lock |
| `INSTANCE_ID` | Optional | *(random UUID)* | Stable identifier per backend instance |
| `JWT_SECRET` | **Required** | — | Secret used to sign and verify JWT tokens |
| `JWT_EXPIRES_IN` | Optional | `7d` | JWT expiry duration |
| `GEMINI_API_KEY` | Required for AI features | — | Google Gemini API key (server-side only; never exposed to clients) |
| `GEMINI_MODEL` | Optional | `gemini-2.5-flash` | Gemini model name |
| `MODERATION_TIMEOUT_MS` | Optional | `5000` | Timeout (ms) for Gemini chat moderation requests |
| `VAPID_PUBLIC_KEY` | Optional | *(empty)* | Public VAPID key returned to browsers for Web Push |
| `VAPID_PRIVATE_KEY` | Optional | *(empty)* | Private VAPID key (server-side only; never expose) |
| `VAPID_SUBJECT` | Optional | `mailto:alerts@example.com` | Contact URI for Web Push VAPID headers |

> Note: `server/src/services/inningsSummaryService.js` also reads an optional `GEMINI_SUMMARY_TIMEOUT_MS` override (default `10000` ms) even though it is not listed in `.env.example`.

### Client (`client/.env`)

| Variable | Required | Default / Example | Purpose |
| --- | --- | --- | --- |
| `VITE_API_URL` | Optional | `http://localhost:5000` | Base URL for backend REST calls |
| `VITE_WS_URL` | Optional | `ws://localhost:5000` | Base URL for WebSocket connections (`/ws`) |

## AI Usage (Google Gemini)

All AI features call the Google Gemini REST API (`v1beta/models/:model:generateContent`, default `gemini-2.5-flash`) exclusively from the backend using `GEMINI_API_KEY` (never exposed to clients). Logs redact API keys and cap provider error messages.

| Feature | Data Sent to Gemini | Data Excluded | Failure / Outage Handling |
| --- | --- | --- | --- |
| **Ball-by-ball commentary** (`commentaryService.js`) | Persisted match snapshot (teams, score, overs, target/result) and the single persisted `Ball` JSON (runs, extras, wicket kind, `playerOut` if present) | User emails, tokens, chat history, unpersisted state | Asynchronous via `setImmediate` (never blocks live ball delivery). Retries retryable errors (`408`, `429`, `>= 500`, timeout, malformed JSON) up to `3` attempts with exponential backoff (`2s`–`30s`, honoring `Retry-After`). State is in-memory per instance; exhausted or restart-interrupted deliveries omit commentary rather than fabricating text. |
| **Ask the Match** (`askMatchService.js`) | Match metadata/scoreboard, current-cycle summary aggregate, last `24` persisted balls, and the user's question (`2`–`300` chars) | User emails, passwords, chat messages, balls older than the 24-ball window | Grounding prompt refuses unsupported questions and treats input as untrusted data. Missing key, timeout, malformed JSON, or upstream errors return HTTP `503` — never a fabricated answer. |
| **Chat moderation** (`moderationService.js`) | Single submitted chat message (`1`–`500` chars) as untrusted JSON data | User email, role, JWT, match history | **Fail-closed:** policy violations or Gemini `SAFETY` blocks return HTTP `422` and are never persisted or broadcast. Timeouts (`MODERATION_TIMEOUT_MS`, default `5000 ms`), malformed JSON, or errors return HTTP `503`. HTTP `429` activates a global per-instance cooldown (`30s`, or `Retry-After` capped at `120s`) returning `503` immediately. |
| **Innings summaries** (`inningsSummaryService.js`) | Persisted innings scoreboard snapshot, totals, key moments (up to `20`), and `wicketsList[].playerOut` | User data, chat messages, unpersisted events | Atomic MongoDB claim (`status: 'pending'`, stale reclaim `60s`), `10_000 ms` timeout (`GEMINI_SUMMARY_TIMEOUT_MS`). Requires an overview plus **exactly `3` distinct highlights**; failures persist `status: 'failed'` with a safe `failureReason` (`ai_rate_limited`, `ai_timeout`, `insufficient_data`, `invalid_response`) and never fabricate a fallback summary. |

## Feature Status

Statuses reflect the actual repository code and verified checks as of this audit:

| Feature | Status | Verification Notes |
| --- | --- | --- |
| Authentication & role enforcement (`fan` / `admin`) | Implemented / Partially verified | `authService.js`, `auth.js` (`authenticate`, `requireAdmin`), signup always assigns `fan`. No dedicated auth test file is committed in `server/tests/`. |
| Live scoreboard & ball-by-ball feed | Implemented / Tested | Covered by `client/tests/matchState.test.js` and `client/tests/mobileUx.test.js`; `vite build` succeeds. |
| Demo simulator (`2.5s` cadence, no over break, infinite loop) | Implemented / Tested | Covered by `server/tests/simulatorTiming.test.js` (`7/7` passed). Observed live on Render (after `fb8250b` deploy) recording `seq 24708–24712` at `+2710 ms`, `+2500 ms`, `+2501 ms`, and `+2500 ms` intervals (no production SLA guaranteed during DB/Redis stalls). |
| REST cross-cycle ball replay (`GET /api/matches/:id/balls?since=N`) | Implemented / Tested | Default `cycleOnly=false` covered by `server/tests/performancePagination.test.js` and `client/tests/matchState.test.js`. Observed live on Render (after `fb8250b` deploy): `GET /api/matches/demo/balls?since=1&limit=2` returned `first_seq=2` with `cycleStartSeq=24707` and `hasMore=true`. |
| WebSocket live delivery & chunked cross-cycle replay | Implemented / Tested | Covered by `server/tests/m3M6a.test.js` and `server/tests/performancePagination.test.js` (>200 balls across cycles). |
| Over predictions & leaderboard | Implemented / Partially verified | Cycle-scoped unique index, locking, scoring (`10`/`3`/`0`), voiding, and deterministic ranking implemented in `predictionService.js`. No permanent server test file committed in `server/tests/`. |
| Real-time fan chat, rate limit (`5`/`10s`) & AI moderation | Implemented / Partially verified | Sliding-window limiter (`rateLimit.js`) + fail-closed `moderationService.js` + `chatService.js`. No permanent server test file committed in `server/tests/`. |
| Per-delivery AI commentary (async, bounded retries) | Implemented / Tested | Covered by `server/tests/m3M6a.test.js` and `server/tests/performancePagination.test.js`. Retry state is in-memory only. |
| Ask the Match (grounded Q&A) | Implemented / Partially verified | Grounded service implemented in `askMatchService.js`; no permanent server test file committed. |
| AI innings summaries (3 highlights) | Implemented / Partially verified | Atomic MongoDB claim and validator implemented in `inningsSummaryService.js`; client merge/error helpers covered in `matchState.test.js`. Live Gemini generation not re-verified in this audit. |
| Redis pub/sub & simulator leader lease | Implemented / Partially verified | `config/redis.js` implements 5 channels and leader lease; coordinator contract tested via mock in `simulatorTiming.test.js`. Live multi-instance Redis deployment not verified here. |
| Wicket Web Push notifications (VAPID) | Implemented / Tested | Client permission/subscription logic covered by `client/tests/pushNotifications.test.js`. End-to-end push requires configured VAPID keys and HTTPS browser consent. |
| Offline PWA scorecard | Implemented / Tested | Manifest, caching boundaries, stale labels, and offline guards covered by `client/tests/offlinePwa.test.js`. |
| Voice input & speech playback | Implemented / Tested | Covered by `client/tests/voiceAsk.test.js`; actual speech recognition/synthesis depends on browser/OS support. |
| Incognito end-to-end live browser check | Not verified | Requires manual verification in an incognito browser session against the deployed URLs. |

## Test Account & Login Instructions

No hardcoded or pre-seeded public test account credentials exist in this repository. To test authenticated features locally or on the deployed app:

1. Open the app (or call `POST /api/auth/signup`) and register a new account with a `name`, `email`, and `password` (`8`–`72` chars). Public signup always assigns role `fan`.
2. Log in via the UI or `POST /api/auth/login` to receive a JWT token (`{ token, user }`).
3. To test the admin-only `POST /api/matches/:id/simulate` endpoint, update a user document's `role` field to `"admin"` directly in MongoDB. Never commit credentials or tokens.

## API Endpoint Summary

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Health check returning `{ "status": "ok" }` |
| `POST` | `/api/auth/signup` | Public | Register a `fan` account (`name`, `email`, `password`) |
| `POST` | `/api/auth/login` | Public | Authenticate and receive `{ token, user }` |
| `GET` | `/api/matches` | Public | Paginated list of matches (`page`, `limit`) |
| `GET` | `/api/matches/:id` | Public | Match details and current scoreboard |
| `GET` | `/api/matches/:id/balls` | Public | Paginated ball history across all cycles by default (`since`, `before`, `limit` max `200`, optional `cycleOnly=true`) |
| `GET` | `/api/matches/:id/summaries` | Public | Persisted AI innings summaries (`cycleStartSeq`, `limit`) |
| `GET` | `/api/matches/:id/leaderboard` | Public | Match prediction leaderboard (`page`, `limit`) |
| `POST` | `/api/matches/:id/predictions` | Bearer JWT | Submit an over prediction (`innings`, `over`, `bucket`) |
| `POST` | `/api/matches/:id/chat` | Bearer JWT | Send a moderated chat message (`5` msgs / `10s` per user) |
| `POST` | `/api/matches/:id/ask` | Bearer JWT | Ask a data-grounded question about the match |
| `GET` | `/api/push/vapid-public-key` | Public | Fetch VAPID availability and public key |
| `GET` | `/api/matches/:id/push/status` | Bearer JWT | Check the current user's push subscription status |
| `POST` | `/api/matches/:id/push/subscribe` | Bearer JWT | Register a Web Push subscription for the match |
| `DELETE` | `/api/matches/:id/push/subscribe` | Bearer JWT | Remove the current user's Web Push subscription |
| `POST` | `/api/matches/:id/simulate` | Bearer JWT (`admin`) | Idempotently start/resume the match simulator |

### WebSocket Endpoint

- **URL:** `ws(s)://<host>/ws?matchId=<id>&since=<seq>`
- **Auth:** `Authorization: Bearer <token>` header or `?token=<jwt>` query parameter (never logged).
- **Server-to-client events:** `ball`, `chat`, `commentary`, `innings_summary`.

## Demo Match Simulator Behavior

- On startup (after MongoDB connects), the server ensures a `demo` match (`Krikbuzz Live Demo T20`, `IND` vs `AUS`, `5` overs per side) exists and starts the simulator automatically.
- **Timing:** One delivery is generated every **2.5 seconds** (`2500 ms`, under the 3-second requirement) with **no over break** (`DEFAULT_OVER_BREAK_MS = 0`).
- **Lifecycle:** After innings 1 ends (`innings_break`), innings 2 begins with swapped teams and a target (`runs + 1`). After match completion, the simulator starts a new cycle while keeping `seq` strictly increasing globally across cycles (`cycleStartSeq` tracks the boundary).
- **Disclaimer:** All deliveries, scores, and batter names used on wickets are synthetically generated by the simulator for demonstration purposes.

## Testing & Verification

There is currently no `npm test` script in `server/package.json` and no GitHub Actions CI workflow in this repository. Run tests directly:

```bash
# Backend tests (node:test)
cd server
node --test tests/*.test.js

# Frontend tests (node:test)
cd ../client
npm test

# Frontend production build
npm run build
```

Test suites in the repository:

- **Server (`server/tests/`):** `m3M6a.test.js`, `performancePagination.test.js`, `simulatorTiming.test.js`, `wsLoadReconnect.test.js`
- **Client (`client/tests/`):** `matchState.test.js`, `mobileUx.test.js`, `offlinePwa.test.js`, `pushNotifications.test.js`, `voiceAsk.test.js`

`server/tests/wsLoadReconnect.test.js` runs an isolated **local loopback** test (`127.0.0.1` + disposable local MongoDB, no Redis): `50` simultaneous authenticated clients, `20` sequential persisted balls, `15` mid-stream disconnects reconnected from `lastSeq`, `1,000` verified deliveries, and `0` gaps/duplicates (latest measured loopback broadcast-to-receipt latency across `910` samples: `min 1.608 ms`, `p50 2.912 ms`, `p95 5.088 ms`, `p99 6.682 ms`, `max 7.023 ms` — local loopback only, not production network latency).

## Deployment Overview

- **Frontend (Netlify):** Built from `client/` via `npm run build` (`dist/`), configured with `VITE_API_URL` and `VITE_WS_URL` pointing to the Render backend.
- **Backend (Render):** Started from `server/` via `npm start`, configured with `MONGODB_URI` (MongoDB Atlas), `CLIENT_URL` (Netlify origin), `JWT_SECRET`, `GEMINI_API_KEY`, and optionally `REDIS_URL` and `VAPID_*` keys.
- **Multi-instance deployments:** Require `REDIS_URL` so pub/sub broadcasts reach clients on every instance and only one instance holds the simulator leader lease.

## Known Limitations & Future Improvements

- **Simulated data only:** No integration with an external live cricket feed or real-world player statistics.
- **In-memory AI commentary retries:** Commentary lines are broadcast over WebSockets rather than persisted in MongoDB; retry state is per-instance and lost on restart or leader failover.
- **Limited Ask the Match window:** Context includes match metadata, current-cycle summary aggregates, and the last `24` balls — not the entire historical ball archive.
- **Per-instance rate limiting & moderation cooldown:** Chat rate limits (`5` / `10s`) and Gemini `429` moderation cooldowns live in process memory rather than Redis.
- **Cross-cycle REST ball replay:** `GET /api/matches/:id/balls?since=N` defaults to `cycleOnly=false` (returning deliveries with `seq > N` across all cycles, paginated in ascending `seq` order via `limit` and `nextSince`). Pass `cycleOnly=true` explicitly for active-cycle-only UI views (used by `MatchDetail.jsx`).
- **Voice browser variance:** `SpeechRecognition` and `SpeechSynthesis` depend on browser and OS support; fallback text controls remain available.
- **CI/CD & automated E2E:** Adding a GitHub Actions workflow, persisted commentary history, and Redis-backed rate limiting are natural next improvements.
