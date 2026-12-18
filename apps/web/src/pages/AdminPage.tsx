import { useEffect, useState } from 'react';
import { apiRequest, formatDateTimeIst, formatInr } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

interface AdminOverview {
  memberships: Array<Record<string, unknown>>;
  sites: Array<Record<string, unknown>>;
  thresholds: {
    horizon_days: number;
    critical_hours: number;
    dwell_hours: number;
    stale_feed_hours: number;
  };
  jobs: Array<Record<string, unknown>>;
  auditEvents: Array<Record<string, unknown>>;
}

interface AuthActivityResponse {
  items: Array<Record<string, unknown>>;
  total: number;
  page: number;
  pageSize: number;
  activeSessions: Array<Record<string, unknown>>;
}

export function AdminPage() {
  const [data, setData] = useState<AdminOverview | null>(null);
  const [authData, setAuthData] = useState<AuthActivityResponse | null>(null);
  const [authSearch, setAuthSearch] = useState('');
  const [authOutcome, setAuthOutcome] = useState('all');
  const [authPage, setAuthPage] = useState(1);

  const [horizonDays, setHorizonDays] = useState(7);
  const [criticalHours, setCriticalHours] = useState(48);
  const [dwellHours, setDwellHours] = useState(48);
  const [staleHours, setStaleHours] = useState(24);
  const [loading, setLoading] = useState(true);
  const [userSearch, setUserSearch] = useState('');
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editRole, setEditRole] = useState('contractor');
  const [editLimit, setEditLimit] = useState(0);
  const [editCanApprove, setEditCanApprove] = useState(false);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('buyer');
  const [issuedInviteCode, setIssuedInviteCode] = useState<string | null>(null);

  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async (page = authPage) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '15',
        outcome: authOutcome,
      });
      if (authSearch.trim()) qs.set('search', authSearch.trim());

      const [res, authRes] = await Promise.all([
        apiRequest<AdminOverview>('/admin/overview'),
        apiRequest<AuthActivityResponse>(`/admin/auth-activity?${qs.toString()}`),
      ]);
      setData(res);
      setAuthData(authRes);
      if (res.thresholds) {
        setHorizonDays(res.thresholds.horizon_days);
        setCriticalHours(res.thresholds.critical_hours);
        setDwellHours(res.thresholds.dwell_hours);
        setStaleHours(res.thresholds.stale_feed_hours);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(authPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authPage, authOutcome]);

  const saveThresholds = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/admin/thresholds', {
        method: 'PATCH',
        body: JSON.stringify({
          horizonDays: Number(horizonDays),
          criticalHours: Number(criticalHours),
          dwellHours: Number(dwellHours),
          staleFeedHours: Number(staleHours),
        }),
      });
      setMsg('Risk detection thresholds updated and logged to audit trail.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const retryJob = async (jobId: string) => {
    try {
      await apiRequest(`/admin/jobs/${jobId}/retry`, { method: 'POST', body: JSON.stringify({}) });
      setMsg(`Retried job ${jobId.slice(0, 8)}.`);
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const setUserStatus = async (userId: string, status: 'ACTIVE' | 'SUSPENDED') => {
    try {
      await apiRequest(`/admin/users/${userId}/status`, { method: 'POST', body: JSON.stringify({ status }) });
      setMsg(`User status updated to ${status}.`);
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const decideMembership = async (membershipId: string, decision: 'APPROVE' | 'REJECT') => {
    try {
      await apiRequest(`/admin/memberships/${membershipId}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setMsg(`Membership request ${decision.toLowerCase()}d.`);
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const createInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiRequest<{ invitation: { inviteCode: string } }>('/onboarding/invitations', {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail.trim() || undefined, role: inviteRole }),
      });
      setIssuedInviteCode(res.invitation.inviteCode);
      setInviteEmail('');
      setMsg(`Invitation created: ${res.invitation.inviteCode}`);
    } catch (err) {
      setError(err);
    }
  };

  const removeSampleData = async () => {
    setError(null);
    try {
      await apiRequest('/organizations/sample-pack/remove', { method: 'POST', body: JSON.stringify({}) });
      setMsg('Sample pack records removed cleanly from this organization.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const saveMembership = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUserId) return;
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/admin/users/${editingUserId}/membership`, {
        method: 'PATCH',
        body: JSON.stringify({
          role: editRole,
          canApprove: editCanApprove,
          approvalLimitInr: Number(editLimit),
        }),
      });
      setEditingUserId(null);
      setMsg('User role & approval authority updated.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  if (loading && !data) return <LoadingState />;
  if (!data) return <ErrorBanner error={error} onRetry={() => void load()} />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} onRetry={() => void load()} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <div className="two-col">
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Organization Memberships &amp; Approvals</h2>
            <div className="filter-row">
              <input className="input input-sm" placeholder="Search users..." value={userSearch} onChange={(e) => setUserSearch(e.target.value)} />
              <button type="button" className="btn btn-sm" onClick={() => void load()}>Refresh</button>
            </div>
          </div>

          <form onSubmit={createInvitation} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', marginBottom: 12, padding: 10, background: 'var(--bg-canvas)', borderRadius: 6 }}>
            <div className="field" style={{ flex: 1, minWidth: 160 }}>
              <label>Invite Member Email (Optional lock)</label>
              <input className="input input-sm" type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="teammate@company.com" />
            </div>
            <div className="field">
              <label>Role</label>
              <select className="select select-sm" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)}>
                <option value="buyer">buyer</option>
                <option value="operations_approver">operations_approver</option>
                <option value="planner">planner</option>
                <option value="warehouse_operator">warehouse_operator</option>
                <option value="logistics_coordinator">logistics_coordinator</option>
                <option value="analyst">analyst</option>
                <option value="contractor">contractor</option>
              </select>
            </div>
            <button type="submit" className="btn btn-primary btn-sm">Generate Invite Code</button>
            {issuedInviteCode && <span className="badge badge-teal mono">{issuedInviteCode}</span>}
          </form>

          {editingUserId && (
            <form onSubmit={saveMembership} className="card" style={{ background: 'var(--bg-canvas)', marginBottom: 10, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
              <div className="field">
                <label>Role</label>
                <select className="select select-sm" value={editRole} onChange={(e) => setEditRole(e.target.value)}>
                  <option value="super_admin">super_admin</option>
                  <option value="platform_admin">platform_admin</option>
                  <option value="government">government</option>
                  <option value="contractor">contractor</option>
                  <option value="supplier">supplier</option>
                  <option value="logistics_manager">logistics_manager</option>
                  <option value="operations_approver">operations_approver</option>
                  <option value="buyer">buyer</option>
                  <option value="planner">planner</option>
                  <option value="warehouse_operator">warehouse_operator</option>
                  <option value="logistics_coordinator">logistics_coordinator</option>
                  <option value="analyst">analyst</option>
                </select>
              </div>
              <div className="field">
                <label>Approval Limit (INR)</label>
                <input type="number" min={0} className="input input-sm" value={editLimit} onChange={(e) => setEditLimit(Number(e.target.value))} />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                <input type="checkbox" checked={editCanApprove} onChange={(e) => setEditCanApprove(e.target.checked)} />
                Can Approve
              </label>
              <button type="submit" className="btn btn-primary btn-sm">Save</button>
              <button type="button" className="btn btn-sm" onClick={() => setEditingUserId(null)}>Cancel</button>
            </form>
          )}
          <div className="table-wrap" style={{ maxHeight: 320 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Role</th>
                  <th>Sites</th>
                  <th>Status</th>
                  <th className="num">Approval Limit</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {data.memberships
                  .filter((m) => !userSearch.trim() || `${m.display_name} ${m.email} ${m.role}`.toLowerCase().includes(userSearch.trim().toLowerCase()))
                  .map((m) => (
                  <tr key={String(m.user_id)}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{String(m.display_name)}</div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{String(m.email)}</div>
                    </td>
                    <td><span className="badge badge-low">{String(m.role)}</span></td>
                    <td className="mono">{String(m.site_codes ?? '—')}</td>
                    <td><StatusBadge status={String(m.status)} /></td>
                    <td className="num">{m.can_approve ? formatInr(Number(m.approval_limit_inr)) : 'No approver grant'}</td>
                    <td style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {String(m.status) === 'PENDING_APPROVAL' ? (
                        <>
                          <button type="button" className="btn btn-primary btn-sm" onClick={() => void decideMembership(String(m.membership_id), 'APPROVE')}>Approve</button>
                          <button type="button" className="btn btn-sm" onClick={() => void decideMembership(String(m.membership_id), 'REJECT')}>Reject</button>
                        </>
                      ) : String(m.status) !== 'ACTIVE' ? (
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void setUserStatus(String(m.user_id), 'ACTIVE')}>Activate</button>
                      ) : (
                        <button type="button" className="btn btn-sm" onClick={() => void setUserStatus(String(m.user_id), 'SUSPENDED')}>Suspend</button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setEditingUserId(String(m.user_id));
                          setEditRole(String(m.role));
                          setEditCanApprove(Boolean(m.can_approve));
                          setEditLimit(Number(m.approval_limit_inr ?? 0));
                        }}
                      >
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Risk Detection Thresholds &amp; Sample Control</h2>
            <button type="button" className="btn btn-sm" onClick={() => void removeSampleData()}>
              Remove Sample Pack
            </button>
          </div>
          <form onSubmit={saveThresholds} className="form-grid">
            <div className="two-col">
              <div className="field">
                <label>Shortage Horizon (days)</label>
                <input type="number" min={1} className="input" value={horizonDays} onChange={(e) => setHorizonDays(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Critical Window (hours)</label>
                <input type="number" min={1} className="input" value={criticalHours} onChange={(e) => setCriticalHours(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Shipment Dwell (hours)</label>
                <input type="number" min={1} className="input" value={dwellHours} onChange={(e) => setDwellHours(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Stale Feed Age (hours)</label>
                <input type="number" min={1} className="input" value={staleHours} onChange={(e) => setStaleHours(Number(e.target.value))} />
              </div>
            </div>
            <button type="submit" className="btn btn-primary">Save &amp; Audit Thresholds</button>
          </form>
        </section>
      </div>

      {/* Phase 13: Authentication Activity Monitoring */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Authentication &amp; OTP Activity Monitor</h2>
            <p className="card-subtitle">
              Real-time login attempts, Email OTP delivery/verification statuses, and active sessions (secrets &amp; OTP values redacted).
            </p>
          </div>
          <div className="filter-row">
            <input
              className="input input-sm"
              placeholder="Search email or reason..."
              value={authSearch}
              onChange={(e) => setAuthSearch(e.target.value)}
            />
            <select className="select select-sm" value={authOutcome} onChange={(e) => { setAuthOutcome(e.target.value); setAuthPage(1); }}>
              <option value="all">All Outcomes</option>
              <option value="SUCCESS">Success</option>
              <option value="FAILED">Failed</option>
              <option value="LOCKED">Locked / Rate Limited</option>
              <option value="PENDING_APPROVAL">Pending Approval</option>
            </select>
            <button type="button" className="btn btn-sm" onClick={() => void load(1)}>Apply</button>
            <a className="btn btn-sm" href={`/api/v1/admin/auth-activity?format=csv&outcome=${encodeURIComponent(authOutcome)}`}>
              Export CSV
            </a>
          </div>
        </div>

        <div className="table-wrap" style={{ maxHeight: 300 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Email</th>
                <th>OTP Request</th>
                <th>Delivery</th>
                <th>Verification</th>
                <th>Outcome</th>
                <th>Account / Membership</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {(authData?.items ?? []).length === 0 ? (
                <tr><td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 16 }}>No authentication attempts recorded yet.</td></tr>
              ) : (
                (authData?.items ?? []).map((row) => (
                  <tr key={String(row.id)}>
                    <td style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>{formatDateTimeIst(String(row.created_at))}</td>
                    <td className="mono">{String(row.email)}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{String(row.otp_request_status)}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{String(row.email_delivery_status)}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{String(row.verification_status)}</td>
                    <td><StatusBadge status={String(row.outcome) === 'SUCCESS' ? 'COMPLETED' : 'REJECTED'} /></td>
                    <td className="mono" style={{ fontSize: 11 }}>{String(row.account_status ?? 'UNREGISTERED')} / {String(row.membership_status ?? 'NONE')}</td>
                    <td style={{ fontSize: 12 }}>{String(row.reason ?? '—')}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {authData && authData.total > authData.pageSize && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, fontSize: 12 }}>
            <span>Showing page {authData.page} ({authData.total} total)</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn btn-sm" disabled={authPage <= 1} onClick={() => setAuthPage((p) => p - 1)}>Prev</button>
              <button type="button" className="btn btn-sm" disabled={authPage * authData.pageSize >= authData.total} onClick={() => setAuthPage((p) => p + 1)}>Next</button>
            </div>
          </div>
        )}
      </section>

      <section className="card">
        <h2 className="card-title" style={{ marginBottom: 10 }}>Background Outbox Jobs</h2>
        <div className="table-wrap" style={{ maxHeight: 240 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Job Type</th>
                <th>Status</th>
                <th className="num">Attempts</th>
                <th>Error</th>
                <th>Created</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {data.jobs.length === 0 ? (
                <tr><td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 16 }}>No background jobs queued.</td></tr>
              ) : (
                data.jobs.map((j) => (
                  <tr key={String(j.id)}>
                    <td className="mono">{String(j.job_type)}</td>
                    <td><StatusBadge status={String(j.status)} /></td>
                    <td className="num">{String(j.attempts)}</td>
                    <td style={{ color: 'var(--crit-text)', fontSize: 12 }}>{String(j.last_error ?? '—')}</td>
                    <td style={{ fontSize: 12 }}>{formatDateTimeIst(String(j.created_at))}</td>
                    <td>
                      {['FAILED', 'DEAD_LETTER'].includes(String(j.status)) && (
                        <button type="button" className="btn btn-sm" onClick={() => void retryJob(String(j.id))}>Retry</button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2 className="card-title" style={{ marginBottom: 10 }}>Append-Only Security &amp; Decision Audit Trail</h2>
        <div className="table-wrap" style={{ maxHeight: 300 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Outcome</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {data.auditEvents.map((ae) => (
                <tr key={String(ae.id)}>
                  <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{formatDateTimeIst(String(ae.created_at))}</td>
                  <td style={{ fontSize: 12 }}>{String(ae.actor_name ?? 'System')}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{String(ae.action)}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{String(ae.entity_type)}</td>
                  <td><StatusBadge status={String(ae.outcome) === 'DENIED' ? 'REJECTED' : 'COMPLETED'} /></td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{String(ae.details_json)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
