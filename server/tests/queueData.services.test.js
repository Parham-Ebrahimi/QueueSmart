import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyQueueViews, loadServices, queueWaitMinutes, resolveQueue } from '../../src/queueData.js';

function useMemoryStorage() {
  const values = new Map();
  vi.stubGlobal('localStorage', {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  });
  vi.stubGlobal('window', { dispatchEvent: vi.fn() });
}

afterEach(() => vi.unstubAllGlobals());

describe('frontend service loading', () => {
  it('starts with an empty catalog until the backend provides services', () => {
    useMemoryStorage();

    expect(loadServices()).toEqual([]);
    expect(localStorage.getItem('queuesmart-services')).toBeNull();
  });

  it('keeps an intentionally empty catalog empty', () => {
    useMemoryStorage();
    localStorage.setItem('queuesmart-services', '[]');

    expect(loadServices()).toEqual([]);
    expect(localStorage.getItem('queuesmart-services')).toBe('[]');
  });
});

describe('frontend wait estimates', () => {
  const service = { id: 'help-desk', expectedDuration: 25 };
  const ticket = { serviceId: service.id, entryId: 'entry-a', initialPosition: 3 };

  it('uses the queue summary prediction, including estimates of zero', () => {
    const [predicted] = applyQueueViews([service], [{ serviceId: service.id, waitingCount: 2, estimatedWaitMinutes: 12 }]);
    expect(queueWaitMinutes(predicted)).toBe(12);
    expect(queueWaitMinutes({ ...predicted, estimatedWaitMinutes: 0 })).toBe(0);
    expect(queueWaitMinutes({ ...service, waitingCount: 2 })).toBe(50);
  });

  it('uses the latest per-entry estimate for an active ticket and falls back before it loads', () => {
    expect(resolveQueue([service], ticket, null).waitMinutes).toBe(50);
    expect(resolveQueue([service], ticket, { id: ticket.entryId, status: 'waiting', position: 2, estimatedWaitMinutes: 6 }))
      .toMatchObject({ position: 2, waitMinutes: 6 });
  });
});
