const servicesKey = 'queuesmart-services';
const servicesUpdatedEvent = 'queuesmart-services-updated';

export const priorityLevels = ['low', 'medium', 'high'];

function normalizeService(service) {
  const duration = Number(service.expectedDuration ?? service.averageMinutes);
  return {
    ...service,
    description: service.description || '',
    priority: priorityLevels.includes(service.priority) ? service.priority : 'medium',
    averageMinutes: Number.isInteger(duration) && duration > 0 ? duration : 1,
    expectedDuration: Number.isInteger(duration) && duration > 0 ? duration : 1,
    isOpen: service.isOpen !== false,
    queue: Array.isArray(service.queue) ? service.queue : [],
    served: Array.isArray(service.served) ? service.served : [],
  };
}

export function loadServices() {
  try {
    const value = JSON.parse(localStorage.getItem(servicesKey));
    if (Array.isArray(value)) return value.map(normalizeService);
  } catch {
    // Fall through to an empty local catalog.
  }
  return [];
}

export function saveServices(services) {
  localStorage.setItem(servicesKey, JSON.stringify(services));
  window.dispatchEvent(new Event(servicesUpdatedEvent));
}

export function subscribeToServices(callback) {
  window.addEventListener(servicesUpdatedEvent, callback);
  return () => window.removeEventListener(servicesUpdatedEvent, callback);
}

export function resetServices() {
  saveServices([]);
  return [];
}

export function findService(services, serviceId) {
  return services.find(service => service.id === serviceId) || null;
}

// Users only receive a count from the API (not other people's entries), so prefer it when present.
export function waitingCount(service) {
  return service?.waitingCount ?? service?.queue?.length ?? 0;
}

export function estimateWait(service, position) {
  if (!Number.isSafeInteger(position) || position < 1) return 0;
  const duration = service?.expectedDuration ?? service?.averageMinutes;
  if (!Number.isSafeInteger(duration) || duration < 1) return 0;
  const estimate = (position - 1) * duration;
  return Number.isSafeInteger(estimate) ? estimate : 0;
}

export function queueWaitMinutes(service) {
  if (Number.isSafeInteger(service?.estimatedWaitMinutes) && service.estimatedWaitMinutes >= 0) {
    return service.estimatedWaitMinutes;
  }
  const duration = service?.expectedDuration ?? service?.averageMinutes;
  if (!Number.isSafeInteger(duration) || duration < 1) return 0;
  const estimate = waitingCount(service) * duration;
  return Number.isSafeInteger(estimate) ? estimate : 0;
}

export function getActiveQueue(userId) {
  try {
    if (!userId) return null;
    const value = JSON.parse(localStorage.getItem(`queuesmart-active-queue-${userId}`));
    if (!value?.serviceId || !value?.entryId) return null;
    return value;
  } catch {
    return null;
  }
}

export function saveActiveQueue(queue, userId) {
  if (!userId) return;
  const key = `queuesmart-active-queue-${userId}`;
  if (queue) localStorage.setItem(key, JSON.stringify(queue));
  else localStorage.removeItem(key);
}

export function statusForPosition(position) {
  return position <= 2 ? 'almost-ready' : 'waiting';
}

// Combines the locally remembered active queue with the latest entry from GET /api/queues/:id/entries/:entryId.
export function resolveQueue(services, activeQueue, entry) {
  if (!activeQueue) return null;
  const service = findService(services, activeQueue.serviceId);
  if (!service) return null;
  const current = entry?.id === activeQueue.entryId ? entry : null;
  if (current && current.status !== 'waiting') {
    return { ...activeQueue, service, position: 0, status: current.status === 'served' ? 'served' : 'removed', waitMinutes: 0 };
  }
  const position = current?.position || activeQueue.initialPosition;
  const waitMinutes = current?.estimatedWaitMinutes ?? estimateWait(service, position);
  return { ...activeQueue, service, position, status: statusForPosition(position), waitMinutes, serviceStartedAt: current?.serviceStartedAt };
}

function toVisitor(entry) {
  return { id: entry.id, name: entry.name, email: entry.email, priority: entry.priority, joinedAt: entry.joinedAt,
    serviceStartedAt: entry.serviceStartedAt, estimatedWaitMinutes: entry.estimatedWaitMinutes, isMember: true };
}

// Merges queue views from the API into the matching services. Services without a view are left as they are.
export function applyQueueViews(services, views) {
  return services.map(service => {
    const view = views.find(item => item.serviceId === service.id);
    if (!view) return service;
    return {
      ...service,
      waitingCount: view.waitingCount,
      estimatedWaitMinutes: view.estimatedWaitMinutes,
      queue: (view.entries || []).map(toVisitor),
      served: (view.recentlyServed || []).map(entry => ({ ...toVisitor(entry), servedAt: entry.servedAt ?? entry.endedAt })),
    };
  });
}

export function createServiceId(name, services) {
  const base = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'service';
  let candidate = base;
  let counter = 2;
  while (services.some(service => service.id === candidate)) candidate = `${base}-${counter++}`;
  return candidate;
}
