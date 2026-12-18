import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, formatInr, type SessionUser } from '../api/client';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';

interface StockRow {
  id: string;
  site_id: string;
  product_id: string;
  site_code: string;
  site_name: string;
  sku: string;
  product_name: string;
  base_uom: string;
  usable_qty: number;
  reserved_qty: number;
  available_qty: number;
  quarantined_qty: number;
  physical_qty: number;
  inbound_qty: number;
  safety_stock_qty: number;
  protected_min_qty: number;
  unit_cost: number;
  as_of: string;
}

interface LedgerDetail {
  balance: StockRow;
  events: Array<{
    id: string;
    bucket: string;
    delta: number;
    reason: string;
    event_time: string;
    source_key: string;
    actor_name: string | null;
  }>;
}

export function InventoryPage({ user }: { user: SessionUser }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState<StockRow[]>([]);
  const [selected, setSelected] = useState<LedgerDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [adjBucket, setAdjBucket] = useState<'usable' | 'reserved' | 'quarantined'>('usable');
  const [adjDelta, setAdjDelta] = useState(5);
  const [adjReason, setAdjReason] = useState('');
  const [releaseQuarantine, setReleaseQuarantine] = useState(false);

  const siteId = searchParams.get('site_id') ?? 'all';
  const search = searchParams.get('search') ?? '';
  const availability = searchParams.get('availability') ?? 'all';

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (siteId !== 'all') qs.set('site_id', siteId);
      if (search.trim()) qs.set('search', search.trim());
      if (availability !== 'all') qs.set('availability', availability);
      const res = await apiRequest<{ items: StockRow[] }>(`/inventory?${qs.toString()}`);
      setItems(res.items);
      if (res.items.length > 0) {
        const stillInList = res.items.find((r) => r.id === selected?.balance.id);
        if (!stillInList) {
          loadLedger(res.items[0].site_id, res.items[0].product_id);
        }
      } else {
        setSelected(null);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const loadLedger = async (sId: string, pId: string) => {
    try {
      const res = await apiRequest<LedgerDetail>(`/inventory/${sId}/${pId}`);
      setSelected(res);
    } catch (err) {
      setError(err);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, search, availability]);

  const submitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/inventory/adjustments', {
        method: 'POST',
        idempotencyKey: `adj-${Date.now()}`,
        body: JSON.stringify({
          siteId: selected.balance.site_id,
          productId: selected.balance.product_id,
          bucket: adjBucket,
          delta: Number(adjDelta),
          reason: adjReason,
          releaseQuarantine,
        }),
      });
      setAdjReason('');
      setReleaseQuarantine(false);
      setMsg('Stock ledger event committed and balance reconciled.');
      await load();
      await loadLedger(selected.balance.site_id, selected.balance.product_id);
    } catch (err) {
      setError(err);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} onRetry={load} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Inventory Positions &amp; Stock Ledger</h2>
            <p className="card-subtitle">
              Available = Usable On-Hand − Reserved. Physical = Usable + Quarantined. Click any row to inspect ledger events.
            </p>
          </div>
          <div className="filter-row">
            <input
              className="input input-sm"
              placeholder="Search SKU or product..."
              value={search}
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                if (e.target.value) next.set('search', e.target.value);
                else next.delete('search');
                setSearchParams(next, { replace: true });
              }}
            />
            <select
              className="select select-sm"
              value={availability}
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                if (e.target.value === 'all') next.delete('availability');
                else next.set('availability', e.target.value);
                setSearchParams(next, { replace: true });
              }}
            >
              <option value="all">All Stock States</option>
              <option value="shortage">Below Safety Stock</option>
              <option value="quarantined">Has Quarantined Units</option>
            </select>
            {(search || availability !== 'all') && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const next = new URLSearchParams();
                  if (siteId !== 'all') next.set('site_id', siteId);
                  setSearchParams(next, { replace: true });
                }}
              >
                Clear
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
          </div>
        </div>

        {loading ? (
          <LoadingState />
        ) : items.length === 0 ? (
          <EmptyState title="No inventory rows match filters" description="Try clearing the search or stock filter." />
        ) : (
          <div className="ct-grid">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Site</th>
                    <th>SKU</th>
                    <th className="num">Usable</th>
                    <th className="num">Reserved</th>
                    <th className="num">Available</th>
                    <th className="num">Quarantined</th>
                    <th className="num">Inbound</th>
                    <th className="num">Safety Min</th>
                    <th className="num">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => (
                    <tr
                      key={row.id}
                      className={`clickable ${selected?.balance.id === row.id ? 'selected' : ''}`}
                      onClick={() => loadLedger(row.site_id, row.product_id)}
                    >
                      <td className="mono">{row.site_code}</td>
                      <td>
                        <div className="mono" style={{ fontWeight: 600 }}>{row.sku}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{row.product_name}</div>
                      </td>
                      <td className="num">{row.usable_qty}</td>
                      <td className="num">{row.reserved_qty}</td>
                      <td className="num" style={{ fontWeight: 700, color: row.available_qty < row.safety_stock_qty ? 'var(--crit-text)' : 'inherit' }}>
                        {row.available_qty}
                      </td>
                      <td className="num">{row.quarantined_qty}</td>
                      <td className="num">{row.inbound_qty}</td>
                      <td className="num">{row.safety_stock_qty}</td>
                      <td className="num">{formatInr(row.usable_qty * row.unit_cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selected && (
              <aside className="card" style={{ background: 'var(--bg-canvas)' }}>
                <h3 style={{ margin: '0 0 4px 0', fontSize: 15 }}>
                  Ledger: {selected.balance.sku} @ {selected.balance.site_code}
                </h3>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
                  Physical: {selected.balance.physical_qty} · Protected Min: {selected.balance.protected_min_qty} · As of {formatDateTimeIst(selected.balance.as_of)}
                </div>

                {user.capabilities.includes('inventory:adjust') && (
                  <form onSubmit={submitAdjustment} className="card" style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>Record Stock Adjustment</div>
                    <div className="two-col">
                      <div className="field">
                        <label>Bucket</label>
                        <select className="select select-sm" value={adjBucket} onChange={(e) => setAdjBucket(e.target.value as 'usable' | 'reserved' | 'quarantined')}>
                          <option value="usable">Usable</option>
                          <option value="reserved">Reserved</option>
                          <option value="quarantined">Quarantined</option>
                        </select>
                      </div>
                      <div className="field">
                        <label>Delta (+/-)</label>
                        <input type="number" className="input input-sm" value={adjDelta} onChange={(e) => setAdjDelta(Number(e.target.value))} />
                      </div>
                    </div>
                    {selected.balance.quarantined_qty > 0 && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                        <input type="checkbox" checked={releaseQuarantine} onChange={(e) => setReleaseQuarantine(e.target.checked)} />
                        Release from quarantine to usable (uses positive delta)
                      </label>
                    )}
                    <input
                      className="input input-sm"
                      placeholder="Mandatory adjustment reason (e.g. Cycle count variance)"
                      value={adjReason}
                      onChange={(e) => setAdjReason(e.target.value)}
                      required
                    />
                    <button type="submit" className="btn btn-primary btn-sm">Post Ledger Event</button>
                  </form>
                )}

                <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6 }}>Transaction History</div>
                <div style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {selected.events.map((ev) => (
                    <div key={ev.id} style={{ padding: 8, background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 6, fontSize: 12 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span className="mono" style={{ fontWeight: 600 }}>
                          {ev.bucket} {ev.delta >= 0 ? `+${ev.delta}` : ev.delta}
                        </span>
                        <span style={{ color: 'var(--text-muted)' }}>{formatDateTimeIst(ev.event_time)}</span>
                      </div>
                      <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{ev.reason}</div>
                    </div>
                  ))}
                </div>
              </aside>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
