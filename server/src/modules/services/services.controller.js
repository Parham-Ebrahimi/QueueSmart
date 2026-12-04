import ApiError from '../../utils/ApiError.js';
import {
  createService as saveService,
  findServiceById,
  listServices as getServices,
  removeService,
  updateService as saveServiceUpdate,
} from '../../data/serviceStore.js';
import { transaction } from '../../data/database.js';
import { closeOutQueue, refreshQueueReadiness } from '../queues/queues.service.js';
import { getWaitTimePrediction } from '../queues/waitTime.service.js';
import { isValidServiceId, validateCreateService, validateUpdateService, SERVICE_DURATION_MAX, SERVICE_DURATION_MIN } from './services.validation.js';

function assertValid({ errors, value }) {
  if (Object.keys(errors).length) throw ApiError.validation(errors);
  return value;
}

export function listServices(req, res) {
  res.json({ services: getServices() });
}

export function createService(req, res) {
  const input = assertValid(validateCreateService(req.body));
  if (input.id && findServiceById(input.id)) {
    throw ApiError.conflict('A service with this ID already exists.', { id: 'Choose a different service ID.' }, 'SERVICE_ID_TAKEN');
  }
  let service;
  try {
    service = saveService(input);
  } catch (error) {
    if (error?.code === 'ERR_SQLITE_CONSTRAINT_PRIMARYKEY' || error?.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') {
      throw ApiError.conflict('A service with this ID already exists.', { id: 'Choose a different service ID.' }, 'SERVICE_ID_TAKEN');
    }
    throw error;
  }
  res.status(201).json({ service });
}

export function updateService(req, res) {
  const input = assertValid(validateUpdateService(req.body));
  if (!isValidServiceId(req.params.id)) {
    throw ApiError.validation({ id: 'Service ID is invalid.' });
  }
  const current = findServiceById(req.params.id);
  if (!current) throw ApiError.notFound('Service not found.');
  const service = transaction(() => {
    const updated = saveServiceUpdate(req.params.id, input);
    if (updated.expectedDuration !== current.expectedDuration) refreshQueueReadiness(updated);
    return updated;
  });
  res.json({ service });
}

export function deleteService(req, res) {
  if (!isValidServiceId(req.params.id)) {
    throw ApiError.validation({ id: 'Service ID is invalid.' });
  }
  const current = findServiceById(req.params.id);
  if (!current) throw ApiError.notFound('Service not found.');
  // Anyone still waiting is recorded as removed before the service disappears.
  const service = transaction(() => {
    closeOutQueue(current);
    return removeService(req.params.id);
  });
  res.json({ service });
}

export function getWaitTime(req, res) {
  if (!isValidServiceId(req.params.id)) {
    throw ApiError.validation({ id: 'Service ID is invalid.' });
  }
  const service = findServiceById(req.params.id);
  if (!service) throw ApiError.notFound('Service not found.');

  const positionValue = req.query.position;
  const position = typeof positionValue === 'string' && /^\d+$/.test(positionValue) ? Number(positionValue) : NaN;
  if (!Number.isSafeInteger(position) || position < 1) {
    throw ApiError.validation({ position: 'Position must be a positive whole number.' });
  }
  if (!Number.isInteger(service.expectedDuration) || service.expectedDuration < SERVICE_DURATION_MIN || service.expectedDuration > SERVICE_DURATION_MAX) {
    throw new ApiError(500, 'INVALID_SERVICE_DATA', 'Wait time is unavailable for this service.');
  }

  const { estimate, ...prediction } = getWaitTimePrediction(service);
  const estimatedWaitMinutes = estimate(position - 1);
  if (!Number.isSafeInteger(estimatedWaitMinutes)) {
    throw ApiError.validation({ position: 'Position is too large to estimate safely.' });
  }

  res.json({
    serviceId: service.id,
    position,
    expectedDuration: service.expectedDuration,
    estimatedWaitMinutes,
    prediction,
  });
}
