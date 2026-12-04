import { transaction } from '../../data/database.js';
import { addHistoryEntry, listHistoryForUser } from '../../data/historyStore.js';
import { findEntryById, findWaitingEntryForUser, finishWaitingEntry, insertWaitingEntry, listRecentlyServed, listWaitingEntries, startWaitingEntry, swapPositions } from '../../data/queueStore.js';
import { findServiceById, listServices } from '../../data/serviceStore.js';
import { findUserById } from '../../data/userStore.js';
import ApiError from '../../utils/ApiError.js';
import { notifyAdminsOfJoin, notifyApproachingFront, notifyJoined, notifyOutcome } from '../notifications/notifications.service.js';
import { getWaitTimePrediction } from './waitTime.service.js';

const priorityRank = { normal: 0, high: 1 };
const RECENTLY_SERVED_LIMIT = 6;

// Where a new entry goes: behind everyone with the same or higher priority, ahead of anyone lower.
// Within one priority level this keeps arrival order.
export function insertionIndex(waiting, priority) {
  const rank = priorityRank[priority] ?? 0;
  const index = waiting.findIndex(entry => !entry.serviceStartedAt && (priorityRank[entry.priority] ?? 0) < rank);
  return index === -1 ? waiting.length : index;
}

function requireService(serviceId) {
  const service = findServiceById(serviceId);
  if (!service) throw ApiError.notFound('Service not found.');
  return service;
}

function withEstimate(entry, estimate) {
  const position = entry.position ?? 0;
  return { ...entry, position, estimatedWaitMinutes: position > 1 ? estimate(position - 1) : 0 };
}

function positionedQueue(service, estimate = getWaitTimePrediction(service).estimate) {
  return listWaitingEntries(service.id).map(entry => withEstimate(entry, estimate));
}

export function refreshQueueReadiness(service) {
  notifyApproachingFront(positionedQueue(service), service);
}

export function refreshUserReadiness(userId) {
  const entry = findWaitingEntryForUser(userId);
  if (!entry) return;
  const service = requireService(entry.serviceId);
  const { estimate } = getWaitTimePrediction(service);
  notifyApproachingFront([withEstimate(entry, estimate)], service);
}

// Ends a visit and writes the participation record for the user.
function finishEntry(entry, service, outcome, refreshWaiting = true) {
  const endedAt = new Date().toISOString();
  // The entry update and its history record are saved together or not at all.
  return transaction(() => {
    const updated = finishWaitingEntry(entry.id, outcome, endedAt);
    addHistoryEntry({
      userId: entry.userId,
      entryId: entry.id,
      serviceId: service.id,
      serviceName: service.name,
      joinedAt: entry.joinedAt,
      endedAt,
      serviceStartedAt: updated.serviceStartedAt,
      servedAt: updated.servedAt,
      outcome,
      position: entry.initialPosition,
    });
    const positioned = withEstimate(updated);
    notifyOutcome(positioned, service, outcome);
    if (refreshWaiting) refreshQueueReadiness(service);
    return positioned;
  });
}

function requireWaitingEntry(service, entryId) {
  const entry = findEntryById(entryId);
  if (!entry || entry.serviceId !== service.id || entry.status !== 'waiting') {
    throw ApiError.notFound('That visitor is not waiting in this queue.');
  }
  return entry;
}

export function joinQueue(serviceId, user, { name, priority }) {
  return transaction(() => {
    const service = requireService(serviceId);
    if (!service.isOpen) throw ApiError.conflict('This service is closed and is not accepting new visitors.', undefined, 'SERVICE_CLOSED');
    // Queue entries reference the account, so a token for a deleted account cannot join.
    if (!findUserById(user.id)) throw ApiError.unauthorized('Your account could not be found. Sign in again.', 'ACCOUNT_NOT_FOUND');
    if (findWaitingEntryForUser(user.id)) {
      throw ApiError.conflict('You are already waiting in a queue. Leave it before joining another.', undefined, 'ALREADY_IN_QUEUE');
    }

    const waiting = listWaitingEntries(serviceId);
    const index = insertionIndex(waiting, priority);
    const { estimate } = getWaitTimePrediction(service);
    let entry;
    try {
      entry = insertWaitingEntry({
        serviceId,
        userId: user.id,
        name: name || user.email.split('@')[0],
        priority,
        position: index + 1,
      });
    } catch (error) {
      if (error?.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') {
        throw ApiError.conflict('You are already waiting in a queue. Leave it before joining another.', undefined, 'ALREADY_IN_QUEUE');
      }
      throw error;
    }
    const positioned = withEstimate(entry, estimate);
    notifyJoined(user, positioned, service);
    notifyAdminsOfJoin(positioned, service);
    notifyApproachingFront(positionedQueue(service, estimate), service);
    return positioned;
  });
}

