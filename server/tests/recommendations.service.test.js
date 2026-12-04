import { describe, expect, it } from 'vitest';
import {
  MIN_TIME_SAVED_MINUTES,
  closingMinutes,
  compareServices,
  keywords,
  recommendAlternatives,
  serviceAvailability,
} from '../src/modules/recommendations/recommendations.service.js';

// 10:00 local time, well before the default 5:00 PM closing.
const morning = new Date(2026, 0, 5, 10, 0);

function service(id, overrides = {}) {
  return {
    id,
    name: id,
    description: `${id} description`,
    expectedDuration: 5,
    category: '',
    location: 'Main hall',
    openUntil: '5:00 PM',
    isOpen: true,
    ...overrides,
  };
}

const advisingA = service('advising-a', { name: 'Academic Advising A', description: 'Course planning and degree audits.', category: 'Advising', expectedDuration: 10 });
const advisingB = service('advising-b', { name: 'Academic Advising B', description: 'Course planning and degree audits.', category: 'Advising', expectedDuration: 10 });
const careers = service('careers', { name: 'Career Coaching', description: 'Resume reviews and interview practice.', category: 'Advising', expectedDuration: 15 });
const itHelp = service('it-help', { name: 'IT Help Desk', description: 'Password resets and laptop repair.', category: 'Technology' });
const tutoring = service('tutoring', { name: 'Math Tutoring', description: 'Course planning for math degree audits.', category: 'Learning' });

describe('keywords', () => {
  it('drops short and common words and strips simple plurals', () => {
    expect([...keywords('The Advising Office: appointments for your courses')]).toEqual(['advising', 'appointment', 'course']);
  });

  it('handles missing text', () => {
    expect(keywords(undefined).size).toBe(0);
  });
});

describe('compareServices (compatibility)', () => {
  it('treats services in the same category as compatible, ignoring case and spaces', () => {
    const result = compareServices(advisingA, { ...careers, category: ' advising ' });
    expect(result.compatible).toBe(true);
    expect(result.reasons[0]).toBe('Same category: advising');
  });

  it('treats services with overlapping names and descriptions as compatible across categories', () => {
    const result = compareServices(advisingA, tutoring);
    expect(result.compatible).toBe(true);
    expect(result.reasons.some(reason => reason.startsWith('Offers similar help'))).toBe(true);
  });

  it('rejects unrelated services', () => {
    expect(compareServices(advisingA, itHelp).compatible).toBe(false);
  });

  it('does not match on an empty category', () => {
    const a = service('a', { description: 'Parking permits.' });
    const b = service('b', { description: 'Library cards.' });
    expect(compareServices(a, b).compatible).toBe(false);
  });

  it('scores near-identical services higher than ones that only share a category', () => {
    expect(compareServices(advisingA, advisingB).similarity).toBeGreaterThan(compareServices(advisingA, careers).similarity);
  });
});

describe('closingMinutes', () => {
  it('parses 12-hour times with or without a space', () => {
    expect(closingMinutes('5:00 PM')).toBe(17 * 60);
    expect(closingMinutes('9:30am')).toBe(9 * 60 + 30);
    expect(closingMinutes('12:15 PM')).toBe(12 * 60 + 15);
  });

  it('treats midnight as the end of the day and rejects bad values', () => {
    expect(closingMinutes('12:00 AM')).toBe(24 * 60);
    expect(closingMinutes('25:00 PM')).toBeNull();
    expect(closingMinutes('')).toBeNull();
  });
});

