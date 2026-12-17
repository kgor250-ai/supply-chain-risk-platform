export function SeverityBadge({ severity }: { severity: string }) {
  const cls =
    severity === 'Critical'
      ? 'badge badge-critical'
      : severity === 'High'
        ? 'badge badge-high'
        : severity === 'Medium'
          ? 'badge badge-medium'
          : 'badge badge-low';
  return <span className={cls}>{severity}</span>;
}

export function StatusBadge({ status }: { status: string }) {
  const s = status.toUpperCase();
  let cls = 'badge badge-low';
  if (['CONFIRMED', 'APPROVED', 'PUBLISHED', 'RECEIVED', 'DELIVERED', 'QUALIFIED', 'HEALTHY', 'COMPLETED', 'RESOLVED', 'CLOSED'].includes(s)) {
    cls = 'badge badge-ok';
  } else if (['SUBMITTED', 'ACTION PENDING', 'IN TRANSIT', 'PARTIALLY RECEIVED', 'ACKNOWLEDGED', 'INVESTIGATING'].includes(s)) {
    cls = 'badge badge-teal';
  } else if (['STALE', 'PENDING_AUDIT', 'CONDITIONAL', 'ISSUED', 'DISPATCHED', 'DRAFT'].includes(s)) {
    cls = 'badge badge-high';
  } else if (['REJECTED', 'CANCELLED', 'DISQUALIFIED', 'FAILED', 'DEAD_LETTER'].includes(s)) {
    cls = 'badge badge-critical';
  }
  return <span className={cls}>{status}</span>;
}
