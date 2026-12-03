import { getDatabase } from '../../data/database.js';

const participationSql = `WITH participation AS (
  SELECT e.entry_id AS entryId, e.user_id AS userId, COALESCE(h.service_id, q.service_id) AS serviceId,
    COALESCE(h.service_name, s.name) AS serviceName, p.full_name AS userName, e.joined_at AS joinedAt,
    e.status AS status, e.initial_position AS position, e.service_started_at AS serviceStartedAt,
    e.served_at AS servedAt
  FROM queue_entries e
  JOIN queues q ON q.queue_id = e.queue_id
  LEFT JOIN services s ON s.service_id = q.service_id
  LEFT JOIN queue_history h ON h.entry_id = e.entry_id
  LEFT JOIN user_profiles p ON p.user_id = e.user_id

  UNION ALL

  SELECT h.entry_id AS entryId, h.user_id AS userId, h.service_id AS serviceId,
    h.service_name AS serviceName, p.full_name AS userName, h.joined_at AS joinedAt,
    h.outcome AS status, h.position AS position, h.service_started_at AS serviceStartedAt,
    h.served_at AS servedAt
  FROM queue_history h
  LEFT JOIN user_profiles p ON p.user_id = h.user_id
  WHERE NOT EXISTS (SELECT 1 FROM queue_entries e WHERE e.entry_id = h.entry_id)
)
SELECT entryId, userId, userName, serviceId, serviceName, joinedAt, status, position,
  serviceStartedAt, servedAt
FROM participation`;

function validDuration(row) {
  if (row.status !== 'served' || !row.joinedAt || !row.serviceStartedAt || !row.servedAt) return null;
  const joined = Date.parse(row.joinedAt);
  const started = Date.parse(row.serviceStartedAt);
  const served = Date.parse(row.servedAt);
  if (!Number.isFinite(joined) || !Number.isFinite(started) || !Number.isFinite(served)) return null;
  if (started < joined || served < started) return null;
  return Math.round(((started - joined) / 60000) * 100) / 100;
}

function getParticipationRows(filters) {
  const conditions = [];
  const values = [];
  if (filters.startDate) {
    conditions.push('date(joinedAt) >= date(?)');
    values.push(filters.startDate);
  }
  if (filters.endDate) {
    conditions.push('date(joinedAt) <= date(?)');
    values.push(filters.endDate);
  }
  if (filters.serviceId) {
    conditions.push('serviceId = ?');
    values.push(filters.serviceId);
  }
  const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
  return getDatabase().prepare(`SELECT * FROM (${participationSql}) AS report_rows${where} ORDER BY joinedAt DESC, entryId`)
    .all(...values);
}

function average(values) {
  if (!values.length) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100;
}

export function getReportData(filters = {}) {
  const rows = getParticipationRows(filters).map(row => ({ ...row, actualWaitingMinutes: validDuration(row) }));
  const measuredWaits = rows.filter(row => row.actualWaitingMinutes !== null);
  const servedRows = rows.filter(row => row.status === 'served');

  const currentServices = getDatabase().prepare(`SELECT service_id AS id, name, description, category, location, is_open AS isOpen
    FROM services ORDER BY rowid`).all().map(service => ({ ...service, isOpen: Boolean(service.isOpen) }));
  const reportServices = filters.serviceId
    ? currentServices.filter(service => service.id === filters.serviceId)
    : currentServices;
  const serviceGroups = new Map(reportServices.map(service => [service.id, {
    id: service.id,
    name: service.name,
    description: service.description,
    category: service.category,
    location: service.location,
    isOpen: service.isOpen,
    totalQueueEntries: 0,
    usersServed: 0,
    averageActualWaitingMinutes: null,
    measuredWaitCount: 0,
    servedUserIds: new Set(),
    waitingTimes: [],
  }]));

  for (const row of rows) {
    let group = serviceGroups.get(row.serviceId);
    if (!group) {
      group = {
        id: row.serviceId,
        name: row.serviceName,
        description: null,
        category: null,
        location: null,
        isOpen: null,
        totalQueueEntries: 0,
        usersServed: 0,
        averageActualWaitingMinutes: null,
        measuredWaitCount: 0,
        servedUserIds: new Set(),
        waitingTimes: [],
      };
      serviceGroups.set(row.serviceId, group);
    }
    group.totalQueueEntries += 1;
    if (row.status === 'served') group.servedUserIds.add(row.userId);
    if (row.actualWaitingMinutes !== null) group.waitingTimes.push(row.actualWaitingMinutes);
  }

  const services = [...serviceGroups.values()].map(({ servedUserIds, waitingTimes, ...service }) => ({
    ...service,
    usersServed: servedUserIds.size,
    averageActualWaitingMinutes: average(waitingTimes),
    measuredWaitCount: waitingTimes.length,
  }));
  const participation = rows.map(({ userId, serviceStartedAt, servedAt, ...row }) => row);

  return {
    filters,
    overview: {
      totalUsersServed: new Set(servedRows.map(row => row.userId)).size,
      totalParticipation: rows.length,
      averageActualWaitingMinutes: average(measuredWaits.map(row => row.actualWaitingMinutes)),
      measuredWaitCount: measuredWaits.length,
      actualWaitingTimeAvailable: measuredWaits.length > 0,
    },
    participation,
    services,
    availableServices: currentServices.map(({ id, name }) => ({ id, name })),
  };
}

function csvCell(value) {
  if (value === null || value === undefined) return '""';
  let text = String(value);
  if (/^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function buildReportCsv(report) {
  const lines = [
    ['QueueSmart reporting export'],
    ['Start date', report.filters.startDate || 'All'],
    ['End date', report.filters.endDate || 'All'],
    ['Service ID', report.filters.serviceId || 'All'],
    [],
    ['Overall statistics'],
    ['Total users served', report.overview.totalUsersServed],
    ['Total queue participation', report.overview.totalParticipation],
    ['Average actual waiting time (minutes)', report.overview.averageActualWaitingMinutes ?? 'Unavailable'],
    ['Measured served visits', report.overview.measuredWaitCount],
    [],
    ['Participation history'],
    ['User', 'Service', 'Service ID', 'Joined at', 'Status', 'Initial position', 'Actual waiting time (minutes)'],
    ...report.participation.map(row => [
      row.userName,
      row.serviceName,
      row.serviceId,
      row.joinedAt,
      row.status,
      row.position,
      row.actualWaitingMinutes,
    ]),
    [],
    ['Service activity'],
    ['Service', 'Service ID', 'Description', 'Category', 'Location', 'Total queue entries', 'Users served', 'Average actual waiting time (minutes)', 'Measured served visits'],
    ...report.services.map(service => [
      service.name,
      service.id,
      service.description,
      service.category,
      service.location,
      service.totalQueueEntries,
      service.usersServed,
      service.averageActualWaitingMinutes,
      service.measuredWaitCount,
    ]),
  ];
  return `\uFEFF${lines.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
