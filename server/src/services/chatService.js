import Match from '../models/Match.js';
import Chat from '../models/Chat.js';
import { AppError } from '../utils/AppError.js';
import { moderateChatMessage } from './moderationService.js';

const MIN_MESSAGE_LENGTH = 1;
const MAX_MESSAGE_LENGTH = 500;

let onChatCommitted = null;

export function setChatCommittedHandler(handler) {
  onChatCommitted = typeof handler === 'function' ? handler : null;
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

function normalizeMatchId(rawId) {
  return typeof rawId === 'string' ? rawId.trim().toLowerCase() : '';
}

function notifyChatCommitted(matchId, chatPayload) {
  if (!onChatCommitted || !chatPayload) return;
  try {
    onChatCommitted(matchId, chatPayload);
  } catch (error) {
    logEvent('error', 'chat_broadcast_listener_failed', {
      matchId,
      chatId: chatPayload?.id,
      name: error?.name,
      message: error?.message,
    });
  }
}

function validateChatText(rawText) {
  if (typeof rawText !== 'string') {
    throw new AppError(400, 'Validation failed', [
      { field: 'text', message: 'text must be a string' },
    ]);
  }

  const trimmed = rawText.trim();
  if (trimmed.length < MIN_MESSAGE_LENGTH) {
    throw new AppError(400, 'Validation failed', [
      { field: 'text', message: 'Message cannot be empty' },
    ]);
  }

  if (trimmed.length > MAX_MESSAGE_LENGTH) {
    throw new AppError(400, 'Validation failed', [
      {
        field: 'text',
        message: `Message must be at most ${MAX_MESSAGE_LENGTH} characters`,
      },
    ]);
  }

  return trimmed;
}

function formatChatMessage(chatDoc, matchSlug, user) {
  return {
    id: chatDoc._id.toString(),
    matchId: matchSlug,
    text: chatDoc.text,
    moderationStatus: chatDoc.moderationStatus,
    timestamp: chatDoc.timestamp.toISOString(),
    user: {
      id: user.id,
      name: user.name,
    },
  };
}

export async function postChatMessage({
  user,
  matchId: rawMatchId,
  text: rawText,
  moderationOptions,
}) {
  const matchId = normalizeMatchId(rawMatchId);
  if (!matchId) {
    throw new AppError(404, 'Match not found');
  }

  const match = await Match.findOne({ matchId }).select('_id matchId').lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const text = validateChatText(rawText);

  const verdict = await moderateChatMessage(text, moderationOptions);
  if (!verdict.allowed) {
    logEvent('info', 'chat_message_rejected', {
      matchId: match.matchId,
      userId: user.id,
      reason: verdict.reason || 'policy_violation',
    });
    throw new AppError(422, 'Message was rejected by moderation');
  }

  const chatDoc = await Chat.create({
    user: user.id,
    match: match._id,
    text,
    moderationStatus: 'visible',
    timestamp: new Date(),
  });

  const chat = formatChatMessage(chatDoc, match.matchId, user);

  notifyChatCommitted(match.matchId, chat);

  return { chat };
}
