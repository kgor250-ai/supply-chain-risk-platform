import { useEffect, useState } from 'react';
import { apiRequest, formatDateTimeIst, type SessionUser } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

interface TemplateInfo {
  requiredColumns: string[];
  sampleCsv: string;
  description: string;
}

interface BatchDetail {
  batch: {
    id: string;
    entity_type: string;
    filename: string;
    status: string;
    revision: number;
    total_rows: number;
    accepted_rows: number;
    duplicate_rows: number;
    rejected_rows: number;
    committed_rows: number;
    predecessor_batch_id: string | null;
    created_at: string;
    reconciliation: {
      lineCount: number;
      acceptedCount: number;
      duplicateCount: number;
      rejectedCount: number;
      totalUnits: number;
      valueByCurrency: Record<string, number>;
    };
  };
  rows: Array<{
    id: string;
    row_number: number;
    status: string;
    error_message: string | null;
    source_key: string | null;
    raw: Record<string, string>;
  }>;
}

export function ImportsPage({ user }: { user: SessionUser }) {
  const [templates, setTemplates] = useState<Record<string, TemplateInfo>>({});
  const [entityType, setEntityType] = useState('purchase_orders');
  const [filename, setFilename] = useState('purchase_orders_upload.csv');
  const [csvText, setCsvText] = useState('');
  const [batches, setBatches] = useState<Array<BatchDetail['batch']>>([]);
  const [selected, setSelected] = useState<BatchDetail | null>(null);
  const [predecessorId, setPredecessorId] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [tplRes, listRes] = await Promise.all([
        apiRequest<{ templates: Record<string, TemplateInfo> }>('/imports/templates'),
        apiRequest<{ items: Array<BatchDetail['batch']> }>('/imports'),
      ]);
      setTemplates(tplRes.templates);
      setBatches(listRes.items);
      if (!csvText && tplRes.templates[entityType]) {
        setCsvText(tplRes.templates[entityType].sampleCsv);
      }
      if (listRes.items[0] && !selected) {
        const det = await apiRequest<BatchDetail>(`/imports/${listRes.items[0].id}`);
        setSelected(det);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleEntityChange = (nextType: string) => {
    setEntityType(nextType);
    setFilename(`${nextType}_upload.csv`);
    if (templates[nextType]) {
      setCsvText(templates[nextType].sampleCsv);
    }
    setPredecessorId(undefined);
  };

  const handlePreview = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<BatchDetail>('/imports', {
        method: 'POST',
        body: JSON.stringify({
          entityType,
          filename,
          csvText,
          predecessorBatchId: predecessorId,
        }),
      });
      setSelected(res);
      setPredecessorId(undefined);
      setMsg(
        `Previewed ${res.batch.total_rows} row(s): ${res.batch.accepted_rows} accepted, ${res.batch.duplicate_rows} duplicate, ${res.batch.rejected_rows} rejected.`
      );
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const res = await apiRequest<BatchDetail>(`/imports/${selected.batch.id}/commit`, {
        method: 'POST',
        idempotencyKey: `imp-commit-${selected.batch.id}-r${selected.batch.revision}`,
        body: JSON.stringify({ expectedRevision: selected.batch.revision }),
      });
      setSelected(res);
      setMsg(`Committed ${res.batch.committed_rows} valid row(s).`);
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const prepareReplay = () => {
    if (!selected) return;
    const rejectedRows = selected.rows.filter((r) => r.status === 'REJECTED');
    if (rejectedRows.length === 0) return;
    const headers = Object.keys(rejectedRows[0].raw);
    const lines = [headers.join(','), ...rejectedRows.map((r) => headers.map((h) => r.raw[h] ?? '').join(','))];
    setEntityType(selected.batch.entity_type);
    setFilename(`replay_${selected.batch.filename}`);
    setCsvText(lines.join('\n'));
    setPredecessorId(selected.batch.id);
    setMsg('Rejected rows loaded into editor for correction and replay linked to predecessor batch.');
  };

  if (loading && Object.keys(templates).length === 0) return <LoadingState />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} onRetry={load} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <div className="two-col">
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">CSV Data Import &amp; Validation</h2>
              <p className="card-subtitle">
                Load master products/suppliers first, then opening stock &amp; POs, then receipts/shipments/demand.
              </p>
            </div>
          </div>

          {!user.capabilities.includes('imports:write') ? (
            <div className="banner banner-info">
              Read-only view: only Platform Admins can upload and commit CSV import batches.
            </div>
          ) : (
            <form onSubmit={handlePreview} className="form-grid">
              <div className="two-col">
                <div className="field">
                  <label>Entity Contract</label>
                  <select className="select" value={entityType} onChange={(e) => handleEntityChange(e.target.value)}>
                    {Object.keys(templates).map((k) => (
                      <option key={k} value={k}>{k}.csv</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Batch Filename</label>
                  <input className="input" value={filename} onChange={(e) => setFilename(e.target.value)} />
                </div>
              </div>

              {templates[entityType] && (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', background: 'var(--bg-canvas)', padding: 8, borderRadius: 6 }}>
                  <div>{templates[entityType].description}</div>
                  <div className="mono" style={{ marginTop: 3 }}>
                    Required columns: {templates[entityType].requiredColumns.join(', ')}
                  </div>
                </div>
              )}

              <div className="field">
                <label>CSV Content (or upload .csv file)</label>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setFilename(file.name);
                    file.text().then(setCsvText);
                  }}
                />
                <textarea
                  className="textarea mono"
                  rows={7}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                />
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {busy ? 'Validating...' : predecessorId ? 'Validate Replay Batch' : 'Upload & Preview Validation'}
                </button>
                {templates[entityType] && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setCsvText(templates[entityType].sampleCsv)}
                  >
                    Reset Template Sample
                  </button>
                )}
              </div>
            </form>
          )}
        </section>

        <section className="card">
          <h2 className="card-title" style={{ marginBottom: 10 }}>Import Batches</h2>
          {batches.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>No import batches uploaded yet.</div>
          ) : (
            <div className="table-wrap" style={{ maxHeight: 330 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>File &amp; Contract</th>
                    <th>Status</th>
                    <th className="num">Accepted</th>
                    <th className="num">Dup</th>
                    <th className="num">Rejected</th>
                    <th className="num">Committed</th>
                  </tr>
                </thead>
                <tbody>
                  {batches.map((b) => (
                    <tr
                      key={b.id}
                      className={`clickable ${selected?.batch.id === b.id ? 'selected' : ''}`}
                      onClick={() => apiRequest<BatchDetail>(`/imports/${b.id}`).then(setSelected)}
                    >
                      <td>
                        <div style={{ fontWeight: 600 }}>{b.filename}</div>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {b.entity_type} · {formatDateTimeIst(b.created_at)}
                        </div>
                      </td>
                      <td><StatusBadge status={b.status} /></td>
                      <td className="num">{b.accepted_rows}</td>
                      <td className="num">{b.duplicate_rows}</td>
                      <td className="num" style={{ color: b.rejected_rows > 0 ? 'var(--crit-text)' : 'inherit' }}>{b.rejected_rows}</td>
                      <td className="num">{b.committed_rows}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {selected && (
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                Batch Preview &amp; Reconciliation: {selected.batch.filename} <StatusBadge status={selected.batch.status} />
              </h2>
              <p className="card-subtitle">
                Lines: {selected.batch.reconciliation?.lineCount} · Units: {selected.batch.reconciliation?.totalUnits} ·
                Value: {JSON.stringify(selected.batch.reconciliation?.valueByCurrency ?? {})}
                {selected.batch.predecessor_batch_id ? ` · Replay of ${selected.batch.predecessor_batch_id.slice(0, 8)}` : ''}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {selected.batch.rejected_rows > 0 && user.capabilities.includes('imports:write') && (
                <button type="button" className="btn" onClick={prepareReplay}>
                  Load Rejected Rows for Corrected Replay
                </button>
              )}
              {selected.batch.status === 'PREVIEWED' && selected.batch.accepted_rows > 0 && user.capabilities.includes('imports:write') && (
                <button type="button" className="btn btn-primary" disabled={busy} onClick={handleCommit}>
                  Commit {selected.batch.accepted_rows} Accepted Row(s)
                </button>
              )}
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Row #</th>
                  <th>Status</th>
                  <th>Source Key</th>
                  <th>Validation Error</th>
                  <th>Raw Payload</th>
                </tr>
              </thead>
              <tbody>
                {selected.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">{r.row_number}</td>
                    <td><StatusBadge status={r.status} /></td>
                    <td className="mono">{r.source_key ?? '—'}</td>
                    <td style={{ color: r.error_message ? 'var(--crit-text)' : 'var(--text-muted)' }}>
                      {r.error_message ?? 'Valid'}
                    </td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{JSON.stringify(r.raw)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
