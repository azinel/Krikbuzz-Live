import { Router } from 'express';
import {
  getMatch,
  getMatchBalls,
  getMatches,
  startMatchSimulation,
} from '../controllers/matchController.js';
import {
  createPrediction,
  getLeaderboard,
} from '../controllers/predictionController.js';
import { createChatMessage } from '../controllers/chatController.js';
import { askMatch } from '../controllers/askController.js';
import { authenticate, requireAdmin } from '../middleware/auth.js';
import { createUserRateLimiter } from '../middleware/rateLimit.js';

const router = Router();
const chatRateLimiter = createUserRateLimiter();

router.get('/', getMatches);
router.get('/:id', getMatch);
router.get('/:id/balls', getMatchBalls);
router.get('/:id/leaderboard', getLeaderboard);
router.post('/:id/predictions', authenticate, createPrediction);
router.post('/:id/chat', authenticate, chatRateLimiter, createChatMessage);
router.post('/:id/ask', authenticate, askMatch);
router.post('/:id/simulate', authenticate, requireAdmin, startMatchSimulation);

export default router;
