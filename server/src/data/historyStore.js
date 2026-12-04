import { randomUUID } from 'node:crypto';
import { getDatabase } from './database.js';

// Participation history lives in the queue_history table, newest first per user.
const historyColumns = `history_id AS id, user_id AS userId, entry_id AS entryId, service_id AS serviceId,
  service_name AS serviceName, joined_at AS joinedAt, ended_at AS endedAt, outcome, position`;

export function addHistoryEntry(input) {
  const entry = { id: `hist_${randomUUID()}`, ...input };
  getDatabase().prepare(`INSERT INTO queue_history (history_id, user_id, entry_id, service_id, service_name, joined_at,
    ended_at, outcome, position, service_started_at, served_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(entry.id, entry.userId, entry.entryId, entry.serviceId, entry.serviceName, entry.joinedAt,
      entry.endedAt, entry.outcome, entry.position, entry.serviceStartedAt ?? null, entry.servedAt ?? null);
  return entry;
}

export function listHistoryForUser(userId) {
  return getDatabase().prepare(`SELECT ${historyColumns} FROM queue_history WHERE user_id = ? ORDER BY ended_at DESC, rowid DESC`).all(userId);
}

export function listCompletedVisits(serviceId) {
  return getDatabase().prepare(`SELECT joined_at AS joinedAt, service_started_at AS serviceStartedAt,
    served_at AS servedAt, position FROM queue_history
    WHERE service_id = ? AND outcome = 'served' AND service_started_at IS NOT NULL AND served_at IS NOT NULL`).all(serviceId);
}

export function resetHistory() {
  getDatabase().exec('DELETE FROM queue_history');
}
