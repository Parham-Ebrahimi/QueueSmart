import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { getDatabase } from '../src/data/database.js';
import { addHistoryEntry, resetHistory } from '../src/data/historyStore.js';
import { resetQueues } from '../src/data/queueStore.js';
import { createService, resetServices } from '../src/data/serviceStore.js';
import { createUser, resetUsers } from '../src/data/userStore.js';
import { signToken } from '../src/utils/tokens.js';

const app = createApp();
const predictionTime = '2025-06-02T14:00:00.000Z'; // Monday, 9 AM campus time.

vi.mock('../src/config.js', async importOriginal => {
  const { default: config } = await importOriginal();
  return { default: { ...config, queueTimeZone: 'America/Chicago' } };
});

function as(user, method, path) {
  const token = signToken({ id: user, email: `${user}@example.com`, role: user === 'admin' ? 'admin' : 'user' });
  return request(app)[method](`/api${path}`).set('Authorization', `Bearer ${token}`);
}

function estimate(position, serviceId = 'help-desk') {
  return as('first', 'get', `/queues/${serviceId}/wait-time?position=${position}`);
}

function minutesAfter(timestamp, minutes) {
  return new Date(Date.parse(timestamp) + minutes * 60_000).toISOString();
}

function recordVisit(joinedAt, wait, duration, overrides = {}) {
  const startedAt = minutesAfter(joinedAt, wait);
  const servedAt = minutesAfter(startedAt, duration);
  return addHistoryEntry({
    userId: 'first',
    entryId: `visit-${joinedAt}`,
    serviceId: 'help-desk',
    serviceName: 'Help Desk',
    joinedAt,
    serviceStartedAt: startedAt,
    servedAt,
    endedAt: servedAt,
    outcome: 'served',
    position: 3,
    ...overrides,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(predictionTime));
  resetHistory();
  resetQueues();
  resetServices();
  resetUsers();
  for (const id of ['first', 'second', 'third', 'admin']) {
    createUser({ id, email: `${id}@example.com`, fullName: id, role: id === 'admin' ? 'admin' : 'user', passwordHash: 'test-hash' });
  }
  createService({ id: 'help-desk', name: 'Help Desk', expectedDuration: 25 });
  createService({ id: 'advising', name: 'Advising', expectedDuration: 8 });
});

afterEach(() => vi.useRealTimers());

