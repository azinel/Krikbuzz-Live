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
