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
| `Match` | Match metadata & live scoreboard snapshot | `matchId` (unique slug, e.g. `demo`), `title`, `teams.home` / `teams.away` (`name`, `shortName`), `status` (`upcoming` \| `live` \| `innings_break` \| `completed` \| `abandoned`), `format` (`T20` \| `ODI` \| `TEST`), `totalOvers`, `currentInnings`, `scoreboard` (`battingTeam`, `bowlingTeam`, `runs`, `wickets`, `overs`, `balls`, `target`, `lastSeq`, `result`), `startedAt`, `completedAt`. |
| `Ball` | Ordered ball-by-ball event log | `match` (ref `Match`), `seq` (int >= 1, unique per match), `innings`, `over`, `ball` (1–6), `runs` (0–7), `extras` (`type`, `runs`), `wicket` (`isWicket`, `kind`, `playerOut`), `commentary`, `timestamp`. |
| `Prediction` | Per-over fan run-bucket predictions | `user` (ref `User`), `match` (ref `Match`), `innings`, `over`, `bucket` (`0-5` \| `6-10` \| `11+`), `points`, `status` (`pending` \| `won` \| `lost` \| `void`). |
| `Chat` | Per-match live chat messages | `user` (ref `User`), `match` (ref `Match`), `text` (1–500 chars), `moderationStatus` (`visible` \| `pending` \| `flagged` \| `hidden` \| `deleted`, default `visible`), `timestamp`. |

### Important Indexes

| Model | Index | Options | Purpose |
| --- | --- | --- | --- |
| `User` | `{ email: 1 }` | `unique` | Prevents duplicate accounts and speeds up email lookup. |
| `Match` | `{ matchId: 1 }` | `unique` | Prevents duplicate match slugs and enables direct slug lookup. |
| `Match` | `{ status: 1 }` | — | Filters matches by lifecycle state (e.g., live vs upcoming). |
| `Ball` | `{ match: 1, seq: 1 }` | `unique` | Guarantees unique sequence numbers per match and serves ordered replay queries (`seq > lastSeq`, sorted ascending). |
| `Ball` | `{ match: 1, innings: 1, over: 1, ball: 1 }` | — | Supports per-over aggregation and lookup. |
| `Prediction` | `{ user: 1, match: 1, innings: 1, over: 1 }` | `unique` | Enforces exactly one prediction per user per match, innings, and over. |
| `Prediction` | `{ match: 1, innings: 1, over: 1, status: 1 }` | — | Speeds up settlement queries when an over completes. |
| `Chat` | `{ match: 1, timestamp: 1 }` | — | Chronological retrieval of all chat messages for a match. |
| `Chat` | `{ match: 1, moderationStatus: 1, timestamp: 1 }` | — | Chronological retrieval filtered by moderation state. |