describe('historical wait-time API', () => {
  it('uses campus weekday and time, and improves on the configured estimate for a held-out visit', async () => {
    // These Mondays share the campus morning window across daylight saving time.
    recordVisit('2025-03-03T17:00:00.000Z', 16, 4);
    recordVisit('2025-05-12T14:00:00.000Z', 20, 5);
    recordVisit('2025-05-19T14:00:00.000Z', 24, 6);
    recordVisit('2025-05-26T21:00:00.000Z', 60, 12);
    recordVisit('2025-05-27T14:00:00.000Z', 50, 15);
    recordVisit('2025-05-28T14:00:00.000Z', 100, 30, { serviceId: 'advising' });
    const actualWait = 16;
    recordVisit(predictionTime, actualWait, 5); // This visit is still in the future at prediction time.

    const { status, body } = await estimate(3);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      estimatedWaitMinutes: 15,
      prediction: {
        source: 'day-and-time',
        sampleCount: 3,
        historicalSampleCount: 5,
        averageHistoricalWaitMinutes: 34,
        averageHistoricalServiceMinutes: 8.4,
      },
    });
    const durationOnlyEstimate = 2 * body.expectedDuration;
    expect(Math.abs(body.estimatedWaitMinutes - actualWait)).toBeLessThan(Math.abs(durationOnlyEstimate - actualWait));
    expect((await estimate(1)).body.estimatedWaitMinutes).toBe(0);
    expect((await estimate(3, 'advising')).body).toMatchObject({
      estimatedWaitMinutes: 16,
      prediction: { source: 'expected-duration', historicalSampleCount: 1 },
    });
  });

  it.each([
    ['time-of-day', ['2025-05-27T14:00:00Z', '2025-05-28T14:00:00Z', '2025-05-29T14:00:00Z']],
    ['day-of-week', ['2025-05-12T21:00:00Z', '2025-05-19T21:00:00Z', '2025-05-26T21:00:00Z']],
    ['service-history', ['2025-05-27T21:00:00Z', '2025-05-28T21:00:00Z', '2025-05-29T21:00:00Z']],
  ])('backs off to %s when narrower groups have too few visits', async (source, times) => {
    for (const time of times) recordVisit(time, 0, 7, { position: 1 });
    expect((await estimate(3)).body).toMatchObject({
      estimatedWaitMinutes: 14,
      prediction: { source, sampleCount: 3, historicalSampleCount: 3 },
    });
  });

  it('uses the configured duration when completed history is sparse, ignoring unmeasured or invalid visits', async () => {
    recordVisit('2025-05-19T14:00:00Z', 20, 5);
    recordVisit('2025-05-26T14:00:00Z', 10, 9);
    recordVisit('2025-05-26T14:01:00Z', 40, 12, { outcome: 'left' });
    recordVisit('2025-05-26T14:02:00Z', 40, 12, { outcome: 'removed' });
    recordVisit('2025-05-26T14:03:00Z', 40, 12, { serviceStartedAt: null, servedAt: null });
    recordVisit('2025-05-26T14:04:00Z', 40, 12, { serviceStartedAt: null });
    recordVisit('2025-05-26T14:05:00Z', 40, 12, { servedAt: 'invalid' });
    recordVisit('2025-05-26T14:06:00Z', -1, 12);
    recordVisit('2025-05-26T14:07:00Z', 10, -1);
    expect((await estimate(3)).body).toMatchObject({
      estimatedWaitMinutes: 50,
      prediction: {
        source: 'expected-duration', sampleCount: 0, historicalSampleCount: 2,
        averageHistoricalWaitMinutes: 15, averageHistoricalServiceMinutes: 7,
      },
    });
  });

  it('uses the same prediction for joins, queue views, recommendations, and readiness alerts', async () => {
    recordVisit('2025-05-12T14:00:00Z', 10, 5);
    recordVisit('2025-05-19T14:00:00Z', 10, 5);
    recordVisit('2025-05-26T14:00:00Z', 10, 5);
    await as('first', 'post', '/queues/help-desk/join').expect(201);
    const { body: { entry } } = await as('second', 'post', '/queues/help-desk/join').expect(201);
    expect(entry).toMatchObject({ position: 2, estimatedWaitMinutes: 5 });

    const { body: { queues } } = await as('second', 'get', '/queues').expect(200);
    expect(queues.find(queue => queue.serviceId === 'help-desk')).toMatchObject({
      waitingCount: 2,
      estimatedWaitMinutes: 10,
      myEntry: { id: entry.id, estimatedWaitMinutes: 5 },
    });
    const path = `/queues/help-desk/entries/${entry.id}`;
    expect((await as('second', 'get', path)).body.entry.estimatedWaitMinutes).toBe(5);
    expect((await estimate(2)).body.estimatedWaitMinutes).toBe(5);

    const recommendation = await as('second', 'get', '/services/help-desk/recommendations').expect(200);
    expect(recommendation.body.service.estimatedWaitMinutes).toBe(10);
    const comparison = await as('second', 'get', '/recommendations').expect(200);
    expect(comparison.body.services.find(service => service.serviceId === 'help-desk').estimatedWaitMinutes).toBe(10);

    await as('third', 'post', '/queues/help-desk/join').expect(201);
    await as('third', 'put', '/users/third/notifications/preferences').send({
      approachingEnabled: true, nextEnabled: true, positionThreshold: 2, minutesThreshold: 10,
    }).expect(200);
    const inbox = await as('third', 'get', '/users/third/notifications').expect(200);
    expect(inbox.body.notifications).toContainEqual(expect.objectContaining({ event: 'approaching-front', position: 3 }));

    await as('admin', 'post', '/queues/help-desk/serve-next').expect(200);
    expect((await as('second', 'get', path)).body.entry).toMatchObject({ position: 1, estimatedWaitMinutes: 0 });
  });

  it('records measured visits through the administrator workflow and preserves the active visitor on retries', async () => {
    const joinPath = '/queues/help-desk/join';
    const servePath = '/queues/help-desk/serve-next';
    const { body: { entry } } = await as('first', 'post', joinPath).expect(201);
    const entryPath = `/queues/help-desk/entries/${entry.id}`;
    await as('first', 'post', `${entryPath}/start`).expect(403);

    const startedAt = minutesAfter(predictionTime, 10);
    vi.setSystemTime(new Date(startedAt));
    await as('admin', 'post', `${entryPath}/start`).expect(200);
    vi.setSystemTime(new Date(minutesAfter(startedAt, 1)));
    await as('admin', 'post', `${entryPath}/start`).expect(200);
    const { body: { entry: second } } = await as('second', 'post', joinPath).send({ priority: 'high' }).expect(201);
    expect(second.position).toBe(2);
    await as('admin', 'post', `/queues/help-desk/entries/${second.id}/start`).expect(409);
    await as('admin', 'post', `/queues/help-desk/entries/${second.id}/move`).send({ direction: -1 }).expect(409);
    expect((await as('first', 'get', entryPath)).body.entry.serviceStartedAt).toBe(startedAt);

    const servedAt = minutesAfter(startedAt, 5);
    vi.setSystemTime(new Date(servedAt));
    const { body: { served } } = await as('admin', 'post', servePath).send({ entryId: entry.id }).expect(200);
    expect(served).toMatchObject({ id: entry.id, serviceStartedAt: startedAt, servedAt, status: 'served' });
    await as('admin', 'post', servePath).send({ entryId: entry.id }).expect(409);
    const history = getDatabase().prepare('SELECT service_started_at, served_at FROM queue_history WHERE entry_id = ?').get(entry.id);
    expect(history).toEqual({ service_started_at: startedAt, served_at: servedAt });
    expect((await estimate(2)).body.prediction).toMatchObject({
      historicalSampleCount: 1, averageHistoricalWaitMinutes: 10, averageHistoricalServiceMinutes: 5,
    });
  });
});
