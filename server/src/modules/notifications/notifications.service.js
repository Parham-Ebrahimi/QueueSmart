import { addNotification, findNotification, getPreferences, hasNotificationEvent, listNotificationsForUser, markAllNotificationsRead, updateNotification } from '../../data/notificationStore.js';
import { listUsers } from '../../data/userStore.js';
import ApiError from '../../utils/ApiError.js';

function logNotification(item) {
  if (process.env.NODE_ENV === 'test') return;
  console.log(`[notification] ${item.event} -> ${item.userId}: ${item.title}`);
}

function writeNotification(input) {
  const item = addNotification(input);
  if (item) logNotification(item);
  return item;
}

function serviceLocation(service) {
  return service.location || service.name;
}

export function getNotifications(userId, viewer) {
  if (viewer.role !== 'admin' && viewer.id !== userId) {
    throw ApiError.forbidden('You can only view your own notifications.');
  }
  return listNotificationsForUser(userId);
}

export function markNotificationRead(userId, notificationId, viewer) {
  if (viewer.role !== 'admin' && viewer.id !== userId) {
    throw ApiError.forbidden('You can only update your own notifications.');
  }
  const existing = findNotification(userId, notificationId);
  if (!existing) throw ApiError.notFound('Notification not found.');
  return updateNotification(userId, notificationId, { read: true });
}

export function markNotificationsRead(userId, viewer) {
  if (viewer.role !== 'admin' && viewer.id !== userId) {
    throw ApiError.forbidden('You can only update your own notifications.');
  }
  return markAllNotificationsRead(userId);
}

// Sent to the visitor after a successful join.
export function notifyJoined(user, entry, service) {
  return writeNotification({
    userId: user.id,
    type: 'queue',
    event: 'joined',
    title: `Joined ${service.name}`,
    message: `You are #${entry.position} in line. Estimated wait is about ${entry.estimatedWaitMinutes} min.`,
    serviceId: service.id,
    serviceName: service.name,
    entryId: entry.id,
    position: entry.position,
  });
}

// Administrators who have registered get a notice when someone joins.
export function notifyAdminsOfJoin(entry, service) {
  const created = [];
  for (const admin of listUsers().filter(user => user.role === 'admin')) {
    const item = writeNotification({
      userId: admin.id,
      type: 'queue',
      event: 'visitor-joined',
      title: `New visitor at ${service.name}`,
      message: `${entry.name} joined the queue (position #${entry.position}).`,
      serviceId: service.id,
      serviceName: service.name,
      entryId: entry.id,
      position: entry.position,
    });
    if (item) created.push(item);
  }
  return created;
}

export function notifyApproachingFront(waiting, service) {
  const created = [];
  for (const entry of waiting) {
    const prefs = getPreferences(entry.userId);
    const ahead = entry.position - 1;
    const next = ahead === 0;
    const near = entry.position <= prefs.positionThreshold
      || (prefs.minutesThreshold > 0 && entry.estimatedWaitMinutes <= prefs.minutesThreshold);
    if (next ? !prefs.nextEnabled : !prefs.approachingEnabled || !near) continue;
    // A priority arrival can push someone back after they have already been called.
    if (!next && hasNotificationEvent(entry.userId, entry.id, 'next-up')) continue;

    const item = writeNotification({
      userId: entry.userId,
      entryId: entry.id,
      event: next ? 'next-up' : 'approaching-front',
      type: 'status',
      title: next ? 'You’re next!' : 'Almost your turn',
      message: next ? `Please head to ${serviceLocation(service)} now.`
        : `${ahead} ${ahead === 1 ? 'person is' : 'people are'} ahead of you at ${service.name}.`,
      serviceId: service.id,
      serviceName: service.name,
      position: entry.position,
    });
    if (item) created.push(item);
  }
  return created;
}

export function notifyOutcome(entry, service, outcome) {
  const copy = {
    served: {
      type: 'status',
      title: `You’ve been served at ${service.name}`,
      message: 'Thanks for visiting. This queue has been added to your history.',
    },
    left: {
      type: 'status',
      title: `Left ${service.name}`,
      message: 'Your place in line was released. You can join another service any time.',
    },
    removed: {
      type: 'status',
      title: `Removed from ${service.name}`,
      message: 'An administrator removed you from this queue. You can join another service.',
    },
  }[outcome];
  if (!copy) return null;
  return writeNotification({
    userId: entry.userId,
    event: outcome,
    serviceId: service.id,
    serviceName: service.name,
    entryId: entry.id,
    position: 0,
    ...copy,
  });
}
