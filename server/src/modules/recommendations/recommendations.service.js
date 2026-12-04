import { countWaitingByService } from '../../data/queueStore.js';
import { findServiceById, listServices } from '../../data/serviceStore.js';
import ApiError from '../../utils/ApiError.js';
import { getWaitTimePrediction } from '../queues/waitTime.service.js';

// Intelligent queue recommendations: compare the wait for joining each service now, find services
// that do similar work, and suggest the ones that are open and can serve the visitor sooner.

// An alternative must save at least this much time to be worth suggesting over the chosen service.
export const MIN_TIME_SAVED_MINUTES = 5;
// Keyword overlap (Jaccard index of name + description words) that counts as "similar" on its own.
export const KEYWORD_SIMILARITY_THRESHOLD = 0.2;
export const DEFAULT_RECOMMENDATION_LIMIT = 3;

const stopWords = new Set([
  'the', 'and', 'for', 'with', 'your', 'you', 'our', 'are', 'from', 'this', 'that', 'into', 'about',
  'help', 'service', 'services', 'desk', 'office', 'center', 'centre', 'get', 'any', 'all', 'can', 'will',
]);

export function keywords(text) {
  const words = String(text || '').toLowerCase().split(/[^a-z0-9]+/);
  const result = new Set();
  for (const word of words) {
    if (word.length < 3 || stopWords.has(word)) continue;
    // Light stemming so "appointments" matches "appointment".
    result.add(word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);
  }
  return result;
}

function normalizedCategory(service) {
  return String(service.category || '').trim().toLowerCase();
}

// How alike two services are, with human-readable reasons. Compatible services share a category
// or enough keywords in their names and descriptions.
export function compareServices(base, candidate) {
  const reasons = [];
  const category = normalizedCategory(base);
  const sameCategory = Boolean(category) && category === normalizedCategory(candidate);
  if (sameCategory) reasons.push(`Same category: ${candidate.category.trim()}`);

  const baseWords = keywords(`${base.name} ${base.description}`);
  const candidateWords = keywords(`${candidate.name} ${candidate.description}`);
  const shared = [...baseWords].filter(word => candidateWords.has(word));
  const union = new Set([...baseWords, ...candidateWords]).size;
  const keywordSimilarity = union ? shared.length / union : 0;
  const similarWording = keywordSimilarity >= KEYWORD_SIMILARITY_THRESHOLD;
  if (similarWording) reasons.push(`Offers similar help: ${shared.slice(0, 3).join(', ')}`);

  const similarity = Math.round(((sameCategory ? 0.6 : 0) + 0.4 * keywordSimilarity) * 100) / 100;
  return { compatible: sameCategory || similarWording, similarity, reasons };
}

// "5:00 PM" -> minutes after midnight. Midnight closing ("12:00 AM") means the end of the day.
export function closingMinutes(openUntil) {
  const match = /^(1[0-2]|[1-9]):([0-5]\d)\s?([AaPp])[Mm]$/.exec(String(openUntil || '').trim());
  if (!match) return null;
  const hours = (Number(match[1]) % 12) + (match[3].toLowerCase() === 'p' ? 12 : 0);
  const minutes = hours * 60 + Number(match[2]);
  return minutes === 0 ? 24 * 60 : minutes;
}

// Whether someone joining now could be served: the queue must accept visitors and the wait must
// end before the service closes for the day.
export function serviceAvailability(service, estimatedWaitMinutes, now = new Date()) {
  if (!service.isOpen) return { available: false, reason: 'closed', message: 'Not accepting new visitors right now.' };
  const closesAt = closingMinutes(service.openUntil);
  if (closesAt === null) return { available: true, reason: null, message: null };
  const current = now.getHours() * 60 + now.getMinutes();
  if (current >= closesAt) return { available: false, reason: 'past-closing', message: `Closed for the day (open until ${service.openUntil}).` };
  if (current + estimatedWaitMinutes > closesAt) {
    return { available: false, reason: 'closes-before-served', message: `Likely to close at ${service.openUntil} before you are served.` };
  }
  return { available: true, reason: null, message: null };
}

function historicalEstimator(now) {
  const estimates = new Map();
  return (service, waitingCount) => {
    if (waitingCount === 0) return 0;
    if (!estimates.has(service.id)) {
      estimates.set(service.id, getWaitTimePrediction(service, now).estimate(waitingCount));
    }
    return estimates.get(service.id);
  };
}

