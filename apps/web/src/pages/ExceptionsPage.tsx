import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, type SessionUser } from '../api/client';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';
import { SeverityBadge, StatusBadge } from '../components/StatusBadge';

interface ExcRow {
  id: string;
  site_code: string;
  exception_type: string;
  severity: string;
  status: string;
  sku: string | null;
  title: string;
  summary: string;
  shortage_qty: number;
  owner_name: string | null;
  first_seen: string;
  last_seen: string;
}

export function ExceptionsPage({ user }: { user: SessionUser }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState<ExcRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [scanMsg, setScanMsg] = useState<string | null>(null);

  const siteId = searchParams.get('site_id') ?? 'all';
  const severity = searchParams.get('severity') ?? 'all';
  const status = searchParams.get('status') ?? 'all';
  const type = searchParams.get('type') ?? 'all';
  const ownerId = searchParams.get('owner_id') ?? 'all';
  const search = searchParams.get('search') ?? '';

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (siteId !== 'all') qs.set('site_id', siteId);
      if (severity !== 'all') qs.set('severity', severity);
      if (status !== 'all') qs.set('status', status);
      if (type !== 'all') qs.set('type', type);
      if (ownerId !== 'all') qs.set('owner_id', ownerId);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{ items: ExcRow[] }>(`/exceptions?${qs.toString()}`);
      setItems(res.items);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, severity, status, type, ownerId, search]);

  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(searchParams);
    if (!v || v === 'all') next.delete(k);
    else next.set(k, v);
    setSearchParams(next, { replace: true });
  };

  const runScan = async () => {
    setScanning(true);
    setScanMsg(null);
    try {
      const res = await apiRequest<{ scanned: number; created: number; updated: number }>('/exceptions/scan', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setScanMsg(`Risk scan completed: ${res.scanned} signal(s) evaluated, ${res.created} new, ${res.updated} updated.`);
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setScanning(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <ErrorBanner error={error} onRetry={load} />
      {scanMsg && <div className="banner banner-ok">{scanMsg}</div>}

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Exception Queue</h2>
            <p className="card-subtitle">
              Deduplicated operational alerts across shortages, late POs, dwell, receipt discrepancies, and stale feeds.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
            {user.capabilities.includes('exceptions:manage') && (
              <button type="button" className="btn btn-primary" disabled={scanning} onClick={runScan}>
                {scanning ? 'Scanning...' : 'Run Risk Detection Scan'}
              </button>
            )}
          </div>
        </div>

        <div className="filter-row" style={{ marginBottom: 12 }}>
          <input
            className="input input-sm"
            placeholder="Search SKU or title..."
            value={search}
            onChange={(e) => setFilter('search', e.target.value)}
            aria-label="Search exceptions"
          />
          <select className="select select-sm" value={severity} onChange={(e) => setFilter('severity', e.target.value)} aria-label="Severity filter">
            <option value="all">All Severities</option>
            <option value="Critical,High">Critical &amp; High</option>
            <option value="Critical">Critical</option>
            <option value="High">High</option>
            <option value="Medium">Medium</option>
            <option value="Low">Low</option>
          </select>
          <select className="select select-sm" value={status} onChange={(e) => setFilter('status', e.target.value)} aria-label="Status filter">
            <option value="all">All Statuses</option>
            <option value="active">Active Only</option>
            <option value="Open">Open</option>
            <option value="Acknowledged">Acknowledged</option>
            <option value="Investigating">Investigating</option>
            <option value="Action Pending">Action Pending</option>
            <option value="Resolved">Resolved</option>
            <option value="Closed">Closed</option>
          </select>
          <select className="select select-sm" value={type} onChange={(e) => setFilter('type', e.target.value)} aria-label="Type filter">
            <option value="all">All Categories</option>
            <option value="STOCK_SHORTAGE">Stock Shortage</option>
            <option value="LATE_ORDER">Late Order</option>
            <option value="LOW_STOCK">Low Stock</option>
            <option value="SHIPMENT_DWELL">Shipment Dwell</option>
            <option value="RECEIPT_DISCREPANCY">Receipt Discrepancy</option>
            <option value="DATA_FRESHNESS">Data Freshness</option>
            <option value="SUPPLIER_HIGH_RISK">Supplier High Risk</option>
            <option value="WAREHOUSE_CAPACITY">Warehouse Capacity</option>
            <option value="WEATHER_DISRUPTION">Weather Disruption</option>
            <option value="PRICE_ANOMALY">Price Anomaly</option>
            <option value="DEMAND_SUPPLY_IMBALANCE">Demand/Supply Imbalance</option>
            <option value="REORDER_THRESHOLD">Reorder Threshold</option>
          </select>
          <select className="select select-sm" value={ownerId} onChange={(e) => setFilter('owner_id', e.target.value)} aria-label="Owner filter">
            <option value="all">All Owners</option>
            <option value="me">Assigned to Me</option>
            <option value="unassigned">Unassigned</option>
          </select>
          {(severity !== 'all' || status !== 'all' || type !== 'all' || ownerId !== 'all' || search) && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                const next = new URLSearchParams();
                if (siteId !== 'all') next.set('site_id', siteId);
                setSearchParams(next, { replace: true });
              }}
            >
              Clear Filters
            </button>
          )}
        </div>

        {loading ? (
          <LoadingState />
        ) : items.length === 0 ? (
          <EmptyState
            title="No exceptions match current filters"
            description="Adjust severity, category, or site filters to view other records."
          />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Severity</th>
                  <th>Category</th>
                  <th>Title &amp; Summary</th>
                  <th>Site</th>
                  <th>SKU</th>
                  <th className="num">Exposure</th>
                  <th>Owner</th>
                  <th>Status</th>
                  <th>Last Seen</th>
                </tr>
              </thead>
              <tbody>
                {items.map((exc) => (
                  <tr key={exc.id}>
                    <td>
                      <SeverityBadge severity={exc.severity} />
                    </td>
                    <td className="mono">{exc.exception_type}</td>
                    <td>
                      <Link to={`/exceptions/${exc.id}`} style={{ fontWeight: 600 }}>
                        {exc.title}
                      </Link>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{exc.summary}</div>
                    </td>
                    <td className="mono">{exc.site_code}</td>
                    <td className="mono">{exc.sku ?? '—'}</td>
                    <td className="num">{exc.shortage_qty > 0 ? `${exc.shortage_qty} u` : '—'}</td>
                    <td style={{ fontSize: 12 }}>{exc.owner_name ?? 'Unassigned'}</td>
                    <td>
                      <StatusBadge status={exc.status} />
                    </td>
                    <td style={{ fontSize: 12 }}>{formatDateTimeIst(exc.last_seen)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
