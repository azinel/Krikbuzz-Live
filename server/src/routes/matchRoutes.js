import { Router } from 'express';
import {
  getMatch,
  getMatchBalls,
  getMatches,
  startMatchSimulation,
} from '../controllers/matchController.js';
import { authenticate, requireAdmin } from '../middleware/auth.js';

const router = Router();

router.get('/', getMatches);
router.get('/:id', getMatch);
router.get('/:id/balls', getMatchBalls);
router.post('/:id/simulate', authenticate, requireAdmin, startMatchSimulation);

export default router;
