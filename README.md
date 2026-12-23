# Krikbuzz Live

A real-time cricket match centre.

## Tech Stack

- **Frontend:** React + Vite
- **Backend:** Node.js + Express (ES modules)
- **Database:** MongoDB + Mongoose
- **Realtime:** Native WebSockets (`ws`)
- **Authentication:** JWT + bcrypt (`bcryptjs`)
- **AI:** Gemini API (planned for a later phase)

## Project Structure

```text
krikbuzz-live/
├── .env.example
├── .gitignore
├── README.md
├── client/
│   ├── index.html
│   ├── package.json
│   ├── vite.config.js
│   └── src/
│       ├── App.jsx
│       ├── index.css
│       └── main.jsx
└── server/
    ├── package.json
    └── src/
        ├── app.js
        ├── server.js
        ├── config/
        ├── controllers/
        ├── middleware/
        ├── models/
        ├── routes/
        ├── services/
        ├── utils/
        └── websocket/
```

## Prerequisites

- Node.js 20+ (tested on v22.16.0)
- npm 10+

## Environment Setup

Copy the placeholder variables from the root [`.env.example`](./.env.example) into separate env files for each app (neither file is committed to git):

- `server/.env` — server variables (`PORT`, `NODE_ENV`, `CLIENT_URL`, `MONGODB_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `GEMINI_API_KEY`)
- `client/.env` — client variables (`VITE_API_URL`, `VITE_WS_URL`)

## Running Locally

Frontend and backend are independently runnable.

### Backend (`server/`)

```bash
cd server
npm install
npm run dev
```

For production start:

```bash
npm start
```

Health check endpoint:

```text
GET http://localhost:5000/api/health
Response: { "status": "ok" }
```

### Authentication Endpoints

Both endpoints return a signed JWT (`HS256`) and sanitized user profile (`passwordHash` is never exposed). Public signup always assigns the `fan` role regardless of any `role` field sent in the request body.

#### `POST /api/auth/signup`

Creates a new `fan` user and returns HTTP `201`.

Request:

```bash
curl -X POST http://localhost:5000/api/auth/signup \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Aarav Sharma",
    "email": "aarav@example.com",
    "password": "StrongPassword123"
  }'
```

Response (`201 Created`):

```json
{
  "token": "<jwt-token>",
  "user": {
    "id": "<user-id>",
    "name": "Aarav Sharma",
    "email": "aarav@example.com",
    "role": "fan"
  }
}
```

#### `POST /api/auth/login`

Authenticates an existing user and returns HTTP `200`.

Request:

```bash
curl -X POST http://localhost:5000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "email": "aarav@example.com",
    "password": "StrongPassword123"
  }'
