import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { getForService, getOverview } from './recommendations.controller.js';

const router = Router();

router.get('/recommendations', authenticate, getOverview);
router.get('/services/:id/recommendations', authenticate, getForService);

export default router;
