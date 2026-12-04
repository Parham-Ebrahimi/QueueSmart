import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import config from '../src/config.js';
import { closeDatabase, getDatabase } from '../src/data/database.js';
import { getPreferences, listNotificationsForUser, updateNotification } from '../src/data/notificationStore.js';
import { createService } from '../src/data/serviceStore.js';
import { createUser } from '../src/data/userStore.js';
import { readPreferences, replacePreferences } from '../src/modules/notifications/notifications.controller.js';
import { closeOutQueue, joinQueue, leaveQueue, moveEntry, serveNext } from '../src/modules/queues/queues.service.js';
import { updateService } from '../src/modules/services/services.controller.js';

const service = { id: 'help', name: 'Help Desk', expectedDuration: 8, location: 'Library' };
const originalPath = config.databasePath;
let directory;

function enter(id, priority = 'normal') {
  const user = { id, email: `${id}@example.com`, role: 'user' };
  createUser({ ...user, passwordHash: 'x' });
  return joinQueue(service.id, user, { priority });
}

function preferencesRequest(id, body, owner = id) {
  return { user: { id: owner, role: 'user' }, params: { userId: id }, body };
}

function changePreferences(id, changes) {
  const body = { ...getPreferences(id), ...changes };
  return replacePreferences(preferencesRequest(id, body), { json: () => {} });
}

function readiness(id) {
  return listNotificationsForUser(id).filter(item => ['approaching-front', 'next-up'].includes(item.event));
}

beforeEach(() => {
  closeDatabase();
  directory = mkdtempSync(join(tmpdir(), 'queuesmart-readiness-'));
  config.databasePath = join(directory, 'queue.sqlite');
  createService(service);
});

afterEach(() => {
  closeDatabase();
  config.databasePath = originalPath;
  rmSync(directory, { recursive: true, force: true });
});

describe('queue readiness', () => {
  it('sends an early warning at the exact ETA threshold and the call at position one', () => {
    enter('first');
    enter('second');
    enter('third');
    changePreferences('third', { minutesThreshold: 15 });
    assert.equal(readiness('third').length, 0);
    changePreferences('third', { minutesThreshold: 16 });
    const [early] = readiness('third');
    assert.equal(early.position, 3);
    assert.equal(early.message, '2 people are ahead of you at Help Desk.');
    serveNext(service.id);
    assert.equal(readiness('third').length, 1);
    serveNext(service.id);
    assert.deepEqual(readiness('third').map(n => n.event), ['next-up', 'approaching-front']);
    assert.match(readiness('third')[0].message, /Library/);
  });

  it('allows position-only warnings and separate next-up preferences', () => {
    enter('first');
    enter('second');
    enter('third');
    const fourth = enter('fourth');
    changePreferences('fourth', { positionThreshold: 3, minutesThreshold: 0, nextEnabled: false });
    assert.equal(readiness('fourth').length, 0);
    moveEntry(service.id, fourth.id, -1);
    assert.equal(readiness('fourth')[0].position, 3);
    leaveQueue(service.id, { id: 'first' });
    serveNext(service.id);
    assert.deepEqual(readiness('fourth').map(n => n.event), ['approaching-front']);
    changePreferences('fourth', { nextEnabled: true });
    assert.equal(readiness('fourth')[0].event, 'next-up');
  });

  it('uses a changed service estimate even when nobody moves', () => {
    enter('first');
    enter('second');
    enter('third');
    changePreferences('third', { minutesThreshold: 10 });
    updateService({ params: { id: service.id }, body: { expectedDuration: 5 } }, { json: () => {} });
    assert.equal(readiness('third')[0].position, 3);
  });

  it('keeps opt-outs, read status and duplicate protection across database reopens', () => {
    enter('first');
    enter('second');
    enter('third');
    changePreferences('third', { approachingEnabled: false });
    serveNext(service.id);
    assert.equal(readiness('third').length, 0);
    closeDatabase();
    assert.equal(getPreferences('third').approachingEnabled, false);
    serveNext(service.id);
    const [next] = readiness('third');
    updateNotification('third', next.id, { read: true });
    closeDatabase();
    changePreferences('third', { approachingEnabled: true });
    enter('priority', 'high');
    serveNext(service.id);
    assert.deepEqual(readiness('third').map(n => [n.id, n.read]), [[next.id, true]]);
    leaveQueue(service.id, { id: 'third' });
    joinQueue(service.id, { id: 'third', email: 'third@example.com' }, { priority: 'normal' });
    assert.equal(readiness('third').length, 2);
  });

  it('does not call visitors to a service being deleted', () => {
    enter('first');
    enter('second');
    enter('third');
    closeOutQueue(service);
    assert.equal(readiness('third').length, 0);
    assert.deepEqual(readiness('second').map(n => n.event), ['approaching-front']);
    assert.equal(listNotificationsForUser('third')[0].event, 'removed');
  });

  it('rejects invalid thresholds and attempts to edit another account', () => {
    enter('first');
    const original = getPreferences('first');
    for (const [field, value] of [
      ['minutesThreshold', -1], ['minutesThreshold', 121], ['positionThreshold', 1],
      ['positionThreshold', 51], ['positionThreshold', 2.5], ['nextEnabled', 'false'], ['approachingEnabled', null],
    ]) {
      assert.throws(() => changePreferences('first', { [field]: value }),
        error => error.status === 400 && Object.hasOwn(error.details, field));
    }
    const other = preferencesRequest('first', original, 'other');
    for (const handler of [readPreferences, replacePreferences]) {
      assert.throws(() => handler(other, {}), error => error.status === 403);
    }
    assert.deepEqual(getPreferences('first'), original);
  });

  it('rolls back the queue change if delivery fails', () => {
    enter('first');
    enter('second');
    getDatabase().exec(`CREATE TRIGGER reject_call BEFORE INSERT ON notifications
      WHEN NEW.event = 'next-up' BEGIN SELECT RAISE(ABORT, 'delivery failed'); END`);
    assert.throws(() => serveNext(service.id), /delivery failed/);
    assert.equal(getDatabase().prepare("SELECT count(*) AS n FROM queue_entries WHERE status = 'waiting'").get().n, 2);
    assert.equal(getDatabase().prepare('SELECT count(*) AS n FROM queue_history').get().n, 0);
  });
});