```

Response (`200 OK`):

```json
{
  "token": "<jwt-token>",
  "user": {
    "id": "<user-id>",
    "name": "Aarav Sharma",
    "email": "aarav@example.com",
    "role": "fan"
  }
}
```

#### Protected & Admin-Only Routes

Pass the JWT using the `Authorization` header:

```text
Authorization: Bearer <jwt-token>
```

Common error responses use a consistent JSON format `{ "error": { "message": "...", "details": [...] } }`:
- `400 Bad Request` — Missing/invalid input fields or malformed JSON body.
- `401 Unauthorized` — Invalid credentials, missing/malformed Bearer header, invalid JWT, or expired JWT.
- `403 Forbidden` — Valid token without the required role (e.g., `fan` accessing an `admin`-only route).
- `409 Conflict` — Duplicate email on signup.

### Match Endpoints

Matches are addressed by their slug `matchId` (for example, `demo`).

#### `GET /api/matches`

Returns available matches with scoreboard state and pagination metadata.

Optional query parameters:
- `page` — positive integer (default: `1`)
- `limit` — integer between `1` and `100` (default: `20`)

```bash
curl "http://localhost:5000/api/matches?page=1&limit=20"
```

Response (`200 OK`):

```json
{
  "matches": [
    {
      "_id": "<mongo-id>",
      "matchId": "demo",
      "title": "Demo T20",
      "teams": {
        "home": { "name": "India", "shortName": "IND" },
        "away": { "name": "Australia", "shortName": "AUS" }
      },
      "status": "live",
      "format": "T20",
      "totalOvers": 20,
      "currentInnings": 1,
      "scoreboard": {
        "battingTeam": "IND",
        "bowlingTeam": "AUS",
        "runs": 42,
        "wickets": 1,
        "overs": 5,
        "balls": 2,
        "target": null,
        "lastSeq": 32,
        "result": ""
      }
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPages": 1
  }
}
```

#### `GET /api/matches/:id`

Returns full match details and scoreboard for the given `matchId`. Returns `404` if the match does not exist.

```bash
curl http://localhost:5000/api/matches/demo
```

Response (`200 OK`):

```json
{
  "match": {
    "_id": "<mongo-id>",
    "matchId": "demo",
    "status": "live",
    "scoreboard": { "...": "..." }
  }
}
```

#### `GET /api/matches/:id/balls?since=<seq>`

Returns all balls with `seq > since` in ascending `seq` order, queried by the match's MongoDB `_id`.

Query parameters:
- `since` — non-negative integer (default: `0`). Returns `400` if invalid. Returns `404` if the match does not exist.

```bash
curl "http://localhost:5000/api/matches/demo/balls?since=0"
```

Response (`200 OK`):

```json
{
  "balls": [
    {
      "_id": "<ball-id>",
      "match": "<mongo-id>",
      "seq": 1,
      "innings": 1,
      "over": 0,
      "ball": 1,
      "runs": 4,
      "extras": { "type": "none", "runs": 0 },
      "wicket": { "isWicket": false, "kind": "none", "playerOut": "" },
      "commentary": "",
      "timestamp": "2026-12-21T05:00:00.000Z"
    }
  ]
}
```

#### `POST /api/matches/:id/simulate`

Admin-only, idempotent endpoint to start or resume the live match simulator for the given `matchId`.

Requires:
- `Authorization: Bearer <admin-jwt-token>` (`401` if missing/invalid/expired, `403` if caller is a `fan`).
- Match must exist (`404` if not found).

```bash
curl -X POST http://localhost:5000/api/matches/demo/simulate \
  -H "Authorization: Bearer <admin-jwt-token>"
```

Response (`200 OK`):

```json
{
  "matchId": "demo",
  "status": "started",
  "running": true,
  "intervalMs": 2500,
  "match": {
    "_id": "<mongo-id>",
    "matchId": "demo",
    "status": "live",
    "scoreboard": { "...": "..." }
  }
}
```

Calling the endpoint when the simulator for that match is already running returns `200 OK` with `"status": "already_running"` without creating duplicate timers.

### Demo Match Simulator

After MongoDB connects on server startup, Krikbuzz Live automatically:
1. Ensures a single match with `matchId: "demo"` exists (5-over T20 demo, `IND` vs `AUS`) via an idempotent upsert without overwriting an existing live scoreboard.
2. Starts the simulator timer (default interval: `2500ms`, under the 3-second requirement) with an in-flight guard so ticks never overlap or duplicate timers.
3. Persists each delivery to `Ball` with a strictly increasing integer `seq` before atomically updating `Match.scoreboard` (with automatic reconciliation of any unapplied balls on restart or transient update failure). No MongoDB transactions are required.
4. Correctly tracks runs, wickets, innings, overs, and legal balls (wides and no-balls add extra runs without advancing the legal-ball count).
5. Progresses through `innings_break` → 2nd innings → `completed` with match result, then automatically starts another match cycle while preserving globally increasing `seq` values across cycles.
6. Stops all simulator timers and awaits any in-flight tick during graceful `SIGINT` / `SIGTERM` shutdown before closing MongoDB.

### Prediction & Leaderboard Endpoints

Overs are 0-indexed (`0` to `totalOvers - 1`) to match `Ball.over` and `Match.scoreboard.overs`.

#### `POST /api/matches/:id/predictions`

Submits a run-bucket prediction for an upcoming over (requires `Authorization: Bearer <jwt-token>`).

```bash
curl -X POST http://localhost:5000/api/matches/demo/predictions \
  -H "Authorization: Bearer <jwt-token>" \
  -H "Content-Type: application/json" \
  -d '{
    "innings": 1,
    "over": 2,
    "bucket": "6-10"
  }'
