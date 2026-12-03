import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadServices } from '../../src/queueData.js';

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
