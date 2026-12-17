import { useEffect, useState } from 'react';
import { apiRequest, formatDateTimeIst, type SessionUser } from '../api/client';
import { ErrorBanner } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

export function ProfilePage({ user, onUserUpdate }: { user: SessionUser; onUserUpdate: (u: SessionUser) => void }) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [mfaEnabled, setMfaEnabled] = useState(Boolean(user.mfaEnabled));
  const [loginHistory, setLoginHistory] = useState<Array<Record<string, unknown>>>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    apiRequest<{ items: Array<Record<string, unknown>> }>('/auth/login-history')
      .then((res) => setLoginHistory(res.items))
      .catch(() => {});
  }, []);

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ user: SessionUser }>('/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ displayName, mfaEnabled }),
      });
      onUserUpdate(res.user);
      setMsg('Profile & security preferences saved.');
    } catch (err) {
      setError(err);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <div className="two-col">
        <section className="card">
          <h2 className="card-title" style={{ marginBottom: 10 }}>User Profile &amp; Security</h2>
          <form onSubmit={saveProfile} className="form-grid">
            <div className="field">
              <label>Email (Verified: {user.emailVerified ? 'Yes' : 'Pending'})</label>
              <input className="input mono" value={user.email} disabled />
            </div>
            <div className="field">
              <label>Display Name</label>
              <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
            </div>
            <div className="field">
              <label>Role &amp; Permitted Sites</label>
              <input className="input mono" value={`${user.role} (${user.grantedSites.map((s) => s.code).join(', ')})`} disabled />
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input type="checkbox" checked={mfaEnabled} onChange={(e) => setMfaEnabled(e.target.checked)} />
              Enable Multi-Factor Authentication (MFA) on sign-in
            </label>
            <button type="submit" className="btn btn-primary">Save Profile Settings</button>
          </form>
        </section>

        <section className="card">
          <h2 className="card-title" style={{ marginBottom: 10 }}>Granular Role Permission Matrix ({user.role})</h2>
          <div className="table-wrap" style={{ maxHeight: 280 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Module</th>
                  <th>View</th>
                  <th>Create</th>
                  <th>Edit</th>
                  <th>Approve</th>
                  <th>Export</th>
                </tr>
              </thead>
              <tbody>
                {(user.permissions ?? []).map((p) => (
                  <tr key={p.module}>
                    <td className="mono">{p.module}</td>
                    <td>{p.canView ? '✓' : '—'}</td>
                    <td>{p.canCreate ? '✓' : '—'}</td>
                    <td>{p.canEdit ? '✓' : '—'}</td>
                    <td>{p.canApprove ? '✓' : '—'}</td>
                    <td>{p.canExport ? '✓' : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className="card">
        <h2 className="card-title" style={{ marginBottom: 10 }}>Login History</h2>
        <div className="table-wrap" style={{ maxHeight: 260 }}>
          <table className="data-table">
            <thead>
              <tr><th>Email</th><th>Outcome</th><th>Reason</th><th>Time</th></tr>
            </thead>
            <tbody>
              {loginHistory.map((h) => (
                <tr key={String(h.id)}>
                  <td className="mono">{String(h.email)}</td>
                  <td><StatusBadge status={String(h.outcome) === 'SUCCESS' ? 'COMPLETED' : 'REJECTED'} /></td>
                  <td>{String(h.reason ?? '—')}</td>
                  <td style={{ fontSize: 12 }}>{formatDateTimeIst(String(h.created_at))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
