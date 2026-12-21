import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, formatInr, type SessionUser } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';
import { SeverityBadge, StatusBadge } from '../components/StatusBadge';

interface DashboardSummary {
  asOf: string;
  scope: { siteIds: string[]; from: string; to: string };
  workspace?: {
    orgId: string;
    orgName: string;
    orgVerificationStatus: string;
    industry: string | null;
    workspaceMode: string;
    interests: string[];
    hasActiveSamplePack: boolean;
    sampleIndustry: string | null;
  };
  modules?: {
    totalSuppliers: number;
    qualifiedSuppliers: number;
    totalPurchaseOrders: number;
    totalWarehouses: number;
    totalProjects: number;
    activeShipments: number;
    totalInventoryItems: number;
    unreadNotifications: number;
  };
  recentActivities?: Array<{ id: string; action: string; entity_type: string; actor_name: string | null; created_at: string }>;
  kpis: {
    openCriticalHigh: {
      value: number;
      critical: number;
      high: number;
      medium: number;
      low: number;
      totalOpen: number;
      definition: string;
      drilldownPath: string;
    };
    overduePos: { value: number; definition: string; drilldownPath: string };
    shortageExposure: { value: number; affectedSkuSites: number; definition: string; drilldownPath: string };
    pendingApprovals: { value: number; definition: string; drilldownPath: string };
    otif: {
      value: number | null;
      displayValue: string;
      agreedPass: number;
      eligibleCount: number;
      originalOtifPct: number | null;
      originalPass: number;
      definition: string;
      drilldownPath: string;
    };
    inventoryDays: {
      value: number | null;
      displayValue: string;
      stockValueInr: number;
      periodCogsInr: number;
      definition: string;
      drilldownPath: string;
    };
    detectionLeadTimeHours: { value: number | null; sampleSize: number; definition: string };
    resolutionTimeHours: { value: number | null; sampleSize: number; definition: string };
  };
  freshness: {
    asOf: string;
    staleFeedCount: number;
    dataMode: string;
    feeds: Array<{
      id: string;
      site_code: string;
      feed_code: string;
      feed_name: string;
      source_system: string;
      last_event_at: string;
      status: string;
    }>;
  };
}

interface ExceptionItem {
  id: string;
  site_code: string;
  exception_type: string;
  severity: string;
  status: string;
  sku: string | null;
  product_name: string | null;
  title: string;
  summary: string;
  consequence: string;
  calculation_detail: string;
  shortage_qty: number;
  projected_supply: number | null;
  projected_demand: number | null;
  owner_name: string | null;
  first_seen: string;
  last_seen: string;
  revision: number;
  evidence: Record<string, unknown>;
}

