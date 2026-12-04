import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'vitest';
import { markAllRead, markRead, syncNotifications } from '../../src/notifications.js';

const key = 'queuesmart-server-notifications';
const ava = { id: 'ava', role: 'user', token: 'a' };
const ben = { id: 'ben', role: 'user', token: 'b' };
const notice = user => ({ id: `ntf_${user.id}`, userId: user.id, read: false, status: 'sent' });
const reply = data => Response.json(data);
const originals = new Map();

function replaceGlobal(name, value) {
  originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

beforeEach(() => {
  const storage = new Map();
  replaceGlobal('localStorage', { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) });
  replaceGlobal('window', new EventTarget());
  replaceGlobal('fetch', async () => { throw new Error('Unexpected request'); });
});

afterEach(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
  originals.clear();
});

it('keeps each account’s inbox and read receipts separate', async () => {
  globalThis.fetch = async url => {
    const user = url.includes('/ava/') ? ava : ben;
    const item = notice(user);
    return reply({ notifications: [url.endsWith('/read-all') ? { ...item, read: true, status: 'viewed' } : item] });
  };
  await syncNotifications(ava);
  await syncNotifications(ben);
  await markAllRead(ava);
  await syncNotifications(ben);
  const cached = JSON.parse(localStorage.getItem(key));
  assert.equal(cached.find(n => n.userId === ava.id).read, true);
  assert.equal(cached.find(n => n.userId === ben.id).read, false);
});

it('leaves a notice unread when the server cannot save the receipt', async () => {
  globalThis.fetch = async () => reply({ notifications: [notice(ava)] });
  await syncNotifications(ava);
  globalThis.fetch = async () => { throw new Error('Offline'); };
  await markRead(notice(ava).id, ava);
  await markAllRead(ava);
  assert.deepEqual(JSON.parse(localStorage.getItem(key)), [notice(ava)]);
});

it('ignores an older poll that arrives after a newer inbox', async () => {
  const older = Promise.withResolvers();
  globalThis.fetch = () => older.promise;
  const pending = syncNotifications(ava);
  globalThis.fetch = async () => reply({ notifications: [notice(ava)] });
  await syncNotifications(ava);
  older.resolve(reply({ notifications: [] }));
  await pending;
  assert.deepEqual(JSON.parse(localStorage.getItem(key)), [notice(ava)]);
});
