import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest, formatInr, type SessionUser } from '../api/client';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

interface PoItem {
  id: string;
  po_number: string;
  site_code: string;
  supplier_name: string;
  supplier_code: string;
  status: string;
  currency: string;
  gst_amount?: number;
  total_amount?: number;
  totalOrdered: number;
  totalRemaining: number;
  totalValue: number;
  lines: Array<{
    id: string;
    sku: string;
    product_name: string;
    due_date: string;
    original_due_date: string;
    remaining_qty: number;
    ordered_qty: number;
  }>;
}

interface PurchaseRequestItem {
  id: string;
  pr_number: string;
  site_code: string;
  project_code: string | null;
  sku: string;
  product_name: string;
  qty: number;
  needed_by: string;
  estimated_cost_inr: number;
  reason: string;
  status: string;
  requested_by_name: string | null;
}

interface RfqItem {
  id: string;
  rfq_number: string;
  site_code: string;
  sku: string;
  product_name: string;
  qty: number;
  due_date: string;
  status: string;
  quotations: Array<{
    id: string;
    supplier_id: string;
    supplier_code: string;
    supplier_name: string;
    qualification_status: string;
    otif_score: number | null;
    unit_price: number;
    gst_rate: number;
    lead_days: number;
    valid_until: string;
    status: string;
  }>;
}

