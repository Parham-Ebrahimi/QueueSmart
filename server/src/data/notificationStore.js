import { randomUUID } from 'node:crypto';
import { getDatabase } from './database.js';

// Notices live in the notifications table. status is "sent" until the user views it.
const notificationColumns = `notification_id AS id, user_id AS userId, message, created_at AS createdAt, status,
  title, type, event, entry_id AS entryId, service_id AS serviceId, service_name AS serviceName, position`;

function toNotification(row) {
  return row ? { ...row, read: row.status === 'viewed' } : null;
}

export function addNotification(input) {
  const item = {
    type: 'queue',
    ...input,
    id: `ntf_${randomUUID()}`,
    createdAt: new Date().toISOString(),
    status: input.read || input.status === 'viewed' ? 'viewed' : 'sent',
  };
  // A single SQLite write checks and inserts the event, including on concurrent retries.
  const result = getDatabase().prepare(`INSERT INTO notifications (
      notification_id, user_id, message, created_at, status, title, type, event, entry_id, service_id, service_name, position
    ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE user_id = ? AND entry_id = ? AND event = ?)`)
    .run(
      item.id,
      item.userId,
      item.message,
      item.createdAt,
      item.status === 'viewed' ? 'viewed' : 'sent',
      item.title,
      item.type || 'queue',
      item.event,
      item.entryId ?? null,
      item.serviceId ?? null,
      item.serviceName ?? null,
      item.position ?? null,
      item.userId,
      item.entryId ?? null,
      item.event,
    );
  if (!result.changes) return null;
  return toNotification(findRow(item.userId, item.id));
}

function findRow(userId, notificationId) {
  return getDatabase().prepare(`SELECT ${notificationColumns} FROM notifications WHERE user_id = ? AND notification_id = ?`)
    .get(userId, notificationId) || null;
}

export function listNotificationsForUser(userId) {
  return getDatabase()
    .prepare(`SELECT ${notificationColumns} FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC`)
    .all(userId)
    .map(toNotification);
}

export function findNotification(userId, notificationId) {
  return toNotification(findRow(userId, notificationId));
}

export function updateNotification(userId, notificationId, changes) {
  if (!findRow(userId, notificationId)) return null;
  if (changes.read === true || changes.status === 'viewed') {
    getDatabase().prepare("UPDATE notifications SET status = 'viewed' WHERE user_id = ? AND notification_id = ?")
      .run(userId, notificationId);
  }
  return toNotification(findRow(userId, notificationId));
}

export function markAllNotificationsRead(userId) {
  getDatabase().prepare("UPDATE notifications SET status = 'viewed' WHERE user_id = ?").run(userId);
  return listNotificationsForUser(userId);
}

export function hasNotificationEvent(userId, entryId, event) {
  return Boolean(
    getDatabase().prepare('SELECT 1 FROM notifications WHERE user_id = ? AND entry_id = ? AND event = ? LIMIT 1')
      .get(userId, entryId, event),
  );
}

export function resetNotifications() {
  getDatabase().exec('DELETE FROM notifications');
}

export function getPreferences(userId) {
  const row = getDatabase().prepare(`SELECT approaching_enabled, next_enabled, position_threshold, minutes_threshold
    FROM notification_preferences WHERE user_id = ?`).get(userId);
  if (!row) return { approachingEnabled: true, nextEnabled: true, positionThreshold: 2, minutesThreshold: 5 };
  return {
    approachingEnabled: Boolean(row.approaching_enabled),
    nextEnabled: Boolean(row.next_enabled),
    positionThreshold: row.position_threshold,
    minutesThreshold: row.minutes_threshold,
  };
}

export function setPreferences(userId, preferences) {
  const { approachingEnabled, nextEnabled, positionThreshold, minutesThreshold } = preferences;
  getDatabase().prepare(`INSERT INTO notification_preferences
    (user_id, approaching_enabled, next_enabled, position_threshold, minutes_threshold) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET approaching_enabled = excluded.approaching_enabled,
      next_enabled = excluded.next_enabled, position_threshold = excluded.position_threshold,
      minutes_threshold = excluded.minutes_threshold`)
    .run(userId, Number(approachingEnabled), Number(nextEnabled), positionThreshold, minutesThreshold);
}
