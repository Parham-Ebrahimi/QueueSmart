import { getReportData, buildReportCsv } from './reports.service.js';
import { validateReportFilters } from './reports.validation.js';

function report(req) {
  return getReportData(validateReportFilters(req.query));
}

export function getOverview(req, res) {
  const data = report(req);
  res.json({ overview: data.overview, filters: data.filters });
}

export function getParticipation(req, res) {
  const data = report(req);
  res.json({
    participation: data.participation,
    filters: data.filters,
    actualWaitingTimeAvailable: data.overview.actualWaitingTimeAvailable,
  });
}

export function getServices(req, res) {
  const data = report(req);
  res.json({
    services: data.services,
    availableServices: data.availableServices,
    filters: data.filters,
    actualWaitingTimeAvailable: data.overview.actualWaitingTimeAvailable,
  });
}

export function exportCsv(req, res) {
  const data = report(req);
  res.type('text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="queuesmart-report.csv"');
  res.send(buildReportCsv(data));
}
