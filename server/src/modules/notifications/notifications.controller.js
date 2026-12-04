import { transaction } from '../../data/database.js';
import { getPreferences, setPreferences } from '../../data/notificationStore.js';
import { findUserById } from '../../data/userStore.js';
import { refreshUserReadiness } from '../queues/queues.service.js';
import ApiError from '../../utils/ApiError.js';
import { isValidId } from '../queues/queues.validation.js';
import { getNotifications, markNotificationRead, markNotificationsRead } from './notifications.service.js';

function assertIds(params) {
  const errors = {};
  if (params.userId !== undefined && !isValidId(params.userId)) errors.userId = 'User ID is invalid.';
  if (params.notificationId !== undefined && !isValidId(params.notificationId)) errors.notificationId = 'Notification ID is invalid.';
  if (Object.keys(errors).length) throw ApiError.validation(errors);
}

// GET /api/users/:userId/notifications -> { notifications }
export function listNotifications(req, res) {
  assertIds(req.params);
  res.json({ notifications: getNotifications(req.params.userId, req.user) });
}

// POST /api/users/:userId/notifications/:notificationId/read -> { notification }
export function readNotification(req, res) {
  assertIds(req.params);
  res.json({ notification: markNotificationRead(req.params.userId, req.params.notificationId, req.user) });
}

// POST /api/users/:userId/notifications/read-all -> { notifications }
export function readAllNotifications(req, res) {
  assertIds(req.params);
  res.json({ notifications: markNotificationsRead(req.params.userId, req.user) });
}

function assertPreferenceOwner(req) {
  assertIds(req.params);
  if (req.params.userId !== req.user.id) throw ApiError.forbidden('You can only access your own notification preferences.');
  if (!findUserById(req.user.id)) throw ApiError.notFound('Account not found.');
}

export function readPreferences(req, res) {
  assertPreferenceOwner(req);
  res.json({ preferences: getPreferences(req.user.id) });
}

export function replacePreferences(req, res) {
  assertPreferenceOwner(req);
  const { approachingEnabled, nextEnabled, positionThreshold, minutesThreshold } = req.body || {};
  const errors = {};
  if (typeof approachingEnabled !== 'boolean') errors.approachingEnabled = 'Choose whether to receive approaching alerts.';
  if (typeof nextEnabled !== 'boolean') errors.nextEnabled = 'Choose whether to receive next-up alerts.';
  if (!Number.isInteger(positionThreshold) || positionThreshold < 2 || positionThreshold > 50) {
    errors.positionThreshold = 'Choose a whole position from 2 to 50.';
  }
  if (!Number.isInteger(minutesThreshold) || minutesThreshold < 0 || minutesThreshold > 120) {
    errors.minutesThreshold = 'Choose a whole number of minutes from 0 to 120.';
  }
  if (Object.keys(errors).length) throw ApiError.validation(errors);
  const preferences = { approachingEnabled, nextEnabled, positionThreshold, minutesThreshold };
  transaction(() => {
    setPreferences(req.user.id, preferences);
    refreshUserReadiness(req.user.id);
  });
  res.json({ preferences });
}
