import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { authenticateRequest, authenticateSessionOnly, requireCapability, requireCsrf } from '../auth/rbac.js';
import { createDbSession, loadSessionContext, SESSION_COOKIE_NAME } from '../auth/session.js';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';
import { generateIndustrySamplePack } from '../db/samplePack.js';
import { recordAuditEvent } from '../domain/audit.js';
import { AppError } from '../domain/types.js';

export const SUPPORTED_INDUSTRIES = [
  'Manufacturing',
  'Infrastructure and Construction',
  'Engineering and EPC',
  'Automotive',
  'Electronics',
  'Logistics and Transportation',
  'Retail and Distribution',
  'Government and Public Sector',
  'Pharmaceuticals',
  'Agriculture',
  'Other',
];

export const BUSINESS_INTERESTS = [
  'Supplier Management',
  'Procurement Management',
  'Inventory Management',
  'Warehouse Management',
  'Transportation and Logistics',
  'Demand Forecasting',
  'Supply Chain Risk Prediction',
  'Cost Optimization',
  'AI Decision Support',
  'Reports and Analytics',
];

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export function registerOnboardingRoutes(app: FastifyInstance, db: DbClient) {
  app.get('/api/v1/onboarding/state', async (req) => {
    const ctx = await authenticateSessionOnly(db, req);
    const pref = await db.queryOne<{ onboarding_draft_json: string | null; interests_json: string }>(
      'SELECT onboarding_draft_json, interests_json FROM user_preferences WHERE user_id = ?',
      [ctx.userId]
    );
    return {
      user: ctx,
      draft: pref?.onboarding_draft_json ? JSON.parse(pref.onboarding_draft_json) : null,
      industries: SUPPORTED_INDUSTRIES,
      interests: BUSINESS_INTERESTS,
      organizationTypes: ['CONTRACTOR', 'MANUFACTURER', 'SUPPLIER', 'LOGISTICS', 'RETAIL', 'GOVERNMENT_DEPT'],
    };
  });

  app.post('/api/v1/onboarding/draft', async (req) => {
    const ctx = await authenticateSessionOnly(db, req);
    requireCsrf(req, ctx);
    const body = (req.body ?? {}) as { step?: number; draft?: Record<string, unknown> };
    const now = new Date().toISOString();

    const pInfo = (body.draft?.personalInfo ?? {}) as Record<string, string>;
    if (pInfo.fullName?.trim() && pInfo.fullName.trim().length >= 2) {
      await db.execute(
        `UPDATE users SET display_name = ?, phone = COALESCE(?, phone), job_title = COALESCE(?, job_title), department = COALESCE(?, department), updated_at = ? WHERE id = ?`,
        [
          pInfo.fullName.trim(),
          pInfo.phone?.trim() || null,
          pInfo.jobTitle?.trim() || null,
          pInfo.department?.trim() || null,
          now,
          ctx.userId,
        ]
      );
    }

    const existing = await db.queryOne<{ id: string }>('SELECT id FROM user_preferences WHERE user_id = ?', [ctx.userId]);
    const serialized = JSON.stringify({ step: body.step ?? 1, ...(body.draft ?? {}) });
    const interests = Array.isArray(body.draft?.interests) ? JSON.stringify(body.draft?.interests) : '[]';

    if (existing) {
      await db.execute(
        'UPDATE user_preferences SET onboarding_draft_json = ?, interests_json = ?, updated_at = ? WHERE user_id = ?',
        [serialized, interests, now, ctx.userId]
      );
    } else {
      await db.execute(
        `INSERT INTO user_preferences (id, user_id, interests_json, onboarding_draft_json, updated_at) VALUES (?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), ctx.userId, interests, serialized, now]
      );
    }

    return { saved: true, updatedAt: now };
  });

  app.post('/api/v1/onboarding/submit', async (req, reply) => {
    const ctx = await authenticateSessionOnly(db, req);
    requireCsrf(req, ctx);
    if (!ctx.onboardingRequired && ctx.orgId) {
      throw new AppError(409, 'ALREADY_ONBOARDED', 'Account already belongs to an organization.');
    }

    const body = (req.body ?? {}) as {
      personalInfo?: {
        fullName?: string;
        phone?: string;
        jobTitle?: string;
        department?: string;
        profileImageUrl?: string;
      };
      orgAction?: 'CREATE' | 'JOIN';
      inviteCode?: string;
      companyProfile?: {
        companyName?: string;
        orgType?: string;
        gstin?: string;
        registrationNumber?: string;
        companySize?: string;
        employeeCount?: number;
        contactPerson?: string;
        businessEmail?: string;
        businessPhone?: string;
        website?: string;
        registeredAddress?: string;
        country?: string;
        state?: string;
        city?: string;
        pinCode?: string;
        branches?: string[];
        activeProjectsCount?: number;
        documents?: Array<{ docType: string; filename: string }>;
      };
      industry?: string;
      interests?: string[];
      workspaceMode?: 'CLEAN' | 'SAMPLE_PACK';
    };

    const pInfo = body.personalInfo ?? {};
    const fullName = pInfo.fullName?.trim() || ctx.displayName;
    if (!fullName || fullName.length < 2) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Full name must be at least 2 characters.', {
        fullName: 'Full name is required.',
      });
    }
    const orgAction = body.orgAction ?? 'CREATE';
    const now = new Date().toISOString();

    if (orgAction === 'JOIN') {
      const code = body.inviteCode?.trim().toUpperCase();
      if (!code) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Valid invitation or organization code is required to join.', {
          inviteCode: 'Invitation code is required.',
        });
      }

      const invite = await db.queryOne<{
        id: string;
        org_id: string;
        email: string | null;
        role: string;
        site_ids_json: string;
        status: string;
        expires_at: string;
      }>('SELECT * FROM organization_invitations WHERE UPPER(invite_code) = ?', [code]);

      if (!invite || invite.status !== 'ACTIVE' || invite.expires_at < now) {
        throw new AppError(404, 'INVALID_INVITE', 'Invitation code is invalid or expired.');
      }
      if (invite.email && invite.email.toLowerCase() !== ctx.email.toLowerCase()) {
        throw new AppError(403, 'INVITE_EMAIL_MISMATCH', 'This invitation code was issued for a different email address.');
      }

      const siteIds = JSON.parse(invite.site_ids_json || '[]') as string[];
      let grantSites = siteIds;
      if (grantSites.length === 0) {
        const defaultSite = await db.queryOne<{ id: string }>(
          'SELECT id FROM sites WHERE org_id = ? AND active = 1 ORDER BY is_primary DESC, created_at ASC LIMIT 1',
          [invite.org_id]
        );
        if (defaultSite) grantSites = [defaultSite.id];
      }

      const memId = crypto.randomUUID();
      await db.transaction(async (tx) => {
        await tx.execute(
          `UPDATE users
           SET display_name = ?, phone = ?, job_title = ?, department = ?, profile_image_url = ?,
               onboarding_status = 'COMPLETED', approval_status = 'PENDING_APPROVAL', updated_at = ?
           WHERE id = ?`,
          [
            fullName,
            pInfo.phone?.trim() || null,
            pInfo.jobTitle?.trim() || null,
            pInfo.department?.trim() || null,
            pInfo.profileImageUrl?.trim() || null,
            now,
            ctx.userId,
          ]
        );

        await tx.execute(
          `INSERT INTO memberships (id, org_id, user_id, role, can_approve, approval_limit_inr, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 0, 0, 'PENDING_APPROVAL', ?, ?)`,
          [memId, invite.org_id, ctx.userId, invite.role, now, now]
        );

        for (const sId of grantSites) {
          await tx.execute(
            `INSERT INTO site_grants (id, org_id, membership_id, site_id, created_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT DO NOTHING`,
            [crypto.randomUUID(), invite.org_id, memId, sId, now]
          );
        }

        await tx.execute(
          `UPDATE organization_invitations SET status = 'USED', accepted_by = ?, accepted_at = ? WHERE id = ?`,
          [ctx.userId, now, invite.id]
        );

        await recordAuditEvent(tx, {
          orgId: invite.org_id,
          actorId: ctx.userId,
          action: 'MEMBERSHIP_JOIN_REQUESTED',
          entityType: 'membership',
          entityId: memId,
          outcome: 'SUCCESS',
          details: { inviteCode: code, requestedRole: invite.role },
        });
      });

      // Clear session or keep onboarding state showing Pending Approval
      const rotated = await createDbSession(db, {
        userId: ctx.userId,
        orgId: invite.org_id,
        ipAddress: req.ip ?? 'local',
        userAgent: String(req.headers['user-agent'] ?? 'web'),
        rotateFromSessionId: ctx.sessionId,
      });
      reply.setCookie(SESSION_COOKIE_NAME, rotated.token, {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: config.cookieSecure,
        maxAge: 60 * 60 * 12,
      });

      return {
        status: 'PENDING_APPROVAL',
        csrfToken: rotated.csrfToken,
        message: 'Join request submitted. An existing organization administrator must approve your membership.',
      };
    }

    // CREATE NEW INDEPENDENT ORGANIZATION (strictly isolated from org-apex-pilot)
    const cp = body.companyProfile ?? {};
    const companyName = cp.companyName?.trim() || '';
    if (!companyName || companyName.length < 2) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Company / organization name is required.', {
        companyName: 'Company name is required.',
      });
    }
    const gstin = cp.gstin?.trim().toUpperCase() || null;
    if (gstin && !GSTIN_REGEX.test(gstin)) {
      throw new AppError(422, 'INVALID_GSTIN', 'GSTIN must match 15-character Indian GSTIN format (e.g. 29AABCA8821K1Z2).', {
        gstin: 'Invalid 15-character GSTIN format.',
      });
    }
    const industry = SUPPORTED_INDUSTRIES.includes(body.industry ?? '') ? body.industry! : 'Manufacturing';
    const interests = Array.isArray(body.interests)
      ? body.interests.filter((i) => BUSINESS_INTERESTS.includes(i))
      : ['Supply Chain Risk Prediction', 'Inventory Management'];
    const workspaceMode = body.workspaceMode === 'SAMPLE_PACK' ? 'SAMPLE_PACK' : 'CLEAN';
    const isGovOrg = cp.orgType === 'GOVERNMENT_DEPT' || industry === 'Government and Public Sector';
    const companyOrgType = ['GOVERNMENT_DEPT', 'CONTRACTOR', 'SUPPLIER', 'LOGISTICS'].includes(cp.orgType ?? '')
      ? cp.orgType!
      : 'CONTRACTOR';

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

    // Government organizations require admin verification before active workspace access;
    // Standard enterprise organizations become Verified / Active immediately in V3.0 (with verification request logged)
    const orgVerificationStatus = isGovOrg ? 'Pending' : 'Active';
    const memStatus = isGovOrg ? 'PENDING_APPROVAL' : 'ACTIVE';
    const userApprovalStatus = isGovOrg ? 'PENDING_APPROVAL' : 'ACTIVE';
    const assignedRole = isGovOrg ? 'government' : 'platform_admin';

    await db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO organizations (
          id, name, slug, org_code, org_type, industry, gstin, registration_number, company_size, employee_count,
          contact_person, business_email, business_phone, website, registered_address, country, state, city, pin_code,
          verification_status, onboarding_completed, workspace_mode, default_currency, default_timezone, data_mode, is_demo,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'INR', 'Asia/Kolkata', ?, 0, ?, ?)`,
        [
          newOrgId,
          companyName,
          slug,
          orgCode,
          cp.orgType || 'CONTRACTOR',
          industry,
          gstin,
          cp.registrationNumber?.trim() || null,
          cp.companySize?.trim() || null,
          cp.employeeCount ? Number(cp.employeeCount) : null,
          cp.contactPerson?.trim() || fullName,
          cp.businessEmail?.trim() || ctx.email,
          cp.businessPhone?.trim() || pInfo.phone?.trim() || null,
          cp.website?.trim() || null,
          cp.registeredAddress?.trim() || null,
          cp.country?.trim() || 'India',
          cp.state?.trim() || null,
          cp.city?.trim() || null,
          cp.pinCode?.trim() || null,
          orgVerificationStatus,
          workspaceMode,
          workspaceMode === 'SAMPLE_PACK' ? 'SAMPLE_PACK' : 'PRODUCTION',
          now,
          now,
        ]
      );

      await tx.execute(
        `INSERT INTO sites (id, org_id, code, name, timezone, site_type, is_primary, active, created_at, updated_at)
         VALUES (?, ?, 'HQ-01', ?, 'Asia/Kolkata', 'PLANT', 1, 1, ?, ?)`,
        [primarySiteId, newOrgId, `${cp.city?.trim() || companyName} Primary Hub`, now, now]
      );

      await tx.execute(
        `INSERT INTO risk_thresholds (id, org_id, horizon_days, critical_hours, dwell_hours, stale_feed_hours, updated_by, updated_at)
         VALUES (?, ?, 7, 48, 48, 24, ?, ?)`,
        [crypto.randomUUID(), newOrgId, ctx.userId, now]
      );

      await tx.execute(
        `INSERT INTO companies (
          id, org_id, name, org_type, gstin, gst_verification_note, registration_number, contact_person, email, phone,
          registered_address, state, city, pin_code, verification_status, verification_notes, is_sample, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'Format validated locally; official GSTN API not configured.', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          companyId,
          newOrgId,
          companyName,
          companyOrgType,
          gstin,
          cp.registrationNumber?.trim() || orgCode,
          cp.contactPerson?.trim() || fullName,
          cp.businessEmail?.trim() || ctx.email,
          cp.businessPhone?.trim() || pInfo.phone?.trim() || '+91-0000000000',
          cp.registeredAddress?.trim() || 'Registered Office',
          cp.state?.trim() || 'India',
          cp.city?.trim() || 'Bengaluru',
          cp.pinCode?.trim() || '560001',
          isGovOrg ? 'Pending' : 'Verified',
          isGovOrg ? 'Awaiting Super Admin verification for Government department' : 'Primary tenant organization',
          now,
          now,
        ]
      );

      if (Array.isArray(cp.documents)) {
        for (const doc of cp.documents) {
          if (doc.filename?.trim()) {
            await tx.execute(
              `INSERT INTO company_documents (id, org_id, company_id, doc_type, filename, file_ref, status, uploaded_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 'SUBMITTED', ?, ?)`,
              [
                crypto.randomUUID(),
                newOrgId,
                companyId,
                doc.docType || 'BUSINESS_REGISTRATION',
                doc.filename.trim(),
                `local://onboarding/${newOrgId}/${doc.filename.trim()}`,
                ctx.userId,
                now,
              ]
            );
          }
        }
      }

      await tx.execute(
        `INSERT INTO organization_verifications (id, org_id, requested_by, status, notes, documents_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          newOrgId,
          ctx.userId,
          orgVerificationStatus,
          isGovOrg ? 'Government department onboarding queued for review.' : 'Automated self-service tenant verification.',
          JSON.stringify(cp.documents ?? []),
          now,
        ]
      );

      await tx.execute(
        `INSERT INTO organization_preferences (id, org_id, industry, interests_json, onboarding_step, updated_at)
         VALUES (?, ?, ?, ?, 7, ?)`,
        [crypto.randomUUID(), newOrgId, industry, JSON.stringify(interests), now]
      );

      await tx.execute(
        `UPDATE users
         SET display_name = ?, phone = ?, job_title = ?, department = ?, company_name = ?,
             address = ?, city = ?, state = ?, pin_code = ?, profile_image_url = ?,
             is_privileged = ?, onboarding_status = 'COMPLETED', approval_status = ?, updated_at = ?
         WHERE id = ?`,
        [
          fullName,
          pInfo.phone?.trim() || null,
          pInfo.jobTitle?.trim() || null,
          pInfo.department?.trim() || null,
          companyName,
          cp.registeredAddress?.trim() || null,
          cp.city?.trim() || null,
          cp.state?.trim() || null,
          cp.pinCode?.trim() || null,
          pInfo.profileImageUrl?.trim() || null,
          isGovOrg ? 1 : 0,
          userApprovalStatus,
          now,
          ctx.userId,
        ]
      );

      await tx.execute(
        `INSERT INTO memberships (id, org_id, user_id, role, can_approve, approval_limit_inr, status, company_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [memId, newOrgId, ctx.userId, assignedRole, isGovOrg ? 1 : 1, isGovOrg ? 5000000 : 2500000, memStatus, companyId, now, now]
      );

      await tx.execute(
        `INSERT INTO site_grants (id, org_id, membership_id, site_id, created_at) VALUES (?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), newOrgId, memId, primarySiteId, now]
      );

      await tx.execute(
        `INSERT INTO user_preferences (id, user_id, interests_json, preferred_site_id, onboarding_draft_json, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?)
         ON CONFLICT (user_id) DO UPDATE SET interests_json = excluded.interests_json, preferred_site_id = excluded.preferred_site_id, onboarding_draft_json = NULL, updated_at = excluded.updated_at`,
        [crypto.randomUUID(), ctx.userId, JSON.stringify(interests), primarySiteId, now]
      );

      await recordAuditEvent(tx, {
        orgId: newOrgId,
        actorId: ctx.userId,
        action: 'ORGANIZATION_ONBOARDED',
        entityType: 'organization',
        entityId: newOrgId,
        outcome: 'SUCCESS',
        details: { industry, workspaceMode, isGovOrg, orgCode },
      });
    });

    if (workspaceMode === 'SAMPLE_PACK' && !isGovOrg) {
      await generateIndustrySamplePack(db, newOrgId, industry, [primarySiteId], ctx.userId);
    }

    const rotated = await createDbSession(db, {
      userId: ctx.userId,
      orgId: newOrgId,
      ipAddress: req.ip ?? 'local',
      userAgent: String(req.headers['user-agent'] ?? 'web'),
      rotateFromSessionId: ctx.sessionId,
    });
    reply.setCookie(SESSION_COOKIE_NAME, rotated.token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      maxAge: 60 * 60 * 12,
    });

    if (isGovOrg) {
      return {
        status: 'PENDING_APPROVAL',
        orgId: newOrgId,
        orgCode,
        message: 'Government department organization created and queued for Super Admin approval before dashboard access.',
      };
    }

    const nextCtx = await loadSessionContext(db, ctx.userId, newOrgId, rotated.csrfToken, rotated.sessionId);
    return {
      status: 'ACTIVE',
      orgId: newOrgId,
      orgCode,
      user: nextCtx,
    };
  });

  // Organization Admin: Issue invitation code so colleagues can join their isolated tenant
  app.post('/api/v1/onboarding/invitations', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'admin:manage', 'organization_invitation');
    const body = (req.body ?? {}) as { email?: string; role?: string; siteIds?: string[] };
    const allowedInviteRoles = [
      'buyer',
      'planner',
      'warehouse_operator',
      'logistics_coordinator',
      'operations_approver',
      'analyst',
      'contractor',
      'supplier',
      'logistics_manager',
    ];
    const role = (body.role ?? 'analyst').trim();
    if (!allowedInviteRoles.includes(role)) {
      throw new AppError(422, 'INVALID_ROLE', 'Unsupported role for organization invitation.');
    }
    const inviteCode = `INV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const now = new Date();
    const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const id = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organization_invitations (id, org_id, invite_code, email, role, site_ids_json, status, expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`,
      [
        id,
        ctx.orgId,
        inviteCode,
        body.email?.trim().toLowerCase() || null,
        role,
        JSON.stringify(Array.isArray(body.siteIds) ? body.siteIds : ctx.grantedSiteIds),
        expires,
        ctx.userId,
        now.toISOString(),
      ]
    );
    await recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'INVITATION_CREATED',
      entityType: 'organization_invitation',
      entityId: id,
      outcome: 'SUCCESS',
      details: { role, restrictedEmail: body.email ?? null },
    });
    reply.code(201);
    return {
      invitation: { id, inviteCode, role, email: body.email ?? null, expiresAt: expires },
    };
  });
}