describe('serviceAvailability', () => {
  it('is available when open and the wait ends before closing', () => {
    expect(serviceAvailability(advisingA, 30, morning)).toMatchObject({ available: true, reason: null });
  });

  it('is unavailable when the service is closed to new visitors', () => {
    expect(serviceAvailability({ ...advisingA, isOpen: false }, 0, morning)).toMatchObject({ available: false, reason: 'closed' });
  });

  it('is unavailable after closing time', () => {
    expect(serviceAvailability(advisingA, 0, new Date(2026, 0, 5, 17, 30))).toMatchObject({ available: false, reason: 'past-closing' });
  });

  it('is unavailable when the wait would run past closing time', () => {
    const lateMorning = { ...advisingA, openUntil: '10:30 AM' };
    expect(serviceAvailability(lateMorning, 20, morning).available).toBe(true);
    expect(serviceAvailability(lateMorning, 45, morning)).toMatchObject({ available: false, reason: 'closes-before-served' });
  });
});

describe('recommendAlternatives', () => {
  const all = [advisingA, advisingB, careers, itHelp, tutoring];

  it('compares the waits and suggests compatible services that save time, shortest wait first', () => {
    const counts = new Map([['advising-a', 4], ['advising-b', 1], ['careers', 1], ['it-help', 0], ['tutoring', 8]]);
    const { service: current, alternatives } = recommendAlternatives(advisingA, all, counts, { now: morning });

    expect(current).toMatchObject({ serviceId: 'advising-a', waitingCount: 4, estimatedWaitMinutes: 40, available: true });
    expect(alternatives.map(item => item.serviceId)).toEqual(['advising-b', 'careers']);
    expect(alternatives[0]).toMatchObject({ estimatedWaitMinutes: 10, timeSavedMinutes: 30 });
    expect(alternatives[0].reasons).toContain('About 30 min shorter wait');
    expect(alternatives[1]).toMatchObject({ estimatedWaitMinutes: 15, timeSavedMinutes: 25 });
  });

  it('never suggests an unrelated service even when it is empty', () => {
    const counts = new Map([['advising-a', 4]]);
    const { alternatives } = recommendAlternatives(advisingA, all, counts, { now: morning });
    expect(alternatives.map(item => item.serviceId)).not.toContain('it-help');
  });

  it('only suggests alternatives that save at least the minimum time', () => {
    // Every compatible service waits 10-15 min, the same as or longer than Advising A.
    const counts = new Map([['advising-a', 1], ['advising-b', 1], ['careers', 1], ['tutoring', 2]]);
    expect(recommendAlternatives(advisingA, all, counts, { now: morning }).alternatives).toEqual([]);

    const justEnough = new Map([['advising-a', 1], ['advising-b', 0]]);
    const [first] = recommendAlternatives(advisingA, [advisingA, advisingB], justEnough, { now: morning }).alternatives;
    expect(first.timeSavedMinutes).toBeGreaterThanOrEqual(MIN_TIME_SAVED_MINUTES);
  });

  it('skips alternatives that are closed or would close before serving the visitor', () => {
    const closedB = { ...advisingB, isOpen: false };
    const earlyCareers = { ...careers, openUntil: '10:10 AM' };
    const counts = new Map([['advising-a', 5], ['careers', 1]]);
    const { alternatives } = recommendAlternatives(advisingA, [advisingA, closedB, earlyCareers, tutoring], counts, { now: morning });
    expect(alternatives.map(item => item.serviceId)).toEqual(['tutoring']);
  });

  it('offers any available compatible service when the chosen one is closed, without a time saving', () => {
    const closedA = { ...advisingA, isOpen: false };
    const counts = new Map([['advising-b', 3]]);
    const { service: current, alternatives } = recommendAlternatives(closedA, [closedA, advisingB], counts, { now: morning });
    expect(current).toMatchObject({ available: false, unavailableReason: 'closed' });
    expect(alternatives).toHaveLength(1);
    expect(alternatives[0]).toMatchObject({ serviceId: 'advising-b', timeSavedMinutes: null });
    expect(alternatives[0].reasons.at(-1)).toMatch(/Academic Advising A is unavailable/);
  });

  it('respects the limit', () => {
    const counts = new Map([['advising-a', 10]]);
    expect(recommendAlternatives(advisingA, all, counts, { now: morning, limit: 1 }).alternatives).toHaveLength(1);
  });
});
