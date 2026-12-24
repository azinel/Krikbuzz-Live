import { Router } from 'express';
import { getVapidPublicKey } from '../controllers/pushController.js';

const router = Router();

router.get('/vapid-public-key', getVapidPublicKey);

export default router;
