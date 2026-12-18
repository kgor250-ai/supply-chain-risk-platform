import crypto from 'node:crypto';
import type { DbClient } from './client.js';
import { generateIndustrySamplePack } from './samplePack.js';
import { recordAuditEvent } from '../domain/audit.js';

export interface ProvisionOrgParams {
  userId: string;
  email: string;
  fullName: string;
  phone?: string | null;
  jobTitle?: string | null;
  department?: string | null;
  profileImageUrl?: string | null;
  companyName: string;
  orgType?: 'GOVERNMENT_DEPT' | 'CONTRACTOR' | 'SUPPLIER' | 'LOGISTICS';
  industry?: string;
  workspaceMode?: 'CLEAN' | 'SAMPLE_PACK';
  interests?: string[];
}

export async function provisionIsolatedOrganization(
  db: DbClient,
  params: ProvisionOrgParams
): Promise<{ orgId: string; orgCode: string; primarySiteId: string }> {
  const existingMem = await db.queryOne<{ org_id: string }>(
    `SELECT org_id FROM memberships WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`,
    [params.userId]
  );
  if (existingMem) {
    const existingOrg = await db.queryOne<{ org_code: string | null }>('SELECT org_code FROM organizations WHERE id = ?', [
      existingMem.org_id,
    ]);
    const existingSite = await db.queryOne<{ id: string }>(
      'SELECT id FROM sites WHERE org_id = ? ORDER BY is_primary DESC, created_at ASC LIMIT 1',
      [existingMem.org_id]
    );
    return {
      orgId: existingMem.org_id,
      orgCode: existingOrg?.org_code ?? '',
      primarySiteId: existingSite?.id ?? '',
    };
  }

  const companyName = params.companyName.trim() || `${params.fullName.trim() || 'Enterprise'} Workspace`;
  const industry = params.industry?.trim() || 'Manufacturing';
  const workspaceMode = params.workspaceMode === 'SAMPLE_PACK' ? 'SAMPLE_PACK' : 'CLEAN';
  const companyOrgType = params.orgType ?? 'CONTRACTOR';
  const interests = params.interests ?? ['Supply Chain Risk Prediction', 'Inventory Management', 'Procurement Management'];

  const newOrgId = `org-${crypto.randomUUID().slice(0, 12)}`;
  const slugBase = companyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 28);
  const slug = `${slugBase || 'enterprise'}-${newOrgId.slice(-6)}`;
  const orgCode = `ORG-${newOrgId.slice(-6).toUpperCase()}`;
  const primarySiteId = `site-hq-${newOrgId.slice(-8)}`;
  const companyId = crypto.randomUUID();
  const memId = crypto.randomUUID();
  const now = new Date().toISOString();

  await db.transaction(async (tx) => {
    await tx.execute(
      `INSERT INTO organizations (
        id, name, slug, org_code, org_type, industry,
        contact_person, business_email, business_phone, registered_address, country, state, city, pin_code,
        verification_status, onboarding_completed, workspace_mode, default_currency, default_timezone, data_mode, is_demo,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Registered Office', 'India', 'India', 'Bengaluru', '560001', 'Active', 1, ?, 'INR', 'Asia/Kolkata', ?, 0, ?, ?)`,
      [
        newOrgId,
        companyName,
        slug,
        orgCode,
        companyOrgType,
        industry,
        params.fullName,
        params.email,
        params.phone?.trim() || null,
        workspaceMode,
        workspaceMode === 'SAMPLE_PACK' ? 'SAMPLE_PACK' : 'PRODUCTION',
        now,
        now,
      ]
    );

    await tx.execute(
      `INSERT INTO sites (id, org_id, code, name, timezone, site_type, is_primary, active, created_at, updated_at)
       VALUES (?, ?, 'HQ-01', ?, 'Asia/Kolkata', 'PLANT', 1, 1, ?, ?)`,
      [primarySiteId, newOrgId, `${companyName} Primary Hub`, now, now]
    );

    await tx.execute(
      `INSERT INTO risk_thresholds (id, org_id, horizon_days, critical_hours, dwell_hours, stale_feed_hours, updated_by, updated_at)
       VALUES (?, ?, 7, 48, 48, 24, ?, ?)`,
      [crypto.randomUUID(), newOrgId, params.userId, now]
    );

    await tx.execute(
      `INSERT INTO companies (
        id, org_id, name, org_type, gstin, gst_verification_note, registration_number, contact_person, email, phone,
        registered_address, state, city, pin_code, verification_status, verification_notes, is_sample, created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, 'Format validated locally; official GSTN API not configured.', ?, ?, ?, ?, 'Registered Office', 'India', 'Bengaluru', '560001', 'Verified', 'Primary tenant organization', 0, ?, ?)`,
      [
        companyId,
        newOrgId,
        companyName,
        companyOrgType,
        orgCode,
        params.fullName,
        params.email,
        params.phone?.trim() || '+91-0000000000',
        now,
        now,
      ]
    );

    await tx.execute(
      `INSERT INTO organization_verifications (id, org_id, requested_by, status, notes, documents_json, created_at)
       VALUES (?, ?, ?, 'Active', 'Self-service isolated tenant workspace.', '[]', ?)`,
      [crypto.randomUUID(), newOrgId, params.userId, now]
    );

    await tx.execute(
      `INSERT INTO organization_preferences (id, org_id, industry, interests_json, onboarding_step, updated_at)
       VALUES (?, ?, ?, ?, 7, ?)`,
      [crypto.randomUUID(), newOrgId, industry, JSON.stringify(interests), now]
    );

    await tx.execute(
      `UPDATE users
       SET display_name = ?, phone = ?, job_title = ?, department = ?, company_name = ?, profile_image_url = ?,
           is_privileged = 0, onboarding_status = 'COMPLETED', approval_status = 'ACTIVE', updated_at = ?
       WHERE id = ?`,
      [
        params.fullName,
        params.phone?.trim() || null,
        params.jobTitle?.trim() || null,
        params.department?.trim() || null,
        companyName,
        params.profileImageUrl?.trim() || null,
        now,
        params.userId,
      ]
    );

    await tx.execute(
      `INSERT INTO memberships (id, org_id, user_id, role, can_approve, approval_limit_inr, status, company_id, created_at, updated_at)
       VALUES (?, ?, ?, 'platform_admin', 1, 2500000, 'ACTIVE', ?, ?, ?)`,
      [memId, newOrgId, params.userId, companyId, now, now]
    );

    await tx.execute(
      `INSERT INTO site_grants (id, org_id, membership_id, site_id, created_at) VALUES (?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), newOrgId, memId, primarySiteId, now]
    );

    await tx.execute(
      `INSERT INTO user_preferences (id, user_id, interests_json, preferred_site_id, onboarding_draft_json, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?)
       ON CONFLICT (user_id) DO UPDATE SET interests_json = excluded.interests_json, preferred_site_id = excluded.preferred_site_id, onboarding_draft_json = NULL, updated_at = excluded.updated_at`,
      [crypto.randomUUID(), params.userId, JSON.stringify(interests), primarySiteId, now]
    );

    await recordAuditEvent(tx, {
      orgId: newOrgId,
      actorId: params.userId,
      action: 'ORGANIZATION_ONBOARDED',
      entityType: 'organization',
      entityId: newOrgId,
      outcome: 'SUCCESS',
      details: { industry, workspaceMode, orgCode },
    });
  });

  if (workspaceMode === 'SAMPLE_PACK') {
    await generateIndustrySamplePack(db, newOrgId, industry, [primarySiteId], params.userId);
  }

  return { orgId: newOrgId, orgCode, primarySiteId };
}
