import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, formatInr, type SessionUser } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';
import { SeverityBadge, StatusBadge } from '../components/StatusBadge';

interface CandidateOption {
  optionKey: string;
  optionType: string;
  title: string;
  feasible: boolean;
  ineligibleReason: string | null;
  expectedArrival: string;
  arrivalDays: number;
  qtyCovered: number;
  remainingShortage: number;
  knownCostInr: number;
  assumptions: string;
  constraintsChecked: string[];
  payload: Record<string, unknown>;
}

interface DecisionRecord {
  id: string;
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
  execution_ref: string | null;
  execution_confirmed_at: string | null;
  confirmed_by_name: string | null;
  reviews: Array<{ id: string; outcome: string; reviewer_name: string; reason: string; reviewed_at: string }>;
}

interface ExceptionDetailPayload {
  exception: {
    id: string;
    site_id: string;
    site_code: string;
    site_name: string;
    exception_type: string;
    severity: string;
    status: string;
    sku: string | null;
    product_name: string | null;
    title: string;
    summary: string;
    consequence: string;
    calculation_detail: string;
    shortage_qty: number;
    projected_supply: number | null;
    projected_demand: number | null;
    owner_name: string | null;
    first_seen: string;
    last_seen: string;
    resolved_at: string | null;
    closed_at: string | null;
    resolution_evidence: string | null;
    revision: number;
    evidence: Record<string, unknown>;
  };
  timeline: Array<{
    id: string;
    event_type: string;
    actor_name: string | null;
    from_status: string | null;
    to_status: string | null;
    note: string | null;
    created_at: string;
  }>;
  decisions: DecisionRecord[];
}

