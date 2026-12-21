export interface SiteSummary {
  id: string;
  code: string;
  name: string;
  timezone: string;
  siteType: string;
}

export interface SessionUser {
  sessionId?: string;
  userId: string;
  email: string;
  displayName: string;
  phone?: string | null;
  jobTitle?: string | null;
  department?: string | null;
  profileImageUrl?: string | null;
  companyName?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  pinCode?: string | null;
  isDemo?: boolean;
  isPrivileged?: boolean;
  onboardingStatus?: string;
  onboardingRequired?: boolean;
  orgId: string;
  orgName: string;
  orgSlug: string;
  orgCode?: string | null;
  orgVerificationStatus?: string;
  orgIndustry?: string | null;
  orgWorkspaceMode?: string;
  orgInterests?: string[];
  defaultCurrency: string;
  defaultTimezone: string;
  dataMode: string;
  role: string;
  canApprove: boolean;
  approvalLimitInr: number;
  mfaEnabled?: boolean;
  emailVerified?: boolean;
  permissions?: Array<{
    module: string;
    canView: boolean;
    canCreate: boolean;
    canEdit: boolean;
    canDelete: boolean;
    canApprove: boolean;
    canReject: boolean;
    canAssign: boolean;
    canExport: boolean;
  }>;
  grantedSiteIds: string[];
  grantedSites: SiteSummary[];
  capabilities: string[];
  csrfToken: string;
}

export class ApiError extends Error {
  status: number;
  code: string;
  fieldErrors?: Record<string, string> | null;
  requestId?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    fieldErrors?: Record<string, string> | null,
    requestId?: string
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
    this.requestId = requestId;
  }
}

let currentCsrfToken = '';

export function setCsrfToken(token: string) {
  currentCsrfToken = token;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { idempotencyKey?: string } = {}
): Promise<T> {
  const headers = new Headers(options.headers ?? {});
  const method = (options.method ?? 'GET').toUpperCase();

  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (method !== 'GET' && method !== 'HEAD' && currentCsrfToken) {
    headers.set('X-CSRF-Token', currentCsrfToken);
  }
  if (options.idempotencyKey) {
    headers.set('Idempotency-Key', options.idempotencyKey);
  }

  const res = await fetch(`/api/v1${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 204) {
    return {} as T;
  }

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // non-json response
  }

  if (!res.ok) {
    const fallbackMsg =
      res.status >= 500
        ? `Server error (HTTP ${res.status}). Please retry in a moment.`
        : res.statusText || `Request failed (HTTP ${res.status}).`;
    throw new ApiError(
      res.status,
      String(parsed.code ?? 'HTTP_ERROR'),
      String(parsed.message ?? fallbackMsg),
      (parsed.fieldErrors as Record<string, string> | null) ?? null,
      parsed.requestId as string | undefined
    );
  }

  return parsed as T;
}

export function formatInr(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatDateTimeIst(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return (
      new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(iso)) + ' IST'
    );
  } catch {
    return iso;
  }
}
