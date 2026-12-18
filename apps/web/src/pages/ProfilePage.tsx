import { useEffect, useState } from 'react';
import { apiRequest, formatDateTimeIst, type SessionUser } from '../api/client';
import { ErrorBanner } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

export function ProfilePage({ user, onUserUpdate }: { user: SessionUser; onUserUpdate: (u: SessionUser) => void }) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [phone, setPhone] = useState(user.phone ?? '');
  const [department, setDepartment] = useState(user.department ?? '');
  const [companyName, setCompanyName] = useState(user.companyName ?? '');
  const [address, setAddress] = useState(user.address ?? '');
  const [city, setCity] = useState(user.city ?? '');
  const [stateName, setStateName] = useState(user.state ?? '');
  const [pinCode, setPinCode] = useState(user.pinCode ?? '');
  const [mfaEnabled, setMfaEnabled] = useState(Boolean(user.mfaEnabled));

  const [verifyTokenInput, setVerifyTokenInput] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [loginHistory, setLoginHistory] = useState<Array<Record<string, unknown>>>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    setDisplayName(user.displayName);
    setPhone(user.phone ?? '');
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
      setMsg('Profile, company details, and security preferences saved.');
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  const verifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: verifyTokenInput.trim() }),
      });
      const me = await apiRequest<{ user: SessionUser }>('/me');
      onUserUpdate(me.user);
      setVerifyTokenInput('');
      setMsg('Email verified successfully.');
    } catch (err) {
      setError(err);
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    if (newPassword.length < 8) {
      setError(new Error('New password must be at least 8 characters.'));
      return;
    }
    try {
      const res = await apiRequest<{ message: string }>('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setMsg(res.message);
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
                Account Type: <span className="badge badge-low">{user.isDemo ? 'Demo Persona' : 'Registered Account'}</span> · Email:{' '}
                <span className={`badge ${user.emailVerified ? 'badge-ok' : 'badge-high'}`}>
                  {user.emailVerified ? 'Verified' : 'Verification Pending'}
                </span>
              </p>
            </div>
          </div>

          <form onSubmit={saveProfile} className="form-grid">
            <div className="two-col">
              <div className="field">
                <label htmlFor="prof-email">Email</label>
                <input id="prof-email" className="input mono" value={user.email} disabled />
              </div>
              <div className="field">
                <label htmlFor="prof-name">Display Name *</label>
                <input id="prof-name" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
              </div>
            </div>
            <div className="two-col">
              <div className="field">
                <label htmlFor="prof-phone">Phone Number</label>
                <input id="prof-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91-9800000000" />
              </div>
              <div className="field">
                <label htmlFor="prof-dept">Department</label>
                <input id="prof-dept" className="input" value={department} onChange={(e) => setDepartment(e.target.value)} />
              </div>
            </div>
            <div className="two-col">
              <div className="field">
                <label htmlFor="prof-company">Company / Organization</label>
                <input id="prof-company" className="input" value={companyName} onChange={(e) => setCompanyName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="prof-role">Role &amp; Permitted Sites</label>
                <input id="prof-role" className="input mono" value={`${user.role} (${user.grantedSites.map((s) => s.code).join(', ') || 'None'})`} disabled />
              </div>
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
              Enable Multi-Factor Authentication (MFA) on sign-in
            </label>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save Profile Settings'}
            </button>
          </form>

          {!user.emailVerified && (
            <form onSubmit={verifyEmail} style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border-subtle)', display: 'flex', gap: 8, alignItems: 'end' }}>
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="verify-tok">Email Verification Token</label>
                <input id="verify-tok" className="input mono input-sm" value={verifyTokenInput} onChange={(e) => setVerifyTokenInput(e.target.value)} placeholder="Paste verification token" required />
              </div>
              <button type="submit" className="btn btn-sm">Verify Email</button>
            </form>
          )}
        </section>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section className="card">
            <h2 className="card-title" style={{ marginBottom: 10 }}>Change Password</h2>
            <form onSubmit={changePassword} className="form-grid">
              <div className="field">
                <label htmlFor="cur-pw">Current Password</label>
                <input id="cur-pw" type="password" className="input" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="new-pw">New Password (min 8 chars)</label>
                <input id="new-pw" type="password" className="input" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required minLength={8} />
              </div>
              <button type="submit" className="btn">Update Password</button>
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
