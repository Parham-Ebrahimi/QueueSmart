import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/authenticate.js';
import { exportCsv, getOverview, getParticipation, getServices } from './reports.controller.js';

const router = Router();
const administrator = [authenticate, requireRole('admin')];

router.get('/reports/overview', ...administrator, getOverview);
router.get('/reports/participation', ...administrator, getParticipation);
router.get('/reports/services', ...administrator, getServices);
router.get('/reports/export', ...administrator, exportCsv);

export default router;
