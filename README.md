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

### Frontend (`client/`)

```bash
cd client
npm install
npm run dev
```

Build for production:

```bash
npm run build
```

Preview the production build:

```bash
npm run preview
```

## Current Status

The repository includes the React + Vite frontend scaffold, MongoDB/Mongoose connection config, all five Mongoose data models (`User`, `Match`, `Ball`, `Prediction`, `Chat`), `GET /api/health`, and JWT + bcryptjs authentication (`POST /api/auth/signup`, `POST /api/auth/login`, Bearer auth middleware, role authorization middleware, centralized error handling). Match, prediction, chat, WebSocket, and Gemini AI features are not implemented yet.
