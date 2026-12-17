import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest, formatInr } from '../api/client';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

interface SupplierRow {
  id: string;
  supplier_code: string;
  name: string;
  qualification_status: string;
  lead_time_days: number;
  capacity_per_week: number;
  otif_score: number | null;
  quality_rate: number | null;
  sample_size: number;
  scorecard_period: string;
  open_po_count: number;
  item_count: number;
}

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  category: string;
  base_uom: string;
  unit_cost: number;
  currency: string;
  safety_stock_default: number;
  active: number;
}

export function SuppliersPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<'suppliers' | 'compare' | 'products'>('suppliers');
  const [items, setItems] = useState<SupplierRow[]>([]);
  const [compareItems, setCompareItems] = useState<Array<Record<string, unknown>>>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const siteId = searchParams.get('site_id') ?? 'all';
  const qual = searchParams.get('qualification') ?? 'all';
  const search = searchParams.get('search') ?? '';

  useEffect(() => {
    setLoading(true);
    const qs = new URLSearchParams();
    if (siteId !== 'all') qs.set('site_id', siteId);
    if (qual !== 'all') qs.set('qualification', qual);
    if (search.trim()) qs.set('search', search.trim());

    if (tab === 'suppliers') {
      apiRequest<{ items: SupplierRow[] }>(`/suppliers?${qs.toString()}`)
        .then((res) => setItems(res.items))
        .catch(setError)
        .finally(() => setLoading(false));
    } else if (tab === 'compare') {
      apiRequest<{ items: Array<Record<string, unknown>> }>('/suppliers/compare')
        .then((res) => setCompareItems(res.items))
        .catch(setError)
        .finally(() => setLoading(false));
    } else {
      const pqs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      apiRequest<{ items: ProductRow[] }>(`/products${pqs}`)
        .then((res) => setProducts(res.items))
        .catch(setError)
        .finally(() => setLoading(false));
    }
  }, [tab, siteId, qual, search]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} />
      <div className="card">
        <div className="card-header">
          <div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <button
                type="button"
                className={`btn btn-sm ${tab === 'suppliers' ? 'btn-primary' : ''}`}
                onClick={() => setTab('suppliers')}
              >
                Suppliers &amp; Scorecards
              </button>
              <button
                type="button"
                className={`btn btn-sm ${tab === 'compare' ? 'btn-primary' : ''}`}
                onClick={() => setTab('compare')}
              >
                Compare Suppliers
              </button>
              <button
                type="button"
                className={`btn btn-sm ${tab === 'products' ? 'btn-primary' : ''}`}
                onClick={() => setTab('products')}
              >
                Product Catalog (SKUs)
              </button>
            </div>
            <h2 className="card-title">
              {tab === 'suppliers' ? 'Suppliers & Qualification Scorecards' : 'Product Catalog & Base Units'}
            </h2>
            <p className="card-subtitle">
              {tab === 'suppliers'
                ? 'Qualification status is evaluated independently from historical OTIF, quality rate, and sample size.'
                : 'Master SKUs, categories, base UOM, standard unit cost, and default safety stock buffers.'}
            </p>
          </div>
          <div className="filter-row">
            <input
              className="input input-sm"
              placeholder={tab === 'suppliers' ? 'Search code or supplier...' : 'Search SKU or product...'}
              value={search}
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                if (e.target.value) next.set('search', e.target.value);
                else next.delete('search');
                setSearchParams(next, { replace: true });
              }}
            />
            {tab === 'suppliers' && (
              <select
                className="select select-sm"
                value={qual}
                onChange={(e) => {
                  const next = new URLSearchParams(searchParams);
                  if (e.target.value === 'all') next.delete('qualification');
                  else next.set('qualification', e.target.value);
                  setSearchParams(next, { replace: true });
                }}
              >
                <option value="all">All Qualification</option>
                <option value="QUALIFIED">Qualified</option>
                <option value="CONDITIONAL">Conditional</option>
                <option value="PENDING_AUDIT">Pending Audit</option>
                <option value="DISQUALIFIED">Disqualified</option>
              </select>
            )}
          </div>
        </div>

        {loading ? (
          <LoadingState />
        ) : tab === 'compare' ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Supplier</th>
                  <th>Qualification</th>
                  <th className="num">Unit Price</th>
                  <th className="num">Lead Days</th>
                  <th className="num">MOQ / Pack</th>
                  <th className="num">Weekly Cap</th>
                  <th className="num">OTIF</th>
                </tr>
              </thead>
              <tbody>
                {compareItems.map((c) => (
                  <tr key={String(c.id)}>
                    <td className="mono" style={{ fontWeight: 600 }}>{String(c.sku)}</td>
                    <td>{String(c.supplier_name)}</td>
                    <td><StatusBadge status={String(c.qualification_status)} /></td>
                    <td className="num">{formatInr(Number(c.unit_price))}</td>
                    <td className="num">{String(c.lead_days)} d</td>
                    <td className="num">{String(c.moq)} / {String(c.pack_size)}</td>
                    <td className="num">{String(c.capacity_units)}</td>
                    <td className="num">{c.otif_score !== null ? `${c.otif_score}%` : 'N/A'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : tab === 'products' ? (
          products.length === 0 ? (
            <EmptyState title="No products match filters" description="Try clearing the search query." />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Name</th>
                    <th>Category</th>
                    <th>Base UOM</th>
                    <th className="num">Standard Cost</th>
                    <th className="num">Default Safety Stock</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => (
                    <tr key={p.id}>
                      <td className="mono" style={{ fontWeight: 600 }}>{p.sku}</td>
                      <td>{p.name}</td>
                      <td>{p.category}</td>
                      <td className="mono">{p.base_uom}</td>
                      <td className="num">{formatInr(p.unit_cost)}</td>
                      <td className="num">{p.safety_stock_default} {p.base_uom}</td>
                      <td><StatusBadge status={p.active ? 'QUALIFIED' : 'INACTIVE'} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : items.length === 0 ? (
          <EmptyState title="No suppliers match filters" description="Try clearing the qualification or search filter." />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Supplier</th>
                  <th>Qualification</th>
                  <th className="num">Lead Time</th>
                  <th className="num">Weekly Cap</th>
                  <th className="num">OTIF</th>
                  <th className="num">Quality Rate</th>
                  <th>Sample &amp; Period</th>
                  <th className="num">Open POs</th>
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id}>
                    <td className="mono">{s.supplier_code}</td>
                    <td>
                      <Link to={`/suppliers/${s.id}`} style={{ fontWeight: 600 }}>
                        {s.name}
                      </Link>
                    </td>
                    <td>
                      <StatusBadge status={s.qualification_status} />
                    </td>
                    <td className="num">{s.lead_time_days} d</td>
                    <td className="num">{s.capacity_per_week} u</td>
                    <td className="num">{s.otif_score !== null ? `${s.otif_score}%` : 'Unavailable'}</td>
                    <td className="num">{s.quality_rate !== null ? `${s.quality_rate}%` : 'Unavailable'}</td>
                    <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {s.scorecard_period} (n={s.sample_size})
                    </td>
                    <td className="num">{s.open_po_count}</td>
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
