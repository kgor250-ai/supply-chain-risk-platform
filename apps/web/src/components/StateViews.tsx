import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../api/client';

export function LoadingState({ label = 'Loading workspace data...' }: { label?: string }) {
  return (
    <div className="card" role="status" aria-live="polite" style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)' }}>
      {label}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="card" style={{ padding: 32, textAlign: 'center' }}>
      <h3 style={{ margin: '0 0 6px 0', fontSize: 15 }}>{title}</h3>
      <p style={{ margin: '0 0 14px 0', color: 'var(--text-muted)', fontSize: 13 }}>{description}</p>
      {action}
    </div>
  );
}

export function ErrorBanner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : String(error);
  const status = error instanceof ApiError ? error.status : undefined;
  const code = error instanceof ApiError ? error.code : undefined;
  const isAccessError = status === 403 || status === 404;
  return (
    <div className="banner banner-error" role="alert">
      <div>
        <strong>{code ? `[${code}] ` : 'Error: '}</strong>
        {msg}
        {isAccessError && (
          <div style={{ marginTop: 4, fontSize: 12 }}>
            Records outside your permitted organization or site scope are blocked and audited server-side.
          </div>
        )}
      </div>
      <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
        {isAccessError && (
          <Link to="/dashboard" className="btn btn-sm">
            Return to Control Tower
          </Link>
        )}
        {onRetry && !isAccessError && (
          <button type="button" className="btn btn-sm" onClick={onRetry}>
            Reload &amp; Review
          </button>
        )}
      </div>
    </div>
  );
}
