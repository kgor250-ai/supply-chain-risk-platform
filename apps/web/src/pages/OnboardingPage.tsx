import { useEffect, useState } from 'react';
import { apiRequest, type SessionUser } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';

interface OnboardingStateResponse {
  user: SessionUser;
  draft: Record<string, unknown> | null;
  industries: string[];
  interests: string[];
  organizationTypes: string[];
}

const STEP_LABELS = [
  '1. Personal Info',
  '2. Organization',
  '3. Company Profile',
  '4. Industry',
  '5. Interests',
  '6. Workspace',
  '7. Review & Submit',
];

export function OnboardingPage({
  user,
  onCompleted,
  onLogout,
}: {
  user: SessionUser;
  onCompleted: (u: SessionUser) => void;
  onLogout: () => Promise<void>;
}) {
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pendingApprovalMsg, setPendingApprovalMsg] = useState<string | null>(null);

  const [industries, setIndustries] = useState<string[]>([]);
  const [allInterests, setAllInterests] = useState<string[]>([]);
  const [orgTypes, setOrgTypes] = useState<string[]>([]);

  // Step 1: Personal
  const [fullName, setFullName] = useState(user.displayName ?? '');
  const [phone, setPhone] = useState(user.phone ?? '');
  const [jobTitle, setJobTitle] = useState(user.jobTitle ?? '');
  const [department, setDepartment] = useState(user.department ?? '');
  const [profileImageUrl, setProfileImageUrl] = useState(user.profileImageUrl ?? '');

  // Step 2: Organization choice
  const [orgAction, setOrgAction] = useState<'CREATE' | 'JOIN'>('CREATE');
  const [inviteCode, setInviteCode] = useState('');

  // Step 3: Company profile
  const [companyName, setCompanyName] = useState(user.companyName ?? '');
  const [orgType, setOrgType] = useState('CONTRACTOR');
  const [gstin, setGstin] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [companySize, setCompanySize] = useState('51-200');
  const [employeeCount, setEmployeeCount] = useState('120');
  const [contactPerson, setContactPerson] = useState('');
  const [businessEmail, setBusinessEmail] = useState(user.email);
  const [businessPhone, setBusinessPhone] = useState('');
  const [website, setWebsite] = useState('');
  const [registeredAddress, setRegisteredAddress] = useState('');
  const [country, setCountry] = useState('India');
  const [stateName, setStateName] = useState('');
  const [city, setCity] = useState('');
  const [pinCode, setPinCode] = useState('');
  const [docFilename, setDocFilename] = useState('');

  // Step 4: Industry
  const [industry, setIndustry] = useState('Manufacturing');

  // Step 5: Business Interests
  const [selectedInterests, setSelectedInterests] = useState<string[]>([
    'Supply Chain Risk Prediction',
    'Inventory Management',
    'Procurement Management',
  ]);

  // Step 6: Workspace mode
  const [workspaceMode, setWorkspaceMode] = useState<'CLEAN' | 'SAMPLE_PACK'>('CLEAN');

  useEffect(() => {
    apiRequest<OnboardingStateResponse>('/onboarding/state')
      .then((res) => {
        setIndustries(res.industries);
        setAllInterests(res.interests);
        setOrgTypes(res.organizationTypes);
        if (res.draft) {
          const d = res.draft as Record<string, unknown>;
          if (typeof d.step === 'number') setStep(Math.min(Math.max(d.step, 1), 7));
          const p = (d.personalInfo ?? {}) as Record<string, string>;
          if (p.fullName) setFullName(p.fullName);
          if (p.phone) setPhone(p.phone);
          if (p.jobTitle) setJobTitle(p.jobTitle);
          if (p.department) setDepartment(p.department);
          if (d.orgAction === 'JOIN' || d.orgAction === 'CREATE') setOrgAction(d.orgAction);
          if (typeof d.inviteCode === 'string') setInviteCode(d.inviteCode);
          const cp = (d.companyProfile ?? {}) as Record<string, string>;
          if (cp.companyName) setCompanyName(cp.companyName);
          if (cp.orgType) setOrgType(cp.orgType);
          if (cp.gstin) setGstin(cp.gstin);
          if (cp.registrationNumber) setRegistrationNumber(cp.registrationNumber);
          if (cp.registeredAddress) setRegisteredAddress(cp.registeredAddress);
          if (cp.state) setStateName(cp.state);
          if (cp.city) setCity(cp.city);
          if (cp.pinCode) setPinCode(cp.pinCode);
          if (typeof d.industry === 'string') setIndustry(d.industry);
          if (Array.isArray(d.interests)) setSelectedInterests(d.interests.map(String));
          if (d.workspaceMode === 'CLEAN' || d.workspaceMode === 'SAMPLE_PACK') setWorkspaceMode(d.workspaceMode);
        }
      })
      .catch((err) => setError(err))
      .finally(() => setLoading(false));
  }, []);

  const buildPayload = (targetStep = step) => ({
    step: targetStep,
    personalInfo: {
      fullName: fullName.trim(),
      phone: phone.trim(),
      jobTitle: jobTitle.trim(),
      department: department.trim(),
      profileImageUrl: profileImageUrl.trim(),
    },
    orgAction,
    inviteCode: inviteCode.trim(),
    companyProfile: {
      companyName: companyName.trim(),
      orgType,
      gstin: gstin.trim().toUpperCase(),
      registrationNumber: registrationNumber.trim(),
      companySize,
      employeeCount: employeeCount ? Number(employeeCount) : undefined,
      contactPerson: contactPerson.trim() || fullName.trim(),
      businessEmail: businessEmail.trim() || user.email,
      businessPhone: businessPhone.trim() || phone.trim(),
      website: website.trim(),
      registeredAddress: registeredAddress.trim(),
      country: country.trim() || 'India',
      state: stateName.trim(),
      city: city.trim(),
      pinCode: pinCode.trim(),
      documents: docFilename.trim() ? [{ docType: 'BUSINESS_REGISTRATION', filename: docFilename.trim() }] : [],
    },
    industry,
    interests: selectedInterests,
    workspaceMode,
  });

  const saveDraft = async (nextStep: number, showNotice = false) => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/onboarding/draft', {
        method: 'POST',
        body: JSON.stringify({ step: nextStep, draft: buildPayload(nextStep) }),
      });
      if (showNotice) setMsg('Onboarding progress saved. You can safely resume later.');
    } catch (err) {
      setError(err);
    }
  };

  const goStep = async (next: number) => {
    setError(null);
    if (next > step) {
      if (step === 1 && fullName.trim().length < 2) {
        setError(new Error('Full name must be at least 2 characters.'));
        return;
      }
      if (step === 2 && orgAction === 'JOIN' && !inviteCode.trim()) {
        setError(new Error('Enter an organization invitation code to join an existing organization.'));
        return;
      }
      if (step === 3 && orgAction === 'CREATE' && companyName.trim().length < 2) {
        setError(new Error('Company / organization name is required.'));
        return;
      }
    }
    const clamped = orgAction === 'JOIN' && next === 3 ? 4 : orgAction === 'JOIN' && step === 4 && next === 3 ? 2 : next;
    setStep(clamped);
    await saveDraft(clamped, false);
  };

  const toggleInterest = (item: string) => {
    setSelectedInterests((prev) => (prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item]));
  };

  const handleQuickStart = async (selectedMode: 'CLEAN' | 'SAMPLE_PACK') => {
    setError(null);
    setMsg(null);
    setSaving(true);
    const resolvedName = (fullName.trim() || user.displayName || user.email.split('@')[0]).slice(0, 80);
    const resolvedCompany = (companyName.trim() || user.companyName?.trim() || `${resolvedName} Workspace`).slice(0, 100);
    try {
      const res = await apiRequest<{ status: string; message?: string; user?: SessionUser }>('/onboarding/submit', {
        method: 'POST',
        body: JSON.stringify({
          ...buildPayload(7),
          personalInfo: {
            fullName: resolvedName,
            phone: phone.trim(),
            jobTitle: jobTitle.trim(),
            department: department.trim(),
            profileImageUrl: profileImageUrl.trim(),
          },
          orgAction: 'CREATE',
          companyProfile: {
            ...buildPayload(7).companyProfile,
            companyName: resolvedCompany,
            orgType: 'CONTRACTOR',
            contactPerson: resolvedName,
            businessEmail: user.email,
            businessPhone: phone.trim(),
          },
          industry: industry || 'Manufacturing',
          workspaceMode: selectedMode,
        }),
      });
      if (res.status === 'PENDING_APPROVAL') {
        setPendingApprovalMsg(res.message ?? 'Your request is pending administrator approval.');
      } else if (res.user) {
        onCompleted(res.user);
      }
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async () => {
    setError(null);
    setMsg(null);
    setSaving(true);
    try {
      const res = await apiRequest<{ status: string; message?: string; user?: SessionUser }>('/onboarding/submit', {
        method: 'POST',
        body: JSON.stringify(buildPayload(7)),
      });
      if (res.status === 'PENDING_APPROVAL') {
        setPendingApprovalMsg(res.message ?? 'Your request is pending administrator approval.');
      } else if (res.user) {
        onCompleted(res.user);
      }
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div style={{ maxWidth: 820, margin: '48px auto', padding: 20 }}>
        <LoadingState label="Loading enterprise onboarding..." />
      </div>
    );
  }

  if (pendingApprovalMsg) {
    return (
      <div className="login-page">
        <div className="login-box" style={{ maxWidth: 560 }}>
          <h1 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Administrator Approval Pending</h1>
          <div className="banner banner-warn" style={{ marginBottom: 14 }}>
            {pendingApprovalMsg}
          </div>
          <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 16 }}>
            Signed in as <strong className="mono">{user.email}</strong>. You will receive access to the workspace once an
            authorized administrator verifies and approves your organization or membership request.
          </p>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" className="btn" onClick={() => window.location.reload()}>
              Check Approval Status
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void onLogout()}>
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-canvas)', padding: '24px 16px' }}>
      <div style={{ maxWidth: 880, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h1 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>Enterprise Tenant Onboarding</h1>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              Signed in as <span className="mono">{user.email}</span> · Strict multi-tenant isolation enabled
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={() => void saveDraft(step, true)}>
              Save Draft
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void onLogout()}>
              Sign out
            </button>
          </div>
        </div>

        {/* 1-Click Quick Setup Card so users don't have to fill all 7 steps right away */}
        <section className="card" style={{ borderColor: 'var(--accent-primary)', background: 'var(--bg-surface)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <span className="badge badge-teal">Quick Setup</span>
              <h2 style={{ margin: '6px 0 4px 0', fontSize: 15 }}>Skip Detailed Form &amp; Enter Dashboard Now</h2>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                Launch your isolated workspace immediately using your account details, or customize all 7 steps below.
              </p>
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', marginTop: 12 }}>
            <div className="field" style={{ flex: '1 1 220px', minWidth: 200 }}>
              <label htmlFor="quick-org-name">Workspace / Organization Name</label>
              <input
                id="quick-org-name"
                className="input"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder={`${fullName.trim() || 'My'} Workspace`}
              />
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving}
              onClick={() => void handleQuickStart('CLEAN')}
            >
              {saving ? 'Launching...' : 'Quick Start (Clean Workspace)'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={() => void handleQuickStart('SAMPLE_PACK')}
            >
              {saving ? 'Generating...' : 'Quick Start (With Sample Data)'}
            </button>
          </div>
        </section>

        <div className="card" style={{ padding: 12, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {STEP_LABELS.map((lbl, idx) => {
            const sNum = idx + 1;
            const disabled = orgAction === 'JOIN' && (sNum === 3 || sNum === 6);
            return (
              <button
                key={lbl}
                type="button"
                disabled={disabled}
                onClick={() => setStep(sNum)}
                className={`btn btn-sm ${step === sNum ? 'btn-primary' : ''}`}
                style={{ opacity: disabled ? 0.45 : 1 }}
              >
                {lbl}
              </button>
            );
          })}
        </div>

        <ErrorBanner error={error} />
        {msg && <div className="banner banner-ok">{msg}</div>}

        <section className="card">
          {step === 1 && (
            <div className="form-grid">
              <h2 className="card-title">Step 1 — Personal Information</h2>
              <div className="two-col">
                <div className="field">
                  <label htmlFor="ob-name">Full Name *</label>
                  <input id="ob-name" className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
                </div>
                <div className="field">
                  <label htmlFor="ob-email">Verified Email Address</label>
                  <input id="ob-email" className="input mono" value={user.email} disabled />
                </div>
                <div className="field">
                  <label htmlFor="ob-phone">Mobile Number</label>
                  <input id="ob-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91-98XXXXXXXX" />
                </div>
                <div className="field">
                  <label htmlFor="ob-title">Job Title</label>
                  <input id="ob-title" className="input" value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder="VP Supply Chain / Procurement Lead" />
                </div>
                <div className="field">
                  <label htmlFor="ob-dept">Department</label>
                  <input id="ob-dept" className="input" value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="Procurement / Operations" />
                </div>
                <div className="field">
                  <label htmlFor="ob-img">Profile Photo URL (Optional)</label>
                  <input id="ob-img" className="input" value={profileImageUrl} onChange={(e) => setProfileImageUrl(e.target.value)} placeholder="https://..." />
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="form-grid">
              <h2 className="card-title">Step 2 — Organization Selection</h2>
              <div className="two-col">
                <label className="card" style={{ cursor: 'pointer', border: orgAction === 'CREATE' ? '2px solid var(--teal-700)' : undefined }}>
                  <input type="radio" name="orgAction" checked={orgAction === 'CREATE'} onChange={() => setOrgAction('CREATE')} />{' '}
                  <strong>Create a New Organization</strong>
                  <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 6 }}>
                    Provision a private, isolated tenant organization with its own database scope, sites, warehouses, and users.
                  </p>
                </label>
                <label className="card" style={{ cursor: 'pointer', border: orgAction === 'JOIN' ? '2px solid var(--teal-700)' : undefined }}>
                  <input type="radio" name="orgAction" checked={orgAction === 'JOIN'} onChange={() => setOrgAction('JOIN')} />{' '}
                  <strong>Join an Existing Organization</strong>
                  <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 6 }}>
                    Requires an administrator-issued invitation code and existing organization admin approval before data access.
                  </p>
                </label>
              </div>
              {orgAction === 'JOIN' && (
                <div className="field">
                  <label htmlFor="ob-invite">Invitation Code *</label>
                  <input
                    id="ob-invite"
                    className="input mono"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                    placeholder="INV-A1B2C3D4"
                  />
                </div>
              )}
            </div>
          )}

          {step === 3 && (
            <div className="form-grid">
              <h2 className="card-title">Step 3 — Company Profile &amp; Verification</h2>
              <div className="two-col">
                <div className="field">
                  <label htmlFor="ob-comp">Company Name *</label>
                  <input id="ob-comp" className="input" value={companyName} onChange={(e) => setCompanyName(e.target.value)} required />
                </div>
                <div className="field">
                  <label htmlFor="ob-otype">Organization Type</label>
                  <select id="ob-otype" className="select" value={orgType} onChange={(e) => setOrgType(e.target.value)}>
                    {orgTypes.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="ob-gstin">GSTIN (15-char format)</label>
                  <input id="ob-gstin" className="input mono" value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} placeholder="29AABCA8821K1Z2" />
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Format checked locally; official GSTN API check requires integration key.</span>
                </div>
                <div className="field">
                  <label htmlFor="ob-reg">Business Registration Number / CIN</label>
                  <input id="ob-reg" className="input mono" value={registrationNumber} onChange={(e) => setRegistrationNumber(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="ob-size">Company Size / Employees</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <select id="ob-size" className="select" value={companySize} onChange={(e) => setCompanySize(e.target.value)}>
                      <option value="1-50">1-50</option>
                      <option value="51-200">51-200</option>
                      <option value="201-1000">201-1,000</option>
                      <option value="1000+">1,000+</option>
                    </select>
                    <input type="number" className="input" value={employeeCount} onChange={(e) => setEmployeeCount(e.target.value)} placeholder="Count" />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="ob-bmail">Business Email &amp; Contact Person</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input id="ob-bmail" className="input" value={businessEmail} onChange={(e) => setBusinessEmail(e.target.value)} placeholder="ops@company.com" />
                    <input className="input" value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} placeholder="Primary Contact" />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="ob-addr">Registered Address</label>
                  <input id="ob-addr" className="input" value={registeredAddress} onChange={(e) => setRegisteredAddress(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="ob-web">Website &amp; Verification Document Filename</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input id="ob-web" className="input" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://company.example" />
                    <input className="input" value={docFilename} onChange={(e) => setDocFilename(e.target.value)} placeholder="gst_certificate.pdf" />
                  </div>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 120px', gap: 8 }}>
                <div className="field">
                  <label>Country</label>
                  <input className="input" value={country} onChange={(e) => setCountry(e.target.value)} />
                </div>
                <div className="field">
                  <label>State</label>
                  <input className="input" value={stateName} onChange={(e) => setStateName(e.target.value)} />
                </div>
                <div className="field">
                  <label>City</label>
                  <input className="input" value={city} onChange={(e) => setCity(e.target.value)} />
                </div>
                <div className="field">
                  <label>PIN Code</label>
                  <input className="input mono" value={pinCode} onChange={(e) => setPinCode(e.target.value)} />
                </div>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="form-grid">
              <h2 className="card-title">Step 4 — Industry Selection</h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 8 }}>
                {industries.map((ind) => (
                  <label
                    key={ind}
                    className="card"
                    style={{
                      cursor: 'pointer',
                      padding: 10,
                      border: industry === ind ? '2px solid var(--teal-700)' : undefined,
                    }}
                  >
                    <input type="radio" name="industry" checked={industry === ind} onChange={() => setIndustry(ind)} />{' '}
                    <strong style={{ fontSize: 13 }}>{ind}</strong>
                  </label>
                ))}
              </div>
            </div>
          )}

          {step === 5 && (
            <div className="form-grid">
              <h2 className="card-title">Step 5 — Business Interests</h2>
              <p style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                Select areas to personalize your dashboard shortcuts and onboarding setup guidance (permissions remain enforced server-side).
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                {allInterests.map((item) => (
                  <label key={item} className="card" style={{ cursor: 'pointer', padding: 10, display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={selectedInterests.includes(item)}
                      onChange={() => toggleInterest(item)}
                    />
                    <span style={{ fontSize: 13 }}>{item}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {step === 6 && (
            <div className="form-grid">
              <h2 className="card-title">Step 6 — Workspace Setup Mode</h2>
              <div className="two-col">
                <label className="card" style={{ cursor: 'pointer', border: workspaceMode === 'CLEAN' ? '2px solid var(--teal-700)' : undefined }}>
                  <input type="radio" name="wsMode" checked={workspaceMode === 'CLEAN'} onChange={() => setWorkspaceMode('CLEAN')} />{' '}
                  <strong>Option A — Clean Workspace</strong>
                  <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 6 }}>
                    Start with verified zero counts and clean empty states. Import CSV/Excel files or create suppliers, POs, and warehouses manually.
                  </p>
                </label>
                <label className="card" style={{ cursor: 'pointer', border: workspaceMode === 'SAMPLE_PACK' ? '2px solid var(--teal-700)' : undefined }}>
                  <input type="radio" name="wsMode" checked={workspaceMode === 'SAMPLE_PACK'} onChange={() => setWorkspaceMode('SAMPLE_PACK')} />{' '}
                  <strong>Option B — Industry Starter Sample Pack ({industry})</strong>
                  <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 6 }}>
                    Generates isolated, clearly labelled <code>[SAMPLE]</code> suppliers (25), contractors (15), materials (50), POs (30),
                    warehouses (5), inventory (100), shipments (20), projects (10) &amp; risk alerts (15). Removable anytime in Settings.
                  </p>
                </label>
              </div>
            </div>
          )}

          {step === 7 && (
            <div className="form-grid">
              <h2 className="card-title">Step 7 — Review &amp; Submit</h2>
              <div className="two-col">
                <div className="card" style={{ background: 'var(--bg-canvas)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <strong>Personal Information</strong>
                    <button type="button" className="btn btn-sm" onClick={() => setStep(1)}>Edit</button>
                  </div>
                  <div style={{ fontSize: 12.5, marginTop: 6 }}>
                    <div>Name: <strong>{fullName}</strong></div>
                    <div>Email: <span className="mono">{user.email}</span></div>
                    <div>Role/Title: {jobTitle || '—'} · {department || '—'}</div>
                  </div>
                </div>
                <div className="card" style={{ background: 'var(--bg-canvas)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <strong>Organization &amp; Workspace</strong>
                    <button type="button" className="btn btn-sm" onClick={() => setStep(orgAction === 'JOIN' ? 2 : 3)}>Edit</button>
                  </div>
                  <div style={{ fontSize: 12.5, marginTop: 6 }}>
                    {orgAction === 'JOIN' ? (
                      <div>Joining via invite code: <strong className="mono">{inviteCode}</strong> (requires admin approval)</div>
                    ) : (
                      <>
                        <div>Company: <strong>{companyName}</strong> ({orgType})</div>
                        <div>GSTIN: <span className="mono">{gstin || 'Not provided'}</span></div>
                        <div>Industry: <strong>{industry}</strong></div>
                        <div>Workspace Mode: <span className="badge badge-teal">{workspaceMode}</span></div>
                      </>
                    )}
                  </div>
                </div>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                Selected Interests ({selectedInterests.length}): {selectedInterests.join(', ') || 'None'}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border-subtle)' }}>
            <button type="button" className="btn" disabled={step === 1 || saving} onClick={() => void goStep(step - 1)}>
              Back
            </button>
            {step < 7 ? (
              <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void goStep(step + 1)}>
                Continue
              </button>
            ) : (
              <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void handleSubmit()}>
                {saving ? 'Provisioning Isolated Tenant...' : 'Complete Setup & Launch Workspace'}
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
