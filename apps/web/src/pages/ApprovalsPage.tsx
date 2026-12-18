import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, formatInr, type SessionUser } from '../api/client';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';
import { SeverityBadge, StatusBadge } from '../components/StatusBadge';

interface DecisionItem {
  id: string;
  site_code: string;
  exception_id: string;
  exception_title: string;
  exception_severity: string;
  exception_type: string;
  shortage_qty: number;
  revision: number;
  option_type: string;
  option_title: string;
  expected_arrival: string;
  qty_covered: number;
  remaining_shortage: number;
  known_cost_inr: number;
  assumptions: string;
  rationale: string;
  status: string;
  created_by: string;
  created_by_name: string | null;
  submitted_by: string | null;
  submitted_by_name: string | null;
  submitted_at: string | null;
  execution_ref: string | null;
  evidenceSnapshot: Record<string, unknown>;
  reviews: Array<{ id: string; outcome: string; reviewer_name: string; reason: string; reviewed_at: string }>;
}

export function ApprovalsPage({ user }: { user: SessionUser }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState<DecisionItem[]>([]);
  const [selected, setSelected] = useState<DecisionItem | null>(null);
  const [reason, setReason] = useState('');
  const [execRef, setExecRef] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const siteId = searchParams.get('site_id') ?? 'all';
  const statusFilter = searchParams.get('status') ?? 'all';

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (siteId !== 'all') qs.set('site_id', siteId);
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      const res = await apiRequest<{ items: DecisionItem[] }>(`/decisions?${qs.toString()}`);
      setItems(res.items);
      setSelected((prev) => res.items.find((d) => d.id === prev?.id) ?? res.items[0] ?? null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, statusFilter]);

  const act = async (dec: DecisionItem, action: 'approve' | 'reject' | 'confirm') => {
    setError(null);
    setMsg(null);
    setBusy(true);
    try {
      await apiRequest(`/decisions/${dec.id}/transitions`, {
        method: 'POST',
        idempotencyKey: action === 'confirm' ? `exec-${dec.id}-r${dec.revision}` : undefined,
        body: JSON.stringify({
          action,
          expectedRevision: dec.revision,
          reason: reason.trim() || (action === 'confirm' ? 'Local execution confirmed' : ''),
          executionRef: action === 'confirm' ? execRef.trim() || `LOC-CONF-${dec.id.slice(0, 6).toUpperCase()}` : undefined,
        }),
      });
      setReason('');
      setExecRef('');
      setMsg(`Decision revision ${dec.revision} ${action === 'confirm' ? 'execution confirmed' : action + 'd'}.`);
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} onRetry={load} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Decision Approvals &amp; Execution Workbench</h2>
            <p className="card-subtitle">
              Side-by-side proposal impact, frozen evidence snapshot, separation-of-duties enforcement, and execution confirmation.
            </p>
          </div>
          <div className="filter-row">
            <select
              className="select select-sm"
              value={statusFilter}
              aria-label="Approval status filter"
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                if (e.target.value === 'all') next.delete('status');
                else next.set('status', e.target.value);
                setSearchParams(next, { replace: true });
              }}
            >
              <option value="all">All Decisions</option>
              <option value="Submitted">Pending Review (Submitted)</option>
              <option value="Approved">Approved (Awaiting Execution)</option>
              <option value="Confirmed">Confirmed</option>
              <option value="Rejected">Rejected</option>
            </select>
            <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
          </div>
        </div>

        {loading ? (
          <LoadingState />
        ) : items.length === 0 ? (
          <EmptyState
            title="No decisions in this view"
            description="Submit a corrective action proposal from an Exception detail workspace to review it here."
            action={
              <Link to="/exceptions" className="btn btn-primary">
                Open Exception Queue
              </Link>
            }
          />
        ) : (
          <div className="ct-grid">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Proposal &amp; Exception</th>
                    <th>Site</th>
                    <th className="num">Cost</th>
                    <th>Submitter</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((d) => (
                    <tr
                      key={d.id}
                      className={`clickable ${selected?.id === d.id ? 'selected' : ''}`}
                      onClick={() => setSelected(d)}
                    >
                      <td>
                        <StatusBadge status={d.status} />
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{d.option_title}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          {d.exception_title} · rev {d.revision}
                        </div>
                      </td>
                      <td className="mono">{d.site_code}</td>
                      <td className="num">{formatInr(d.known_cost_inr)}</td>
                      <td style={{ fontSize: 12 }}>{d.submitted_by_name ?? d.created_by_name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selected && (
              <div className="card" style={{ background: 'var(--bg-canvas)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <SeverityBadge severity={selected.exception_severity} />
                    <StatusBadge status={selected.status} />
                  </div>
                  <Link to={`/exceptions/${selected.exception_id}`} style={{ fontSize: 12.5 }}>
                    Open Exception →
                  </Link>
                </div>

                <h3 style={{ margin: '0 0 6px 0', fontSize: 15 }}>{selected.option_title}</h3>
                <p style={{ margin: '0 0 10px 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                  <strong>Submitter Rationale:</strong> {selected.rationale}
                </p>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8, marginBottom: 12 }}>
                  <div className="card" style={{ padding: 10 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Coverage / Residual</div>
                    <div style={{ fontWeight: 700 }}>{selected.qty_covered} u covered · {selected.remaining_shortage} u residual</div>
                  </div>
                  <div className="card" style={{ padding: 10 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Known Cost / Arrival</div>
                    <div style={{ fontWeight: 700 }}>{formatInr(selected.known_cost_inr)} · {selected.expected_arrival}</div>
                  </div>
                </div>

                <div style={{ fontSize: 12, background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 6, padding: 10, marginBottom: 12 }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>Frozen Evidence Snapshot</div>
                  <div>Assumptions: {selected.assumptions}</div>
                  <div className="mono" style={{ fontSize: 11.5, marginTop: 4, color: 'var(--text-secondary)' }}>
                    {JSON.stringify(selected.evidenceSnapshot)}
                  </div>
                </div>

                {selected.status === 'Submitted' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {selected.created_by === user.userId || selected.submitted_by === user.userId ? (
                      <div className="banner banner-error">
                        Self-approval blocked: you created or submitted this proposal. An independent Operations Approver must review it.
                      </div>
                    ) : !user.canApprove ? (
                      <div className="banner banner-info">
                        Read-only view: role <span className="mono">{user.role}</span> cannot approve decisions.
                      </div>
                    ) : selected.known_cost_inr > user.approvalLimitInr ? (
                      <div className="banner banner-warn">
                        Cost ({formatInr(selected.known_cost_inr)}) exceeds your authority limit ({formatInr(user.approvalLimitInr)}). Senior Approver review required.
                      </div>
                    ) : (
                      <>
                        <div className="field">
                          <label htmlFor="approval-reason">Review Reason (required)</label>
                          <input
                            id="approval-reason"
                            className="input"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="Confirm stock protection, budget, and timing..."
                          />
                        </div>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act(selected, 'approve')}>
                            Approve Revision {selected.revision}
                          </button>
                          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => act(selected, 'reject')}>
                            Reject
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {selected.status === 'Approved' && user.capabilities.includes('decisions:execute') && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="field">
                      <label htmlFor="exec-ref">Execution Reference</label>
                      <input
                        id="exec-ref"
                        className="input"
                        value={execRef}
                        onChange={(e) => setExecRef(e.target.value)}
                        placeholder="e.g. STO-PUN-BLR-2026-01"
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="exec-note">Confirmation Notes</label>
                      <input
                        id="exec-note"
                        className="input"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Dispatch / PO amendment confirmed..."
                      />
                    </div>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act(selected, 'confirm')}>
                      Record Local Execution Confirmation
                    </button>
                  </div>
                )}

                {selected.reviews.length > 0 && (
                  <div style={{ marginTop: 12, fontSize: 12 }}>
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>Review History</div>
                    {selected.reviews.map((rv) => (
                      <div key={rv.id}>
                        <StatusBadge status={rv.outcome} /> <strong>{rv.reviewer_name}</strong>: {rv.reason} ({formatDateTimeIst(rv.reviewed_at)})
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
