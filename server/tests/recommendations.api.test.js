import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { resetHistory } from '../src/data/historyStore.js';
import { resetNotifications } from '../src/data/notificationStore.js';
import { resetQueues } from '../src/data/queueStore.js';
import { createService, resetServices } from '../src/data/serviceStore.js';
import { createUser, resetUsers } from '../src/data/userStore.js';
import { signToken } from '../src/utils/tokens.js';

const app = createApp();
const adminToken = signToken({ id: 'admin-1', email: 'admin@example.com', role: 'admin' });
const members = ['ava', 'ben', 'cam', 'dee', 'eli'].map(name => ({
  id: `user-${name}`,
  email: `${name}@example.com`,
  token: signToken({ id: `user-${name}`, email: `${name}@example.com`, role: 'user' }),
}));
const [ava, ben, cam, dee, eli] = members;

function as(token, method, path) {
  return request(app)[method](path).set('Authorization', `Bearer ${token}`);
}

function join(member, serviceId) {
  return as(member.token, 'post', `/api/queues/${serviceId}/join`).send({});
}

beforeEach(() => {
  // Closing-time checks depend on the clock, so pin it to 10:00 local time.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 0, 5, 10, 0));
  resetServices();
  resetQueues();
  resetHistory();
  resetNotifications();
  resetUsers();
  for (const member of members) createUser({ id: member.id, email: member.email, passwordHash: 'x', role: 'user' });
  createService({ id: 'advising-a', name: 'Academic Advising A', description: 'Course planning and degree audits.', expectedDuration: 10, category: 'Advising' });
  createService({ id: 'advising-b', name: 'Academic Advising B', description: 'Course planning and degree audits.', expectedDuration: 10, category: 'Advising' });
  createService({ id: 'it-help', name: 'IT Help Desk', description: 'Password resets and laptop repair.', expectedDuration: 5, category: 'Technology' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /api/recommendations', () => {
  it('requires authentication', async () => {
    expect((await request(app).get('/api/recommendations')).status).toBe(401);
  });

  it('compares live waits across services, shortest available first', async () => {
    await join(ava, 'advising-a');
    await join(ben, 'advising-a');
    await join(cam, 'advising-a');
    await join(dee, 'advising-b');

    const res = await as(ava.token, 'get', '/api/recommendations');
    expect(res.status).toBe(200);
    expect(res.body.services.map(row => [row.serviceId, row.waitingCount, row.estimatedWaitMinutes])).toEqual([
      ['it-help', 0, 0],
      ['advising-b', 1, 10],
      ['advising-a', 3, 30],
    ]);
    expect(res.body.fastestServiceId).toBe('it-help');
    expect(res.body.minTimeSavedMinutes).toBe(5);
  });

  it('recommends a similar service with a shorter wait and shows the time saved', async () => {
    await join(ava, 'advising-a');
    await join(ben, 'advising-a');
    await join(cam, 'advising-a');

    const { body } = await as(dee.token, 'get', '/api/recommendations');
    expect(body.recommendations['advising-a']).toHaveLength(1);
    expect(body.recommendations['advising-a'][0]).toMatchObject({
      serviceId: 'advising-b',
      estimatedWaitMinutes: 0,
      timeSavedMinutes: 30,
      available: true,
    });
    // The unrelated IT desk is empty but is not a compatible substitute.
    expect(body.recommendations['advising-a'].map(item => item.serviceId)).not.toContain('it-help');
    // Nothing beats an empty queue.
    expect(body.recommendations['advising-b']).toBeUndefined();
  });

  it('reflects service availability: closed services are flagged and never recommended', async () => {
    await join(ava, 'advising-a');
    await join(ben, 'advising-a');
    await as(adminToken, 'put', '/api/services/advising-b').send({ isOpen: false });

    const { body } = await as(cam.token, 'get', '/api/recommendations');
    const advisingB = body.services.find(row => row.serviceId === 'advising-b');
    expect(advisingB).toMatchObject({ available: false, unavailableReason: 'closed' });
    expect(body.services.at(-1).serviceId).toBe('advising-b');
    expect(body.recommendations['advising-a']).toBeUndefined();
    // The closed service still gets pointed at its open twin.
    expect(body.recommendations['advising-b'][0]).toMatchObject({ serviceId: 'advising-a', timeSavedMinutes: null });
  });

  it('treats services past their closing time as unavailable', async () => {
    vi.setSystemTime(new Date(2026, 0, 5, 18, 0));
    const { body } = await as(ava.token, 'get', '/api/recommendations');
    expect(body.services.every(row => row.unavailableReason === 'past-closing')).toBe(true);
    expect(body.fastestServiceId).toBeNull();
    expect(body.recommendations).toEqual({});
  });

  it('validates the limit', async () => {
    const res = await as(ava.token, 'get', '/api/recommendations?limit=0');
    expect(res.status).toBe(400);
    expect(res.body.error.details.limit).toBeDefined();
    expect((await as(ava.token, 'get', '/api/recommendations?limit=abc')).status).toBe(400);
    expect((await as(ava.token, 'get', '/api/recommendations?limit=2')).status).toBe(200);
  });
});

describe('GET /api/services/:id/recommendations', () => {
  it('returns the chosen service wait and its alternatives', async () => {
    await join(ava, 'advising-a');
    await join(ben, 'advising-a');
    await join(cam, 'advising-b');

    const res = await as(eli.token, 'get', '/api/services/advising-a/recommendations');
    expect(res.status).toBe(200);
    expect(res.body.service).toMatchObject({ serviceId: 'advising-a', waitingCount: 2, estimatedWaitMinutes: 20, available: true });
    expect(res.body.alternatives).toEqual([
      expect.objectContaining({ serviceId: 'advising-b', estimatedWaitMinutes: 10, timeSavedMinutes: 10 }),
    ]);
    expect(res.body.alternatives[0].reasons).toEqual(expect.arrayContaining(['Same category: Advising', 'About 10 min shorter wait']));
  });

  it('updates as people are served', async () => {
    await join(ava, 'advising-a');
    await join(ben, 'advising-a');
    expect((await as(eli.token, 'get', '/api/services/advising-a/recommendations')).body.alternatives).toHaveLength(1);

    await as(adminToken, 'post', '/api/queues/advising-a/serve-next');
    await as(adminToken, 'post', '/api/queues/advising-a/serve-next');
    expect((await as(eli.token, 'get', '/api/services/advising-a/recommendations')).body.alternatives).toEqual([]);
  });

  it('is available to administrators too', async () => {
    expect((await as(adminToken, 'get', '/api/services/advising-a/recommendations')).status).toBe(200);
  });

  it('returns 404 for an unknown service and 400 for an invalid id', async () => {
    expect((await as(ava.token, 'get', '/api/services/missing/recommendations')).status).toBe(404);
    expect((await as(ava.token, 'get', '/api/services/bad%20id/recommendations')).status).toBe(400);
  });
});
