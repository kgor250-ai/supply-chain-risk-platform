import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, formatInr, type SessionUser } from '../api/client';
import { EmptyState, ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

interface ShipmentRow {
  id: string;
  site_code: string;
  po_id: string | null;
  po_number: string | null;
  carrier: string;
  tracking_ref: string;
  eta: string;
  status: string;
  freight_cost_inr?: number;
  last_milestone_at: string;
  last_gps_lat?: number | null;
  last_gps_lng?: number | null;
}

interface FleetPayload {
  transporters: Array<Record<string, unknown>>;
  vehicles: Array<Record<string, unknown>>;
  drivers: Array<Record<string, unknown>>;
  routes: Array<Record<string, unknown>>;
}

export function ShipmentsPage({ user }: { user: SessionUser }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<'shipments' | 'fleet'>('shipments');
  const [items, setItems] = useState<ShipmentRow[]>([]);
  const [fleet, setFleet] = useState<FleetPayload | null>(null);
  const [products, setProducts] = useState<Array<{ id: string; sku: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // Create shipment form
  const [createOpen, setCreateOpen] = useState(false);
  const [shSiteId, setShSiteId] = useState(user.grantedSites[0]?.id ?? '');
  const [shCarrier, setShCarrier] = useState('BlueDart Freight');
  const [shTracking, setShTracking] = useState('');
  const [shEta, setShEta] = useState('2026-12-20T14:00:00Z');
  const [shProductId, setShProductId] = useState('');
  const [shQty, setShQty] = useState(25);

  // Add vehicle form
  const [vehOpen, setVehOpen] = useState(false);
  const [vehTransporterId, setVehTransporterId] = useState('');
  const [vehRegNo, setVehRegNo] = useState('');
  const [vehType, setVehType] = useState('14ft Closed Container');
  const [vehCapKg, setVehCapKg] = useState(4500);
  const [fleetSearch, setFleetSearch] = useState('');

  const siteId = searchParams.get('site_id') ?? 'all';
  const status = searchParams.get('status') ?? 'all';
  const search = searchParams.get('search') ?? '';

  const load = async () => {
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams();
    if (siteId !== 'all') qs.set('site_id', siteId);
    if (status !== 'all') qs.set('status', status);
    if (search.trim()) qs.set('search', search.trim());
    try {
      const [sRes, fRes, pRes] = await Promise.all([
        apiRequest<{ items: ShipmentRow[] }>(`/shipments?${qs.toString()}`),
        apiRequest<FleetPayload>('/fleet'),
        apiRequest<{ items: Array<{ id: string; sku: string; name: string }> }>('/products'),
      ]);
      setItems(sRes.items);
      setFleet(fRes);
      setProducts(pRes.items);
      if (!shProductId && pRes.items[0]) setShProductId(pRes.items[0].id);
      if (!vehTransporterId && fRes.transporters[0]) setVehTransporterId(String(fRes.transporters[0].id));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, status, search]);

  const createShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/shipments', {
        method: 'POST',
        body: JSON.stringify({
          siteId: shSiteId,
          carrier: shCarrier,
          trackingRef: shTracking,
          eta: shEta,
          lines: shProductId ? [{ productId: shProductId, qty: Number(shQty) }] : [],
        }),
      });
      setCreateOpen(false);
      setShTracking('');
      setMsg(`Shipment ${shTracking} created.`);
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const addVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/fleet/vehicles', {
        method: 'POST',
        body: JSON.stringify({
          transporterId: vehTransporterId,
          registrationNo: vehRegNo,
          vehicleType: vehType,
          capacityKg: Number(vehCapKg),
        }),
      });
      setVehOpen(false);
      setVehRegNo('');
      setMsg('Vehicle added to fleet.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const fq = fleetSearch.trim().toLowerCase();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} onRetry={load} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <div className="card">
        <div className="card-header">
          <div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <button type="button" className={`btn btn-sm ${tab === 'shipments' ? 'btn-primary' : ''}`} onClick={() => setTab('shipments')}>
                Shipments &amp; Tracking ({items.length})
              </button>
              <button type="button" className={`btn btn-sm ${tab === 'fleet' ? 'btn-primary' : ''}`} onClick={() => setTab('fleet')}>
                Fleet, Drivers &amp; Routes
              </button>
            </div>
            <h2 className="card-title">
              {tab === 'shipments' ? 'Transportation & Shipment Tracking' : 'Transporters, Vehicles, Drivers & Routes'}
            </h2>
            <p className="card-subtitle">
              Track carrier ETAs, freight costs, dwell alerts, and consent-verified GPS updates (no simulated live coordinates).
            </p>
          </div>
          <div className="filter-row">
            {tab === 'shipments' ? (
              <>
                <input
                  className="input input-sm"
                  placeholder="Tracking ref, carrier, or PO..."
                  value={search}
                  onChange={(e) => {
                    const next = new URLSearchParams(searchParams);
                    if (e.target.value) next.set('search', e.target.value);
                    else next.delete('search');
                    setSearchParams(next, { replace: true });
                  }}
                />
                <select
                  className="select select-sm"
                  value={status}
                  onChange={(e) => {
                    const next = new URLSearchParams(searchParams);
                    if (e.target.value === 'all') next.delete('status');
                    else next.set('status', e.target.value);
                    setSearchParams(next, { replace: true });
                  }}
                >
                  <option value="all">All Statuses</option>
                  <option value="Created">Created</option>
                  <option value="Assigned">Assigned</option>
                  <option value="Planned">Planned</option>
                  <option value="Dispatched">Dispatched</option>
                  <option value="In Transit">In Transit</option>
                  <option value="Delayed">Delayed</option>
                  <option value="Delivered">Delivered</option>
                  <option value="Cancelled">Cancelled</option>
                </select>
                {(search || status !== 'all') && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const next = new URLSearchParams();
                      if (siteId !== 'all') next.set('site_id', siteId);
                      setSearchParams(next, { replace: true });
                    }}
                  >
                    Clear
                  </button>
                )}
                {user.capabilities.includes('shipments:write') && (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setCreateOpen((o) => !o)}>
                    {createOpen ? 'Cancel' : '+ Create Shipment'}
                  </button>
                )}
              </>
            ) : (
              <>
                <input className="input input-sm" placeholder="Search vehicle, driver, route..." value={fleetSearch} onChange={(e) => setFleetSearch(e.target.value)} />
                {fleetSearch && <button type="button" className="btn btn-sm" onClick={() => setFleetSearch('')}>Clear</button>}
                {user.capabilities.includes('fleet:manage') && (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setVehOpen((o) => !o)}>
                    {vehOpen ? 'Cancel' : '+ Add Vehicle'}
                  </button>
                )}
              </>
            )}
            <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
          </div>
        </div>

        {createOpen && tab === 'shipments' && (
          <form onSubmit={createShipment} className="card" style={{ background: 'var(--bg-canvas)', marginBottom: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, alignItems: 'end' }}>
            <div className="field">
              <label>Destination Site *</label>
              <select className="select select-sm" value={shSiteId} onChange={(e) => setShSiteId(e.target.value)}>
                {user.grantedSites.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
              </select>
            </div>
            <div className="field"><label>Carrier *</label><input className="input input-sm" value={shCarrier} onChange={(e) => setShCarrier(e.target.value)} required /></div>
            <div className="field"><label>Tracking Ref *</label><input className="input input-sm mono" value={shTracking} onChange={(e) => setShTracking(e.target.value)} placeholder="TRK-BLR-2026-88" required /></div>
            <div className="field">
              <label>Product SKU</label>
              <select className="select select-sm" value={shProductId} onChange={(e) => setShProductId(e.target.value)}>
                {products.map((p) => <option key={p.id} value={p.id}>{p.sku}</option>)}
              </select>
            </div>
            <div className="field"><label>Qty</label><input type="number" min={1} className="input input-sm" value={shQty} onChange={(e) => setShQty(Number(e.target.value))} /></div>
            <div className="field"><label>ETA (ISO)</label><input className="input input-sm mono" value={shEta} onChange={(e) => setShEta(e.target.value)} required /></div>
            <button type="submit" className="btn btn-primary btn-sm">Create Shipment</button>
          </form>
        )}

        {vehOpen && tab === 'fleet' && fleet && (
          <form onSubmit={addVehicle} className="card" style={{ background: 'var(--bg-canvas)', marginBottom: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, alignItems: 'end' }}>
            <div className="field">
              <label>Transporter *</label>
              <select className="select select-sm" value={vehTransporterId} onChange={(e) => setVehTransporterId(e.target.value)}>
                {fleet.transporters.map((t) => <option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}
              </select>
            </div>
            <div className="field"><label>Registration No *</label><input className="input input-sm mono" value={vehRegNo} onChange={(e) => setVehRegNo(e.target.value)} placeholder="KA-01-XX-9900" required /></div>
            <div className="field"><label>Vehicle Type *</label><input className="input input-sm" value={vehType} onChange={(e) => setVehType(e.target.value)} required /></div>
            <div className="field"><label>Capacity (kg)</label><input type="number" min={100} className="input input-sm" value={vehCapKg} onChange={(e) => setVehCapKg(Number(e.target.value))} /></div>
            <button type="submit" className="btn btn-primary btn-sm">Add Vehicle</button>
          </form>
        )}

        {loading ? (
          <LoadingState />
        ) : tab === 'shipments' ? (
          items.length === 0 ? (
            <EmptyState title="No shipments match filters" description="Try clearing the status or search filters." />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Tracking Ref</th>
                    <th>Carrier</th>
                    <th>Site</th>
                    <th>Linked PO</th>
                    <th className="num">Freight Cost</th>
                    <th>ETA</th>
                    <th>GPS Telemetry</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((sh) => (
                    <tr key={sh.id}>
                      <td>
                        <Link to={`/shipments/${sh.id}`} className="mono" style={{ fontWeight: 600 }}>
                          {sh.tracking_ref}
                        </Link>
                      </td>
                      <td>{sh.carrier}</td>
                      <td className="mono">{sh.site_code}</td>
                      <td>
                        {sh.po_id ? (
                          <Link to={`/procurement/${sh.po_id}`} className="mono">{sh.po_number}</Link>
                        ) : '—'}
                      </td>
                      <td className="num">{formatInr(sh.freight_cost_inr ?? 0)}</td>
                      <td style={{ fontSize: 12 }}>{formatDateTimeIst(sh.eta)}</td>
                      <td style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {sh.last_gps_lat && sh.last_gps_lng ? `${sh.last_gps_lat}, ${sh.last_gps_lng}` : 'Awaiting driver consent'}
                      </td>
                      <td><StatusBadge status={sh.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : fleet ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="two-col">
              <div>
                <h3 style={{ fontSize: 14, margin: '0 0 8px 0' }}>Vehicles ({fleet.vehicles.length})</h3>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead><tr><th>Reg No</th><th>Type</th><th>Carrier</th><th className="num">Capacity</th><th>Status</th></tr></thead>
                    <tbody>
                      {fleet.vehicles
                        .filter((v) => !fq || `${v.registration_no} ${v.vehicle_type} ${v.transporter_name}`.toLowerCase().includes(fq))
                        .map((v) => (
                          <tr key={String(v.id)}>
                            <td className="mono">{String(v.registration_no)}</td>
                            <td>{String(v.vehicle_type)}</td>
                            <td>{String(v.transporter_name)}</td>
                            <td className="num">{String(v.capacity_kg)} kg</td>
                            <td><StatusBadge status={String(v.status)} /></td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div>
                <h3 style={{ fontSize: 14, margin: '0 0 8px 0' }}>Drivers ({fleet.drivers.length})</h3>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead><tr><th>Driver</th><th>License</th><th>Carrier</th><th>Phone</th><th>Status</th></tr></thead>
                    <tbody>
                      {fleet.drivers
                        .filter((d) => !fq || `${d.name} ${d.license_no} ${d.transporter_name}`.toLowerCase().includes(fq))
                        .map((d) => (
                          <tr key={String(d.id)}>
                            <td style={{ fontWeight: 600 }}>{String(d.name)}</td>
                            <td className="mono" style={{ fontSize: 11.5 }}>{String(d.license_no)}</td>
                            <td>{String(d.transporter_name)}</td>
                            <td className="mono">{String(d.phone)}</td>
                            <td><StatusBadge status={String(d.status)} /></td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            <div>
              <h3 style={{ fontSize: 14, margin: '0 0 8px 0' }}>Approved Freight Routes</h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>Code</th><th>Origin</th><th>Destination</th><th className="num">Distance</th><th className="num">Est. Transit</th><th className="num">Base Freight</th></tr></thead>
                  <tbody>
                    {fleet.routes
                      .filter((r) => !fq || `${r.code} ${r.origin_name} ${r.destination_name}`.toLowerCase().includes(fq))
                      .map((r) => (
                        <tr key={String(r.id)}>
                          <td className="mono">{String(r.code)}</td>
                          <td>{String(r.origin_name)}</td>
                          <td>{String(r.destination_name)}</td>
                          <td className="num">{String(r.distance_km)} km</td>
                          <td className="num">{String(r.estimated_hours)} h</td>
                          <td className="num">{formatInr(Number(r.base_freight_inr))}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
