import { useEffect, useState } from 'react';
import { apiRequest, formatDateTimeIst, type SessionUser } from '../api/client';
import { ErrorBanner } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

export function ProfilePage({ user, onUserUpdate }: { user: SessionUser; onUserUpdate: (u: SessionUser) => void }) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [phone, setPhone] = useState(user.phone ?? '');
  const [jobTitle, setJobTitle] = useState(user.jobTitle ?? '');
  const [department, setDepartment] = useState(user.department ?? '');
  const [companyName, setCompanyName] = useState(user.companyName ?? '');
  const [address, setAddress] = useState(user.address ?? '');
  const [city, setCity] = useState(user.city ?? '');
  const [stateName, setStateName] = useState(user.state ?? '');
  const [pinCode, setPinCode] = useState(user.pinCode ?? '');
  const [mfaEnabled, setMfaEnabled] = useState(Boolean(user.mfaEnabled));

  const [loginHistory, setLoginHistory] = useState<Array<Record<string, unknown>>>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    setDisplayName(user.displayName);
    setPhone(user.phone ?? '');
    setJobTitle(user.jobTitle ?? '');
    setDepartment(user.department ?? '');
    setCompanyName(user.companyName ?? '');
    setAddress(user.address ?? '');
    setCity(user.city ?? '');
    setStateName(user.state ?? '');
    setPinCode(user.pinCode ?? '');
    setMfaEnabled(Boolean(user.mfaEnabled));
  }, [user]);

  useEffect(() => {
    apiRequest<{ items: Array<Record<string, unknown>> }>('/auth/login-history')
      .then((res) => setLoginHistory(res.items))
      .catch(() => {});
  }, [user.userId]);

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    if (displayName.trim().length < 2) {
      setError(new Error('Display name must be at least 2 characters.'));
      return;
    }
    setSaving(true);
    try {
      const res = await apiRequest<{ user: SessionUser }>('/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: displayName.trim(),
          phone: phone.trim(),
          jobTitle: jobTitle.trim(),
          department: department.trim(),
          companyName: companyName.trim(),
          address: address.trim(),
          city: city.trim(),
          state: stateName.trim(),
          pinCode: pinCode.trim(),
          mfaEnabled,
        }),
      });
      onUserUpdate(res.user);
      setMsg('Profile, organization contact details, and security preferences saved.');
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  const logoutAllDevices = async () => {
    setError(null);
    try {
      await apiRequest('/auth/logout-all', { method: 'POST', body: JSON.stringify({}) });
      window.location.href = '/login';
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
          <div className="card-header">
            <div>
              <h2 className="card-title">User Profile &amp; Contact Details</h2>
              <p className="card-subtitle">
                Account Type: <span className="badge badge-low">{user.isDemo ? 'Demo Persona' : 'Verified Enterprise User'}</span> · Email:{' '}
                <span className={`badge ${user.emailVerified ? 'badge-ok' : 'badge-high'}`}>
                  {user.emailVerified ? 'OTP Verified' : 'Pending'}
                </span>
              </p>
            </div>
          </div>

          <form onSubmit={saveProfile} className="form-grid">
            <div className="two-col">
              <div className="field">
                <label htmlFor="prof-email">Verified Email</label>
                <input id="prof-email" className="input mono" value={user.email} disabled />
              </div>
              <div className="field">
                <label htmlFor="prof-name">Display Name *</label>
                <input id="prof-name" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
              </div>
            </div>
            <div className="two-col">
              <div className="field">
                <label htmlFor="prof-phone">Mobile Number</label>
                <input id="prof-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91-9800000000" />
              </div>
              <div className="field">
                <label htmlFor="prof-title">Job Title</label>
                <input id="prof-title" className="input" value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} />
              </div>
            </div>
            <div className="two-col">
              <div className="field">
                <label htmlFor="prof-dept">Department</label>
                <input id="prof-dept" className="input" value={department} onChange={(e) => setDepartment(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="prof-company">Organization</label>
                <input id="prof-company" className="input" value={companyName} onChange={(e) => setCompanyName(e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="prof-role">Role &amp; Permitted Sites</label>
              <input id="prof-role" className="input mono" value={`${user.role} (${user.grantedSites.map((s) => s.code).join(', ') || 'None'})`} disabled />
            </div>
            <div className="field">
              <label htmlFor="prof-address">Address</label>
              <input id="prof-address" className="input" value={address} onChange={(e) => setAddress(e.target.value)} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 110px', gap: 10 }}>
              <div className="field">
                <label htmlFor="prof-city">City</label>
                <input id="prof-city" className="input" value={city} onChange={(e) => setCity(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="prof-state">State</label>
                <input id="prof-state" className="input" value={stateName} onChange={(e) => setStateName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="prof-pin">PIN Code</label>
                <input id="prof-pin" className="input mono" value={pinCode} onChange={(e) => setPinCode(e.target.value)} />
              </div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input type="checkbox" checked={mfaEnabled} onChange={(e) => setMfaEnabled(e.target.checked)} />
              Require second-factor authenticator verification after Email OTP
            </label>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save Profile Settings'}
            </button>
          </form>
        </section>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section className="card">
            <h2 className="card-title" style={{ marginBottom: 8 }}>Passwordless Security &amp; Sessions</h2>
            <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 12 }}>
              Your account uses cryptographic single-use Email OTP codes backed by server-side session persistence.
              {user.isPrivileged && ' Privileged accounts enforce additional second-factor MFA and approval controls.'}
            </p>
            <button type="button" className="btn" onClick={() => void logoutAllDevices()}>
              Revoke &amp; Sign Out All Devices
            </button>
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
      </div>

      <section className="card">
        <h2 className="card-title" style={{ marginBottom: 10 }}>Authentication &amp; OTP Attempt History</h2>
        <div className="table-wrap" style={{ maxHeight: 260 }}>
          <table className="data-table">
            <thead>
              <tr><th>Email</th><th>Delivery</th><th>Verification</th><th>Outcome</th><th>Reason</th><th>Time</th></tr>
            </thead>
            <tbody>
              {loginHistory.map((h) => (
                <tr key={String(h.id)}>
                  <td className="mono">{String(h.email)}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{String(h.email_delivery_status ?? '—')}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{String(h.verification_status ?? '—')}</td>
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