export function leaveQueue(serviceId, user) {
  return transaction(() => {
    const service = requireService(serviceId);
    const entry = findWaitingEntryForUser(user.id);
    if (!entry || entry.serviceId !== serviceId) throw new ApiError(404, 'NOT_IN_QUEUE', 'You are not waiting in this queue.');
    return finishEntry(entry, service, 'left');
  });
}

export function startService(serviceId, entryId) {
  return transaction(() => {
    const service = requireService(serviceId);
    const entry = requireWaitingEntry(service, entryId);
    if (entry.position !== 1) {
      throw ApiError.conflict('Only the visitor at the front can start service.', undefined, 'NOT_AT_FRONT');
    }
    if (!entry.serviceStartedAt && !startWaitingEntry(entry.id, new Date().toISOString())) {
      throw ApiError.conflict('The queue changed. Refresh before starting service.', undefined, 'QUEUE_CHANGED');
    }
  });
}

export function serveNext(serviceId, entryId) {
  return transaction(() => {
    const service = requireService(serviceId);
    const [next] = listWaitingEntries(serviceId);
    if (!next) throw ApiError.conflict('Nobody is waiting in this queue.', undefined, 'QUEUE_EMPTY');
    if (entryId !== undefined && next.id !== entryId) {
      throw ApiError.conflict('The queue changed. Refresh before serving the next visitor.', undefined, 'QUEUE_CHANGED');
    }
    return finishEntry(next, service, 'served');
  });
}

export function removeEntry(serviceId, entryId) {
  return transaction(() => {
    const service = requireService(serviceId);
    return finishEntry(requireWaitingEntry(service, entryId), service, 'removed');
  });
}

// Lets an administrator override the automatic order by swapping a visitor with a neighbour.
export function moveEntry(serviceId, entryId, direction) {
  return transaction(() => {
    const service = requireService(serviceId);
    requireWaitingEntry(service, entryId);
    const waiting = listWaitingEntries(serviceId);
    const index = waiting.findIndex(entry => entry.id === entryId);
    const target = index + direction;
    if (target < 0 || target >= waiting.length) {
      throw ApiError.conflict(`This visitor is already at the ${direction < 0 ? 'front' : 'back'} of the queue.`, undefined, 'CANNOT_MOVE');
    }
    if (waiting[index].serviceStartedAt || waiting[target].serviceStartedAt) {
      throw ApiError.conflict('A visitor in service cannot be moved.', undefined, 'CANNOT_MOVE');
    }
    swapPositions(waiting[index].id, waiting[target].id);
    const queue = positionedQueue(service);
    notifyApproachingFront(queue, service);
    return queue;
  });
}

// Called when a service is deleted so nobody is left waiting in a queue that no longer exists.
export function closeOutQueue(service) {
  for (const entry of listWaitingEntries(service.id)) finishEntry(entry, service, 'removed', false);
}

// Administrators see every waiting visitor; users only see counts and their own place.
export function getQueueView(serviceId, viewer) {
  return buildQueueView(requireService(serviceId), viewer);
}

export function listQueueViews(viewer) {
  const now = new Date();
  return listServices().map(service => buildQueueView(service, viewer, now));
}

function buildQueueView(service, viewer, now) {
  const { estimate } = getWaitTimePrediction(service, now);
  const queue = positionedQueue(service, estimate);
  const view = {
    serviceId: service.id,
    serviceName: service.name,
    isOpen: service.isOpen,
    expectedDuration: service.expectedDuration,
    waitingCount: queue.length,
    estimatedWaitMinutes: estimate(queue.length),
  };
  if (viewer.role === 'admin') {
    view.entries = queue;
    view.recentlyServed = listRecentlyServed(service.id, RECENTLY_SERVED_LIMIT).map(entry => withEstimate(entry));
  } else {
    view.myEntry = queue.find(entry => entry.userId === viewer.id) || null;
  }
  return view;
}

// Current status of one visit, including finished ones (served, left, removed).
export function getEntry(serviceId, entryId, viewer) {
  const entry = findEntryById(entryId);
  // Users get the same 404 for someone else's entry as for a missing one.
  if (!entry || entry.serviceId !== serviceId || (viewer.role !== 'admin' && entry.userId !== viewer.id)) {
    throw ApiError.notFound('Queue entry not found.');
  }
  if (entry.status !== 'waiting' || entry.position === 1) return withEstimate(entry);
  const { estimate } = getWaitTimePrediction(requireService(serviceId));
  return withEstimate(entry, estimate);
}

export function getHistory(userId, viewer) {
  if (viewer.role !== 'admin' && viewer.id !== userId) throw ApiError.forbidden('You can only view your own queue history.');
  return listHistoryForUser(userId);
}
