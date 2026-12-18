import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest, formatInr, type SessionUser } from '../api/client';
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

export function SuppliersPage({ user }: { user: SessionUser }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<'suppliers' | 'compare' | 'products'>('suppliers');
  const [items, setItems] = useState<SupplierRow[]>([]);
  const [compareItems, setCompareItems] = useState<Array<Record<string, unknown>>>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // Add/Edit Supplier
  const [supFormOpen, setSupFormOpen] = useState(false);
  const [editingSupId, setEditingSupId] = useState<string | null>(null);
  const [supCode, setSupCode] = useState('');
  const [supName, setSupName] = useState('');
  const [supQual, setSupQual] = useState('PENDING_AUDIT');
  const [supLead, setSupLead] = useState(7);
  const [supCap, setSupCap] = useState(200);

  // Add Product
  const [prodFormOpen, setProdFormOpen] = useState(false);
  const [pSku, setPSku] = useState('');
  const [pName, setPName] = useState('');
  const [pCategory, setPCategory] = useState('Mechanical');
  const [pUom, setPUom] = useState('EA');
  const [pCost, setPCost] = useState(1500);
  const [pSafety, setPSafety] = useState(15);

  const siteId = searchParams.get('site_id') ?? 'all';
  const qual = searchParams.get('qualification') ?? 'all';
  const search = searchParams.get('search') ?? '';

  const load = async () => {
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams();
    if (siteId !== 'all') qs.set('site_id', siteId);
    if (qual !== 'all') qs.set('qualification', qual);
    if (search.trim()) qs.set('search', search.trim());

    try {
      if (tab === 'suppliers') {
        const res = await apiRequest<{ items: SupplierRow[] }>(`/suppliers?${qs.toString()}`);
        setItems(res.items);
      } else if (tab === 'compare') {
        const res = await apiRequest<{ items: Array<Record<string, unknown>> }>('/suppliers/compare');
        const q = search.trim().toLowerCase();
        setCompareItems(
          q
            ? res.items.filter(
                (c) =>
                  String(c.sku).toLowerCase().includes(q) ||
                  String(c.supplier_name).toLowerCase().includes(q) ||
                  String(c.supplier_code).toLowerCase().includes(q)
              )
            : res.items
        );
      } else {
        const pqs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
        const res = await apiRequest<{ items: ProductRow[] }>(`/products${pqs}`);
        setProducts(res.items);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, siteId, qual, search]);

  const saveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      if (editingSupId) {
        await apiRequest(`/suppliers/${editingSupId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: supName,
            qualificationStatus: supQual,
            leadTimeDays: Number(supLead),
            capacityPerWeek: Number(supCap),
          }),
        });
        setMsg('Supplier updated.');
      } else {
        await apiRequest('/suppliers', {
          method: 'POST',
          body: JSON.stringify({
            supplierCode: supCode,
            name: supName,
            qualificationStatus: supQual,
            leadTimeDays: Number(supLead),
            capacityPerWeek: Number(supCap),
          }),
        });
        setMsg('Supplier added.');
      }
      setSupFormOpen(false);
      setEditingSupId(null);
      setSupCode('');
      setSupName('');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const removeSupplier = async (s: SupplierRow) => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/suppliers/${s.id}`, { method: 'DELETE' });
      setMsg(`Supplier ${s.supplier_code} removed.`);
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const saveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/products', {
        method: 'POST',
        body: JSON.stringify({
          sku: pSku,
          name: pName,
          category: pCategory,
          baseUom: pUom,
          unitCost: Number(pCost),
          safetyStockDefault: Number(pSafety),
        }),
      });
      setProdFormOpen(false);
      setPSku('');
      setPName('');
      setMsg('Product SKU created.');
      await load();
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
            <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <button type="button" className={`btn btn-sm ${tab === 'suppliers' ? 'btn-primary' : ''}`} onClick={() => setTab('suppliers')}>
                Suppliers &amp; Scorecards
              </button>
              <button type="button" className={`btn btn-sm ${tab === 'compare' ? 'btn-primary' : ''}`} onClick={() => setTab('compare')}>
                Compare Suppliers
              </button>
              <button type="button" className={`btn btn-sm ${tab === 'products' ? 'btn-primary' : ''}`} onClick={() => setTab('products')}>
                Product Catalog (SKUs)
              </button>
            </div>
            <h2 className="card-title">
              {tab === 'suppliers' ? 'Suppliers & Qualification Scorecards' : tab === 'compare' ? 'Supplier Quotation & Terms Comparison' : 'Product Catalog & Base Units'}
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
            {(search || qual !== 'all') && (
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
            {tab === 'suppliers' && user.capabilities.includes('suppliers:write') && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setEditingSupId(null);
                  setSupCode('');
                  setSupName('');
                  setSupQual('PENDING_AUDIT');
                  setSupFormOpen((o) => !o);
                }}
              >
                {supFormOpen ? 'Cancel' : '+ Add Supplier'}
              </button>
            )}
            {tab === 'products' && user.capabilities.includes('products:write') && (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setProdFormOpen((o) => !o)}>
                {prodFormOpen ? 'Cancel' : '+ Add Product'}
              </button>
            )}
          </div>
        </div>

        {supFormOpen && tab === 'suppliers' && (
          <form onSubmit={saveSupplier} className="card" style={{ background: 'var(--bg-canvas)', marginBottom: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, alignItems: 'end' }}>
            {!editingSupId && (
              <div className="field"><label>Supplier Code *</label><input className="input mono" value={supCode} onChange={(e) => setSupCode(e.target.value)} placeholder="SUP-NEW-01" required /></div>
            )}
            <div className="field"><label>Supplier Name *</label><input className="input" value={supName} onChange={(e) => setSupName(e.target.value)} required /></div>
            <div className="field">
              <label>Qualification</label>
              <select className="select" value={supQual} onChange={(e) => setSupQual(e.target.value)}>
                <option value="QUALIFIED">QUALIFIED</option>
                <option value="CONDITIONAL">CONDITIONAL</option>
                <option value="PENDING_AUDIT">PENDING_AUDIT</option>
                <option value="DISQUALIFIED">DISQUALIFIED</option>
              </select>
            </div>
            <div className="field"><label>Lead Time (days)</label><input type="number" min={1} className="input" value={supLead} onChange={(e) => setSupLead(Number(e.target.value))} /></div>
            <div className="field"><label>Weekly Cap</label><input type="number" min={1} className="input" value={supCap} onChange={(e) => setSupCap(Number(e.target.value))} /></div>
            <button type="submit" className="btn btn-primary">{editingSupId ? 'Save Changes' : 'Create Supplier'}</button>
          </form>
        )}

        {prodFormOpen && tab === 'products' && (
          <form onSubmit={saveProduct} className="card" style={{ background: 'var(--bg-canvas)', marginBottom: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, alignItems: 'end' }}>
            <div className="field"><label>SKU *</label><input className="input mono" value={pSku} onChange={(e) => setPSku(e.target.value)} placeholder="SKU-BLT-210" required /></div>
            <div className="field"><label>Product Name *</label><input className="input" value={pName} onChange={(e) => setPName(e.target.value)} required /></div>
            <div className="field"><label>Category *</label><input className="input" value={pCategory} onChange={(e) => setPCategory(e.target.value)} required /></div>
            <div className="field"><label>Base UOM *</label><input className="input mono" value={pUom} onChange={(e) => setPUom(e.target.value)} required /></div>
            <div className="field"><label>Unit Cost (INR)</label><input type="number" min={0} className="input" value={pCost} onChange={(e) => setPCost(Number(e.target.value))} /></div>
            <div className="field"><label>Safety Stock</label><input type="number" min={0} className="input" value={pSafety} onChange={(e) => setPSafety(Number(e.target.value))} /></div>
            <button type="submit" className="btn btn-primary">Create SKU</button>
          </form>
        )}

        {loading ? (
          <LoadingState />
        ) : tab === 'compare' ? (
          compareItems.length === 0 ? (
            <EmptyState title="No comparison items match search" description="Try clearing the search query." />
          ) : (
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
          )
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
                  {user.capabilities.includes('suppliers:write') && <th>Actions</th>}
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
                    <td><StatusBadge status={s.qualification_status} /></td>
                    <td className="num">{s.lead_time_days} d</td>
                    <td className="num">{s.capacity_per_week} u</td>
                    <td className="num">{s.otif_score !== null ? `${s.otif_score}%` : 'Unavailable'}</td>
                    <td className="num">{s.quality_rate !== null ? `${s.quality_rate}%` : 'Unavailable'}</td>
                    <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {s.scorecard_period} (n={s.sample_size})
                    </td>
                    <td className="num">{s.open_po_count}</td>
                    {user.capabilities.includes('suppliers:write') && (
                      <td style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setEditingSupId(s.id);
                            setSupName(s.name);
                            setSupQual(s.qualification_status);
                            setSupLead(s.lead_time_days);
                            setSupCap(s.capacity_per_week);
                            setSupFormOpen(true);
                          }}
                        >
                          Edit
                        </button>
                        <button type="button" className="btn btn-danger btn-sm" onClick={() => removeSupplier(s)}>Remove</button>
                      </td>
                    )}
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
