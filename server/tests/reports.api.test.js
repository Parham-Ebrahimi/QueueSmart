import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import config from '../src/config.js';
import { closeDatabase, getDatabase } from '../src/data/database.js';
import { resetHistory } from '../src/data/historyStore.js';
import { resetQueues } from '../src/data/queueStore.js';
import { createService, resetServices } from '../src/data/serviceStore.js';
import { createUser, resetUsers } from '../src/data/userStore.js';
import { signToken } from '../src/utils/tokens.js';

const app = createApp();
const adminToken = signToken({ id: 'report-admin', email: 'admin@example.com', role: 'admin' });
const userToken = signToken({ id: 'report-user', email: 'user@example.com', role: 'user' });

function as(token, path) {
  return request(app).get(path).set('Authorization', `Bearer ${token}`);
}

function addParticipation({ id, userId, serviceId, status = 'served', joinedAt, serviceStartedAt = null, servedAt = null }) {
  const queueId = `q_${serviceId}`;
  const endedAt = status === 'waiting' ? null : servedAt || joinedAt;
  getDatabase().prepare(`INSERT INTO queue_entries (
    entry_id, queue_id, user_id, visitor_name, status, position, initial_position,
    joined_at, service_started_at, served_at, ended_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, queueId, userId, 'Queue visitor', status, status === 'waiting' ? 1 : null, 2,
    joinedAt, serviceStartedAt, servedAt, endedAt,
  );
  if (status !== 'waiting') {
    getDatabase().prepare(`INSERT INTO queue_history (
      history_id, user_id, entry_id, service_id, service_name, joined_at,
      service_started_at, served_at, ended_at, outcome, position
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      `history-${id}`, userId, id, serviceId, serviceId === 'help-desk' ? 'Help Desk' : 'Advising',
      joinedAt, serviceStartedAt, servedAt, endedAt, status, 2,
    );
  }
}

beforeEach(() => {
  resetHistory();
  resetQueues();
  resetServices();
  resetUsers();
  createUser({ id: 'user-a', email: 'a@example.com', passwordHash: 'secret-hash', role: 'user', fullName: 'A User' });
  createUser({ id: 'user-b', email: 'b@example.com', passwordHash: 'secret-hash', role: 'user', fullName: 'B User' });
  createUser({ id: 'formula-user', email: 'formula@example.com', passwordHash: 'secret-hash', role: 'user', fullName: '=Formula Name' });
  createService({ id: 'help-desk', name: 'Help Desk', description: 'Technology support.', expectedDuration: 5, category: 'Support', location: 'Room 1' });
  createService({ id: 'advising', name: 'Advising', description: 'Course planning.', expectedDuration: 10, category: 'Guidance', location: 'Room 2' });

  addParticipation({
    id: 'entry-one', userId: 'user-a', serviceId: 'help-desk',
    joinedAt: '2025-04-02T10:00:00.000Z',
    serviceStartedAt: '2025-04-02T10:10:00.000Z',
    servedAt: '2025-04-02T10:15:00.000Z',
  });
  addParticipation({
    id: 'entry-two', userId: 'user-b', serviceId: 'advising',
    joinedAt: '2025-04-03T10:00:00.000Z',
    serviceStartedAt: '2025-04-03T10:20:00.000Z',
    servedAt: '2025-04-03T10:25:00.000Z',
  });
  addParticipation({
    id: 'entry-left', userId: 'user-a', serviceId: 'help-desk', status: 'left',
    joinedAt: '2025-04-03T11:00:00.000Z',
  });
  addParticipation({
    id: 'entry-invalid', userId: 'formula-user', serviceId: 'help-desk',
    joinedAt: '2025-04-04T10:00:00.000Z',
    serviceStartedAt: '2025-04-04T09:00:00.000Z',
    servedAt: '2025-04-04T10:30:00.000Z',
  });
  addParticipation({
    id: 'entry-malformed', userId: 'formula-user', serviceId: 'help-desk',
    joinedAt: 'invalid-time',
    serviceStartedAt: '2025-04-04T10:00:00.000Z',
    servedAt: '2025-04-04T10:30:00.000Z',
  });
  addParticipation({
    id: 'entry-incomplete', userId: 'user-b', serviceId: 'help-desk', status: 'waiting',
    joinedAt: '2025-04-05T10:00:00.000Z',
  });
});

