// Client for the QueueSmart API. Every endpoint returns errors as
// { error: { code, message, details } }, which apiRequest turns into an ApiError.
const unreachableMessage = 'Can’t reach the QueueSmart server. Make sure the backend is running, then try again.';

export class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiRequest(path, { method = 'GET', body, token } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', unreachableMessage);
  }

  const data = await response.json().catch(() => null);
  if (response.ok) return data;
  // The dev proxy answers with an empty error page when the backend is not running.
  if (!data?.error) throw new ApiError(response.status, 'NETWORK_ERROR', unreachableMessage);
  throw new ApiError(response.status, data.error.code, data.error.message, data.error.details);
}

export function loginAccount({ email, password, role }) {
  return apiRequest('/auth/login', { method: 'POST', body: { email, password, role } });
}

export function registerAccount({ fullName, email, password, confirmPassword, role }) {
  return apiRequest('/auth/register', { method: 'POST', body: { fullName, email, password, confirmPassword, role } });
}

export function getProfile(token) {
  return apiRequest('/auth/profile', { token });
}

export function updateProfile(details, token) {
  return apiRequest('/auth/profile', { method: 'PATCH', body: details, token });
}

export function changePassword(details, token) {
  return apiRequest('/auth/change-password', { method: 'POST', body: details, token });
}

function toServicePayload(service) {
  const { queue, served, averageMinutes, serverBacked, estimatedWaitMinutes, ...fields } = service;
  return { ...fields, expectedDuration: service.expectedDuration ?? averageMinutes };
}

export async function listServices(token) {
  return apiRequest('/services', { token });
}

export async function createService(service, token) {
  const { service: created } = await apiRequest('/services', { method: 'POST', body: toServicePayload(service), token });
  return created;
}

export async function updateService(id, service, token) {
  const { service: updated } = await apiRequest(`/services/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: toServicePayload(service),
    token,
  });
  return updated;
}

export async function deleteService(id, token) {
  return apiRequest(`/services/${encodeURIComponent(id)}`, { method: 'DELETE', token });
}

export function getServiceWaitTime(id, position, token) {
  return apiRequest(`/queues/${encodeURIComponent(id)}/wait-time?position=${encodeURIComponent(position)}`, { token });
}

// Recommendations: live wait comparison across services plus faster compatible alternatives for each.
export function getRecommendations(token) {
  return apiRequest('/recommendations', { token });
}

export function getServiceRecommendations(id, token) {
  return apiRequest(`/services/${encodeURIComponent(id)}/recommendations`, { token });
}

// Queues: administrators get every waiting entry, users get counts plus their own entry (myEntry).
export async function listQueues(token) {
  const { queues } = await apiRequest('/queues', { token });
  return queues;
}

export async function joinQueue(serviceId, { name, priority } = {}, token) {
  const { entry } = await apiRequest(`/queues/${encodeURIComponent(serviceId)}/join`, { method: 'POST', body: { name, priority }, token });
  return entry;
}

export async function leaveQueue(serviceId, token) {
  const { entry } = await apiRequest(`/queues/${encodeURIComponent(serviceId)}/leave`, { method: 'POST', token });
  return entry;
}

export async function getQueueEntry(serviceId, entryId, token) {
  const { entry } = await apiRequest(`/queues/${encodeURIComponent(serviceId)}/entries/${encodeURIComponent(entryId)}`, { token });
  return entry;
}

export function startQueueService(serviceId, entryId, token) {
  return apiRequest(`/queues/${encodeURIComponent(serviceId)}/entries/${encodeURIComponent(entryId)}/start`, { method: 'POST', token });
}

export function serveNextInQueue(serviceId, token, entryId) {
  return apiRequest(`/queues/${encodeURIComponent(serviceId)}/serve-next`, { method: 'POST', body: { entryId }, token });
}

export function removeQueueEntry(serviceId, entryId, token) {
  return apiRequest(`/queues/${encodeURIComponent(serviceId)}/entries/${encodeURIComponent(entryId)}`, { method: 'DELETE', token });
}

export function moveQueueEntry(serviceId, entryId, direction, token) {
  return apiRequest(`/queues/${encodeURIComponent(serviceId)}/entries/${encodeURIComponent(entryId)}/move`, { method: 'POST', body: { direction }, token });
}

export async function getUserHistory(userId, token) {
  const { history } = await apiRequest(`/users/${encodeURIComponent(userId)}/history`, { token });
  return history;
}

export async function getUserNotifications(userId, token) {
  const { notifications } = await apiRequest(`/users/${encodeURIComponent(userId)}/notifications`, { token });
  return notifications;
}

export function getNotificationPreferences(userId, token) {
  return apiRequest(`/users/${encodeURIComponent(userId)}/notifications/preferences`, { token });
}

export function saveNotificationPreferences(userId, preferences, token) {
  return apiRequest(`/users/${encodeURIComponent(userId)}/notifications/preferences`, { method: 'PUT', body: preferences, token });
}

export async function markNotificationRead(userId, notificationId, token) {
  const { notification } = await apiRequest(`/users/${encodeURIComponent(userId)}/notifications/${encodeURIComponent(notificationId)}/read`, {
    method: 'POST',
    token,
  });
  return notification;
}

export async function markAllNotificationsRead(userId, token) {
  const { notifications } = await apiRequest(`/users/${encodeURIComponent(userId)}/notifications/read-all`, { method: 'POST', token });
  return notifications;
}

function reportQuery(filters) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) query.set(key, value);
  }
  return query.toString();
}

export function getReportOverview(filters, token) {
  return apiRequest(`/reports/overview?${reportQuery(filters)}`, { token });
}

export function getReportParticipation(filters, token) {
  return apiRequest(`/reports/participation?${reportQuery(filters)}`, { token });
}

export function getReportServices(filters, token) {
  return apiRequest(`/reports/services?${reportQuery(filters)}`, { token });
}

export async function exportReportCsv(filters, token) {
  let response;
  try {
    response = await fetch(`/api/reports/export?${reportQuery(filters)}`, {
      headers: { Accept: 'text/csv', Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', unreachableMessage);
  }

  if (!response.ok) {
    const data = await response.json().catch(() => null);
    if (data?.error) throw new ApiError(response.status, data.error.code, data.error.message, data.error.details);
    throw new ApiError(response.status, 'NETWORK_ERROR', unreachableMessage);
  }
  return response.blob();
}