export function DashboardPage({ user }: { user: SessionUser }) {
  const [searchParams] = useSearchParams();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [exceptions, setExceptions] = useState<ExceptionItem[]>([]);
  const [selectedExc, setSelectedExc] = useState<ExceptionItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const isPilotOrg = user.orgId === 'org-apex-pilot';
  const defaultFrom = isPilotOrg
    ? '2026-11-16'
    : new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const defaultTo = isPilotOrg ? '2026-12-13' : new Date().toISOString().slice(0, 10);
  const siteId = searchParams.get('site_id') ?? 'all';
  const from = searchParams.get('from') ?? defaultFrom;
  const to = searchParams.get('to') ?? defaultTo;
  const qs = `?site_id=${encodeURIComponent(siteId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

  const withSiteParam = (path: string) => {
    if (siteId === 'all') return path;
    return `${path}${path.includes('?') ? '&' : '?'}site_id=${encodeURIComponent(siteId)}`;
  };

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumRes, excRes] = await Promise.all([
        apiRequest<DashboardSummary>(`/dashboard/summary${qs}`),
        apiRequest<{ items: ExceptionItem[] }>(`/exceptions?site_id=${encodeURIComponent(siteId)}&status=active&limit=25`),
      ]);
      setSummary(sumRes);
      setExceptions(excRes.items);
      setSelectedExc((prev) => excRes.items.find((x) => x.id === prev?.id) ?? excRes.items[0] ?? null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, from, to]);

  const handleQuickTransition = async (exc: ExceptionItem, action: 'acknowledge' | 'investigate') => {
    try {
      await apiRequest(`/exceptions/${exc.id}/transitions`, {
        method: 'POST',
        body: JSON.stringify({ action, expectedRevision: exc.revision }),
      });
      await loadData();
    } catch (err) {
      setError(err);
    }
  };

  if (loading && !summary) return <LoadingState label="Loading Supply Chain Control Tower..." />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} onRetry={loadData} />

      <div className="card" style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 14 }}>Welcome, {user.displayName}</strong>
              <span className="badge badge-low">{summary?.workspace?.orgName ?? user.orgName}</span>
              <span className="badge badge-teal">{user.role}</span>
              {summary?.workspace?.orgVerificationStatus && (
                <StatusBadge status={summary.workspace.orgVerificationStatus} />
              )}
              {summary?.workspace?.industry && (
                <span className="badge badge-low">{summary.workspace.industry}</span>
              )}
              {summary?.workspace?.hasActiveSamplePack && (
                <span className="badge badge-high">Sample Pack Active ({summary.workspace.sampleIndustry})</span>
              )}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4 }}>
              {user.role === 'government' && 'Authorized infrastructure projects, compliance, contractor performance & regional risk signals.'}
              {user.role === 'contractor' && 'Active projects, material requirements, procurement orders, warehouse readiness & project risks.'}
              {user.role === 'supplier' && 'Received RFQs, submitted quotations, accepted orders & delivery performance.'}
              {user.role === 'logistics_manager' && 'Assigned shipments, fleet availability, routes, freight cost & delay alerts.'}
              {user.role === 'super_admin' && 'Platform-wide governance, pending verifications, integrations, critical risks & audit activity.'}
              {user.role === 'analyst' && 'Demand & supply trends, supplier reliability, risk distribution & scoped analytics.'}
              {!['government', 'contractor', 'supplier', 'logistics_manager', 'super_admin', 'analyst'].includes(user.role) && 'Operational risk alerts, inventory positions, open orders & human-approved actions.'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={loadData}>Refresh</button>
            <Link to="/organizations" className="btn btn-sm">Projects &amp; Orgs</Link>
            <Link to="/warehouses" className="btn btn-sm">Warehouses</Link>
            <Link to="/reports" className="btn btn-sm">Analytics &amp; Exports</Link>
          </div>
        </div>

        {(summary?.workspace?.interests?.length ?? 0) > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 11.5 }}>
            <span style={{ color: 'var(--text-muted)' }}>Focus Areas:</span>
            {summary?.workspace?.interests.map((intItem) => (
              <span key={intItem} className="badge badge-low">{intItem}</span>
            ))}
          </div>
        )}

        {summary?.modules && (
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', paddingTop: 6, borderTop: '1px solid var(--border-subtle)', fontSize: 12 }}>
            <span>Suppliers: <strong>{summary.modules.totalSuppliers}</strong> ({summary.modules.qualifiedSuppliers} qualified)</span>
            <span>POs: <strong>{summary.modules.totalPurchaseOrders}</strong></span>
            <span>Inventory SKUs: <strong>{summary.modules.totalInventoryItems}</strong></span>
            <span>Warehouses: <strong>{summary.modules.totalWarehouses}</strong></span>
            <span>Projects: <strong>{summary.modules.totalProjects}</strong></span>
            <span>Active Shipments: <strong>{summary.modules.activeShipments}</strong></span>
          </div>
        )}
      </div>

      {summary?.workspace?.workspaceMode === 'CLEAN' &&
        summary.modules &&
        summary.modules.totalSuppliers === 0 &&
        summary.modules.totalPurchaseOrders === 0 && (
          <div className="banner banner-ok" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <strong>Clean Enterprise Workspace Ready:</strong> Showing live zero-state counts for{' '}
              <strong>{summary.workspace.orgName}</strong>. Import CSV templates or add your first suppliers, materials, and POs to begin tracking risk.
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Link to="/imports" className="btn btn-primary btn-sm">Import CSV Data</Link>
              <Link to="/suppliers" className="btn btn-sm">Add First Supplier</Link>
            </div>
          </div>
        )}

      {summary && summary.freshness.staleFeedCount > 0 && (
        <div className="banner banner-warn">
          <div>
            <strong>Data freshness alert:</strong> {summary.freshness.staleFeedCount} source feed(s) exceeded the 24h update window. Stock and inbound confidence may be impacted — review source health below.
          </div>
          <Link to="/imports" className="btn btn-sm">
            Inspect Feeds &amp; Imports
          </Link>
        </div>
      )}

      {summary && (
        <section aria-label="Control Tower KPIs" className="kpi-grid">
          <Link to={withSiteParam(summary.kpis.openCriticalHigh.drilldownPath)} className="kpi-card">
            <span className="kpi-label">Open Critical &amp; High</span>
            <span className="kpi-value">{summary.kpis.openCriticalHigh.value}</span>
            <span className="kpi-meta">
              {summary.kpis.openCriticalHigh.critical} Critical · {summary.kpis.openCriticalHigh.high} High · {summary.kpis.openCriticalHigh.totalOpen} Total open
            </span>
          </Link>

          <Link to={withSiteParam(summary.kpis.overduePos.drilldownPath)} className="kpi-card">
            <span className="kpi-label">Overdue POs</span>
            <span className="kpi-value">{summary.kpis.overduePos.value}</span>
            <span className="kpi-meta">Open lines past agreed due date</span>
          </Link>

          <Link to={withSiteParam(summary.kpis.shortageExposure.drilldownPath)} className="kpi-card">
            <span className="kpi-label">Shortage Exposure</span>
            <span className="kpi-value">{summary.kpis.shortageExposure.value} u</span>
            <span className="kpi-meta">
              Across {summary.kpis.shortageExposure.affectedSkuSites} affected SKU/site(s)
            </span>
          </Link>

          <Link to={withSiteParam(summary.kpis.pendingApprovals.drilldownPath)} className="kpi-card">
            <span className="kpi-label">Pending Approvals</span>
            <span className="kpi-value">{summary.kpis.pendingApprovals.value}</span>
            <span className="kpi-meta">Awaiting independent review</span>
          </Link>

          <Link to={withSiteParam(summary.kpis.otif.drilldownPath)} className="kpi-card">
            <span className="kpi-label">Supplier OTIF (Agreed)</span>
            <span className="kpi-value">{summary.kpis.otif.displayValue}</span>
            <span className="kpi-meta">
              {summary.kpis.otif.agreedPass} of {summary.kpis.otif.eligibleCount} orders
              {summary.kpis.otif.originalOtifPct !== null ? ` · Orig: ${summary.kpis.otif.originalOtifPct}%` : ''}
            </span>
          </Link>

          <Link to={withSiteParam(summary.kpis.inventoryDays.drilldownPath)} className="kpi-card">
            <span className="kpi-label">Inventory Days</span>
            <span className="kpi-value">{summary.kpis.inventoryDays.displayValue}</span>
            <span className="kpi-meta">
              Stock {formatInr(summary.kpis.inventoryDays.stockValueInr)}
            </span>
          </Link>
        </section>
      )}

      <div className="ct-grid">
        {/* Primary Operational Queue */}
        <section className="card" aria-label="Prioritized Exception Queue">
          <div className="card-header">
            <div>
              <h2 className="card-title">Prioritized Exception Queue</h2>
              <p className="card-subtitle">
                Critical and High risks sorted first. Select a row to inspect underlying evidence and next actions.
              </p>
            </div>
            <Link to={withSiteParam('/exceptions?status=active')} className="btn btn-sm">
              Full Queue ({summary?.kpis.openCriticalHigh.totalOpen ?? exceptions.length})
            </Link>
          </div>

          <div className="table-wrap" style={{ maxHeight: 440 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Severity</th>
                  <th>Exception &amp; SKU</th>
                  <th>Site</th>
                  <th className="num">Exposure</th>
                  <th>Owner</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {exceptions.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>
                      No active risks match the selected site and date filters.
                    </td>
                  </tr>
                ) : (
                  exceptions.map((exc) => (
                    <tr
                      key={exc.id}
                      className={`clickable ${selectedExc?.id === exc.id ? 'selected' : ''}`}
                      onClick={() => setSelectedExc(exc)}
                    >
                      <td>
                        <SeverityBadge severity={exc.severity} />
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>
                          <Link to={`/exceptions/${exc.id}`} onClick={(e) => e.stopPropagation()}>
                            {exc.title}
                          </Link>
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {exc.exception_type} · First seen {formatDateTimeIst(exc.first_seen)}
                        </div>
                      </td>
                      <td className="mono">{exc.site_code}</td>
                      <td className="num">{exc.shortage_qty > 0 ? `${exc.shortage_qty} u` : '—'}</td>
                      <td style={{ fontSize: 12 }}>{exc.owner_name ?? 'Unassigned'}</td>
                      <td>
                        <StatusBadge status={exc.status} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Contextual Evidence & Action Panel */}
        <aside className="card" aria-label="Contextual Risk Evidence">
          {selectedExc ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                <div>
                  <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                    <SeverityBadge severity={selectedExc.severity} />
                    <StatusBadge status={selectedExc.status} />
                  </div>
                  <h3 style={{ margin: 0, fontSize: 15 }}>{selectedExc.title}</h3>
                </div>
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {selectedExc.site_code}
                </span>
              </div>

              <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>{selectedExc.summary}</p>

              <div style={{ background: 'var(--bg-canvas)', border: '1px solid var(--border-subtle)', borderRadius: 6, padding: 10 }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>
                  Trigger Calculation &amp; Consequence
                </div>
                <div className="mono" style={{ fontSize: 12, marginBottom: 6 }}>
                  {selectedExc.calculation_detail}
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
                  <strong>Impact:</strong> {selectedExc.consequence}
                </div>
              </div>

              {selectedExc.projected_supply !== null && selectedExc.projected_demand !== null && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                  <div style={{ padding: 8, background: 'var(--bg-subtle)', borderRadius: 6 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Projected Supply</div>
                    <div style={{ fontWeight: 700, fontSize: 16 }} className="tabular">{selectedExc.projected_supply} u</div>
                  </div>
                  <div style={{ padding: 8, background: 'var(--bg-subtle)', borderRadius: 6 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>7d Demand</div>
                    <div style={{ fontWeight: 700, fontSize: 16 }} className="tabular">{selectedExc.projected_demand} u</div>
                  </div>
                  <div style={{ padding: 8, background: 'var(--crit-bg)', borderRadius: 6 }}>
                    <div style={{ fontSize: 11, color: 'var(--crit-text)' }}>Shortage</div>
                    <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--crit-text)' }} className="tabular">
                      {selectedExc.shortage_qty} u
                    </div>
                  </div>
                </div>
              )}

              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Owner: <strong>{selectedExc.owner_name ?? 'Unassigned'}</strong> · Last verified:{' '}
                {formatDateTimeIst(selectedExc.last_seen)}
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 4 }}>
                <Link to={`/exceptions/${selectedExc.id}`} className="btn btn-primary">
                  Open Evidence &amp; Options
                </Link>
                {user.capabilities.includes('exceptions:manage') && selectedExc.status === 'Open' && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => handleQuickTransition(selectedExc, 'acknowledge')}
                  >
                    Acknowledge
                  </button>
                )}
                {user.capabilities.includes('exceptions:manage') && selectedExc.status === 'Acknowledged' && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => handleQuickTransition(selectedExc, 'investigate')}
                  >
                    Start Investigation
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div style={{ color: 'var(--text-muted)', padding: 16 }}>
              Select an exception from the queue to inspect evidence and actions.
            </div>
          )}
        </aside>
      </div>

      {/* Supporting Trends & Source Health */}
      {summary && (
        <div className="two-col">
          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Risk Distribution &amp; Lead Times</h2>
                <p className="card-subtitle">Operational detection and closure metrics in selected scope</p>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginBottom: 14 }}>
              <div className="card" style={{ padding: 10, background: 'var(--crit-bg)', borderColor: 'var(--crit-border)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--crit-text)' }}>Critical</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--crit-text)' }}>{summary.kpis.openCriticalHigh.critical}</div>
              </div>
              <div className="card" style={{ padding: 10, background: 'var(--high-bg)', borderColor: 'var(--high-border)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--high-text)' }}>High</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--high-text)' }}>{summary.kpis.openCriticalHigh.high}</div>
              </div>
              <div className="card" style={{ padding: 10, background: 'var(--med-bg)', borderColor: 'var(--med-border)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--med-text)' }}>Medium</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--med-text)' }}>{summary.kpis.openCriticalHigh.medium}</div>
              </div>
              <div className="card" style={{ padding: 10, background: 'var(--low-bg)', borderColor: 'var(--low-border)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--low-text)' }}>Low</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--low-text)' }}>{summary.kpis.openCriticalHigh.low}</div>
              </div>
            </div>
            <svg viewBox="0 0 360 72" width="100%" height="72" role="img" aria-label="Risk severity distribution chart" style={{ marginBottom: 10 }}>
              {[
                { label: 'Crit', count: summary.kpis.openCriticalHigh.critical, color: '#dc2626', y: 4 },
                { label: 'High', count: summary.kpis.openCriticalHigh.high, color: '#d97706', y: 21 },
                { label: 'Med', count: summary.kpis.openCriticalHigh.medium, color: '#2563eb', y: 38 },
                { label: 'Low', count: summary.kpis.openCriticalHigh.low, color: '#64748b', y: 55 },
              ].map((b) => {
                const maxC = Math.max(1, summary.kpis.openCriticalHigh.totalOpen);
                const w = Math.max(4, Math.round((b.count / maxC) * 260));
                return (
                  <g key={b.label}>
                    <text x="0" y={b.y + 11} fontSize="10" fill="currentColor">{b.label}</text>
                    <rect x="42" y={b.y} width={w} height="12" rx="3" fill={b.color} />
                    <text x={48 + w} y={b.y + 10} fontSize="10" fill="currentColor">{b.count}</text>
                  </g>
                );
              })}
            </svg>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', display: 'flex', gap: 18, flexWrap: 'wrap' }}>
              <span>
                Median Detection Lead Time:{' '}
                <strong>
                  {summary.kpis.detectionLeadTimeHours.value !== null
                    ? `${summary.kpis.detectionLeadTimeHours.value}h (n=${summary.kpis.detectionLeadTimeHours.sampleSize})`
                    : 'Unavailable'}
                </strong>
              </span>
              <span>
                Median Resolution Time:{' '}
                <strong>
                  {summary.kpis.resolutionTimeHours.value !== null
                    ? `${summary.kpis.resolutionTimeHours.value}h (n=${summary.kpis.resolutionTimeHours.sampleSize})`
                    : 'No closed cases in window'}
                </strong>
              </span>
            </div>
          </section>

          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Source Feed Health &amp; Freshness</h2>
                <p className="card-subtitle">Data mode: {summary.freshness.dataMode}</p>
              </div>
              <Link to="/imports" className="btn btn-sm">
                Manage Imports
              </Link>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Feed</th>
                    <th>Site</th>
                    <th>Last Event</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.freshness.feeds.map((f) => (
                    <tr key={f.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{f.feed_code}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{f.source_system}</div>
                      </td>
                      <td className="mono">{f.site_code}</td>
                      <td style={{ fontSize: 12 }}>{formatDateTimeIst(f.last_event_at)}</td>
                      <td>
                        <StatusBadge status={f.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
