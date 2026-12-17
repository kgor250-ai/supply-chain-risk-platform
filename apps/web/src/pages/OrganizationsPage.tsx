import { useEffect, useState } from 'react';
import { apiRequest, formatDateTimeIst, type SessionUser } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

interface CompanyItem {
  id: string;
  name: string;
  org_type: string;
  gstin: string | null;
  gst_verification_note: string;
  registration_number: string;
  contact_person: string;
  email: string;
  phone: string;
  registered_address: string;
  state: string;
  city: string;
  pin_code: string;
  verification_status: string;
  verification_notes: string | null;
  branches: Array<{ id: string; code: string; name: string; city: string; state: string }>;
  documents: Array<{ id: string; doc_type: string; filename: string; status: string }>;
}

interface ProjectItem {
  id: string;
  code: string;
  name: string;
  site_id: string;
  site_code: string;
  company_name: string | null;
  government_dept: string | null;
  budget_inr: number;
  start_date: string;
  end_date: string;
  status: string;
  location: string;
  po_count: number;
  committed_spend_inr: number;
}

export function OrganizationsPage({ user }: { user: SessionUser }) {
  const [tab, setTab] = useState<'companies' | 'projects'>('companies');
  const [companies, setCompanies] = useState<CompanyItem[]>([]);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [newCompOpen, setNewCompOpen] = useState(false);
  const [cName, setCName] = useState('');
  const [cType, setCType] = useState<'CONTRACTOR' | 'SUPPLIER' | 'LOGISTICS' | 'GOVERNMENT_DEPT'>('CONTRACTOR');
  const [cGstin, setCGstin] = useState('');
  const [cReg, setCReg] = useState('');
  const [cContact, setCContact] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cCity, setCCity] = useState('Bengaluru');
  const [cState, setCState] = useState('Karnataka');
  const [cPin, setCPin] = useState('560001');

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [cRes, pRes] = await Promise.all([
        apiRequest<{ items: CompanyItem[] }>('/companies'),
        apiRequest<{ items: ProjectItem[] }>('/projects'),
      ]);
      setCompanies(cRes.items);
      setProjects(pRes.items);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const verifyCompany = async (id: string, status: 'Under Review' | 'Verified' | 'Rejected' | 'Suspended') => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/companies/${id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ status, notes: `Updated to ${status} by ${user.displayName}` }),
      });
      setMsg(`Company verification status updated to ${status}.`);
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const registerCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/companies', {
        method: 'POST',
        body: JSON.stringify({
          name: cName,
          orgType: cType,
          gstin: cGstin || undefined,
          registrationNumber: cReg,
          contactPerson: cContact,
          email: cEmail,
          phone: '+91-80-00000000',
          registeredAddress: `${cCity}, ${cState}`,
          city: cCity,
          state: cState,
          pinCode: cPin,
        }),
      });
      setNewCompOpen(false);
      setCName('');
      setCGstin('');
      setMsg('Company registered in Pending verification status.');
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
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <button type="button" className={`btn btn-sm ${tab === 'companies' ? 'btn-primary' : ''}`} onClick={() => setTab('companies')}>
                Organizations &amp; Verification ({companies.length})
              </button>
              <button type="button" className={`btn btn-sm ${tab === 'projects' ? 'btn-primary' : ''}`} onClick={() => setTab('projects')}>
                Infrastructure Projects ({projects.length})
              </button>
            </div>
            <h2 className="card-title">
              {tab === 'companies' ? 'Companies, GSTIN, Branches & Verification Workflow' : 'Scoped Projects & Budgets'}
            </h2>
            <p className="card-subtitle">
              GSTIN format is validated locally; official GSTN API verification requires an authorized external connector.
            </p>
          </div>
          {user.capabilities.includes('orgs:manage') && tab === 'companies' && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setNewCompOpen((o) => !o)}>
              {newCompOpen ? 'Cancel' : '+ Register Company'}
            </button>
          )}
        </div>

        {newCompOpen && (
          <form onSubmit={registerCompany} className="card" style={{ background: 'var(--bg-canvas)', marginBottom: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
            <div className="field"><label>Company Name</label><input className="input" value={cName} onChange={(e) => setCName(e.target.value)} required /></div>
            <div className="field">
              <label>Organization Type</label>
              <select className="select" value={cType} onChange={(e) => setCType(e.target.value as typeof cType)}>
                <option value="CONTRACTOR">CONTRACTOR</option>
                <option value="SUPPLIER">SUPPLIER</option>
                <option value="LOGISTICS">LOGISTICS</option>
                <option value="GOVERNMENT_DEPT">GOVERNMENT_DEPT</option>
              </select>
            </div>
            <div className="field"><label>GSTIN (15-char)</label><input className="input mono" value={cGstin} onChange={(e) => setCGstin(e.target.value)} placeholder="29AABCA8821K1Z2" /></div>
            <div className="field"><label>Registration / CIN</label><input className="input" value={cReg} onChange={(e) => setCReg(e.target.value)} required /></div>
            <div className="field"><label>Contact Person</label><input className="input" value={cContact} onChange={(e) => setCContact(e.target.value)} required /></div>
            <div className="field"><label>Email</label><input type="email" className="input" value={cEmail} onChange={(e) => setCEmail(e.target.value)} required /></div>
            <div className="field"><label>City</label><input className="input" value={cCity} onChange={(e) => setCCity(e.target.value)} /></div>
            <div className="field"><label>State</label><input className="input" value={cState} onChange={(e) => setCState(e.target.value)} /></div>
            <div className="field"><label>PIN Code</label><input className="input" value={cPin} onChange={(e) => setCPin(e.target.value)} /></div>
            <div style={{ display: 'flex', alignItems: 'flex-end' }}>
              <button type="submit" className="btn btn-primary">Submit Registration</button>
            </div>
          </form>
        )}

        {loading ? (
          <LoadingState />
        ) : tab === 'companies' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {companies.map((c) => (
              <div key={c.id} className="card" style={{ background: 'var(--bg-canvas)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
                      <StatusBadge status={c.verification_status} />
                      <span className="badge badge-low">{c.org_type}</span>
                      {c.gstin && <span className="mono" style={{ fontSize: 12 }}>GSTIN: {c.gstin}</span>}
                    </div>
                    <h3 style={{ margin: 0, fontSize: 15 }}>{c.name}</h3>
                    <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                      Reg: {c.registration_number} · Contact: {c.contact_person} ({c.email}) · {c.city}, {c.state} – {c.pin_code}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                      {c.gst_verification_note} · Branches: {c.branches.length} · Docs: {c.documents.map((d) => d.filename).join(', ') || 'None'}
                    </div>
                  </div>
                  {user.capabilities.includes('orgs:verify') && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button type="button" className="btn btn-sm" onClick={() => verifyCompany(c.id, 'Under Review')}>Under Review</button>
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => verifyCompany(c.id, 'Verified')}>Verify</button>
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => verifyCompany(c.id, 'Rejected')}>Reject</button>
                      <button type="button" className="btn btn-sm" onClick={() => verifyCompany(c.id, 'Suspended')}>Suspend</button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Project Name</th>
                  <th>Site</th>
                  <th>Department</th>
                  <th className="num">Budget (INR)</th>
                  <th className="num">Committed POs</th>
                  <th>Timeline</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={p.id}>
                    <td className="mono" style={{ fontWeight: 600 }}>{p.code}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{p.name}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{p.location}</div>
                    </td>
                    <td className="mono">{p.site_code}</td>
                    <td style={{ fontSize: 12 }}>{p.government_dept ?? '—'}</td>
                    <td className="num">₹{p.budget_inr.toLocaleString('en-IN')}</td>
                    <td className="num">{p.po_count} (₹{p.committed_spend_inr.toLocaleString('en-IN')})</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{p.start_date} → {p.end_date}</td>
                    <td><StatusBadge status={p.status} /></td>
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
