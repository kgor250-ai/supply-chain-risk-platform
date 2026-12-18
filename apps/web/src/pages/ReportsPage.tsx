import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst } from '../api/client';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

interface ReportPayload {
  reportType: string;
  generatedAt: string;
  filters: Record<string, unknown>;
  columns: string[];
  rows: Array<Record<string, unknown>>;
}

type ReportType =
  | 'exceptions'
  | 'supplier_performance'
  | 'inventory_position'
  | 'order_service'
  | 'warehouse_utilization'
  | 'freight_cost'
  | 'demand_supply'
  | 'project_performance';

export function ReportsPage() {
  const [searchParams] = useSearchParams();
  const [reportType, setReportType] = useState<ReportType>('exceptions');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [report, setReport] = useState<ReportPayload | null>(null);
  const [exportJob, setExportJob] = useState<{ id: string; status: string; result?: { downloadUrl: string; fileName: string; rowCount: number; format?: string } } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const siteId = searchParams.get('site_id') ?? 'all';
  const from = searchParams.get('from') ?? '2026-11-16';
  const to = searchParams.get('to') ?? '2026-12-31';

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ site_id: siteId, from, to });
      if (reportType === 'exceptions' && severityFilter !== 'all') qs.set('severity', severityFilter);
      const res = await apiRequest<ReportPayload>(`/reports/${reportType}?${qs.toString()}`);
      setReport(res);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportType, severityFilter, siteId, from, to]);

  const handleExport = async (format: 'csv' | 'xlsx' | 'pdf') => {
    setError(null);
    try {
      const res = await apiRequest<{ id: string; status: string; result?: { downloadUrl: string; fileName: string; rowCount: number; format?: string } }>(
        '/reports/exports',
        {
          method: 'POST',
          body: JSON.stringify({
            reportType,
            format,
            siteId,
            severity: reportType === 'exceptions' && severityFilter !== 'all' ? severityFilter : undefined,
            from,
            to,
          }),
        }
      );
      setExportJob(res);
    } catch (err) {
      setError(err);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} onRetry={load} />

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Analytics, Reports &amp; Multi-Format Exports</h2>
            <p className="card-subtitle">
              All 8 enterprise reports enforce active site grants, date ranges, and metric definitions across screen, Excel, PDF, and CSV exports.
            </p>
          </div>
          <div className="filter-row">
            <select className="select select-sm" value={reportType} onChange={(e) => setReportType(e.target.value as ReportType)}>
              <option value="exceptions">Risk Analysis &amp; Exception Report</option>
              <option value="inventory_position">Inventory Position &amp; Valuation Report</option>
              <option value="supplier_performance">Supplier Performance Scorecard</option>
              <option value="order_service">Order Service &amp; Procurement OTIF</option>
              <option value="warehouse_utilization">Warehouse Utilization Report</option>
              <option value="freight_cost">Delivery &amp; Freight Cost Report</option>
              <option value="demand_supply">Demand &amp; Supply Gap Report</option>
              <option value="project_performance">Organization &amp; Project Report</option>
            </select>
            {reportType === 'exceptions' && (
              <select className="select select-sm" value={severityFilter} onChange={(e) => setSeverityFilter(e.target.value)} aria-label="Report severity filter">
                <option value="all">All Severities</option>
                <option value="Critical,High">Critical &amp; High</option>
                <option value="Critical">Critical</option>
                <option value="High">High</option>
                <option value="Medium">Medium</option>
                <option value="Low">Low</option>
              </select>
            )}
            <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => handleExport('xlsx')}>
              Export Excel (.xlsx)
            </button>
            <button type="button" className="btn btn-sm" onClick={() => handleExport('pdf')}>
              Export PDF (.pdf)
            </button>
            <button type="button" className="btn btn-sm" onClick={() => handleExport('csv')}>
              Export CSV
            </button>
          </div>
        </div>

        {exportJob && (
          <div className="banner banner-ok" style={{ marginBottom: 12 }}>
            <div>
              <strong>Export Job {exportJob.id.slice(0, 8)}:</strong> <StatusBadge status={exportJob.status} />{' '}
              {exportJob.result && `(${exportJob.result.rowCount} rows · ${exportJob.result.format?.toUpperCase()})`}
            </div>
            {exportJob.result?.downloadUrl && (
              <a href={exportJob.result.downloadUrl} className="btn btn-sm" download>
                Download {exportJob.result.fileName}
              </a>
            )}
          </div>
        )}

        {loading ? (
          <LoadingState />
        ) : !report || report.rows.length === 0 ? (
          <EmptyState title="No rows in scoped report" description="No records match your site and date filters." />
        ) : (
          <>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>
              Generated {formatDateTimeIst(report.generatedAt)} · Rows: {report.rows.length}
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    {report.columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((row, idx) => (
                    <tr key={idx}>
                      {report.columns.map((c) => (
                        <td key={c} className={typeof row[c] === 'number' ? 'num' : ''}>
                          {row[c] === null || row[c] === undefined ? '—' : String(row[c])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
