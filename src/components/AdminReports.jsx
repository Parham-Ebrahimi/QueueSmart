import { useEffect, useState } from 'react';
import { AlertCircle, Download, FileText, RefreshCw, Users, Clock3, ListOrdered } from 'lucide-react';
import { exportReportCsv, getReportOverview, getReportParticipation, getReportServices } from '../api.js';

const emptyFilters = { startDate: '', endDate: '', serviceId: '' };

function formatDate(value) {
  if (!value || Number.isNaN(Date.parse(value))) return '—';
  return new Date(value).toLocaleString();
}

function formatMinutes(value) {
  return value === null || value === undefined ? 'Not recorded' : `${Number(value).toFixed(2)} min`;
}

export default function AdminReports({ session }) {
  const [draftFilters, setDraftFilters] = useState(emptyFilters);
  const [filters, setFilters] = useState(emptyFilters);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    Promise.all([
      getReportOverview(filters, session.token),
      getReportParticipation(filters, session.token),
      getReportServices(filters, session.token),
    ]).then(([overview, participation, services]) => {
      if (!active) return;
      setReport({
        overview: overview.overview,
        participation: participation.participation,
        services: services.services,
        availableServices: services.availableServices,
      });
    }).catch(loadError => {
      if (active) setError(loadError.message || 'Reports could not be loaded.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [filters, session.token]);

  function updateDraft(event) {
    setDraftFilters(current => ({ ...current, [event.target.name]: event.target.value }));
  }

  function applyFilters(event) {
    event.preventDefault();
    setFilters({ ...draftFilters });
  }

  function clearFilters() {
    setDraftFilters(emptyFilters);
    setFilters(emptyFilters);
  }

  async function downloadCsv() {
    if (exporting) return;
    setExporting(true);
    setError('');
    try {
      const blob = await exportReportCsv(filters, session.token);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'queuesmart-report.csv';
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (exportError) {
      setError(exportError.message || 'The report could not be exported.');
    } finally {
      setExporting(false);
    }
  }

  const overview = report?.overview;

  return (
    <>
      <form className="report-filters admin-panel" onSubmit={applyFilters}>
        <div className="section-heading">
          <div><p className="eyebrow">REPORT FILTERS</p><h2>Choose report scope</h2></div>
          <button type="button" className="text-button" onClick={clearFilters}>Clear filters</button>
        </div>
        <div className="report-filter-fields">
          <label className="field">Start date<input type="date" name="startDate" value={draftFilters.startDate} max={draftFilters.endDate || undefined} onChange={updateDraft} /></label>
          <label className="field">End date<input type="date" name="endDate" value={draftFilters.endDate} min={draftFilters.startDate || undefined} onChange={updateDraft} /></label>
          <label className="field">Service<select name="serviceId" value={draftFilters.serviceId} onChange={updateDraft}><option value="">All services</option>{(report?.availableServices || []).map(service => <option key={service.id} value={service.id}>{service.name}</option>)}</select></label>
          <button className="primary-button report-apply" type="submit"><RefreshCw size={16} />Apply filters</button>
        </div>
      </form>

      {error && <div className="auth-alert" role="alert"><AlertCircle size={17} />{error}</div>}
      {loading && !report ? <div className="empty-state small"><p>Loading reports…</p></div> : null}
      {overview && (
        <>
          <div className="overview-grid four report-overview">
            <div className="overview-panel compact"><div className="panel-icon teal"><Users size={20} /></div><span>Users served</span><strong>{overview.totalUsersServed}</strong><p>Unique users with a served visit.</p></div>
            <div className="overview-panel compact"><div className="panel-icon blue"><ListOrdered size={20} /></div><span>Queue participation</span><strong>{overview.totalParticipation}</strong><p>Includes waiting, served, left, and removed entries.</p></div>
            <div className="overview-panel compact"><div className="panel-icon coral"><Clock3 size={20} /></div><span>Average actual wait</span><strong>{formatMinutes(overview.averageActualWaitingMinutes)}</strong><p>{overview.measuredWaitCount} valid served visit(s) measured.</p></div>
            <div className="overview-panel compact"><div className="panel-icon amber"><FileText size={20} /></div><span>Services in report</span><strong>{report.services.length}</strong><p>Based on the selected filters.</p></div>
          </div>
          {!overview.actualWaitingTimeAvailable && (
            <div className="report-data-notice" role="status">
              <Clock3 size={17} />
              Accurate historical waiting-time averages are unavailable because existing queue records do not contain service-start timestamps. Reports will calculate them once queue processing records the actual service start and completion times.
            </div>
          )}

          <section className="admin-panel report-panel">
            <div className="section-heading"><div><p className="eyebrow">PARTICIPATION HISTORY</p><h2>User queue activity</h2></div><span className="toolbar-stat">{report.participation.length} entries</span></div>
            {report.participation.length ? (
              <div className="report-table-scroll">
                <table className="report-table">
                  <thead><tr><th>User</th><th>Service</th><th>Joined</th><th>Status</th><th>Initial position</th><th>Actual wait</th></tr></thead>
                  <tbody>{report.participation.map(row => (
                    <tr key={row.entryId}>
                      <td>{row.userName || 'Unknown user'}</td>
                      <td><strong>{row.serviceName || 'Deleted service'}</strong><small>{row.serviceId}</small></td>
                      <td>{formatDate(row.joinedAt)}</td>
                      <td><span className={`report-status ${row.status}`}>{row.status}</span></td>
                      <td>{row.position ?? '—'}</td>
                      <td>{formatMinutes(row.actualWaitingMinutes)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <p className="report-empty">No queue participation matches these filters.</p>}
          </section>

          <section className="admin-panel report-panel">
            <div className="section-heading"><div><p className="eyebrow">SERVICE ACTIVITY</p><h2>Usage and wait-time statistics</h2></div></div>
            {report.services.length ? (
              <div className="report-table-scroll">
                <table className="report-table service-report-table">
                  <thead><tr><th>Service</th><th>Details</th><th>Queue entries</th><th>Users served</th><th>Average actual wait</th></tr></thead>
                  <tbody>{report.services.map(service => (
                    <tr key={service.id}>
                      <td><strong>{service.name}</strong><small>{service.id}{service.isOpen === null ? ' · deleted' : service.isOpen ? ' · open' : ' · closed'}</small></td>
                      <td>{[service.category, service.location].filter(Boolean).join(' · ') || service.description || 'Details unavailable'}</td>
                      <td>{service.totalQueueEntries}</td>
                      <td>{service.usersServed}</td>
                      <td>{formatMinutes(service.averageActualWaitingMinutes)}<small>{service.measuredWaitCount} valid measurement(s)</small></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <p className="report-empty">No service activity matches these filters.</p>}
          </section>

          <div className="report-export-row">
            <button type="button" className="primary-button" onClick={downloadCsv} disabled={exporting || loading}>
              <Download size={17} />{exporting ? 'Preparing CSV…' : 'Export filtered report (CSV)'}
            </button>
            <span>Exports use the filters currently applied to this dashboard.</span>
          </div>
        </>
      )}
    </>
  );
}
