import { postChatMessage } from '../services/chatService.js';

function getBodyObject(req) {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

export async function createChatMessage(req, res, next) {
  try {
    const { text } = getBodyObject(req);
    const result = await postChatMessage({
      user: req.user,
      matchId: req.params.id,
      text,
    });
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}
