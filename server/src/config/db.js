import mongoose from 'mongoose';

const DEFAULT_SERVER_SELECTION_TIMEOUT_MS = 5000;

let listenersRegistered = false;

function redactUriCredentials(text) {
  if (typeof text !== 'string') return '';
  return text.replace(
    /(mongodb(?:\+srv)?:\/\/)([^:@\s]+):([^@\s]+)@/gi,
    '$1***:***@'
  );
}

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

function registerConnectionListeners() {
  if (listenersRegistered) return;
  listenersRegistered = true;

  mongoose.connection.on('connected', () => {
    logEvent('info', 'mongodb_connected', {
      host: mongoose.connection.host,
      port: mongoose.connection.port,
      database: mongoose.connection.name,
    });
  });

  mongoose.connection.on('error', (error) => {
    logEvent('error', 'mongodb_connection_error', {
      name: error?.name,
      code: error?.code,
      message: redactUriCredentials(error?.message),
    });
  });

  mongoose.connection.on('disconnected', () => {
    logEvent('info', 'mongodb_disconnected');
  });
}

export async function connectDB() {
  const uri = process.env.MONGODB_URI?.trim();

  if (!uri) {
    const error = new Error('MONGODB_URI environment variable is not set');
    logEvent('error', 'mongodb_connection_failed', {
      name: error.name,
      message: error.message,
    });
    throw error;
  }

  registerConnectionListeners();

  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: DEFAULT_SERVER_SELECTION_TIMEOUT_MS,
    });
    return mongoose.connection;
  } catch (error) {
    logEvent('error', 'mongodb_connection_failed', {
      name: error?.name,
      code: error?.code,
      message: redactUriCredentials(error?.message),
    });
    throw error;
  }
}

export async function disconnectDB() {
  if (mongoose.connection.readyState === 0) {
    return;
  }

  try {
    await mongoose.connection.close();
  } catch (error) {
    logEvent('error', 'mongodb_disconnect_failed', {
      name: error?.name,
      code: error?.code,
      message: redactUriCredentials(error?.message),
    });
    throw error;
  }
}