export function ExceptionDetailPage({ user }: { user: SessionUser }) {
  const { id } = useParams<{ id: string }>();
  const [detail, setDetail] = useState<ExceptionDetailPayload | null>(null);
  const [options, setOptions] = useState<CandidateOption[]>([]);
  const [selectedOpt, setSelectedOpt] = useState<CandidateOption | null>(null);
  const [rationale, setRationale] = useState('');
  const [execRef, setExecRef] = useState('');
  const [execNote, setExecNote] = useState('');
  const [closeEvidence, setCloseEvidence] = useState('');
  const [reviewReason, setReviewReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  const load = async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const [detRes, optRes] = await Promise.all([
        apiRequest<ExceptionDetailPayload>(`/exceptions/${id}`),
        apiRequest<{ options: CandidateOption[] }>(`/exceptions/${id}/options`),
      ]);
      setDetail(detRes);
      setOptions(optRes.options);
      setSelectedOpt((prev) => optRes.options.find((o) => o.optionKey === prev?.optionKey) ?? optRes.options.find((o) => o.feasible) ?? null);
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

  const handleSaveAndSubmit = async (submitNow: boolean) => {
    if (!detail || !selectedOpt) return;
    setError(null);
    setBannerMsg(null);
    if (!rationale.trim()) {
      setError(new Error('Provide a proposal rationale before saving or submitting.'));
      return;
    }
    setBusy(true);
    try {
      const created = await apiRequest<{ decision: DecisionRecord }>(`/exceptions/${detail.exception.id}/decisions`, {
        method: 'POST',
        body: JSON.stringify({
          optionType: selectedOpt.optionType,
          optionTitle: selectedOpt.title,
          expectedArrival: selectedOpt.expectedArrival,
          qtyCovered: selectedOpt.qtyCovered,
          remainingShortage: selectedOpt.remainingShortage,
          knownCostInr: selectedOpt.knownCostInr,
          assumptions: selectedOpt.assumptions,
          rationale: rationale.trim(),
          optionPayload: selectedOpt.payload,
        }),
      });
      if (submitNow) {
        await apiRequest(`/decisions/${created.decision.id}/transitions`, {
          method: 'POST',
          body: JSON.stringify({ action: 'submit', expectedRevision: created.decision.revision }),
        });
        setBannerMsg('Proposal submitted for independent operations approver review.');
      } else {
        setBannerMsg('Draft proposal saved.');
      }
      setRationale('');
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleDecisionAction = async (
    dec: DecisionRecord,
    action: 'submit' | 'approve' | 'reject' | 'confirm' | 'revise'
  ) => {
    setError(null);
    setBannerMsg(null);
    setBusy(true);
    try {
      await apiRequest(`/decisions/${dec.id}/transitions`, {
        method: 'POST',
        idempotencyKey: action === 'confirm' ? `exec-${dec.id}-r${dec.revision}` : undefined,
        body: JSON.stringify({
          action,
          expectedRevision: dec.revision,
          reason: action === 'confirm' ? execNote || 'Local execution confirmed' : reviewReason,
          executionRef: action === 'confirm' ? execRef || `LOC-CONF-${dec.id.slice(0, 6).toUpperCase()}` : undefined,
        }),
      });
      setBannerMsg(`Decision ${action} completed.`);
      setReviewReason('');
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleExceptionTransition = async (action: 'acknowledge' | 'investigate' | 'close' | 'dismiss') => {
    if (!detail) return;
    setError(null);
    setBusy(true);
    try {
      await apiRequest(`/exceptions/${detail.exception.id}/transitions`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          expectedRevision: detail.exception.revision,
          resolutionEvidence: action === 'close' ? closeEvidence : undefined,
          note: action === 'dismiss' ? closeEvidence : undefined,
        }),
      });
      setBannerMsg(`Exception transitioned (${action}).`);
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (loading && !detail) return <LoadingState label="Loading exception evidence and decision workbench..." />;
  if (!detail) return <ErrorBanner error={error} onRetry={load} />;

  const exc = detail.exception;
  const inboundRefs = (exc.evidence.inboundPoRefs as Array<{ poId: string; poNumber: string; dueDate: string; openQty: number }>) ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <Link to="/exceptions" style={{ fontSize: 12.5 }}>
          ← Back to Exception Queue
        </Link>
      </div>

      <ErrorBanner error={error} onRetry={load} />
      {bannerMsg && <div className="banner banner-ok">{bannerMsg}</div>}

      {/* Header & Evidence Summary */}
      <section className="card">
        <div className="card-header">
          <div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
              <SeverityBadge severity={exc.severity} />
              <StatusBadge status={exc.status} />
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {exc.site_code} · {exc.exception_type} · rev {exc.revision}
              </span>
            </div>
            <h1 style={{ margin: 0, fontSize: 19 }}>{exc.title}</h1>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {user.capabilities.includes('exceptions:manage') && exc.status === 'Open' && (
              <button type="button" className="btn" disabled={busy} onClick={() => handleExceptionTransition('acknowledge')}>
                Acknowledge
              </button>
            )}
            {user.capabilities.includes('exceptions:manage') && ['Open', 'Acknowledged'].includes(exc.status) && (
              <button type="button" className="btn" disabled={busy} onClick={() => handleExceptionTransition('investigate')}>
                Investigate
              </button>
            )}
          </div>
        </div>

        <p style={{ margin: '0 0 12px 0', color: 'var(--text-secondary)' }}>{exc.summary}</p>

        <div className="two-col">
          <div style={{ background: 'var(--bg-canvas)', padding: 12, borderRadius: 6, border: '1px solid var(--border-subtle)' }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>
              Trigger Calculation &amp; Consequence
            </div>
            <div className="mono" style={{ marginBottom: 6 }}>{exc.calculation_detail}</div>
            <div style={{ fontSize: 13 }}>{exc.consequence}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
              Source snapshot verified: {formatDateTimeIst(exc.last_seen)} · First detected: {formatDateTimeIst(exc.first_seen)}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
              {exc.sku && (
                <Link
                  to={`/inventory?site_id=${encodeURIComponent(exc.site_id)}&search=${encodeURIComponent(exc.sku)}`}
                  className="btn btn-sm"
                >
                  Inspect Inventory: {exc.sku} ({exc.site_code})
                </Link>
              )}
              {inboundRefs.map((r) => (
                <Link key={r.poId} to={`/procurement/${r.poId}`} className="btn btn-sm">
                  Inspect PO: {r.poNumber} ({r.openQty} u due {r.dueDate})
                </Link>
              ))}
              {Boolean(exc.evidence.poId) && inboundRefs.length === 0 && (
                <Link to={`/procurement/${String(exc.evidence.poId)}`} className="btn btn-sm">
                  Inspect PO: {String(exc.evidence.poNumber)}
                </Link>
              )}
              {Boolean(exc.evidence.shipmentId) && (
                <Link to={`/shipments/${String(exc.evidence.shipmentId)}`} className="btn btn-sm">
                  Inspect Shipment: {String(exc.evidence.trackingRef)}
                </Link>
              )}
              {exc.sku && (
                <Link to={`/planning?site_id=${encodeURIComponent(exc.site_id)}`} className="btn btn-sm">
                  View Demand &amp; Forecast
                </Link>
              )}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            <div style={{ padding: 10, background: 'var(--bg-subtle)', borderRadius: 6 }}>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Projected Supply</div>
              <div style={{ fontSize: 20, fontWeight: 700 }} className="tabular">{exc.projected_supply ?? '—'}</div>
            </div>
            <div style={{ padding: 10, background: 'var(--bg-subtle)', borderRadius: 6 }}>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Horizon Demand</div>
              <div style={{ fontSize: 20, fontWeight: 700 }} className="tabular">{exc.projected_demand ?? '—'}</div>
            </div>
            <div style={{ padding: 10, background: 'var(--crit-bg)', borderRadius: 6 }}>
              <div style={{ fontSize: 11.5, color: 'var(--crit-text)' }}>Shortage Gap</div>
              <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--crit-text)' }} className="tabular">
                {exc.shortage_qty}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Side-by-Side Candidate Option Comparison */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Feasible &amp; Ineligible Corrective Options</h2>
            <p className="card-subtitle">
              Ranked by service protection, earliest arrival, and known INR cost. Ineligible candidates show exact constraint reasons.
            </p>
          </div>
        </div>

        <div className="table-wrap" style={{ marginBottom: 14 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Select</th>
                <th>Option</th>
                <th>Eligibility</th>
                <th>Expected Arrival</th>
                <th className="num">Covered</th>
                <th className="num">Residual Shortage</th>
                <th className="num">Known Cost</th>
                <th>Assumptions &amp; Constraints</th>
              </tr>
            </thead>
            <tbody>
              {options.map((opt) => (
                <tr
                  key={opt.optionKey}
                  className={selectedOpt?.optionKey === opt.optionKey ? 'selected' : ''}
                  onClick={() => opt.feasible && setSelectedOpt(opt)}
                  style={{ cursor: opt.feasible ? 'pointer' : 'not-allowed', opacity: opt.feasible ? 1 : 0.72 }}
                >
                  <td>
                    <input
                      type="radio"
                      name="candidate-option"
                      disabled={!opt.feasible}
                      checked={selectedOpt?.optionKey === opt.optionKey}
                      onChange={() => setSelectedOpt(opt)}
                      aria-label={`Select ${opt.title}`}
                    />
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{opt.title}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {opt.optionType}
                    </div>
                  </td>
                  <td>
                    {opt.feasible ? (
                      <span className="badge badge-ok">Feasible</span>
                    ) : (
                      <div>
                        <span className="badge badge-critical">Ineligible</span>
                        <div style={{ fontSize: 11.5, color: 'var(--crit-text)', marginTop: 3 }}>
                          {opt.ineligibleReason}
                        </div>
                      </div>
                    )}
                  </td>
                  <td className="mono">{opt.expectedArrival}</td>
                  <td className="num">{opt.qtyCovered} u</td>
                  <td className="num" style={{ fontWeight: 600 }}>
                    {opt.remainingShortage} u
                  </td>
                  <td className="num">{formatInr(opt.knownCostInr)}</td>
                  <td style={{ fontSize: 12, color: 'var(--text-secondary)', maxWidth: 280 }}>
                    {opt.assumptions}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {user.capabilities.includes('decisions:propose') && !['Resolved', 'Closed', 'Dismissed'].includes(exc.status) && (
          <div style={{ background: 'var(--bg-canvas)', padding: 14, borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: 14 }}>
              Propose Selected Action: {selectedOpt ? selectedOpt.title : 'Select a feasible option above'}
            </h3>
            <div className="field" style={{ marginBottom: 10 }}>
              <label htmlFor="proposal-rationale">Proposal Rationale (required for submission)</label>
              <textarea
                id="proposal-rationale"
                className="textarea"
                rows={2}
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
                placeholder="Explain service impact, residual risk coverage, and operational readiness..."
              />
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn"
                disabled={busy || !selectedOpt}
                onClick={() => handleSaveAndSubmit(false)}
              >
                Save Draft
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !selectedOpt}
                onClick={() => handleSaveAndSubmit(true)}
              >
                Submit Proposal for Approval
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Submitted Proposals, Approvals & Execution */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Decision Revisions, Approvals &amp; Execution Confirmation</h2>
        </div>

        {detail.decisions.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
            No proposals created yet for this exception.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {detail.decisions.map((dec) => {
              const isSelf = dec.created_by === user.userId || dec.submitted_by === user.userId;
              const overLimit = dec.known_cost_inr > user.approvalLimitInr;
              return (
                <div
                  key={dec.id}
                  style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, padding: 14, background: 'var(--bg-surface)' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <StatusBadge status={dec.status} />
                        <strong>{dec.option_title}</strong>
                        <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          rev {dec.revision}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                        Covers {dec.qty_covered} u · Residual {dec.remaining_shortage} u · Cost {formatInr(dec.known_cost_inr)} · Arrival {dec.expected_arrival}
                      </div>
                      <div style={{ fontSize: 12.5, marginTop: 4 }}>
                        <strong>Rationale:</strong> {dec.rationale}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
                        Drafted by {dec.created_by_name}
                        {dec.submitted_by_name ? ` · Submitted by ${dec.submitted_by_name}` : ''}
                        {dec.execution_ref ? ` · Execution Ref: ${dec.execution_ref}` : ''}
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                      {dec.status === 'Draft' && user.capabilities.includes('decisions:propose') && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy}
                          onClick={() => handleDecisionAction(dec, 'submit')}
                        >
                          Submit for Review
                        </button>
                      )}

                      {dec.status === 'Submitted' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                          {isSelf ? (
                            <span className="badge badge-critical">Self-approval blocked (submitter cannot approve)</span>
                          ) : !user.canApprove ? (
                            <span className="badge badge-low">Awaiting authorized Operations Approver</span>
                          ) : overLimit ? (
                            <span className="badge badge-high">
                              Exceeds your limit ({formatInr(user.approvalLimitInr)}) — Senior Approver required
                            </span>
                          ) : (
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <input
                                className="input input-sm"
                                placeholder="Approval/rejection reason..."
                                value={reviewReason}
                                onChange={(e) => setReviewReason(e.target.value)}
                              />
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={busy}
                                onClick={() => handleDecisionAction(dec, 'approve')}
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                disabled={busy}
                                onClick={() => handleDecisionAction(dec, 'reject')}
                              >
                                Reject
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {dec.status === 'Rejected' && user.capabilities.includes('decisions:propose') && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => handleDecisionAction(dec, 'revise')}
                        >
                          Revise as New Draft
                        </button>
                      )}

                      {dec.status === 'Approved' && user.capabilities.includes('decisions:execute') && (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <input
                            className="input input-sm"
                            placeholder="Execution ref (e.g. STO-2026-01)"
                            value={execRef}
                            onChange={(e) => setExecRef(e.target.value)}
                          />
                          <input
                            className="input input-sm"
                            placeholder="Confirmation note"
                            value={execNote}
                            onChange={(e) => setExecNote(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => handleDecisionAction(dec, 'confirm')}
                          >
                            Confirm Local Execution
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {dec.reviews.length > 0 && (
                    <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border-subtle)', fontSize: 12 }}>
                      {dec.reviews.map((rv) => (
                        <div key={rv.id}>
                          <StatusBadge status={rv.outcome} /> by <strong>{rv.reviewer_name}</strong>: {rv.reason} (
                          {formatDateTimeIst(rv.reviewed_at)})
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {user.capabilities.includes('exceptions:manage') && !['Closed', 'Dismissed'].includes(exc.status) && (
          <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border-subtle)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              className="input"
              style={{ flex: 1, minWidth: 240 }}
              placeholder="Resolution evidence / confirmation reference to close exception..."
              value={closeEvidence}
              onChange={(e) => setCloseEvidence(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => handleExceptionTransition('close')}
            >
              Close Exception with Evidence
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => handleExceptionTransition('dismiss')}
            >
              Dismiss with Reason
            </button>
          </div>
        )}

        {exc.resolution_evidence && (
          <div className="banner banner-ok" style={{ marginTop: 12 }}>
            <div>
              <strong>Resolution Evidence:</strong> {exc.resolution_evidence} (Closed {formatDateTimeIst(exc.closed_at)})
            </div>
          </div>
        )}
      </section>

      {/* Audit & Timeline */}
      <section className="card">
        <h2 className="card-title" style={{ marginBottom: 10 }}>Full Exception Timeline</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {detail.timeline.map((ev) => (
            <div
              key={ev.id}
              style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '6px 0', borderBottom: '1px solid var(--border-subtle)', fontSize: 12.5 }}
            >
              <div>
                <span className="mono" style={{ fontWeight: 600 }}>{ev.event_type}</span>{' '}
                {ev.to_status && <StatusBadge status={ev.to_status} />}{' '}
                <span style={{ color: 'var(--text-secondary)' }}>{ev.note}</span>
                {ev.actor_name && <span style={{ color: 'var(--text-muted)' }}> — {ev.actor_name}</span>}
              </div>
              <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                {formatDateTimeIst(ev.created_at)}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
