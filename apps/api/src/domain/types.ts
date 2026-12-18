export type Role =
  | 'platform_admin'
  | 'planner'
  | 'buyer'
  | 'warehouse_operator'
  | 'logistics_coordinator'
  | 'operations_approver'
  | 'analyst'
  | 'super_admin'
  | 'government'
  | 'contractor'
  | 'supplier'
  | 'logistics_manager';

export type Capability =
  | 'admin:manage'
  | 'orgs:manage'
  | 'orgs:verify'
  | 'projects:manage'
  | 'imports:write'
  | 'products:write'
  | 'suppliers:write'
  | 'pr:write'
  | 'rfq:write'
  | 'quotation:submit'
  | 'po:write'
  | 'po:approve'
  | 'po:acknowledge'
  | 'receipts:post'
  | 'inventory:adjust'
  | 'warehouse:manage'
  | 'shipments:write'
  | 'fleet:manage'
  | 'signals:write'
  | 'planning:edit'
  | 'planning:publish'
  | 'exceptions:manage'
  | 'decisions:propose'
  | 'decisions:approve'
  | 'decisions:execute'
  | 'reports:export'
  | 'assistant:query';

export interface PermissionMatrixRow {
  module: string;
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canApprove: boolean;
  canReject: boolean;
  canAssign: boolean;
  canExport: boolean;
}

export interface UserSessionContext {
  sessionId?: string;
  userId: string;
  email: string;
  displayName: string;
  phone: string | null;
  department: string | null;
  jobTitle: string | null;
  profileImageUrl: string | null;
  companyName: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  pinCode: string | null;
  isDemo: boolean;
  isPrivileged: boolean;
  onboardingStatus: string;
  onboardingRequired: boolean;
  orgId: string;
  orgName: string;
  orgSlug: string;
  orgCode: string | null;
  orgVerificationStatus: string;
  orgIndustry: string | null;
  orgWorkspaceMode: string;
  orgInterests: string[];
  defaultCurrency: string;
  defaultTimezone: string;
  dataMode: string;
  role: Role;
  canApprove: boolean;
  approvalLimitInr: number;
  supplierId: string | null;
  companyId: string | null;
  mfaEnabled: boolean;
  emailVerified: boolean;
  grantedSiteIds: string[];
  grantedSites: Array<{
    id: string;
    code: string;
    name: string;
    timezone: string;
    siteType: string;
  }>;
  capabilities: Capability[];
  permissions: PermissionMatrixRow[];
  csrfToken: string;
}

export class AppError extends Error {
  statusCode: number;
  code: string;
  fieldErrors?: Record<string, string>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    fieldErrors?: Record<string, string>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
