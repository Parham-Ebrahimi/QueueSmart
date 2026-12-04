import { Router } from 'express';
import authRoutes from './modules/auth/auth.routes.js';
import notificationRoutes from './modules/notifications/notifications.routes.js';
import queueRoutes from './modules/queues/queues.routes.js';
import recommendationRoutes from './modules/recommendations/recommendations.routes.js';
import reportRoutes from './modules/reports/reports.routes.js';
import serviceRoutes from './modules/services/services.routes.js';

const router = Router();

router.use('/auth', authRoutes);
router.use('/', serviceRoutes);
router.use('/', queueRoutes);
router.use('/', notificationRoutes);
router.use('/', reportRoutes);
router.use('/', recommendationRoutes);

export default router;
