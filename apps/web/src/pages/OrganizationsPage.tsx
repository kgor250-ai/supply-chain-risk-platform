import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiRequest, type SessionUser } from '../api/client';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';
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
  company_id: string | null;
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
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') === 'projects' ? 'projects' : 'companies';
  const [tab, setTab] = useState<'companies' | 'projects'>(initialTab);
  const [companies, setCompanies] = useState<CompanyItem[]>([]);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const siteId = searchParams.get('site_id') ?? 'all';
  const search = searchParams.get('search') ?? '';
  const compStatus = searchParams.get('status') ?? 'all';
  const compType = searchParams.get('org_type') ?? 'all';

  // Company create / edit form
  const [newCompOpen, setNewCompOpen] = useState(false);
  const [editingCompId, setEditingCompId] = useState<string | null>(null);
  const [cName, setCName] = useState('');
  const [cType, setCType] = useState<'CONTRACTOR' | 'SUPPLIER' | 'LOGISTICS' | 'GOVERNMENT_DEPT'>('CONTRACTOR');
  const [cGstin, setCGstin] = useState('');
  const [cReg, setCReg] = useState('');
  const [cContact, setCContact] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cPhone, setCPhone] = useState('+91-80-41102200');
  const [cCity, setCCity] = useState('Bengaluru');
  const [cState, setCState] = useState('Karnataka');
  const [cPin, setCPin] = useState('560001');

  // Branch & Document inline drawers
  const [branchForComp, setBranchForComp] = useState<string | null>(null);
  const [bCode, setBCode] = useState('');
  const [bName, setBName] = useState('');
  const [bCity, setBCity] = useState('Bengaluru');
  const [bState, setBState] = useState('Karnataka');
  const [bPin, setBPin] = useState('560001');

  const [docForComp, setDocForComp] = useState<string | null>(null);
  const [dType, setDType] = useState('GST_CERTIFICATE');
  const [dFilename, setDFilename] = useState('');

  // Project create form
  const [newProjOpen, setNewProjOpen] = useState(false);
  const [pSiteId, setPSiteId] = useState(user.grantedSites[0]?.id ?? '');
  const [pCompanyId, setPCompanyId] = useState('');
  const [pCode, setPCode] = useState('');
  const [pName, setPName] = useState('');
  const [pDept, setPDept] = useState('');
  const [pBudget, setPBudget] = useState(15000000);
  const [pStart, setPStart] = useState('2026-12-01');
  const [pEnd, setPEnd] = useState('2027-06-30');
  const [pLocation, setPLocation] = useState('Bengaluru, Karnataka');

  useEffect(() => {
    const t = searchParams.get('tab');
    if (t === 'projects') setTab('projects');
    else if (t === 'companies') setTab('companies');
  }, [searchParams]);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const cQs = new URLSearchParams();
      if (compStatus !== 'all') cQs.set('status', compStatus);
      if (compType !== 'all') cQs.set('org_type', compType);
      if (search.trim()) cQs.set('search', search.trim());

      const pQs = new URLSearchParams();
      if (siteId !== 'all') pQs.set('site_id', siteId);
      if (compStatus !== 'all' && tab === 'projects') pQs.set('status', compStatus);
      if (search.trim()) pQs.set('search', search.trim());

      const [cRes, pRes] = await Promise.all([
        apiRequest<{ items: CompanyItem[] }>(`/companies?${cQs.toString()}`),
        apiRequest<{ items: ProjectItem[] }>(`/projects?${pQs.toString()}`),
      ]);
      setCompanies(cRes.items);
      setProjects(pRes.items);
      if (!pCompanyId && cRes.items[0]) setPCompanyId(cRes.items[0].id);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, search, compStatus, compType, tab]);

  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(searchParams);
    if (!v || v === 'all') next.delete(k);
    else next.set(k, v);
    setSearchParams(next, { replace: true });
  };

  const verifyCompany = async (id: string, status: 'Under Review' | 'Verified' | 'Rejected' | 'Suspended') => {
    setError(null);
    setMsg(null);
    setBusy(true);
    try {
      await apiRequest(`/companies/${id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ status, notes: `Updated to ${status} by ${user.displayName}` }),
      });
      setMsg(`Company verification status updated to ${status}.`);
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const startEditCompany = (c: CompanyItem) => {
    setEditingCompId(c.id);
    setNewCompOpen(true);
    setCName(c.name);
    setCType(c.org_type as typeof cType);
    setCGstin(c.gstin ?? '');
    setCReg(c.registration_number);
    setCContact(c.contact_person);
    setCEmail(c.email);
    setCPhone(c.phone);
    setCCity(c.city);
    setCState(c.state);
    setCPin(c.pin_code);
  };

  const saveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    setBusy(true);
    try {
      if (editingCompId) {
        await apiRequest(`/companies/${editingCompId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: cName,
            gstin: cGstin,
            contactPerson: cContact,
            email: cEmail,
            phone: cPhone,
            registeredAddress: `${cCity}, ${cState}`,
            city: cCity,
            state: cState,
            pinCode: cPin,
          }),
        });
        setMsg('Company details updated.');
      } else {
        await apiRequest('/companies', {
          method: 'POST',
          body: JSON.stringify({
            name: cName,
            orgType: cType,
            gstin: cGstin || undefined,
            registrationNumber: cReg,
            contactPerson: cContact,
            email: cEmail,
            phone: cPhone,
            registeredAddress: `${cCity}, ${cState}`,
            city: cCity,
            state: cState,
            pinCode: cPin,
          }),
        });
        setMsg('Company registered in Pending verification status.');
      }
      setNewCompOpen(false);
      setEditingCompId(null);
      setCName('');
      setCGstin('');
      setCReg('');
      setCContact('');
      setCEmail('');
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const deleteCompany = async (c: CompanyItem) => {
    setError(null);
    setMsg(null);
    setBusy(true);
    try {
      await apiRequest(`/companies/${c.id}`, { method: 'DELETE' });
      setMsg(`Company "${c.name}" removed.`);
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const addBranch = async (e: React.FormEvent, compId: string) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/companies/${compId}/branches`, {
        method: 'POST',
        body: JSON.stringify({ code: bCode, name: bName, city: bCity, state: bState, pinCode: bPin }),
      });
      setBranchForComp(null);
      setBCode('');
      setBName('');
      setMsg('Company branch added.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const addDocument = async (e: React.FormEvent, compId: string) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/companies/${compId}/documents`, {
        method: 'POST',
        body: JSON.stringify({ docType: dType, filename: dFilename }),
      });
      setDocForComp(null);
      setDFilename('');
      setMsg('Verification document attached.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const createProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    setBusy(true);
    try {
      await apiRequest('/projects', {
        method: 'POST',
        body: JSON.stringify({
          siteId: pSiteId,
          companyId: pCompanyId || undefined,
          code: pCode,
          name: pName,
          governmentDept: pDept || undefined,
          budgetInr: Number(pBudget),
          startDate: pStart,
          endDate: pEnd,
          location: pLocation,
        }),
      });
      setNewProjOpen(false);
      setPCode('');
      setPName('');
      setPDept('');
      setMsg('Infrastructure project created.');
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const updateProjectStatus = async (pId: string, status: 'PLANNING' | 'ACTIVE' | 'AT_RISK' | 'COMPLETED') => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/projects/${pId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setMsg(`Project status updated to ${status}.`);
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const deleteProject = async (p: ProjectItem) => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/projects/${p.id}`, { method: 'DELETE' });
      setMsg(`Project ${p.code} removed.`);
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
              <button
                type="button"
                className={`btn btn-sm ${tab === 'companies' ? 'btn-primary' : ''}`}
                onClick={() => {
                  setTab('companies');
                  setFilter('tab', 'companies');
                }}
              >
                Organizations &amp; Verification ({companies.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${tab === 'projects' ? 'btn-primary' : ''}`}
                onClick={() => {
                  setTab('projects');
                  setFilter('tab', 'projects');
                }}
              >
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
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
            {user.capabilities.includes('orgs:manage') && tab === 'companies' && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setEditingCompId(null);
                  setCName('');
                  setCGstin('');
                  setCReg('');
                  setCContact('');
                  setCEmail('');
                  setNewCompOpen((o) => !o);
                }}
              >
                {newCompOpen ? 'Cancel' : '+ Register Company'}
              </button>
            )}
            {user.capabilities.includes('projects:manage') && tab === 'projects' && (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setNewProjOpen((o) => !o)}>
                {newProjOpen ? 'Cancel' : '+ New Project'}
              </button>
            )}
          </div>
        </div>

        <div className="filter-row" style={{ marginBottom: 12 }}>
          <input
            className="input input-sm"
            placeholder={tab === 'companies' ? 'Search name, GSTIN, city...' : 'Search project code, name, location...'}
            value={search}
            onChange={(e) => setFilter('search', e.target.value)}
            aria-label="Search organizations or projects"
          />
          {tab === 'companies' && (
            <>
              <select className="select select-sm" value={compType} onChange={(e) => setFilter('org_type', e.target.value)} aria-label="Organization type">
                <option value="all">All Types</option>
                <option value="GOVERNMENT_DEPT">Government Dept</option>
                <option value="CONTRACTOR">Contractor</option>
                <option value="SUPPLIER">Supplier</option>
                <option value="LOGISTICS">Logistics</option>
              </select>
              <select className="select select-sm" value={compStatus} onChange={(e) => setFilter('status', e.target.value)} aria-label="Verification status">
                <option value="all">All Verification</option>
                <option value="Pending">Pending</option>
                <option value="Under Review">Under Review</option>
                <option value="Verified">Verified</option>
                <option value="Rejected">Rejected</option>
                <option value="Suspended">Suspended</option>
              </select>
            </>
          )}
          {tab === 'projects' && (
            <select className="select select-sm" value={compStatus} onChange={(e) => setFilter('status', e.target.value)} aria-label="Project status">
              <option value="all">All Statuses</option>
              <option value="PLANNING">Planning</option>
              <option value="ACTIVE">Active</option>
              <option value="AT_RISK">At Risk</option>
              <option value="COMPLETED">Completed</option>
            </select>
          )}
          {(search || compStatus !== 'all' || compType !== 'all') && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                const next = new URLSearchParams();
                if (siteId !== 'all') next.set('site_id', siteId);
                if (tab === 'projects') next.set('tab', 'projects');
                setSearchParams(next, { replace: true });
              }}
            >
              Clear Filters
            </button>
          )}
        </div>

        {newCompOpen && tab === 'companies' && (
          <form onSubmit={saveCompany} className="card" style={{ background: 'var(--bg-canvas)', marginBottom: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
            <div className="field"><label>Company Name *</label><input className="input" value={cName} onChange={(e) => setCName(e.target.value)} required /></div>
            {!editingCompId && (
              <div className="field">
                <label>Organization Type</label>
                <select className="select" value={cType} onChange={(e) => setCType(e.target.value as typeof cType)}>
                  <option value="CONTRACTOR">CONTRACTOR</option>
                  <option value="SUPPLIER">SUPPLIER</option>
                  <option value="LOGISTICS">LOGISTICS</option>
                  <option value="GOVERNMENT_DEPT">GOVERNMENT_DEPT</option>
                </select>
              </div>
            )}
            <div className="field"><label>GSTIN (15-char)</label><input className="input mono" value={cGstin} onChange={(e) => setCGstin(e.target.value)} placeholder="29AABCA8821K1Z2" /></div>
            {!editingCompId && (
              <div className="field"><label>Registration / CIN *</label><input className="input" value={cReg} onChange={(e) => setCReg(e.target.value)} required /></div>
            )}
            <div className="field"><label>Contact Person *</label><input className="input" value={cContact} onChange={(e) => setCContact(e.target.value)} required /></div>
            <div className="field"><label>Email *</label><input type="email" className="input" value={cEmail} onChange={(e) => setCEmail(e.target.value)} required /></div>
            <div className="field"><label>Phone</label><input className="input" value={cPhone} onChange={(e) => setCPhone(e.target.value)} /></div>
            <div className="field"><label>City</label><input className="input" value={cCity} onChange={(e) => setCCity(e.target.value)} /></div>
            <div className="field"><label>State</label><input className="input" value={cState} onChange={(e) => setCState(e.target.value)} /></div>
            <div className="field"><label>PIN Code</label><input className="input" value={cPin} onChange={(e) => setCPin(e.target.value)} /></div>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6 }}>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {editingCompId ? 'Save Changes' : 'Submit Registration'}
              </button>
              <button type="button" className="btn" onClick={() => { setNewCompOpen(false); setEditingCompId(null); }}>Cancel</button>
            </div>
          </form>
        )}

        {newProjOpen && tab === 'projects' && (
          <form onSubmit={createProject} className="card" style={{ background: 'var(--bg-canvas)', marginBottom: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
            <div className="field">
              <label>Site *</label>
              <select className="select" value={pSiteId} onChange={(e) => setPSiteId(e.target.value)}>
                {user.grantedSites.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Lead Company</label>
              <select className="select" value={pCompanyId} onChange={(e) => setPCompanyId(e.target.value)}>
                {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div className="field"><label>Project Code *</label><input className="input mono" value={pCode} onChange={(e) => setPCode(e.target.value)} placeholder="PRJ-BLR-09" required /></div>
            <div className="field"><label>Project Name *</label><input className="input" value={pName} onChange={(e) => setPName(e.target.value)} required /></div>
            <div className="field"><label>Gov Dept</label><input className="input" value={pDept} onChange={(e) => setPDept(e.target.value)} /></div>
            <div className="field"><label>Budget (INR)</label><input type="number" min={0} className="input" value={pBudget} onChange={(e) => setPBudget(Number(e.target.value))} /></div>
            <div className="field"><label>Start Date *</label><input type="date" className="input" value={pStart} onChange={(e) => setPStart(e.target.value)} required /></div>
            <div className="field"><label>End Date *</label><input type="date" className="input" value={pEnd} onChange={(e) => setPEnd(e.target.value)} required /></div>
            <div className="field"><label>Location</label><input className="input" value={pLocation} onChange={(e) => setPLocation(e.target.value)} /></div>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6 }}>
              <button type="submit" className="btn btn-primary" disabled={busy}>Create Project</button>
              <button type="button" className="btn" onClick={() => setNewProjOpen(false)}>Cancel</button>
            </div>
          </form>
        )}

        {loading ? (
          <LoadingState />
        ) : tab === 'companies' ? (
          companies.length === 0 ? (
            <EmptyState title="No companies match filters" description="Adjust search or verification filters." />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {companies.map((c) => (
                <div key={c.id} className="card" style={{ background: 'var(--bg-canvas)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4, flexWrap: 'wrap' }}>
                        <StatusBadge status={c.verification_status} />
                        <span className="badge badge-low">{c.org_type}</span>
                        {c.gstin && <span className="mono" style={{ fontSize: 12 }}>GSTIN: {c.gstin}</span>}
                      </div>
                      <h3 style={{ margin: 0, fontSize: 15 }}>{c.name}</h3>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                        Reg: {c.registration_number} · Contact: {c.contact_person} ({c.email}) · {c.city}, {c.state} – {c.pin_code}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                        {c.gst_verification_note} · Branches: {c.branches.map((b) => `${b.code} (${b.city})`).join(', ') || 'None'} · Docs: {c.documents.map((d) => d.filename).join(', ') || 'None'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {user.capabilities.includes('orgs:verify') && (
                        <>
                          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => verifyCompany(c.id, 'Under Review')}>Under Review</button>
                          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => verifyCompany(c.id, 'Verified')}>Verify</button>
                          <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => verifyCompany(c.id, 'Rejected')}>Reject</button>
                          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => verifyCompany(c.id, 'Suspended')}>Suspend</button>
                        </>
                      )}
                      {user.capabilities.includes('orgs:manage') && (
                        <>
                          <button type="button" className="btn btn-sm" onClick={() => startEditCompany(c)}>Edit</button>
                          <button type="button" className="btn btn-sm" onClick={() => setBranchForComp(branchForComp === c.id ? null : c.id)}>+ Branch</button>
                          <button type="button" className="btn btn-sm" onClick={() => setDocForComp(docForComp === c.id ? null : c.id)}>+ Doc</button>
                          <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => deleteCompany(c)}>Delete</button>
                        </>
                      )}
                    </div>
                  </div>

                  {branchForComp === c.id && (
                    <form onSubmit={(e) => addBranch(e, c.id)} style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border-subtle)', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'end' }}>
                      <input className="input input-sm" placeholder="Branch Code" value={bCode} onChange={(e) => setBCode(e.target.value)} required style={{ width: 110 }} />
                      <input className="input input-sm" placeholder="Branch Name" value={bName} onChange={(e) => setBName(e.target.value)} required style={{ flex: 1, minWidth: 160 }} />
                      <input className="input input-sm" placeholder="City" value={bCity} onChange={(e) => setBCity(e.target.value)} required style={{ width: 110 }} />
                      <input className="input input-sm" placeholder="State" value={bState} onChange={(e) => setBState(e.target.value)} required style={{ width: 110 }} />
                      <input className="input input-sm" placeholder="PIN" value={bPin} onChange={(e) => setBPin(e.target.value)} required style={{ width: 90 }} />
                      <button type="submit" className="btn btn-primary btn-sm">Save Branch</button>
                      <button type="button" className="btn btn-sm" onClick={() => setBranchForComp(null)}>Cancel</button>
                    </form>
                  )}

                  {docForComp === c.id && (
                    <form onSubmit={(e) => addDocument(e, c.id)} style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border-subtle)', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'end' }}>
                      <select className="select select-sm" value={dType} onChange={(e) => setDType(e.target.value)}>
                        <option value="GST_CERTIFICATE">GST Certificate</option>
                        <option value="INCORPORATION_CERT">Incorporation Cert</option>
                        <option value="CARRIER_INSURANCE">Carrier Insurance</option>
                        <option value="ISO_CERT">ISO Certification</option>
                      </select>
                      <input className="input input-sm" placeholder="Document filename (e.g. gst_cert_2026.pdf)" value={dFilename} onChange={(e) => setDFilename(e.target.value)} required style={{ flex: 1, minWidth: 200 }} />
                      <button type="submit" className="btn btn-primary btn-sm">Attach Document</button>
                      <button type="button" className="btn btn-sm" onClick={() => setDocForComp(null)}>Cancel</button>
                    </form>
                  )}
                </div>
              ))}
            </div>
          )
        ) : projects.length === 0 ? (
          <EmptyState title="No projects match filters" description="Try clearing search or site filters." />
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
                  {user.capabilities.includes('projects:manage') && <th>Actions</th>}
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
                    {user.capabilities.includes('projects:manage') && (
                      <td style={{ display: 'flex', gap: 6 }}>
                        <select
                          className="select select-sm"
                          value={p.status}
                          aria-label={`Change status for ${p.code}`}
                          onChange={(e) => updateProjectStatus(p.id, e.target.value as 'PLANNING' | 'ACTIVE' | 'AT_RISK' | 'COMPLETED')}
                        >
                          <option value="PLANNING">PLANNING</option>
                          <option value="ACTIVE">ACTIVE</option>
                          <option value="AT_RISK">AT_RISK</option>
                          <option value="COMPLETED">COMPLETED</option>
                        </select>
                        <button type="button" className="btn btn-danger btn-sm" onClick={() => deleteProject(p)}>Delete</button>
                      </td>
                    )}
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
