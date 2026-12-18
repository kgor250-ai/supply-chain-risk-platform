import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiRequest, formatInr, type SessionUser } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

export function SupplierDetailPage({ user }: { user: SessionUser }) {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<{
    supplier: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
    openLines: Array<Record<string, unknown>>;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = () => {
    if (!id) return;
    setLoading(true);
    apiRequest<{
      supplier: Record<string, unknown>;
      items: Array<Record<string, unknown>>;
      openLines: Array<Record<string, unknown>>;
    }>(`/suppliers/${id}`)
      .then(setData)
      .catch(setError)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const recalc = async () => {
    if (!id) return;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ sampleSize: number }>(`/suppliers/${id}/recalculate`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setMsg(`Scorecard recalculated from ${res.sampleSize} completed PO line(s).`);
      load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingState />;
  if (!data) return <ErrorBanner error={error} />;

  const sup = data.supplier;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Link to="/suppliers" style={{ fontSize: 12.5 }}>← Back to Suppliers</Link>
      <ErrorBanner error={error} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <section className="card">
        <div className="card-header">
          <div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
              <span className="mono">{String(sup.supplier_code)}</span>
              <StatusBadge status={String(sup.qualification_status)} />
            </div>
            <h1 style={{ margin: 0, fontSize: 20 }}>{String(sup.name)}</h1>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Period: {String(sup.scorecard_period)} · Sample Size: {String(sup.sample_size)}
            </span>
            {user.capabilities.includes('suppliers:write') && (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={recalc}>
                {busy ? 'Recalculating...' : 'Recalculate Scorecard'}
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
          <div className="card" style={{ padding: 10 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Lead Time</div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>{String(sup.lead_time_days)} days</div>
          </div>
          <div className="card" style={{ padding: 10 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Weekly Capacity</div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>{String(sup.capacity_per_week)} units</div>
          </div>
          <div className="card" style={{ padding: 10 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Historical OTIF</div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>{sup.otif_score !== null ? `${sup.otif_score}%` : 'Unavailable'}</div>
          </div>
          <div className="card" style={{ padding: 10 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Quality Rate</div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>{sup.quality_rate !== null ? `${sup.quality_rate}%` : 'Unavailable'}</div>
          </div>
        </div>
      </section>

      <section className="card">
        <h2 className="card-title" style={{ marginBottom: 10 }}>Approved &amp; Quoted Supply Terms</h2>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Product</th>
                <th className="num">Unit Price</th>
                <th className="num">MOQ</th>
                <th className="num">Pack Size</th>
                <th className="num">Lead Days</th>
                <th className="num">Capacity</th>
                <th>Valid Until</th>
                <th>Approved</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((it) => (
                <tr key={String(it.id)}>
                  <td className="mono">{String(it.sku)}</td>
                  <td>{String(it.product_name)}</td>
                  <td className="num">{formatInr(Number(it.unit_price))}</td>
                  <td className="num">{String(it.moq)}</td>
                  <td className="num">{String(it.pack_size)}</td>
                  <td className="num">{String(it.lead_days)} d</td>
                  <td className="num">{String(it.capacity_units)}</td>
                  <td className="mono">{String(it.valid_until)}</td>
                  <td><StatusBadge status={it.approved_flag ? 'QUALIFIED' : 'PENDING_AUDIT'} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2 className="card-title" style={{ marginBottom: 10 }}>Open Scoped PO Lines</h2>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>PO Number</th>
                <th>Site</th>
                <th>SKU</th>
                <th className="num">Remaining Qty</th>
                <th>Agreed Due</th>
                <th>Original Due</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.openLines.length === 0 ? (
                <tr><td colSpan={7} style={{ color: 'var(--text-muted)', textAlign: 'center', padding: 18 }}>No open PO lines in permitted sites.</td></tr>
              ) : (
                data.openLines.map((l, idx) => (
                  <tr key={idx}>
                    <td><Link to={`/procurement/${l.po_id}`} style={{ fontWeight: 600 }}>{String(l.po_number)}</Link></td>
                    <td className="mono">{String(l.site_code)}</td>
                    <td className="mono">{String(l.sku)}</td>
                    <td className="num">{String(l.remaining_qty)}</td>
                    <td className="mono">{String(l.due_date)}</td>
                    <td className="mono">{String(l.original_due_date)}</td>
                    <td><StatusBadge status={String(l.status)} /></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