// One row of the wait-time comparison: the wait a visitor would face by joining now.
function waitSnapshot(service, waitingCounts, now, estimateWait) {
  const waitingCount = waitingCounts.get(service.id) ?? 0;
  const estimatedWaitMinutes = estimateWait?.(service, waitingCount) ?? waitingCount * service.expectedDuration;
  const availability = serviceAvailability(service, estimatedWaitMinutes, now);
  return {
    serviceId: service.id,
    serviceName: service.name,
    category: service.category,
    location: service.location,
    isOpen: service.isOpen,
    openUntil: service.openUntil,
    expectedDuration: service.expectedDuration,
    waitingCount,
    estimatedWaitMinutes,
    available: availability.available,
    unavailableReason: availability.reason,
    availabilityMessage: availability.message,
  };
}

function byWait(a, b) {
  return Number(b.available) - Number(a.available)
    || a.estimatedWaitMinutes - b.estimatedWaitMinutes
    || a.serviceName.localeCompare(b.serviceName);
}

// Alternatives to `base`, best first. When the chosen service can be joined, an alternative must save
// at least MIN_TIME_SAVED_MINUTES; when it cannot, every compatible service that is available is offered.
export function recommendAlternatives(base, services, waitingCounts, { now = new Date(), limit = DEFAULT_RECOMMENDATION_LIMIT, estimateWait } = {}) {
  const current = waitSnapshot(base, waitingCounts, now, estimateWait);
  const alternatives = [];
  for (const candidate of services) {
    if (candidate.id === base.id) continue;
    const match = compareServices(base, candidate);
    if (!match.compatible) continue;
    const snapshot = waitSnapshot(candidate, waitingCounts, now, estimateWait);
    if (!snapshot.available) continue;

    const timeSavedMinutes = current.available ? current.estimatedWaitMinutes - snapshot.estimatedWaitMinutes : null;
    if (current.available && timeSavedMinutes < MIN_TIME_SAVED_MINUTES) continue;

    const reasons = [...match.reasons];
    if (timeSavedMinutes !== null) reasons.push(`About ${timeSavedMinutes} min shorter wait`);
    else reasons.push(`${base.name} is unavailable: ${current.availabilityMessage}`);
    alternatives.push({ ...snapshot, timeSavedMinutes, similarity: match.similarity, reasons });
  }

  alternatives.sort((a, b) => a.estimatedWaitMinutes - b.estimatedWaitMinutes
    || b.similarity - a.similarity
    || a.serviceName.localeCompare(b.serviceName));
  return { service: current, alternatives: alternatives.slice(0, limit) };
}

// GET /recommendations: every service's wait compared side by side, plus the alternatives for each.
export function getRecommendationOverview({ now = new Date(), limit = DEFAULT_RECOMMENDATION_LIMIT } = {}) {
  const services = listServices();
  const waitingCounts = countWaitingByService();
  const estimateWait = historicalEstimator(now);
  const comparison = services.map(service => waitSnapshot(service, waitingCounts, now, estimateWait)).sort(byWait);
  const recommendations = {};
  for (const service of services) {
    const { alternatives } = recommendAlternatives(service, services, waitingCounts, { now, limit, estimateWait });
    if (alternatives.length) recommendations[service.id] = alternatives;
  }
  const fastest = comparison.find(row => row.available) || null;
  return {
    generatedAt: now.toISOString(),
    minTimeSavedMinutes: MIN_TIME_SAVED_MINUTES,
    fastestServiceId: fastest?.serviceId ?? null,
    services: comparison,
    recommendations,
  };
}

// GET /services/:id/recommendations: alternatives for one service.
export function getServiceRecommendations(serviceId, { now = new Date(), limit = DEFAULT_RECOMMENDATION_LIMIT } = {}) {
  const base = findServiceById(serviceId);
  if (!base) throw ApiError.notFound('Service not found.');
  const result = recommendAlternatives(base, listServices(), countWaitingByService(), { now, limit, estimateWait: historicalEstimator(now) });
  return { ...result, minTimeSavedMinutes: MIN_TIME_SAVED_MINUTES, generatedAt: now.toISOString() };
}
