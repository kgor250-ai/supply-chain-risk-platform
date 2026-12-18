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

export function AdminPage() {
  const [data, setData] = useState<AdminOverview | null>(null);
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
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<AdminOverview>('/admin/overview');
      setData(res);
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
    load();
  }, []);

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
  if (!data) return <ErrorBanner error={error} onRetry={load} />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} onRetry={load} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <div className="two-col">
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Organization Memberships &amp; Site Grants</h2>
            <div className="filter-row">
              <input className="input input-sm" placeholder="Search users..." value={userSearch} onChange={(e) => setUserSearch(e.target.value)} />
              <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
            </div>
          </div>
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
                    <td style={{ display: 'flex', gap: 4 }}>
                      {String(m.status) !== 'ACTIVE' ? (
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => setUserStatus(String(m.user_id), 'ACTIVE')}>Approve</button>
                      ) : (
                        <button type="button" className="btn btn-sm" onClick={() => setUserStatus(String(m.user_id), 'SUSPENDED')}>Suspend</button>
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
          <h2 className="card-title" style={{ marginBottom: 10 }}>Configurable Risk Detection Thresholds</h2>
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
                        <button type="button" className="btn btn-sm" onClick={() => retryJob(String(j.id))}>Retry</button>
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
