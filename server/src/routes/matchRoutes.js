import { Router } from 'express';
import {
  getMatch,
  getMatchBalls,
  getMatches,
} from '../controllers/matchController.js';

const router = Router();

router.get('/', getMatches);
router.get('/:id', getMatch);
router.get('/:id/balls', getMatchBalls);

export default router;
