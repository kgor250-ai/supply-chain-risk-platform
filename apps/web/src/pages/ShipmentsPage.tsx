import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest, formatDateTimeIst, formatInr } from '../api/client';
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

export function ShipmentsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<'shipments' | 'fleet'>('shipments');
  const [items, setItems] = useState<ShipmentRow[]>([]);
  const [fleet, setFleet] = useState<FleetPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const siteId = searchParams.get('site_id') ?? 'all';
  const status = searchParams.get('status') ?? 'all';
  const search = searchParams.get('search') ?? '';

  useEffect(() => {
    setLoading(true);
    const qs = new URLSearchParams();
    if (siteId !== 'all') qs.set('site_id', siteId);
    if (status !== 'all') qs.set('status', status);
    if (search.trim()) qs.set('search', search.trim());
    Promise.all([
      apiRequest<{ items: ShipmentRow[] }>(`/shipments?${qs.toString()}`),
      apiRequest<FleetPayload>('/fleet'),
    ])
      .then(([sRes, fRes]) => {
        setItems(sRes.items);
        setFleet(fRes);
      })
      .catch(setError)
      .finally(() => setLoading(false));
  }, [siteId, status, search]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ErrorBanner error={error} />
      <div className="card">
        <div className="card-header">
          <div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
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
          {tab === 'shipments' && (
            <div className="filter-row">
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
            </div>
          )}
        </div>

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
                      {fleet.vehicles.map((v) => (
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
                      {fleet.drivers.map((d) => (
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
                    {fleet.routes.map((r) => (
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
