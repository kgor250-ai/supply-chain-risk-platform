import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, type SessionUser } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';
import { SeverityBadge, StatusBadge } from '../components/StatusBadge';

interface ForecastRunSummary {
  id: string;
  site_id: string;
  site_code: string;
  product_id: string;
  sku: string;
  product_name: string;
  method: string;
  data_cutoff: string;
  horizon_days: number;
  confidence_level: string;
  data_gaps: string | null;
  wape: number | null;
  mae: number | null;
  bias: number | null;
  sample_days: number;
  status: string;
  version: number;
  revision: number;
}

interface ForecastDetail {
  run: ForecastRunSummary;
  points: Array<{
    id: string;
    horizon_date: string;
    baseline_qty: number;
    override_qty: number | null;
    final_qty: number;
    lower_bound: number | null;
    upper_bound: number | null;
  }>;
  history: Array<{ period_start: string; quantity: number; stockout_flag: number }>;
  overrides: Array<{
    id: string;
    horizon_date: string;
    old_value: number;
    new_value: number;
    reason: string;
    editor_name: string | null;
    created_at: string;
  }>;
}

interface SignalItem {
  id: string;
  signal_type: string;
  material_sku: string | null;
  location: string | null;
  title: string;
  severity: string;
  value_text: string;
  source_name: string;
  integration_status: string;
  observed_at: string;
  last_synced_at: string;
}