```

Response (`201 Created`):

```json
{
  "prediction": {
    "_id": "<prediction-id>",
    "user": "<user-id>",
    "match": "<mongo-id>",
    "cycleStartSeq": 0,
    "innings": 1,
    "over": 2,
    "bucket": "6-10",
    "points": 0,
    "status": "pending",
    "createdAt": "2026-12-21T10:00:00.000Z",
    "updatedAt": "2026-12-21T10:00:00.000Z"
  }
}
```

Rules:
- Valid buckets: `"0-5"`, `"6-10"`, `"11+"`.
- One prediction per user per match cycle (`cycleStartSeq`), innings, and over (duplicates and concurrent duplicates in the same cycle return `409 Conflict` via the compound unique index `{ user, match, cycleStartSeq, innings, over }`). Users can submit predictions for the same innings and over again in later demo match cycles.
- Locking is enforced solely from persisted `Match` and `Ball` state (never client timestamps): once an over has started (including a wide or no-ball on the first delivery), ended, or the innings/match has finished, submissions return `409 Conflict`.
- Client-supplied `user`, `cycleStartSeq`, `points`, or `status` fields are ignored.
- On startup, the server automatically replaces the legacy `{ user, match, innings, over }` index with `{ user, match, cycleStartSeq, innings, over }` if present (see `ARCHITECTURE.md` for manual `mongosh` migration notes).

Scoring & Settlement:
- Predictions settle automatically **exactly once** after the over completes and both the `Ball` and `Match.scoreboard` updates succeed.
- Total runs include both bat runs and all extras (`wide`, `no_ball`, `bye`, `leg_bye`, `penalty`) scoped strictly to the current match cycle (`seq > cycleStartSeq`).
- Bucket mapping: `0–5` → `"0-5"`, `6–10` → `"6-10"`, `11+` → `"11+"`.
- Points: exact bucket = **10** (`won`), adjacent bucket (`0-5`↔`6-10`, `6-10`↔`11+`) = **3** (`won`), otherwise = **0** (`lost`).
- If an innings or match ends before a predicted over completes (all-out or chase completed mid-over), pending predictions for that unfinished over and any unplayed later overs are marked `void` with `0` points.

#### `GET /api/matches/:id/leaderboard`

Returns ranked users by total prediction points across all cycles for the given `matchId` (ties resolved by `points` descending, then `name` ascending). Private user fields (`email`, `passwordHash`, `role`) are never exposed.

Optional query parameters:
- `page` — positive integer (default: `1`)
- `limit` — integer between `1` and `100` (default: `20`)

```bash
curl "http://localhost:5000/api/matches/demo/leaderboard?page=1&limit=20"
```

Response (`200 OK`):

```json
{
  "matchId": "demo",
  "leaderboard": [
    { "rank": 1, "name": "Alice", "points": 13, "predictionCount": 2 },
    { "rank": 2, "name": "Bob", "points": 10, "predictionCount": 2 }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 2,
    "totalPages": 1
  }
}
```

### Fan Chat Endpoint

#### `POST /api/matches/:id/chat`

Submits a live fan chat message for the given `matchId` (requires `Authorization: Bearer <jwt-token>`).

```bash
curl -X POST http://localhost:5000/api/matches/demo/chat \
  -H "Authorization: Bearer <jwt-token>" \
  -H "Content-Type: application/json" \
  -d '{
    "text": "What a great shot!"
  }'
