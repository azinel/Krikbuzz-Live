import './config/env.js';
import app from './app.js';
import { connectDB, disconnectDB } from './config/db.js';
import {
  DEMO_MATCH_ID,
  ensureDemoMatch,
  setBallCommittedHandler,
  startSimulator,
  stopAllSimulators,
} from './services/simulatorService.js';
import { attachWebSocketServer } from './websocket/wsServer.js';
import { ensurePredictionIndexes } from './services/predictionService.js';
import { setChatCommittedHandler } from './services/chatService.js';
import {
  queueBallCommentary,
  setCommentaryReadyHandler,
} from './services/commentaryService.js';

const PORT = Number(process.env.PORT) || 5000;

let server;
let wsManager;
let isShuttingDown = false;

function logEvent(level, event, details = {}) {
  const payload = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...details,
  };
  const output = JSON.stringify(payload);
  if (level === 'error') {
    console.error(output);
  } else {
    console.log(output);
  }
}

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logEvent('info', 'server_shutdown_started', { signal });

  try {
    setBallCommittedHandler(null);
    setChatCommittedHandler(null);
    setCommentaryReadyHandler(null);
    await stopAllSimulators();

    if (wsManager) {
      await wsManager.close();
    }

    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }

    await disconnectDB();

    logEvent('info', 'server_shutdown_completed', { signal });
    process.exit(0);
  } catch (error) {
    logEvent('error', 'server_shutdown_failed', {
      signal,
      name: error?.name,
      code: error?.code,
      message: error?.message,
    });
    process.exit(1);
  }
}

async function startServer() {
  try {
    await connectDB();
    await ensurePredictionIndexes();
    await ensureDemoMatch();

    server = app.listen(PORT, () => {
      logEvent('info', 'server_started', {
        port: PORT,
        url: `http://localhost:${PORT}`,
      });
    });

    wsManager = attachWebSocketServer(server);
    setBallCommittedHandler((matchId, ball, matchSnapshot) => {
      wsManager.broadcastBall(matchId, ball);
      // Fire-and-forget: never blocks simulator ticks or live ball WS delivery.
      queueBallCommentary(matchSnapshot || matchId, ball);
    });
    setChatCommittedHandler((matchId, chat) => {
      wsManager.broadcastChat(matchId, chat);
    });
    setCommentaryReadyHandler((matchId, seq, commentary) => {
      wsManager.broadcastCommentary(matchId, seq, commentary);
    });

    await startSimulator(DEMO_MATCH_ID);

    server.on('error', async (error) => {
      logEvent('error', 'server_listen_failed', {
        port: PORT,
        name: error?.name,
        code: error?.code,
        message: error?.message,
      });
      setBallCommittedHandler(null);
      setChatCommittedHandler(null);
      setCommentaryReadyHandler(null);
      await stopAllSimulators().catch(() => {});
      await wsManager?.close().catch(() => {});
      await disconnectDB().catch(() => {});
      process.exit(1);
    });
  } catch (error) {
    logEvent('error', 'server_startup_failed', {
      name: error?.name,
      code: error?.code,
      message: error?.message,
    });
    setBallCommittedHandler(null);
    setChatCommittedHandler(null);
    setCommentaryReadyHandler(null);
    await stopAllSimulators().catch(() => {});
    await wsManager?.close().catch(() => {});
    await disconnectDB().catch(() => {});
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startServer();
