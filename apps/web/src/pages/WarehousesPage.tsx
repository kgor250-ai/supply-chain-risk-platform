import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, type SessionUser } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

interface WarehouseItem {
  id: string;
  code: string;
  name: string;
  site_code: string;
  location: string;
  capacity_units: number;
  used_units: number;
  utilization_pct: number;
  uom: string;
  manager_name: string;
  zones: Array<{ id: string; code: string; name: string; zone_type: string; capacity_units: number; used_units: number }>;
  bins: Array<{ id: string; bin_code: string; sku: string | null; product_name: string | null; qty: number; capacity_units: number }>;
  activities: Array<{ id: string; activity_type: string; reference_id: string | null; sku: string | null; qty: number; actor_name: string | null; notes: string | null; created_at: string }>;
}

export function WarehousesPage({ user }: { user: SessionUser }) {
  const [searchParams] = useSearchParams();
  const [warehouses, setWarehouses] = useState<WarehouseItem[]>([]);
  const [selected, setSelected] = useState<WarehouseItem | null>(null);
  const [actType, setActType] = useState<'INWARD' | 'OUTWARD' | 'PICK_PACK' | 'DISPATCH' | 'INSPECTION'>('PICK_PACK');
  const [actQty, setActQty] = useState(5);
  const [actNotes, setActNotes] = useState('');
  const [whSearch, setWhSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const siteId = searchParams.get('site_id') ?? 'all';

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = siteId !== 'all' ? `?site_id=${encodeURIComponent(siteId)}` : '';
      const res = await apiRequest<{ items: WarehouseItem[] }>(`/warehouses${qs}`);
      setWarehouses(res.items);
      setSelected((prev) => res.items.find((w) => w.id === prev?.id) ?? res.items[0] ?? null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId]);

  const recordActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/warehouses/${selected.id}/activities`, {
        method: 'POST',
        body: JSON.stringify({ activityType: actType, qty: Number(actQty), notes: actNotes }),
      });
      setActNotes('');
      setMsg(`Recorded ${actType} activity (${actQty} units).`);
      await load();
    } catch (err) {
      setError(err);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} onRetry={load} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      {loading ? (
        <LoadingState />
      ) : (
        <>
          <div className="card" style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div className="filter-row">
              <input className="input input-sm" placeholder="Search warehouse code, name, location..." value={whSearch} onChange={(e) => setWhSearch(e.target.value)} />
              {whSearch && <button type="button" className="btn btn-sm" onClick={() => setWhSearch('')}>Clear</button>}
            </div>
            <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
            {warehouses
              .filter((w) => !whSearch.trim() || `${w.code} ${w.name} ${w.location} ${w.manager_name}`.toLowerCase().includes(whSearch.trim().toLowerCase()))
              .map((w) => (
              <button
                key={w.id}
                type="button"
                className="card"
                onClick={() => setSelected(w)}
                style={{
                  textAlign: 'left',
                  cursor: 'pointer',
                  borderColor: selected?.id === w.id ? 'var(--accent-primary)' : 'var(--border-subtle)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="mono" style={{ fontWeight: 700 }}>{w.code}</span>
                  <StatusBadge status={w.utilization_pct >= 80 ? 'STALE' : 'HEALTHY'} />
                </div>
                <div style={{ fontWeight: 600, fontSize: 14, marginTop: 4 }}>{w.name}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{w.location} · Mgr: {w.manager_name}</div>
                <div style={{ marginTop: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                    <span>Utilization</span>
                    <strong className="tabular">{w.used_units} / {w.capacity_units} {w.uom} ({w.utilization_pct}%)</strong>
                  </div>
                  <div style={{ height: 6, background: 'var(--bg-subtle)', borderRadius: 4, marginTop: 4, overflow: 'hidden' }}>
                    <div
                      style={{
                        height: '100%',
                        width: `${Math.min(100, w.utilization_pct)}%`,
                        background: w.utilization_pct >= 80 ? '#d97706' : 'var(--accent-primary)',
                      }}
                    />
                  </div>
                </div>
              </button>
            ))}
          </div>

          {selected && (
            <div className="two-col">
              <section className="card">
                <h2 className="card-title" style={{ marginBottom: 10 }}>Zones &amp; Rack/Bin Locations — {selected.code}</h2>
                <div className="table-wrap" style={{ marginBottom: 12 }}>
                  <table className="data-table">
                    <thead>
                      <tr><th>Zone</th><th>Type</th><th className="num">Used / Cap</th></tr>
                    </thead>
                    <tbody>
                      {selected.zones.map((z) => (
                        <tr key={z.id}>
                          <td><span className="mono">{z.code}</span> · {z.name}</td>
                          <td><span className="badge badge-low">{z.zone_type}</span></td>
                          <td className="num">{z.used_units} / {z.capacity_units}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <h3 style={{ fontSize: 13.5, margin: '8px 0' }}>Bins</h3>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr><th>Bin</th><th>SKU</th><th className="num">Qty / Cap</th></tr>
                    </thead>
                    <tbody>
                      {selected.bins.map((b) => (
                        <tr key={b.id}>
                          <td className="mono">{b.bin_code}</td>
                          <td className="mono">{b.sku ?? 'Empty'}</td>
                          <td className="num">{b.qty} / {b.capacity_units}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="card">
                <h2 className="card-title" style={{ marginBottom: 10 }}>Warehouse Operations &amp; Activity Log</h2>
                {user.capabilities.includes('warehouse:manage') && (
                  <form onSubmit={recordActivity} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8, marginBottom: 14, alignItems: 'end' }}>
                    <div className="field">
                      <label>Operation</label>
                      <select className="select select-sm" value={actType} onChange={(e) => setActType(e.target.value as typeof actType)}>
                        <option value="PICK_PACK">Pick &amp; Pack</option>
                        <option value="INWARD">Inward Putaway</option>
                        <option value="OUTWARD">Outward Issue</option>
                        <option value="DISPATCH">Dispatch</option>
                        <option value="INSPECTION">QA Inspection</option>
                      </select>
                    </div>
                    <div className="field">
                      <label>Qty</label>
                      <input type="number" min={1} className="input input-sm" value={actQty} onChange={(e) => setActQty(Number(e.target.value))} />
                    </div>
                    <div className="field">
                      <label>Notes</label>
                      <input className="input input-sm" value={actNotes} onChange={(e) => setActNotes(e.target.value)} placeholder="Pick / dispatch ref" />
                    </div>
                    <button type="submit" className="btn btn-primary btn-sm">Log Activity</button>
                  </form>
                )}
                <div className="table-wrap" style={{ maxHeight: 300 }}>
                  <table className="data-table">
                    <thead>
                      <tr><th>Type</th><th className="num">Qty</th><th>Notes</th><th>Time</th></tr>
                    </thead>
                    <tbody>
                      {selected.activities.map((a) => (
                        <tr key={a.id}>
                          <td><span className="badge badge-teal">{a.activity_type}</span></td>
                          <td className="num">{a.qty}</td>
                          <td style={{ fontSize: 12 }}>{a.notes ?? '—'}</td>
                          <td style={{ fontSize: 11.5 }}>{formatDateTimeIst(a.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
