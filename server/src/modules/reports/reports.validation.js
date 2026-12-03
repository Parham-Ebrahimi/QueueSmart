import ApiError from '../../utils/ApiError.js';

const serviceIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

export function validateReportFilters(query) {
  const errors = {};
  const filters = {};

  for (const field of ['startDate', 'endDate', 'serviceId']) {
    const value = query[field];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length === 0) {
      errors[field] = 'This filter must be a non-empty string.';
      continue;
    }
    if (field === 'serviceId') {
      if (!serviceIdPattern.test(value)) errors[field] = 'Service ID is invalid.';
      else filters[field] = value;
    } else if (!isValidDate(value)) {
      errors[field] = 'Use a valid date in YYYY-MM-DD format.';
    } else {
      filters[field] = value;
    }
  }

  if (filters.startDate && filters.endDate && filters.startDate > filters.endDate) {
    errors.endDate = 'End date must be on or after the start date.';
  }
  if (Object.keys(errors).length) throw ApiError.validation(errors);
  return filters;
}