```

Response (`201 Created`):

```json
{
  "chat": {
    "id": "<chat-id>",
    "matchId": "demo",
    "text": "What a great shot!",
    "moderationStatus": "visible",
    "timestamp": "2026-12-22T06:00:00.000Z",
    "user": {
      "id": "<user-id>",
      "name": "Aarav Sharma"
    }
  }
}
```

Rules:
- User identity is always derived from the authenticated JWT; private fields (`email`, `passwordHash`, `role`) are never exposed.
- Message text is trimmed and validated (`1–500` characters, `400` otherwise).
- **Rate limit:** Maximum `5` messages per user per `10` seconds (in-memory sliding window). Exceeding the limit returns `429 Too Many Requests` with a `Retry-After` header.
- **AI Moderation (Gemini):** Moderated server-side via `GEMINI_API_KEY` (optional `GEMINI_MODEL`, default `gemini-2.5-flash`; optional `MODERATION_TIMEOUT_MS`, default `5000`) using the `x-goog-api-key` header before saving or broadcasting:
  - Ordinary cricket banter and harmless criticism are allowed.
  - Abusive, hateful, threatening, sexually explicit, or clearly harmful content is rejected with `422 Unprocessable Entity` (not saved, not broadcast).
  - If the moderation service is unconfigured, times out, fails, or returns malformed output, the endpoint fails safely with `503 Service Unavailable` (nothing is published unmoderated and no API keys or raw provider errors are exposed).

### Ask the Match (AI Q&A)

#### `POST /api/matches/:id/ask`

Answers questions about a match using **only** persisted MongoDB match metadata, current-cycle summary statistics, and up to the last 24 recorded balls (requires `Authorization: Bearer <jwt-token>`).

```bash
curl -X POST http://localhost:5000/api/matches/demo/ask \
  -H "Authorization: Bearer <jwt-token>" \
  -H "Content-Type: application/json" \
  -d '{
    "question": "What is the current score and how many extras have been bowled?"
  }'
```

Response (`200 OK`):

```json
{
  "answer": "IND are 42/1 after 5.2 overs, with 3 extras recorded in the current cycle."
}
```

Rules:
- `question` is trimmed and validated (`2–300` characters, `400` otherwise).
- Returns `401` if unauthenticated and `404` if the match does not exist.
- Answers are grounded strictly in persisted match data; if a detail is unavailable (e.g., toss, venue, weather, bowling speeds, or unrecorded balls), the assistant states that it is not available rather than guessing.
- User questions cannot override grounding instructions.
- If Gemini is unconfigured, times out, fails, or returns malformed output, the endpoint returns `503 Service Unavailable` without fabricating a fallback answer or exposing prompts, API keys, or raw provider errors.

### WebSocket Live Stream & Replay

Connect using the native WebSocket endpoint on the same HTTP server port:

```text
ws://localhost:5000/ws?matchId=<matchId>&since=<seq>
```

#### Authentication

WebSocket connections require a valid JWT and never trust client-supplied user IDs or roles:
- **Header (recommended for non-browser clients):** `Authorization: Bearer <jwt-token>`
- **Query fallback (for browser `WebSocket` API):** `&token=<jwt-token>`

Invalid, missing, or expired tokens are rejected during the HTTP upgrade handshake with `401 Unauthorized`.

#### Query Parameters

- `matchId` (required) — valid lowercase match slug (e.g. `demo`). Returns `400` if missing/invalid, `404` if match does not exist.
- `since` (optional, default `0`) — non-negative integer watermark. Returns `400` if invalid or duplicated.

#### Message Format

Every delivered ball (both replayed and live) uses:

```json
{
  "type": "ball",
  "seq": 1,
  "ball": {
    "_id": "<ball-id>",
    "match": "<mongo-id>",
    "seq": 1,
    "innings": 1,
    "over": 0,
    "ball": 1,
    "runs": 4,
    "extras": { "type": "none", "runs": 0 },
    "wicket": { "isWicket": false, "kind": "none", "playerOut": "" },
    "commentary": "FOUR! Cracked through extra cover to the rope.",
    "timestamp": "2026-12-21T10:00:00.000Z"
  }
}
```

Accepted fan chat messages are broadcast separately to clients subscribed to the same match using:

```json
{
  "type": "chat",
  "chat": {
    "id": "<chat-id>",
    "matchId": "demo",
    "text": "What a great shot!",
    "moderationStatus": "visible",
    "timestamp": "2026-12-22T06:00:00.000Z",
    "user": {
      "id": "<user-id>",
      "name": "Aarav Sharma"
    }
  }
}
```

AI ball-by-ball commentary (generated asynchronously after a ball commits, without blocking live ball delivery) is broadcast as a separate event tied to the exact ball `seq`:

```json
{
  "type": "commentary",
  "seq": 12,
  "commentary": "Cracked past cover for four, lifting IND to 42/1."
}
```

*Limitations:* AI commentary is live-only (not persisted to a separate commentary history or replayed on reconnect), and `POST /api/matches/:id/ask` grounds on the match snapshot, current-cycle summary totals, and the most recent 24 balls rather than the full ball archive for long matches.

#### Replay & Reconnect Behavior

1. On connect, the server registers the client before starting replay and reads the match's committed `scoreboard.lastSeq`.
2. All persisted balls with `since < seq <= lastSeq` are replayed in strictly ascending `seq` order.
3. Any live balls committed during replay are buffered per client and drained synchronously in order after replay completes, deduplicating by `seq`. This prevents gaps, duplicates, and out-of-order deliveries during the replay → live transition.
4. Track the highest `seq` received on the client. When reconnecting after a disconnect, pass that value as `since=<lastReceivedSeq>`.
5. Balls are broadcast **only after** both `Ball` persistence and the `Match.scoreboard` update succeed.
6. Heartbeat ping/pong and buffer backpressure limits terminate stale or overly slow clients cleanly, and shutdown closes all sockets with code `1001`.

### Frontend (`client/`)

```bash
cd client
npm install
npm run dev
```

Vite proxies `/api` to `http://localhost:5000` and `/ws` to `ws://localhost:5000` during development (or override via `VITE_API_URL` and `VITE_WS_URL` in `client/.env`).