describe('administrator reports API', () => {
  it('adds nullable timestamp columns to a legacy database without changing existing queue rows', () => {
    const directory = mkdtempSync(join(tmpdir(), 'queuesmart-reports-'));
    const databasePath = join(directory, 'legacy.sqlite');
    const previousPath = config.databasePath;
    const legacyDatabase = new DatabaseSync(databasePath);
    let legacyDatabaseOpen = true;
    const legacySchema = readFileSync(fileURLToPath(new URL('../src/data/schema.sql', import.meta.url)), 'utf8')
      .replaceAll('  service_started_at TEXT,\n  served_at TEXT,\n', '');

    try {
      legacyDatabase.exec('PRAGMA foreign_keys = ON');
      legacyDatabase.exec(legacySchema);
      legacyDatabase.prepare(`INSERT INTO user_credentials (id, email, password_hash, role, created_at)
        VALUES ('legacy-user', 'legacy@example.com', 'hash', 'user', '2025-01-01T00:00:00.000Z')`).run();
      legacyDatabase.prepare("INSERT INTO user_profiles (user_id, full_name) VALUES ('legacy-user', 'Legacy User')").run();
      legacyDatabase.prepare(`INSERT INTO services (service_id, name, description, expected_duration, created_at, updated_at)
        VALUES ('legacy-service', 'Legacy Service', 'Existing service.', 5, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z')`).run();
      legacyDatabase.prepare(`INSERT INTO queue_entries (
        entry_id, queue_id, user_id, visitor_name, status, position, initial_position, joined_at
      ) VALUES ('legacy-entry', 'q_legacy-service', 'legacy-user', 'Legacy User', 'waiting', 1, 1, '2025-01-02T00:00:00.000Z')`).run();
      legacyDatabase.close();
      legacyDatabaseOpen = false;

      closeDatabase();
      config.databasePath = databasePath;
      const migrated = getDatabase();
      const entryColumns = migrated.prepare('PRAGMA table_info(queue_entries)').all().map(column => column.name);
      const historyColumns = migrated.prepare('PRAGMA table_info(queue_history)').all().map(column => column.name);
      expect(entryColumns).toContain('service_started_at');
      expect(entryColumns).toContain('served_at');
      expect(historyColumns).toContain('service_started_at');
      expect(historyColumns).toContain('served_at');
      expect(migrated.prepare("SELECT entry_id, joined_at, status, service_started_at, served_at FROM queue_entries WHERE entry_id = 'legacy-entry'").get())
        .toEqual({
          entry_id: 'legacy-entry',
          joined_at: '2025-01-02T00:00:00.000Z',
          status: 'waiting',
          service_started_at: null,
          served_at: null,
        });
    } finally {
      if (legacyDatabaseOpen) legacyDatabase.close();
      closeDatabase();
      config.databasePath = previousPath;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    '/api/reports/overview',
    '/api/reports/participation',
    '/api/reports/services',
    '/api/reports/export',
  ])('requires administrator access for %s', async path => {
    expect((await request(app).get(path)).status).toBe(401);
    expect((await as(userToken, path)).status).toBe(403);
    expect((await as(adminToken, path)).status).toBe(200);
  });

  it('calculates participation, unique users served, service totals, and valid actual waits', async () => {
    const overview = await as(adminToken, '/api/reports/overview');
    expect(overview.body.overview).toEqual({
      totalUsersServed: 3,
      totalParticipation: 6,
      averageActualWaitingMinutes: 15,
      measuredWaitCount: 2,
      actualWaitingTimeAvailable: true,
    });

    const history = await as(adminToken, '/api/reports/participation');
    expect(history.body.participation).toHaveLength(6);
    expect(history.body.participation.find(row => row.entryId === 'entry-one')).toMatchObject({
      userName: 'A User',
      serviceName: 'Help Desk',
      status: 'served',
      actualWaitingMinutes: 10,
    });
    for (const id of ['entry-left', 'entry-invalid', 'entry-malformed', 'entry-incomplete']) {
      expect(history.body.participation.find(row => row.entryId === id).actualWaitingMinutes).toBeNull();
    }

    const serviceReport = await as(adminToken, '/api/reports/services');
    expect(serviceReport.body.services).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'help-desk', totalQueueEntries: 5, usersServed: 2, averageActualWaitingMinutes: 10, measuredWaitCount: 1 }),
      expect.objectContaining({ id: 'advising', totalQueueEntries: 1, usersServed: 1, averageActualWaitingMinutes: 20, measuredWaitCount: 1 }),
    ]));
  });

  it('applies inclusive date and service filters together', async () => {
    const query = '?startDate=2025-04-02&endDate=2025-04-03&serviceId=help-desk';
    const overview = await as(adminToken, `/api/reports/overview${query}`);
    expect(overview.body.overview).toMatchObject({
      totalUsersServed: 1,
      totalParticipation: 2,
      averageActualWaitingMinutes: 10,
      measuredWaitCount: 1,
    });
    const history = await as(adminToken, `/api/reports/participation${query}`);
    expect(history.body.participation.map(row => row.entryId).sort()).toEqual(['entry-left', 'entry-one']);
    const services = await as(adminToken, `/api/reports/services${query}`);
    expect(services.body.services).toHaveLength(1);
    expect(services.body.services[0]).toMatchObject({ id: 'help-desk', totalQueueEntries: 2 });
  });

  it('returns empty filtered reports without inventing averages', async () => {
    const response = await as(adminToken, '/api/reports/overview?startDate=2026-01-01');
    expect(response.body.overview).toEqual({
      totalUsersServed: 0,
      totalParticipation: 0,
      averageActualWaitingMinutes: null,
      measuredWaitCount: 0,
      actualWaitingTimeAvailable: false,
    });
    const services = await as(adminToken, '/api/reports/services?serviceId=advising&startDate=2026-01-01');
    expect(services.body.services).toHaveLength(1);
    expect(services.body.services[0]).toMatchObject({ id: 'advising', totalQueueEntries: 0, averageActualWaitingMinutes: null });
  });

  it.each([
    ['?startDate=2025-02-30', 'startDate'],
    ['?startDate=2025-04-04&endDate=2025-04-03', 'endDate'],
    ['?serviceId=bad%20id', 'serviceId'],
  ])('validates reporting filters %s', async (query, field) => {
    const response = await as(adminToken, `/api/reports/overview${query}`);
    expect(response.status).toBe(400);
    expect(response.body.error.details).toHaveProperty(field);
  });

  it('exports the same filtered rows and summary as the dashboard and protects CSV text cells', async () => {
    const query = '?startDate=2025-04-02&endDate=2025-04-04&serviceId=help-desk';
    const overview = await as(adminToken, `/api/reports/overview${query}`);
    const history = await as(adminToken, `/api/reports/participation${query}`);
    const csv = await as(adminToken, `/api/reports/export${query}`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('queuesmart-report.csv');
    expect(csv.text).toContain(`"Total queue participation","${overview.body.overview.totalParticipation}"`);
    expect(csv.text).toContain('"Help Desk","help-desk"');
    expect(csv.text).toContain(`"'=Formula Name"`);
    expect(csv.text).not.toContain('"Advising","advising"');
    expect(history.body.participation).toHaveLength(3);
  });
});