export function PlanningPage({ user }: { user: SessionUser }) {
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<'forecasts' | 'signals' | 'orders'>('forecasts');
  const [runs, setRuns] = useState<ForecastRunSummary[]>([]);
  const [detail, setDetail] = useState<ForecastDetail | null>(null);
  const [signals, setSignals] = useState<SignalItem[]>([]);
  const [customerOrders, setCustomerOrders] = useState<Array<Record<string, unknown>>>([]);
  const [products, setProducts] = useState<Array<{ id: string; sku: string; name: string }>>([]);
  const [genSiteId, setGenSiteId] = useState(user.grantedSites[0]?.id ?? '');
  const [genProdId, setGenProdId] = useState('');

  const [overrideDate, setOverrideDate] = useState('');
  const [overrideQty, setOverrideQty] = useState(10);
  const [overrideReason, setOverrideReason] = useState('');

  // Signal filters & create
  const [sigSearch, setSigSearch] = useState('');
  const [sigTypeFilter, setSigTypeFilter] = useState('all');
  const [sigTitle, setSigTitle] = useState('');
  const [sigType, setSigType] = useState<'WEATHER' | 'MARKET_PRICE' | 'ECONOMIC' | 'NEWS_EVENT'>('WEATHER');
  const [sigSeverity, setSigSeverity] = useState<'Low' | 'Medium' | 'High' | 'Critical'>('High');
  const [sigValue, setSigValue] = useState('');
  const [sigLocation, setSigLocation] = useState('');
  const [sigSource, setSigSource] = useState('Manual Ops Observation');

  // Customer order filters & create
  const [coSearch, setCoSearch] = useState('');
  const [coCustomer, setCoCustomer] = useState('');
  const [coProdId, setCoProdId] = useState('');
  const [coQty, setCoQty] = useState(25);
  const [coDue, setCoDue] = useState('2026-12-26');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const siteId = searchParams.get('site_id') ?? 'all';

  const loadRuns = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = siteId !== 'all' ? `?site_id=${encodeURIComponent(siteId)}` : '';
      const sigQs = new URLSearchParams();
      if (sigTypeFilter !== 'all') sigQs.set('signal_type', sigTypeFilter);
      if (sigSearch.trim()) sigQs.set('search', sigSearch.trim());
      const coQs = new URLSearchParams();
      if (siteId !== 'all') coQs.set('site_id', siteId);
      if (coSearch.trim()) coQs.set('search', coSearch.trim());
      const [runsRes, prodRes, sigRes, coRes] = await Promise.all([
        apiRequest<{ items: ForecastRunSummary[] }>(`/forecast-runs${qs}`),
        apiRequest<{ items: Array<{ id: string; sku: string; name: string }> }>('/products'),
        apiRequest<{ items: SignalItem[] }>(`/signals?${sigQs.toString()}`),
        apiRequest<{ items: Array<Record<string, unknown>> }>(`/customer-orders?${coQs.toString()}`),
      ]);
      setRuns(runsRes.items);
      setProducts(prodRes.items);
      setSignals(sigRes.items);
      setCustomerOrders(coRes.items);
      if (prodRes.items[0] && !genProdId) setGenProdId(prodRes.items[0].id);
      if (prodRes.items[0] && !coProdId) setCoProdId(prodRes.items[0].id);
      if (runsRes.items[0]) {
        await loadDetail(runsRes.items[0].id);
      } else {
        setDetail(null);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const loadDetail = async (runId: string) => {
    const res = await apiRequest<ForecastDetail>(`/forecast-runs/${runId}`);
    setDetail(res);
    if (res.points[0]) {
      setOverrideDate(res.points[0].horizon_date);
      setOverrideQty(res.points[0].final_qty);
    }
  };

  useEffect(() => {
    loadRuns();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, sigSearch, sigTypeFilter, coSearch]);

  const recordSignal = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/signals', {
        method: 'POST',
        body: JSON.stringify({
          signalType: sigType,
          severity: sigSeverity,
          title: sigTitle,
          valueText: sigValue,
          location: sigLocation || undefined,
          sourceName: sigSource,
        }),
      });
      setSigTitle('');
      setSigValue('');
      setMsg('External signal recorded.');
      await loadRuns();
    } catch (err) {
      setError(err);
    }
  };

  const deleteSignal = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/signals/${id}`, { method: 'DELETE' });
      setMsg('Signal removed.');
      await loadRuns();
    } catch (err) {
      setError(err);
    }
  };

  const createCustomerOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/customer-orders', {
        method: 'POST',
        body: JSON.stringify({
          siteId: genSiteId,
          customerName: coCustomer,
          productId: coProdId,
          qty: Number(coQty),
          dueDate: coDue,
        }),
      });
      setCoCustomer('');
      setMsg('Customer order added.');
      await loadRuns();
    } catch (err) {
      setError(err);
    }
  };

  const handleGenerate = async () => {
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<ForecastDetail>('/forecast-runs', {
        method: 'POST',
        body: JSON.stringify({ siteId: genSiteId, productId: genProdId, cutoffDate: '2026-12-14', horizonDays: 30 }),
      });
      setMsg(`Generated forecast v${res.run.version} using ${res.run.method} (${res.run.confidence_level} confidence).`);
      await loadRuns();
      await loadDetail(res.run.id);
    } catch (err) {
      setError(err);
    }
  };

  const handleOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<ForecastDetail>(`/forecast-runs/${detail.run.id}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          baseRevision: detail.run.revision,
          reason: overrideReason,
          edits: [{ horizonDate: overrideDate, newValue: Number(overrideQty) }],
        }),
      });
      setOverrideReason('');
      setMsg('Override version saved and submitted for Operations Approver publishing.');
      setDetail(res);
      await loadRuns();
    } catch (err) {
      setError(err);
    }
  };

  const handlePublish = async () => {
    if (!detail) return;
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<ForecastDetail>(`/forecast-runs/${detail.run.id}/publish`, {
        method: 'POST',
        body: JSON.stringify({ expectedRevision: detail.run.revision }),
      });
      setMsg(`Published forecast v${res.run.version}. Published versions are immutable.`);
      setDetail(res);
      await loadRuns();
    } catch (err) {
      setError(err);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} onRetry={loadRuns} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <section className="card">
        <div className="card-header">
          <div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <button type="button" className={`btn btn-sm ${tab === 'forecasts' ? 'btn-primary' : ''}`} onClick={() => setTab('forecasts')}>
                Baseline Forecasts &amp; Overrides ({runs.length})
              </button>
              <button type="button" className={`btn btn-sm ${tab === 'signals' ? 'btn-primary' : ''}`} onClick={() => setTab('signals')}>
                External Signals &amp; Market/Weather ({signals.length})
              </button>
              <button type="button" className={`btn btn-sm ${tab === 'orders' ? 'btn-primary' : ''}`} onClick={() => setTab('orders')}>
                Customer &amp; Project Orders ({customerOrders.length})
              </button>
            </div>
            <h2 className="card-title">Demand &amp; Supply Intelligence Center</h2>
            <p className="card-subtitle">
              Deterministic forecasts, external disruption signals (with source &amp; sync timestamps), and customer demand commitments.
            </p>
          </div>
          {tab === 'forecasts' && user.capabilities.includes('planning:edit') && (
            <div className="filter-row">
              <select className="select select-sm" value={genSiteId} onChange={(e) => setGenSiteId(e.target.value)} aria-label="Forecast site">
                {user.grantedSites.map((s) => (
                  <option key={s.id} value={s.id}>{s.code}</option>
                ))}
              </select>
              <select className="select select-sm" value={genProdId} onChange={(e) => setGenProdId(e.target.value)} aria-label="Forecast product">
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>
                ))}
              </select>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleGenerate}>
                Run 30d Baseline Forecast
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <LoadingState />
        ) : tab === 'signals' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="filter-row">
              <input className="input input-sm" placeholder="Search signals, SKU, location..." value={sigSearch} onChange={(e) => setSigSearch(e.target.value)} />
              <select className="select select-sm" value={sigTypeFilter} onChange={(e) => setSigTypeFilter(e.target.value)}>
                <option value="all">All Signal Types</option>
                <option value="WEATHER">Weather</option>
                <option value="MARKET_PRICE">Market Price</option>
                <option value="ECONOMIC">Economic</option>
                <option value="NEWS_EVENT">News / Event</option>
              </select>
              {(sigSearch || sigTypeFilter !== 'all') && (
                <button type="button" className="btn btn-sm" onClick={() => { setSigSearch(''); setSigTypeFilter('all'); }}>Clear</button>
              )}
            </div>
            {user.capabilities.includes('signals:write') && (
              <form onSubmit={recordSignal} className="card" style={{ background: 'var(--bg-canvas)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, alignItems: 'end' }}>
                <div className="field">
                  <label>Type</label>
                  <select className="select select-sm" value={sigType} onChange={(e) => setSigType(e.target.value as typeof sigType)}>
                    <option value="WEATHER">WEATHER</option>
                    <option value="MARKET_PRICE">MARKET_PRICE</option>
                    <option value="ECONOMIC">ECONOMIC</option>
                    <option value="NEWS_EVENT">NEWS_EVENT</option>
                  </select>
                </div>
                <div className="field">
                  <label>Severity</label>
                  <select className="select select-sm" value={sigSeverity} onChange={(e) => setSigSeverity(e.target.value as typeof sigSeverity)}>
                    <option value="Low">Low</option>
                    <option value="Medium">Medium</option>
                    <option value="High">High</option>
                    <option value="Critical">Critical</option>
                  </select>
                </div>
                <div className="field"><label>Title *</label><input className="input input-sm" value={sigTitle} onChange={(e) => setSigTitle(e.target.value)} required /></div>
                <div className="field"><label>Signal Impact *</label><input className="input input-sm" value={sigValue} onChange={(e) => setSigValue(e.target.value)} required /></div>
                <div className="field"><label>Location</label><input className="input input-sm" value={sigLocation} onChange={(e) => setSigLocation(e.target.value)} /></div>
                <div className="field"><label>Source *</label><input className="input input-sm" value={sigSource} onChange={(e) => setSigSource(e.target.value)} required /></div>
                <button type="submit" className="btn btn-primary btn-sm">+ Record Signal</button>
              </form>
            )}
            {signals.map((sig) => (
              <div key={sig.id} className="card" style={{ background: 'var(--bg-canvas)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <SeverityBadge severity={sig.severity} />
                    <span className="badge badge-low">{sig.signal_type}</span>
                    {sig.material_sku && <span className="mono">{sig.material_sku}</span>}
                    <strong>{sig.title}</strong>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <StatusBadge status={sig.integration_status === 'UNAVAILABLE' ? 'STALE' : 'HEALTHY'} />
                    {user.capabilities.includes('signals:write') && (
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => deleteSignal(sig.id)}>Delete</button>
                    )}
                  </div>
                </div>
                <div style={{ fontSize: 13, marginTop: 6 }}>{sig.value_text}</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
                  Source: {sig.source_name} {sig.location ? `· Location: ${sig.location}` : ''} · Observed: {formatDateTimeIst(sig.observed_at)} · Last synced: {formatDateTimeIst(sig.last_synced_at)}
                </div>
              </div>
            ))}
          </div>
        ) : tab === 'orders' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="filter-row">
              <input className="input input-sm" placeholder="Search order ref, customer, SKU..." value={coSearch} onChange={(e) => setCoSearch(e.target.value)} />
              {coSearch && <button type="button" className="btn btn-sm" onClick={() => setCoSearch('')}>Clear</button>}
            </div>
            {user.capabilities.includes('pr:write') && (
              <form onSubmit={createCustomerOrder} className="card" style={{ background: 'var(--bg-canvas)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8, alignItems: 'end' }}>
                <div className="field"><label>Customer *</label><input className="input input-sm" value={coCustomer} onChange={(e) => setCoCustomer(e.target.value)} placeholder="Customer / Consortium" required /></div>
                <div className="field">
                  <label>Site</label>
                  <select className="select select-sm" value={genSiteId} onChange={(e) => setGenSiteId(e.target.value)}>
                    {user.grantedSites.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>SKU</label>
                  <select className="select select-sm" value={coProdId} onChange={(e) => setCoProdId(e.target.value)}>
                    {products.map((p) => <option key={p.id} value={p.id}>{p.sku}</option>)}
                  </select>
                </div>
                <div className="field"><label>Qty</label><input type="number" min={1} className="input input-sm" value={coQty} onChange={(e) => setCoQty(Number(e.target.value))} /></div>
                <div className="field"><label>Due Date</label><input type="date" className="input input-sm" value={coDue} onChange={(e) => setCoDue(e.target.value)} required /></div>
                <button type="submit" className="btn btn-primary btn-sm">+ Add Customer Order</button>
              </form>
            )}
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th>Order Ref</th><th>Customer</th><th>Project</th><th>Site</th><th>SKU</th><th className="num">Qty</th><th>Due Date</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {customerOrders.map((co) => (
                    <tr key={String(co.id)}>
                      <td className="mono" style={{ fontWeight: 600 }}>{String(co.order_ref)}</td>
                      <td>{String(co.customer_name)}</td>
                      <td className="mono">{String(co.project_code ?? '—')}</td>
                      <td className="mono">{String(co.site_code)}</td>
                      <td className="mono">{String(co.sku)}</td>
                      <td className="num">{String(co.qty)}</td>
                      <td className="mono">{String(co.due_date)}</td>
                      <td><StatusBadge status={String(co.status)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="ct-grid">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>SKU / Site</th>
                    <th>Method</th>
                    <th>Confidence</th>
                    <th className="num">WAPE</th>
                    <th className="num">Sample</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => (
                    <tr
                      key={r.id}
                      className={`clickable ${detail?.run.id === r.id ? 'selected' : ''}`}
                      onClick={() => loadDetail(r.id)}
                    >
                      <td>
                        <div className="mono" style={{ fontWeight: 600 }}>{r.sku} · {r.site_code}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>v{r.version} · Cutoff {r.data_cutoff}</div>
                      </td>
                      <td className="mono" style={{ fontSize: 11.5 }}>{r.method}</td>
                      <td><StatusBadge status={r.confidence_level} /></td>
                      <td className="num">{r.wape !== null ? `${(r.wape * 100).toFixed(1)}%` : '—'}</td>
                      <td className="num">{r.sample_days} d</td>
                      <td><StatusBadge status={r.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {detail && (
              <div className="card" style={{ background: 'var(--bg-canvas)', display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 15 }}>
                      {detail.run.sku} ({detail.run.site_code}) — v{detail.run.version}
                    </h3>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Method: {detail.run.method} · Cutoff: {detail.run.data_cutoff} · MAE: {detail.run.mae ?? 'N/A'} · Bias: {detail.run.bias ?? 'N/A'}
                    </div>
                  </div>
                  <StatusBadge status={detail.run.status} />
                </div>

                {detail.run.data_gaps && <div className="banner banner-info">{detail.run.data_gaps}</div>}

                <div style={{ fontSize: 12, color: 'var(--text-secondary)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 6, padding: 8 }}>
                  <strong>Model Operating Mode:</strong> Deterministic Baseline Active · Learned Classifier: <span className="mono">SHADOW_ONLY</span> (disabled pending ≥90d evaluated actuals &amp; business threshold approval) · Observed history: {detail.history.length} day(s)
                </div>

                {user.capabilities.includes('planning:publish') && detail.run.status !== 'PUBLISHED' && (
                  <button type="button" className="btn btn-primary" onClick={handlePublish}>
                    Approve &amp; Publish Plan v{detail.run.version}
                  </button>
                )}

                {user.capabilities.includes('planning:edit') && detail.run.status !== 'PUBLISHED' && (
                  <form onSubmit={handleOverride} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>Save Planner Override (Planning Assumption)</div>
                    <div className="two-col">
                      <div className="field">
                        <label>Horizon Date</label>
                        <select className="select select-sm" value={overrideDate} onChange={(e) => setOverrideDate(e.target.value)}>
                          {detail.points.slice(0, 14).map((p) => (
                            <option key={p.id} value={p.horizon_date}>{p.horizon_date} (base: {p.baseline_qty})</option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label>Override Qty</label>
                        <input type="number" min={0} step="0.1" className="input input-sm" value={overrideQty} onChange={(e) => setOverrideQty(Number(e.target.value))} />
                      </div>
                    </div>
                    <input
                      className="input input-sm"
                      placeholder="Override reason (required)"
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                      required
                    />
                    <button type="submit" className="btn btn-sm">Submit Override Version</button>
                  </form>
                )}

                <div className="table-wrap" style={{ maxHeight: 240 }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th className="num">Baseline</th>
                        <th className="num">Override</th>
                        <th className="num">Final Plan</th>
                        <th className="num">Interval (10–90%)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.points.slice(0, 14).map((p) => (
                        <tr key={p.id}>
                          <td className="mono">{p.horizon_date}</td>
                          <td className="num">{p.baseline_qty}</td>
                          <td className="num">{p.override_qty ?? '—'}</td>
                          <td className="num" style={{ fontWeight: 700 }}>{p.final_qty}</td>
                          <td className="num" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                            {p.lower_bound !== null && p.upper_bound !== null ? `${p.lower_bound} – ${p.upper_bound}` : 'Unavailable'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {detail.overrides.length > 0 && (
                  <div style={{ fontSize: 12 }}>
                    <strong>Override History:</strong>
                    {detail.overrides.map((ov) => (
                      <div key={ov.id} style={{ marginTop: 4 }}>
                        {ov.horizon_date}: {ov.old_value} → {ov.new_value} by {ov.editor_name} ({ov.reason}) · {formatDateTimeIst(ov.created_at)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
