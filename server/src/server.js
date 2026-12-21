import './config/env.js';
import app from './app.js';
import { connectDB, disconnectDB } from './config/db.js';
import {
  DEMO_MATCH_ID,
  ensureDemoMatch,
  startSimulator,
  stopAllSimulators,
} from './services/simulatorService.js';

const PORT = Number(process.env.PORT) || 5000;

let server;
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
    await stopAllSimulators();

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
    await ensureDemoMatch();
    await startSimulator(DEMO_MATCH_ID);

    server = app.listen(PORT, () => {
      logEvent('info', 'server_started', {
        port: PORT,
        url: `http://localhost:${PORT}`,
      });
    });

    server.on('error', async (error) => {
      logEvent('error', 'server_listen_failed', {
        port: PORT,
        name: error?.name,
        code: error?.code,
        message: error?.message,
      });
      await stopAllSimulators().catch(() => {});
      await disconnectDB().catch(() => {});
      process.exit(1);
    });
  } catch (error) {
    logEvent('error', 'server_startup_failed', {
      name: error?.name,
      code: error?.code,
      message: error?.message,
    });
    await stopAllSimulators().catch(() => {});
    await disconnectDB().catch(() => {});
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startServer();
