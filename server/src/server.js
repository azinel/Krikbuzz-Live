import './config/env.js';
import app from './app.js';
import { connectDB, disconnectDB } from './config/db.js';
import {
  DEMO_MATCH_ID,
  ensureDemoMatch,
  setBallCommittedHandler,
  setInningsCompletedHandler,
  setLeaderCoordinator,
  startSimulator,
  stopAllSimulators,
} from './services/simulatorService.js';
import { createRedisHub } from './config/redis.js';
import { attachWebSocketServer } from './websocket/wsServer.js';
import { ensurePredictionIndexes } from './services/predictionService.js';
import { setChatCommittedHandler } from './services/chatService.js';
import {
  queueBallCommentary,
  setCommentaryReadyHandler,
} from './services/commentaryService.js';
import {
  queueInningsSummary,
  setInningsSummaryUpdatedHandler,
} from './services/inningsSummaryService.js';
import {
  buildWicketEvent,
  queueWicketNotifications,
} from './services/pushService.js';

const PORT = Number(process.env.PORT) || 5000;

let server;
let wsManager;
let redisHub;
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
    setInningsCompletedHandler(null);
    setChatCommittedHandler(null);
    setCommentaryReadyHandler(null);
    setInningsSummaryUpdatedHandler(null);
    await stopAllSimulators();
    setLeaderCoordinator(null);

    if (redisHub) {
      await redisHub.close();
    }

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

    redisHub = createRedisHub({ allowDisconnectedStart: true });
    const redisStatus = await redisHub.connect();
    logEvent('info', 'realtime_hub_status', redisStatus);

    server = app.listen(PORT, () => {
      logEvent('info', 'server_started', {
        port: PORT,
        url: `http://localhost:${PORT}`,
        instanceId: redisStatus.instanceId,
        redisMode: redisStatus.mode,
        multiInstanceReady: redisStatus.multiInstanceReady,
      });
    });

    wsManager = attachWebSocketServer(server);
    redisHub.setBallEventHandler((matchId, ball) => {
      wsManager.broadcastBall(matchId, ball);
    });
    redisHub.setChatEventHandler((matchId, chat) => {
      wsManager.broadcastChat(matchId, chat);
    });
    redisHub.setCommentaryEventHandler((matchId, seq, commentary) => {
      wsManager.broadcastCommentary(matchId, seq, commentary);
    });
    redisHub.setInningsSummaryEventHandler((matchId, summary) => {
      wsManager.broadcastInningsSummary(matchId, summary);
    });
    redisHub.setWicketEventHandler((_matchId, wicketEvent) => {
      queueWicketNotifications(wicketEvent, { instanceId: redisStatus.instanceId });
    });

    if (redisHub.isConfigured()) {
      setLeaderCoordinator(redisHub.leaderCoordinator);
    }

    setBallCommittedHandler((matchId, ball, matchSnapshot) => {
      wsManager.broadcastBall(matchId, ball);
      void redisHub.publishBallEvent(matchId, ball);
      // Fire-and-forget: never blocks simulator ticks or live ball WS delivery.
      queueBallCommentary(matchSnapshot || matchId, ball);
      if (ball?.wicket?.isWicket) {
        const wicketEvent = buildWicketEvent(matchSnapshot || { matchId }, ball);
        if (wicketEvent) {
          void redisHub.publishWicketEvent(matchId, wicketEvent);
          queueWicketNotifications(wicketEvent, { instanceId: redisStatus.instanceId });
        }
      }
    });
    setInningsCompletedHandler((matchSnapshot, innings) => {
      // Fire-and-forget: never blocks simulator ticks or live ball WS delivery.
      queueInningsSummary(matchSnapshot, innings);
    });
    setChatCommittedHandler((matchId, chat) => {
      wsManager.broadcastChat(matchId, chat);
      void redisHub.publishChatEvent(matchId, chat);
    });
    setCommentaryReadyHandler((matchId, seq, commentary) => {
      wsManager.broadcastCommentary(matchId, seq, commentary);
      void redisHub.publishCommentaryEvent(matchId, seq, commentary);
    });
    setInningsSummaryUpdatedHandler((matchId, summary) => {
      wsManager.broadcastInningsSummary(matchId, summary);
      void redisHub.publishInningsSummaryEvent(matchId, summary);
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
      setInningsCompletedHandler(null);
      setChatCommittedHandler(null);
      setCommentaryReadyHandler(null);
      setInningsSummaryUpdatedHandler(null);
      await stopAllSimulators().catch(() => {});
      setLeaderCoordinator(null);
      await redisHub?.close().catch(() => {});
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
    setInningsCompletedHandler(null);
    setChatCommittedHandler(null);
    setCommentaryReadyHandler(null);
    setInningsSummaryUpdatedHandler(null);
    await stopAllSimulators().catch(() => {});
    setLeaderCoordinator(null);
    await redisHub?.close().catch(() => {});
    await wsManager?.close().catch(() => {});
    await disconnectDB().catch(() => {});
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startServer();
