import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, formatInr, type SessionUser } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

interface PoDetail {
  purchaseOrder: {
    id: string;
    po_number: string;
    site_id: string;
    site_code: string;
    site_name: string;
    supplier_name: string;
    supplier_code: string;
    supplier_qualification: string;
    status: string;
    currency: string;
    ordered_at: string;
    revision: number;
    notes: string | null;
  };
  lines: Array<{
    id: string;
    line_no: number;
    sku: string;
    product_name: string;
    base_uom: string;
    ordered_qty: number;
    received_accepted_qty: number;
    received_quarantined_qty: number;
    cancelled_qty: number;
    remaining_qty: number;
    unit_cost: number;
    due_date: string;
    original_due_date: string;
  }>;
  receipts: Array<{
    id: string;
    receipt_ref: string;
    received_at: string;
    posted_by_name: string;
    status: string;
    lines: Array<{ id: string; sku: string; accepted_qty: number; quarantined_qty: number }>;
  }>;
  shipments: Array<{ id: string; tracking_ref: string; carrier: string; eta: string; status: string }>;
  history: Array<{ id: string; action: string; actor_name: string | null; created_at: string }>;
}

export function PurchaseOrderDetailPage({ user }: { user: SessionUser }) {
  const { id } = useParams<{ id: string }>();
  const [detail, setDetail] = useState<PoDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [receiptRef, setReceiptRef] = useState(`GRN-${Date.now().toString().slice(-5)}`);
  const [idemKey, setIdemKey] = useState(`idem-rcpt-${Date.now()}`);
  const [acceptedQty, setAcceptedQty] = useState(40);
  const [quarantinedQty, setQuarantinedQty] = useState(0);
  const [cancelReason, setCancelReason] = useState('');
  const [newDueDate, setNewDueDate] = useState('');

  const load = async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<PoDetail>(`/purchase-orders/${id}`);
      setDetail(res);
      if (res.lines[0]) {
        setAcceptedQty(Math.min(40, res.lines[0].remaining_qty));
        setNewDueDate(res.lines[0].due_date);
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
  }, [id]);

  const transitionPo = async (action: 'issue' | 'acknowledge' | 'cancel' | 'update_due_date') => {
    if (!detail) return;
    if (action === 'cancel' && !cancelReason.trim()) {
      setError(new Error('Provide a cancellation reason before cancelling the PO.'));
      return;
    }
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/purchase-orders/${detail.purchaseOrder.id}/transitions`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          expectedRevision: detail.purchaseOrder.revision,
          reason: action === 'cancel' ? cancelReason.trim() : undefined,
          newDueDate: action === 'update_due_date' ? newDueDate : undefined,
          lineId: action === 'update_due_date' ? detail.lines[0]?.id : undefined,
        }),
      });
      setCancelReason('');
      setMsg(`PO ${action} succeeded.`);
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handlePostReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !detail.lines[0]) return;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ receiptId: string; poStatus: string }>('/receipts', {
        method: 'POST',
        idempotencyKey: idemKey,
        body: JSON.stringify({
          siteId: detail.purchaseOrder.site_id,
          poId: detail.purchaseOrder.id,
          receiptRef,
          receivedAt: '2026-12-15T07:35:00Z',
          lines: [
            {
              poLineId: detail.lines[0].id,
              acceptedQty: Number(acceptedQty),
              quarantinedQty: Number(quarantinedQty),
            },
          ],
        }),
      });
      setMsg(
        `Receipt ${receiptRef} posted (ID: ${res.receiptId.slice(0, 8)}). PO is now ${res.poStatus}. Re-submitting with the same Idempotency-Key replays safely without duplicating stock.`
      );
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loading && !detail) return <LoadingState />;
  if (!detail) return <ErrorBanner error={error} onRetry={load} />;

  const po = detail.purchaseOrder;
  const canReceive =
    user.capabilities.includes('receipts:post') &&
    ['Issued', 'Acknowledged', 'Partially Received'].includes(po.status) &&
    detail.lines.some((l) => l.remaining_qty > 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Link to="/procurement" style={{ fontSize: 12.5 }}>← Back to Purchase Orders</Link>
      <ErrorBanner error={error} onRetry={load} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <section className="card">
        <div className="card-header">
          <div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
              <StatusBadge status={po.status} />
              <span className="mono">{po.site_code} · rev {po.revision}</span>
            </div>
            <h1 style={{ margin: 0, fontSize: 20 }}>{po.po_number} — {po.supplier_name}</h1>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 2 }}>
              Ordered {formatDateTimeIst(po.ordered_at)} · Qualification: {po.supplier_qualification}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {po.status === 'Draft' && user.capabilities.includes('po:write') && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => transitionPo('issue')}>
                Issue PO
              </button>
            )}
            {po.status === 'Issued' && user.capabilities.includes('po:acknowledge') && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => transitionPo('acknowledge')}>
                Acknowledge PO
              </button>
            )}
            {['Draft', 'Issued', 'Acknowledged', 'Partially Received'].includes(po.status) && user.capabilities.includes('po:write') && detail.lines[0] && (
              <>
                <input
                  type="date"
                  className="input input-sm"
                  value={newDueDate}
                  onChange={(e) => setNewDueDate(e.target.value)}
                  aria-label="New agreed due date"
                />
                <button type="button" className="btn btn-sm" disabled={busy || !newDueDate} onClick={() => transitionPo('update_due_date')}>
                  Update Due Date
                </button>
              </>
            )}
            {['Draft', 'Issued', 'Acknowledged'].includes(po.status) && user.capabilities.includes('po:write') && (
              <>
                <input
                  className="input input-sm"
                  placeholder="Cancellation reason..."
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  style={{ width: 170 }}
                />
                <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => transitionPo('cancel')}>
                  Cancel PO
                </button>
              </>
            )}
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Line</th>
                <th>SKU &amp; Description</th>
                <th>Agreed Due</th>
                <th>Original Due</th>
                <th className="num">Ordered</th>
                <th className="num">Accepted</th>
                <th className="num">Quarantined</th>
                <th className="num">Remaining</th>
                <th className="num">Unit Cost</th>
              </tr>
            </thead>
            <tbody>
              {detail.lines.map((l) => (
                <tr key={l.id}>
                  <td className="mono">{l.line_no}</td>
                  <td>
                    <div style={{ fontWeight: 600 }} className="mono">{l.sku}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{l.product_name}</div>
                  </td>
                  <td className="mono">{l.due_date}</td>
                  <td className="mono">{l.original_due_date}</td>
                  <td className="num">{l.ordered_qty}</td>
                  <td className="num">{l.received_accepted_qty}</td>
                  <td className="num">{l.received_quarantined_qty}</td>
                  <td className="num" style={{ fontWeight: 700 }}>{l.remaining_qty}</td>
                  <td className="num">{formatInr(l.unit_cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {canReceive && (
        <section className="card" style={{ background: 'var(--bg-canvas)' }}>
          <div className="card-header">
            <div>
              <h2 className="card-title">Post Goods Receipt (Idempotent Transaction)</h2>
              <p className="card-subtitle">
                Atomically updates receipt record, PO line remaining quantity, and stock ledger. Same Idempotency-Key replays safely.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setReceiptRef(`GRN-${Date.now().toString().slice(-5)}`);
                setIdemKey(`idem-rcpt-${Date.now()}`);
              }}
            >
              Generate New Key
            </button>
          </div>
          <form onSubmit={handlePostReceipt} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, alignItems: 'end' }}>
            <div className="field">
              <label htmlFor="rcpt-ref">Receipt Reference</label>
              <input id="rcpt-ref" className="input" value={receiptRef} onChange={(e) => setReceiptRef(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="rcpt-acc">Accepted Qty</label>
              <input id="rcpt-acc" type="number" min={0} className="input" value={acceptedQty} onChange={(e) => setAcceptedQty(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="rcpt-quar">Quarantined Qty</label>
              <input id="rcpt-quar" type="number" min={0} className="input" value={quarantinedQty} onChange={(e) => setQuarantinedQty(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="rcpt-idem">Idempotency-Key</label>
              <input id="rcpt-idem" className="input mono" value={idemKey} onChange={(e) => setIdemKey(e.target.value)} required />
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Posting...' : 'Post Receipt'}
            </button>
          </form>
        </section>
      )}

      <div className="two-col">
        <section className="card">
          <h2 className="card-title" style={{ marginBottom: 10 }}>Posted Receipts</h2>
          {detail.receipts.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>No receipts posted yet.</div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Receipt Ref</th>
                    <th>Received At</th>
                    <th>Posted By</th>
                    <th className="num">Accepted</th>
                    <th className="num">Quarantined</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.receipts.map((r) => (
                    <tr key={r.id}>
                      <td className="mono">{r.receipt_ref}</td>
                      <td style={{ fontSize: 12 }}>{formatDateTimeIst(r.received_at)}</td>
                      <td style={{ fontSize: 12 }}>{r.posted_by_name}</td>
                      <td className="num">{r.lines.reduce((s, l) => s + l.accepted_qty, 0)}</td>
                      <td className="num">{r.lines.reduce((s, l) => s + l.quarantined_qty, 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card">
          <h2 className="card-title" style={{ marginBottom: 10 }}>Linked Shipments &amp; Audit History</h2>
          {detail.shipments.map((s) => (
            <div key={s.id} style={{ padding: 8, border: '1px solid var(--border-subtle)', borderRadius: 6, marginBottom: 8 }}>
              <Link to={`/shipments/${s.id}`} style={{ fontWeight: 600 }}>{s.tracking_ref}</Link> · {s.carrier} · <StatusBadge status={s.status} />
            </div>
          ))}
          {detail.history.slice(0, 6).map((h) => (
            <div key={h.id} style={{ fontSize: 12, padding: '4px 0', borderBottom: '1px solid var(--border-subtle)' }}>
              <span className="mono">{h.action}</span> · {h.actor_name ?? 'System'} · {formatDateTimeIst(h.created_at)}
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