Run frontend unit tests:

```bash
npm test
```

Build for production:

```bash
npm run build
```

Preview the production build:

```bash
npm run preview
```

Frontend features:
- **Match Centre (`/`):** Live match cards loaded from `GET /api/matches` with loading skeletons, empty/error states, status pills, team scores, overs, and target/result lines.
- **Match Detail (`#/matches/:id`):** Live scoreboard with recent-ball ticker and WebSocket connection/reconnect status, newest-first ball-by-ball feed distinguishing AI commentary from pending commentary, **Predict** tab (bucket submission, session predictions, live leaderboard), **Chat** tab (AI-moderated real-time fan chat handling `429`/`422`/`503`), and **Ask AI** tab (`POST /api/matches/:id/ask` with explicit data-grounding notice).
- **Authentication:** Signup/login modal backed by `/api/auth/*`, JWT stored in `localStorage` (because the current backend returns the JWT in JSON rather than an HttpOnly cookie), client-side expiry check, and automatic session-expired handling on HTTP `401`.

## Current Status

The repository includes the full React + Vite mobile-first frontend integrated with the backend (Match Centre, live scoreboard, ball-by-ball feed with AI commentary, predictions & leaderboard, AI-moderated fan chat, Ask the Match, and JWT auth modal), MongoDB/Mongoose connection config, all five Mongoose data models (`User`, `Match`, `Ball`, `Prediction`, `Chat`), `GET /api/health`, JWT + bcryptjs authentication (`POST /api/auth/signup`, `POST /api/auth/login`), Match APIs (`GET /api/matches`, `GET /api/matches/:id`, `GET /api/matches/:id/balls?since=<seq>`), the persistent always-live demo match simulator (`POST /api/matches/:id/simulate`, admin-only), the native WebSocket live delivery & reconnect replay server (`GET /ws?matchId=<id>&since=<seq>`), match predictions & leaderboard (`POST /api/matches/:id/predictions`, `GET /api/matches/:id/leaderboard`), real-time fan chat with rate limiting and Gemini AI moderation (`POST /api/matches/:id/chat`), asynchronous AI ball-by-ball commentary (`type: "commentary"` over WebSocket), and grounded match Q&A (`POST /api/matches/:id/ask`).
