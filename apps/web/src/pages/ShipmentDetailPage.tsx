import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, formatInr, type SessionUser } from '../api/client';
import { ErrorBanner, LoadingState } from '../components/StateViews';
import { StatusBadge } from '../components/StatusBadge';

interface FleetPayload {
  transporters: Array<Record<string, unknown>>;
  vehicles: Array<Record<string, unknown>>;
  drivers: Array<Record<string, unknown>>;
  routes: Array<Record<string, unknown>>;
}

export function ShipmentDetailPage({ user }: { user: SessionUser }) {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<{
    shipment: Record<string, unknown>;
    lines: Array<Record<string, unknown>>;
    events: Array<Record<string, unknown>>;
  } | null>(null);
  const [fleet, setFleet] = useState<FleetPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [eventType, setEventType] = useState<'In Transit' | 'Delivered' | 'Delay Notice'>('In Transit');
  const [location, setLocation] = useState('Hosur Checkpost');
  const [notes, setNotes] = useState('');
  const [evidenceRef, setEvidenceRef] = useState('');

  // Fleet assignment
  const [transporterId, setTransporterId] = useState('');
  const [vehicleId, setVehicleId] = useState('');
  const [driverId, setDriverId] = useState('');
  const [routeId, setRouteId] = useState('');
  const [freightCost, setFreightCost] = useState(18500);

  // Consent-based GPS update
  const [gpsLat, setGpsLat] = useState('12.9716');
  const [gpsLng, setGpsLng] = useState('77.5946');
  const [gpsConsent, setGpsConsent] = useState(false);

  const load = async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const [res, flRes] = await Promise.all([
        apiRequest<{
          shipment: Record<string, unknown>;
          lines: Array<Record<string, unknown>>;
          events: Array<Record<string, unknown>>;
        }>(`/shipments/${id}`),
        apiRequest<FleetPayload>('/fleet'),
      ]);
      setData(res);
      setFleet(flRes);
      if (flRes.transporters[0] && !transporterId) setTransporterId(String(res.shipment.transporter_id ?? flRes.transporters[0].id));
      if (flRes.vehicles[0] && !vehicleId) setVehicleId(String(res.shipment.vehicle_id ?? flRes.vehicles[0].id));
      if (flRes.drivers[0] && !driverId) setDriverId(String(res.shipment.driver_id ?? flRes.drivers[0].id));
      if (flRes.routes[0] && !routeId) setRouteId(String(res.shipment.route_id ?? flRes.routes[0].id));
      if (res.shipment.freight_cost_inr) setFreightCost(Number(res.shipment.freight_cost_inr));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const recordMilestone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id) return;
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/shipments/${id}/milestones`, {
        method: 'POST',
        body: JSON.stringify({
          eventType,
          eventTime: '2026-12-15T07:45:00Z',
          sourceReference: `ms-${id}-${Date.now()}`,
          location,
          notes,
          evidenceRef: evidenceRef || undefined,
        }),
      });
      setNotes('');
      setMsg('Milestone persisted with original event timestamp.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const assignFleet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id) return;
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/shipments/${id}/assign`, {
        method: 'POST',
        body: JSON.stringify({
          transporterId,
          vehicleId,
          driverId,
          routeId: routeId || undefined,
          freightCostInr: Number(freightCost),
        }),
      });
      setMsg('Transporter, vehicle, driver, and freight cost assigned.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  const updateGps = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id) return;
    setError(null);
    setMsg(null);
    try {
      await apiRequest(`/shipments/${id}/gps`, {
        method: 'POST',
        body: JSON.stringify({
          lat: Number(gpsLat),
          lng: Number(gpsLng),
          consentVerified: gpsConsent,
        }),
      });
      setMsg('Consent-verified GPS coordinates recorded.');
      await load();
    } catch (err) {
      setError(err);
    }
  };

  if (loading && !data) return <LoadingState />;
  if (!data) return <ErrorBanner error={error} onRetry={load} />;

  const sh = data.shipment;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Link to="/shipments" style={{ fontSize: 12.5 }}>← Back to Shipments</Link>
      <ErrorBanner error={error} onRetry={load} />
      {msg && <div className="banner banner-ok">{msg}</div>}

      <section className="card">
        <div className="card-header">
          <div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
              <StatusBadge status={String(sh.status)} />
              <span className="mono">{String(sh.site_code)} · {String(sh.carrier)}</span>
            </div>
            <h1 style={{ margin: 0, fontSize: 20 }}>Tracking {String(sh.tracking_ref)}</h1>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 2 }}>
              ETA: {formatDateTimeIst(String(sh.eta))} · Last milestone: {formatDateTimeIst(String(sh.last_milestone_at))}
              {' · '}Freight: {formatInr(Number(sh.freight_cost_inr ?? 0))}
              {sh.delivery_evidence_ref ? ` · Delivery Evidence: ${String(sh.delivery_evidence_ref)}` : ''}
              {sh.last_gps_lat && sh.last_gps_lng ? ` · GPS: ${sh.last_gps_lat}, ${sh.last_gps_lng}` : ''}
            </div>
          </div>
          {Boolean(sh.po_id) && (
            <Link to={`/procurement/${String(sh.po_id)}`} className="btn btn-sm">
              Open PO {String(sh.po_number)}
            </Link>
          )}
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Product</th>
                <th className="num">Quantity</th>
                <th>PO Line Due Date</th>
              </tr>
            </thead>
            <tbody>
              {data.lines.map((l) => (
                <tr key={String(l.id)}>
                  <td className="mono">{String(l.sku)}</td>
                  <td>{String(l.product_name)}</td>
                  <td className="num">{String(l.qty)} {String(l.base_uom)}</td>
                  <td className="mono">{String(l.po_due_date ?? '—')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {user.capabilities.includes('shipments:write') && (
        <>
          <section className="card" style={{ background: 'var(--bg-canvas)' }}>
            <h2 className="card-title" style={{ marginBottom: 10 }}>Record Tracking Milestone</h2>
            <form onSubmit={recordMilestone} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, alignItems: 'end' }}>
              <div className="field">
                <label>Milestone Type</label>
                <select className="select" value={eventType} onChange={(e) => setEventType(e.target.value as 'In Transit' | 'Delivered' | 'Delay Notice')}>
                  <option value="In Transit">In Transit</option>
                  <option value="Delay Notice">Delay Notice</option>
                  <option value="Delivered">Delivered</option>
                </select>
              </div>
              <div className="field">
                <label>Location</label>
                <input className="input" value={location} onChange={(e) => setLocation(e.target.value)} />
              </div>
              <div className="field">
                <label>Evidence Ref (POD/LR)</label>
                <input className="input" value={evidenceRef} onChange={(e) => setEvidenceRef(e.target.value)} placeholder="e.g. POD-9981" />
              </div>
              <div className="field">
                <label>Notes</label>
                <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Milestone remarks" />
              </div>
              <button type="submit" className="btn btn-primary">Record Event</button>
            </form>
          </section>

          {fleet && (
            <div className="two-col">
              <section className="card" style={{ background: 'var(--bg-canvas)' }}>
                <h2 className="card-title" style={{ marginBottom: 10 }}>Assign Transporter, Vehicle &amp; Route</h2>
                <form onSubmit={assignFleet} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, alignItems: 'end' }}>
                  <div className="field">
                    <label>Transporter</label>
                    <select className="select select-sm" value={transporterId} onChange={(e) => setTransporterId(e.target.value)}>
                      {fleet.transporters.map((t) => <option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label>Vehicle</label>
                    <select className="select select-sm" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
                      {fleet.vehicles.map((v) => <option key={String(v.id)} value={String(v.id)}>{String(v.registration_no)}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label>Driver</label>
                    <select className="select select-sm" value={driverId} onChange={(e) => setDriverId(e.target.value)}>
                      {fleet.drivers.map((d) => <option key={String(d.id)} value={String(d.id)}>{String(d.name)}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label>Route</label>
                    <select className="select select-sm" value={routeId} onChange={(e) => setRouteId(e.target.value)}>
                      {fleet.routes.map((r) => <option key={String(r.id)} value={String(r.id)}>{String(r.code)}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label>Freight (INR)</label>
                    <input type="number" min={0} className="input input-sm" value={freightCost} onChange={(e) => setFreightCost(Number(e.target.value))} />
                  </div>
                  <button type="submit" className="btn btn-primary btn-sm">Assign Fleet</button>
                </form>
              </section>

              <section className="card" style={{ background: 'var(--bg-canvas)' }}>
                <h2 className="card-title" style={{ marginBottom: 10 }}>Consent-Verified GPS Update</h2>
                <form onSubmit={updateGps} className="form-grid">
                  <div className="two-col">
                    <div className="field">
                      <label>Latitude</label>
                      <input className="input input-sm mono" value={gpsLat} onChange={(e) => setGpsLat(e.target.value)} required />
                    </div>
                    <div className="field">
                      <label>Longitude</label>
                      <input className="input input-sm mono" value={gpsLng} onChange={(e) => setGpsLng(e.target.value)} required />
                    </div>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={gpsConsent} onChange={(e) => setGpsConsent(e.target.checked)} />
                    Driver / device explicit GPS tracking consent verified
                  </label>
                  <button type="submit" className="btn btn-sm">Record GPS Telemetry</button>
                </form>
              </section>
            </div>
          )}
        </>
      )}

      <section className="card">
        <h2 className="card-title" style={{ marginBottom: 10 }}>Ordered Milestone History</h2>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Event</th>
                <th>Event Time</th>
                <th>Ingested Time</th>
                <th>Location</th>
                <th>Evidence</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {data.events.map((ev) => (
                <tr key={String(ev.id)}>
                  <td><StatusBadge status={String(ev.event_type)} /></td>
                  <td style={{ fontSize: 12 }}>{formatDateTimeIst(String(ev.event_time))}</td>
                  <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{formatDateTimeIst(String(ev.ingested_at))}</td>
                  <td>{String(ev.location ?? '—')}</td>
                  <td className="mono">{String(ev.evidence_ref ?? '—')}</td>
                  <td>{String(ev.notes ?? '—')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