export function ProcurementPage({ user }: { user: SessionUser }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<'pos' | 'prs' | 'rfqs'>('pos');
  const [items, setItems] = useState<PoItem[]>([]);
  const [prs, setPrs] = useState<PurchaseRequestItem[]>([]);
  const [rfqs, setRfqs] = useState<RfqItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [products, setProducts] = useState<Array<{ id: string; sku: string; name: string; unit_cost: number }>>([]);
  const [suppliers, setSuppliers] = useState<Array<{ id: string; supplier_code: string; name: string }>>([]);
  const [newSiteId, setNewSiteId] = useState(user.grantedSites[0]?.id ?? '');
  const [newSupplierId, setNewSupplierId] = useState('');
  const [newProductId, setNewProductId] = useState('');
  const [newQty, setNewQty] = useState(40);
  const [newCost, setNewCost] = useState(2400);
  const [newDue, setNewDue] = useState('2026-12-22');

  // New PR form
  const [prQty, setPrQty] = useState(25);
  const [prReason, setPrReason] = useState('');
  // Quote form
  const [quoteRfqId, setQuoteRfqId] = useState('');
  const [quotePrice, setQuotePrice] = useState(2450);
  const [quoteLead, setQuoteLead] = useState(5);

  const [prSearch, setPrSearch] = useState('');
  const [prStatus, setPrStatus] = useState('all');
  const [rfqSearch, setRfqSearch] = useState('');
  const [sortBy, setSortBy] = useState<'ordered' | 'due' | 'value'>('ordered');

  const siteId = searchParams.get('site_id') ?? 'all';
  const status = searchParams.get('status') ?? 'all';
  const overdue = searchParams.get('overdue') === 'true';
  const otif = searchParams.get('otif') === 'true';
  const from = searchParams.get('from') ?? '2026-11-16';
  const to = searchParams.get('to') ?? '2026-12-13';
  const search = searchParams.get('search') ?? '';

  const loadMasterDropdowns = async () => {
    if (products.length > 0) return;
    const [pRes, sRes] = await Promise.all([
      apiRequest<{ items: Array<{ id: string; sku: string; name: string; unit_cost: number }> }>('/products'),
      apiRequest<{ items: Array<{ id: string; supplier_code: string; name: string }> }>('/suppliers'),
    ]);
    setProducts(pRes.items);
    setSuppliers(sRes.items);
    if (pRes.items[0]) {
      setNewProductId(pRes.items[0].id);
      setNewCost(pRes.items[0].unit_cost);
    }
    if (sRes.items[0]) setNewSupplierId(sRes.items[0].id);
  };

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (siteId !== 'all') qs.set('site_id', siteId);
      if (status !== 'all') qs.set('status', status);
      if (overdue) qs.set('overdue', 'true');
      if (otif) {
        qs.set('otif', 'true');
        qs.set('from', from);
        qs.set('to', to);
      }
      if (search.trim()) qs.set('search', search.trim());
      const prQs = new URLSearchParams();
      if (siteId !== 'all') prQs.set('site_id', siteId);
      if (prStatus !== 'all') prQs.set('status', prStatus);
      if (prSearch.trim()) prQs.set('search', prSearch.trim());
      const rfqQs = new URLSearchParams();
      if (siteId !== 'all') rfqQs.set('site_id', siteId);
      if (rfqSearch.trim()) rfqQs.set('search', rfqSearch.trim());
      const [poRes, prRes, rfqRes] = await Promise.all([
        apiRequest<{ items: PoItem[] }>(`/purchase-orders?${qs.toString()}`),
        apiRequest<{ items: PurchaseRequestItem[] }>(`/purchase-requests?${prQs.toString()}`),
        apiRequest<{ items: RfqItem[] }>(`/rfqs?${rfqQs.toString()}`),
      ]);
      setItems(poRes.items);
      setPrs(prRes.items);
      setRfqs(rfqRes.items);
      if (rfqRes.items[0] && !quoteRfqId) setQuoteRfqId(rfqRes.items[0].id);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, status, overdue, otif, from, to, search, prSearch, prStatus, rfqSearch]);

  const submitCreatePo = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/purchase-orders', {
        method: 'POST',
        body: JSON.stringify({
          siteId: newSiteId,
          supplierId: newSupplierId,
          lines: [{ productId: newProductId, orderedQty: Number(newQty), unitCost: Number(newCost), dueDate: newDue }],
        }),
      });
      setCreateOpen(false);
      setMsg('Draft PO created.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const submitPr = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/purchase-requests', {
        method: 'POST',
        body: JSON.stringify({
          siteId: newSiteId,
          productId: newProductId,
          qty: Number(prQty),
          neededBy: newDue,
          reason: prReason,
        }),
      });
      setPrReason('');
      setMsg('Purchase Request submitted.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const transitionPr = async (prId: string, action: 'approve' | 'reject' | 'convert_rfq') => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/purchase-requests/${prId}/transition`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      setMsg(`Purchase request updated (${action}).`);
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const submitQuotation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quoteRfqId) return;
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/rfqs/${quoteRfqId}/quotations`, {
        method: 'POST',
        body: JSON.stringify({
          supplierId: newSupplierId,
          unitPrice: Number(quotePrice),
          gstRate: 18,
          leadDays: Number(quoteLead),
          validUntil: '2026-12-31',
          notes: 'Submitted via V1.0 RFQ Portal',
        }),
      });
      setMsg('Supplier quotation submitted.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const deletePr = async (prId: string) => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/purchase-requests/${prId}`, { method: 'DELETE' });
      setMsg('Purchase request deleted.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const awardQuotation = async (rfqId: string, quotationId: string) => {
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ poNumber: string; totalAmount: number }>(`/rfqs/${rfqId}/award`, {
        method: 'POST',
        body: JSON.stringify({ quotationId }),
      });
      setMsg(`RFQ awarded! Created PO ${res.poNumber} (Total incl. 18% GST: ${formatInr(res.totalAmount)}).`);
      setTab('pos');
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
              <button type="button" className={`btn btn-sm ${tab === 'pos' ? 'btn-primary' : ''}`} onClick={() => setTab('pos')}>
                Purchase Orders ({items.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${tab === 'prs' ? 'btn-primary' : ''}`}
                onClick={() => {
                  setTab('prs');
                  loadMasterDropdowns();
                }}
              >
                Purchase Requests ({prs.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${tab === 'rfqs' ? 'btn-primary' : ''}`}
                onClick={() => {
                  setTab('rfqs');
                  loadMasterDropdowns();
                }}
              >
                RFQs &amp; Quotations ({rfqs.length})
              </button>
            </div>
            <h2 className="card-title">
              {tab === 'pos' ? 'Purchase Orders & Receipts' : tab === 'prs' ? 'Material Requisitions & Purchase Requests' : 'RFQs & Supplier Quotation Comparison'}
            </h2>
            <p className="card-subtitle">
              INR default currency with automatic subtotal, 18% GST calculation, and full PR → RFQ → PO → GRN traceability.
            </p>
          </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
              {user.capabilities.includes('po:write') && tab === 'pos' && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setCreateOpen(true);
                    loadMasterDropdowns();
                  }}
                >
                  + Draft Purchase Order
                </button>
              )}
            </div>
        </div>

        {tab === 'pos' && (
          <>
            <div className="filter-row" style={{ marginBottom: 12 }}>
              <input
                className="input input-sm"
                placeholder="Search PO or supplier..."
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
                value={status}
                onChange={(e) => {
                  const next = new URLSearchParams(searchParams);
                  if (e.target.value === 'all') next.delete('status');
                  else next.set('status', e.target.value);
                  setSearchParams(next, { replace: true });
                }}
              >
                <option value="all">All Statuses</option>
                <option value="Draft">Draft</option>
                <option value="Approved">Approved</option>
                <option value="Issued">Issued</option>
                <option value="Acknowledged">Acknowledged</option>
                <option value="Partially Received">Partially Received</option>
                <option value="Received">Received</option>
                <option value="Cancelled">Cancelled</option>
              </select>
              <select className="select select-sm" value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)} aria-label="Sort purchase orders">
                <option value="ordered">Sort: Latest PO</option>
                <option value="due">Sort: Earliest Due</option>
                <option value="value">Sort: Highest Value</option>
              </select>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={overdue}
                  onChange={(e) => {
                    const next = new URLSearchParams(searchParams);
                    if (e.target.checked) next.set('overdue', 'true');
                    else next.delete('overdue');
                    setSearchParams(next, { replace: true });
                  }}
                />
                Overdue Only
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={otif}
                  onChange={(e) => {
                    const next = new URLSearchParams(searchParams);
                    if (e.target.checked) next.set('otif', 'true');
                    else next.delete('otif');
                    setSearchParams(next, { replace: true });
                  }}
                />
                OTIF Eligible ({from}..{to})
              </label>
              {(status !== 'all' || overdue || otif || search) && (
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
              <EmptyState title="No purchase orders found" description="Adjust status, overdue, or site filters." />
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>PO Number</th>
                      <th>Site</th>
                      <th>Supplier</th>
                      <th>SKU</th>
                      <th>Due Date</th>
                      <th className="num">Ordered</th>
                      <th className="num">Remaining</th>
                      <th className="num">Total (incl. GST)</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...items].sort((a, b) => {
                      if (sortBy === 'due') return (a.lines[0]?.due_date ?? '').localeCompare(b.lines[0]?.due_date ?? '');
                      if (sortBy === 'value') return (b.total_amount || b.totalValue) - (a.total_amount || a.totalValue);
                      return 0;
                    }).map((po) => {
                      const firstLine = po.lines[0];
                      return (
                        <tr key={po.id}>
                          <td>
                            <Link to={`/procurement/${po.id}`} style={{ fontWeight: 600 }}>
                              {po.po_number}
                            </Link>
                          </td>
                          <td className="mono">{po.site_code}</td>
                          <td>{po.supplier_name}</td>
                          <td className="mono">{firstLine?.sku ?? '—'}</td>
                          <td className="mono">{firstLine?.due_date ?? '—'}</td>
                          <td className="num">{po.totalOrdered}</td>
                          <td className="num" style={{ fontWeight: 600 }}>{po.totalRemaining}</td>
                          <td className="num">{formatInr(po.total_amount || Math.round(po.totalValue * 1.18))}</td>
                          <td>
                            <StatusBadge status={po.status} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {tab === 'prs' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="filter-row">
              <input className="input input-sm" placeholder="Search PR#, SKU, reason..." value={prSearch} onChange={(e) => setPrSearch(e.target.value)} />
              <select className="select select-sm" value={prStatus} onChange={(e) => setPrStatus(e.target.value)}>
                <option value="all">All PR Statuses</option>
                <option value="Submitted">Submitted</option>
                <option value="Approved">Approved</option>
                <option value="Rejected">Rejected</option>
                <option value="Converted to RFQ">Converted to RFQ</option>
                <option value="Converted to PO">Converted to PO</option>
              </select>
              {(prSearch || prStatus !== 'all') && (
                <button type="button" className="btn btn-sm" onClick={() => { setPrSearch(''); setPrStatus('all'); }}>Clear</button>
              )}
            </div>
            {user.capabilities.includes('pr:write') && (
              <form onSubmit={submitPr} className="card" style={{ background: 'var(--bg-canvas)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, alignItems: 'end' }}>
                <div className="field">
                  <label>Site</label>
                  <select className="select select-sm" value={newSiteId} onChange={(e) => setNewSiteId(e.target.value)}>
                    {user.grantedSites.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>Material SKU</label>
                  <select className="select select-sm" value={newProductId} onChange={(e) => setNewProductId(e.target.value)}>
                    {products.map((p) => <option key={p.id} value={p.id}>{p.sku}</option>)}
                  </select>
                </div>
                <div className="field"><label>Qty</label><input type="number" min={1} className="input input-sm" value={prQty} onChange={(e) => setPrQty(Number(e.target.value))} /></div>
                <div className="field"><label>Needed By</label><input type="date" className="input input-sm" value={newDue} onChange={(e) => setNewDue(e.target.value)} /></div>
                <div className="field"><label>Reason</label><input className="input input-sm" value={prReason} onChange={(e) => setPrReason(e.target.value)} placeholder="Project demand need" required /></div>
                <button type="submit" className="btn btn-primary btn-sm">Submit PR</button>
              </form>
            )}
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th>PR #</th><th>Site / Project</th><th>SKU</th><th className="num">Qty</th><th>Needed By</th><th className="num">Est. Cost</th><th>Status</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {prs.map((pr) => (
                    <tr key={pr.id}>
                      <td className="mono" style={{ fontWeight: 600 }}>{pr.pr_number}</td>
                      <td className="mono">{pr.site_code}{pr.project_code ? ` · ${pr.project_code}` : ''}</td>
                      <td className="mono">{pr.sku}</td>
                      <td className="num">{pr.qty}</td>
                      <td className="mono">{pr.needed_by}</td>
                      <td className="num">{formatInr(pr.estimated_cost_inr)}</td>
                      <td><StatusBadge status={pr.status} /></td>
                      <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {pr.status === 'Submitted' && user.capabilities.includes('po:approve') && (
                          <>
                            <button type="button" className="btn btn-primary btn-sm" onClick={() => transitionPr(pr.id, 'approve')}>Approve</button>
                            <button type="button" className="btn btn-danger btn-sm" onClick={() => transitionPr(pr.id, 'reject')}>Reject</button>
                          </>
                        )}
                        {['Submitted', 'Approved'].includes(pr.status) && user.capabilities.includes('rfq:write') && (
                          <button type="button" className="btn btn-sm" onClick={() => transitionPr(pr.id, 'convert_rfq')}>Convert to RFQ</button>
                        )}
                        {['Draft', 'Submitted', 'Rejected'].includes(pr.status) && user.capabilities.includes('pr:write') && (
                          <button type="button" className="btn btn-danger btn-sm" onClick={() => deletePr(pr.id)}>Delete</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'rfqs' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="filter-row">
              <input className="input input-sm" placeholder="Search RFQ# or SKU..." value={rfqSearch} onChange={(e) => setRfqSearch(e.target.value)} />
              {rfqSearch && <button type="button" className="btn btn-sm" onClick={() => setRfqSearch('')}>Clear</button>}
            </div>
            {(user.capabilities.includes('quotation:submit') || user.capabilities.includes('rfq:write')) && rfqs.length > 0 && (
              <form onSubmit={submitQuotation} className="card" style={{ background: 'var(--bg-canvas)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, alignItems: 'end' }}>
                <div className="field">
                  <label>RFQ</label>
                  <select className="select select-sm" value={quoteRfqId} onChange={(e) => setQuoteRfqId(e.target.value)}>
                    {rfqs.map((r) => <option key={r.id} value={r.id}>{r.rfq_number} ({r.sku})</option>)}
                  </select>
                </div>
                {user.role !== 'supplier' && (
                  <div className="field">
                    <label>Supplier</label>
                    <select className="select select-sm" value={newSupplierId} onChange={(e) => setNewSupplierId(e.target.value)}>
                      {suppliers.map((s) => <option key={s.id} value={s.id}>{s.supplier_code} — {s.name}</option>)}
                    </select>
                  </div>
                )}
                <div className="field"><label>Unit Price (INR)</label><input type="number" min={1} className="input input-sm" value={quotePrice} onChange={(e) => setQuotePrice(Number(e.target.value))} /></div>
                <div className="field"><label>Lead Days</label><input type="number" min={1} className="input input-sm" value={quoteLead} onChange={(e) => setQuoteLead(Number(e.target.value))} /></div>
                <button type="submit" className="btn btn-primary btn-sm">Submit Quotation</button>
              </form>
            )}

            {rfqs.map((r) => (
              <div key={r.id} className="card" style={{ background: 'var(--bg-canvas)' }}>
                <div className="card-header">
                  <div>
                    <span className="mono" style={{ fontWeight: 700 }}>{r.rfq_number}</span> · {r.sku} ({r.qty} units) @ {r.site_code} · Due {r.due_date}
                  </div>
                  <StatusBadge status={r.status} />
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr><th>Supplier</th><th>Qualification</th><th className="num">OTIF</th><th className="num">Unit Price</th><th className="num">Lead Time</th><th className="num">Total incl. 18% GST</th><th>Status</th><th>Action</th></tr>
                    </thead>
                    <tbody>
                      {r.quotations.map((q) => (
                        <tr key={q.id}>
                          <td>{q.supplier_name}</td>
                          <td><StatusBadge status={q.qualification_status} /></td>
                          <td className="num">{q.otif_score ? `${q.otif_score}%` : '—'}</td>
                          <td className="num">{formatInr(q.unit_price)}</td>
                          <td className="num">{q.lead_days} d</td>
                          <td className="num" style={{ fontWeight: 600 }}>{formatInr(Math.round(q.unit_price * r.qty * (1 + q.gst_rate / 100)))}</td>
                          <td><StatusBadge status={q.status} /></td>
                          <td>
                            {r.status !== 'Awarded' && user.capabilities.includes('po:write') && (
                              <button type="button" className="btn btn-primary btn-sm" onClick={() => awardQuotation(r.id, q.id)}>
                                Select &amp; Award PO
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {createOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Draft Purchase Order">
          <div className="modal-panel">
            <div className="card-header">
              <h3 className="card-title">Draft New Purchase Order</h3>
              <button type="button" className="btn btn-sm" onClick={() => setCreateOpen(false)}>Close</button>
            </div>
            <form onSubmit={submitCreatePo} className="form-grid">
              <div className="field">
                <label>Destination Site</label>
                <select className="select" value={newSiteId} onChange={(e) => setNewSiteId(e.target.value)}>
                  {user.grantedSites.map((s) => (
                    <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Supplier</label>
                <select className="select" value={newSupplierId} onChange={(e) => setNewSupplierId(e.target.value)}>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>{s.supplier_code} — {s.name}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Product SKU</label>
                <select className="select" value={newProductId} onChange={(e) => setNewProductId(e.target.value)}>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>
                  ))}
                </select>
              </div>
              <div className="two-col">
                <div className="field">
                  <label>Ordered Qty</label>
                  <input type="number" min={1} className="input" value={newQty} onChange={(e) => setNewQty(Number(e.target.value))} />
                </div>
                <div className="field">
                  <label>Unit Cost (INR)</label>
                  <input type="number" min={0} className="input" value={newCost} onChange={(e) => setNewCost(Number(e.target.value))} />
                </div>
              </div>
              <div className="field">
                <label>Agreed Due Date</label>
                <input type="date" className="input" value={newDue} onChange={(e) => setNewDue(e.target.value)} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setCreateOpen(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Create Draft PO</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
