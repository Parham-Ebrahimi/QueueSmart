import ApiError from '../../utils/ApiError.js';
import { isValidServiceId } from '../services/services.validation.js';
import { getRecommendationOverview, getServiceRecommendations } from './recommendations.service.js';

export const RECOMMENDATION_LIMIT_MAX = 10;

// ?limit= is optional; when present it must be a whole number from 1 to RECOMMENDATION_LIMIT_MAX.
function parseLimit(query) {
  if (query.limit === undefined) return undefined;
  const value = typeof query.limit === 'string' && /^\d+$/.test(query.limit) ? Number(query.limit) : NaN;
  if (!Number.isInteger(value) || value < 1 || value > RECOMMENDATION_LIMIT_MAX) {
    throw ApiError.validation({ limit: `Limit must be a whole number from 1 to ${RECOMMENDATION_LIMIT_MAX}.` });
  }
  return value;
}

// GET /api/recommendations?limit= -> { services: [wait comparison], recommendations: { [serviceId]: [alternative] }, ... }
export function getOverview(req, res) {
  res.json(getRecommendationOverview({ limit: parseLimit(req.query) }));
}

// GET /api/services/:id/recommendations?limit= -> { service, alternatives, ... }
export function getForService(req, res) {
  if (!isValidServiceId(req.params.id)) throw ApiError.validation({ id: 'Service ID is invalid.' });
  res.json(getServiceRecommendations(req.params.id, { limit: parseLimit(req.query) }));
}
