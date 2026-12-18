import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { authenticateRequest, requireCapability, requireCsrf, resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import type { DbClient } from '../db/client.js';
import { removeIndustrySamplePack } from '../db/samplePack.js';
import { recordAuditEvent } from '../domain/audit.js';
import { AppError } from '../domain/types.js';

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export function registerOrganizationRoutes(app: FastifyInstance, db: DbClient) {
  app.post('/api/v1/organizations/sample-pack/remove', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'orgs:manage', 'sample_data');
    return removeIndustrySamplePack(db, ctx.orgId, ctx.userId);
  });

  app.get('/api/v1/companies', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const q = (req.query as Record<string, string>) ?? {};
    let sql = 'SELECT * FROM companies WHERE org_id = ?';
    const params: string[] = [ctx.orgId];
    if (q.status && q.status !== 'all') {
      sql += ' AND verification_status = ?';
      params.push(q.status);
    }
    if (q.org_type && q.org_type !== 'all') {
      sql += ' AND org_type = ?';
      params.push(q.org_type);
    }
    if (q.search?.trim()) {
      const s = `%${q.search.trim().toLowerCase()}%`;
      sql += ' AND (LOWER(name) LIKE ? OR LOWER(COALESCE(gstin, \'\')) LIKE ? OR LOWER(city) LIKE ? OR LOWER(registration_number) LIKE ?)';
      params.push(s, s, s, s);
    }
    sql += ' ORDER BY created_at DESC';
    const companies = await db.queryAll<Record<string, unknown>>(sql, params);

    const items = await Promise.all(
      companies.map(async (c) => ({
        ...c,
        branches: await db.queryAll('SELECT * FROM branches WHERE company_id = ? AND org_id = ? ORDER BY code ASC', [
          c.id as string,
          ctx.orgId,
        ]),
        documents: await db.queryAll('SELECT * FROM company_documents WHERE company_id = ? AND org_id = ? ORDER BY created_at DESC', [
          c.id as string,
          ctx.orgId,
        ]),
      }))
    );

    return { items };
  });

  app.post('/api/v1/companies', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'orgs:manage', 'company');

    const body = req.body as {
      name: string;
      orgType: 'GOVERNMENT_DEPT' | 'CONTRACTOR' | 'SUPPLIER' | 'LOGISTICS';
      gstin?: string;
      registrationNumber: string;
      contactPerson: string;
      email: string;
      phone: string;
      registeredAddress: string;
      state: string;
      city: string;
      pinCode: string;
    };

    if (!body.name?.trim() || !body.registrationNumber?.trim() || !body.contactPerson?.trim() || !body.email?.trim()) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Name, registration number, contact person, and email are required.');
    }
    if (body.gstin && !GSTIN_REGEX.test(body.gstin.trim().toUpperCase())) {
      throw new AppError(422, 'INVALID_GSTIN', 'GSTIN must match 15-character Indian GSTIN format (e.g. 29AABCA8821K1Z2).');
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO companies (
        id, org_id, name, org_type, gstin, gst_verification_note, registration_number,
        contact_person, email, phone, registered_address, state, city, pin_code,
        verification_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'Format validated locally; official GSTN verification API not configured.', ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
      [
        id,
        ctx.orgId,
        body.name.trim(),
        body.orgType,
        body.gstin ? body.gstin.trim().toUpperCase() : null,
        body.registrationNumber.trim(),
        body.contactPerson.trim(),
        body.email.trim(),
        body.phone?.trim() ?? '',
        body.registeredAddress?.trim() ?? '',
        body.state?.trim() ?? '',
        body.city?.trim() ?? '',
        body.pinCode?.trim() ?? '',
        now,
        now,
      ]
    );

    await recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'COMPANY_REGISTERED',
      entityType: 'company',
      entityId: id,
      outcome: 'SUCCESS',
      details: { name: body.name, orgType: body.orgType },
    });

    reply.code(201);
    return { company: await db.queryOne('SELECT * FROM companies WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.patch('/api/v1/companies/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'orgs:manage', 'company');
    const { id } = req.params as { id: string };
    const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM companies WHERE id = ? AND org_id = ?', [
      id,
      ctx.orgId,
    ]);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Company not found.');

    const body = (req.body ?? {}) as {
      name?: string;
      gstin?: string;
      contactPerson?: string;
      email?: string;
      phone?: string;
      registeredAddress?: string;
      city?: string;
      state?: string;
      pinCode?: string;
    };
    if (body.gstin !== undefined && body.gstin.trim() && !GSTIN_REGEX.test(body.gstin.trim().toUpperCase())) {
      throw new AppError(422, 'INVALID_GSTIN', 'GSTIN must match 15-character Indian GSTIN format.');
    }

    const now = new Date().toISOString();
    await db.execute(
      `UPDATE companies
       SET name = ?, gstin = ?, contact_person = ?, email = ?, phone = ?,
           registered_address = ?, city = ?, state = ?, pin_code = ?, updated_at = ?
       WHERE id = ? AND org_id = ?`,
      [
        body.name?.trim() || String(existing.name),
        body.gstin !== undefined ? (body.gstin.trim() ? body.gstin.trim().toUpperCase() : null) : (existing.gstin as string | null),
        body.contactPerson?.trim() || String(existing.contact_person),
        body.email?.trim() || String(existing.email),
        body.phone?.trim() ?? String(existing.phone ?? ''),
        body.registeredAddress?.trim() ?? String(existing.registered_address ?? ''),
        body.city?.trim() ?? String(existing.city ?? ''),
        body.state?.trim() ?? String(existing.state ?? ''),
        body.pinCode?.trim() ?? String(existing.pin_code ?? ''),
        now,
        id,
        ctx.orgId,
      ]
    );
    await recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'COMPANY_UPDATED',
      entityType: 'company',
      entityId: id,
      outcome: 'SUCCESS',
    });
    return { company: await db.queryOne('SELECT * FROM companies WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.delete('/api/v1/companies/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'orgs:manage', 'company');
    const { id } = req.params as { id: string };
    const existing = await db.queryOne<{ id: string; name: string }>(
      'SELECT id, name FROM companies WHERE id = ? AND org_id = ?',
      [id, ctx.orgId]
    );
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Company not found.');

    const linkedProjects = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM projects WHERE company_id = ? AND org_id = ?', [id, ctx.orgId]);
    const linkedMembers = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM memberships WHERE company_id = ? AND org_id = ?', [id, ctx.orgId]);
    if (Number(linkedProjects?.cnt ?? 0) > 0 || Number(linkedMembers?.cnt ?? 0) > 0) {
      throw new AppError(409, 'COMPANY_IN_USE', 'Cannot delete a company linked to active projects or users.');
    }

    await db.transaction(async (tx) => {
      await tx.execute('DELETE FROM company_documents WHERE company_id = ? AND org_id = ?', [id, ctx.orgId]);
      await tx.execute('DELETE FROM branches WHERE company_id = ? AND org_id = ?', [id, ctx.orgId]);
      await tx.execute('DELETE FROM companies WHERE id = ? AND org_id = ?', [id, ctx.orgId]);

      await recordAuditEvent(tx, {
        orgId: ctx.orgId,
        actorId: ctx.userId,
        action: 'COMPANY_DELETED',
        entityType: 'company',
        entityId: id,
        outcome: 'SUCCESS',
        details: { name: existing.name },
      });
    });
    return { deleted: true, id };
  });

  app.post('/api/v1/companies/:id/verify', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'orgs:verify', 'company');
    const { id } = req.params as { id: string };
    const body = req.body as {
      status: 'Under Review' | 'Verified' | 'Rejected' | 'Suspended';
      notes?: string;
    };
    const allowed = ['Under Review', 'Verified', 'Rejected', 'Suspended'];
    if (!allowed.includes(body.status)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Invalid verification status.');
    }
    const existing = await db.queryOne('SELECT * FROM companies WHERE id = ? AND org_id = ?', [id, ctx.orgId]);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Company not found.');

    const now = new Date().toISOString();
    await db.execute(
      `UPDATE companies
       SET verification_status = ?, verification_notes = COALESCE(?, verification_notes),
           verified_by = ?, verified_at = ?, updated_at = ?
       WHERE id = ? AND org_id = ?`,
      [body.status, body.notes?.trim() || null, ctx.userId, now, now, id, ctx.orgId]
    );

    await recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: `COMPANY_VERIFICATION_${body.status.toUpperCase().replace(/\s+/g, '_')}`,
      entityType: 'company',
      entityId: id,
      outcome: 'SUCCESS',
      details: { status: body.status, notes: body.notes ?? null },
    });

    return { company: await db.queryOne('SELECT * FROM companies WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.post('/api/v1/companies/:id/branches', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'orgs:manage', 'branch');
    const { id } = req.params as { id: string };
    const comp = await db.queryOne('SELECT id FROM companies WHERE id = ? AND org_id = ?', [id, ctx.orgId]);
    if (!comp) throw new AppError(404, 'NOT_FOUND', 'Company not found.');
    const body = req.body as { code: string; name: string; city: string; state: string; pinCode: string };
    const branchId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO branches (id, org_id, company_id, code, name, city, state, pin_code, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [branchId, ctx.orgId, id, body.code.trim(), body.name.trim(), body.city.trim(), body.state.trim(), body.pinCode.trim(), new Date().toISOString()]
    );
    reply.code(201);
    return { branch: await db.queryOne('SELECT * FROM branches WHERE id = ? AND org_id = ?', [branchId, ctx.orgId]) };
  });

  app.post('/api/v1/companies/:id/documents', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'orgs:manage', 'company_document');
    const { id } = req.params as { id: string };
    const comp = await db.queryOne('SELECT id FROM companies WHERE id = ? AND org_id = ?', [id, ctx.orgId]);
    if (!comp) throw new AppError(404, 'NOT_FOUND', 'Company not found.');
    const body = req.body as { docType: string; filename: string };
    const docId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO company_documents (id, org_id, company_id, doc_type, filename, file_ref, status, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'SUBMITTED', ?, ?)`,
      [docId, ctx.orgId, id, body.docType, body.filename, `local://docs/${docId}_${body.filename}`, ctx.userId, new Date().toISOString()]
    );
    reply.code(201);
    return { document: await db.queryOne('SELECT * FROM company_documents WHERE id = ? AND org_id = ?', [docId, ctx.orgId]) };
  });

  app.get('/api/v1/projects', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const q = (req.query as Record<string, string>) ?? {};
    const siteIds = await resolveScopedSiteIds(db, ctx, q.site_id, 'project');
    const placeholders = sqlInPlaceholders(siteIds);
    const params: string[] = [ctx.orgId, ...siteIds];
    let where = `WHERE p.org_id = ? AND p.site_id IN (${placeholders})`;
    if (q.status && q.status !== 'all') {
      where += ' AND p.status = ?';
      params.push(q.status);
    }
    if (q.search?.trim()) {
      const s = `%${q.search.trim().toLowerCase()}%`;
      where += ' AND (LOWER(p.code) LIKE ? OR LOWER(p.name) LIKE ? OR LOWER(p.location) LIKE ? OR LOWER(COALESCE(p.government_dept, \'\')) LIKE ?)';
      params.push(s, s, s, s);
    }

    const items = await db.queryAll(
      `SELECT p.*, s.code AS site_code, s.name AS site_name, c.name AS company_name,
              (SELECT COUNT(*) FROM purchase_orders po WHERE po.project_id = p.id) AS po_count,
              (SELECT COALESCE(SUM(po.total_amount), 0) FROM purchase_orders po WHERE po.project_id = p.id) AS committed_spend_inr
       FROM projects p
       JOIN sites s ON s.id = p.site_id
       LEFT JOIN companies c ON c.id = p.company_id
       ${where}
       ORDER BY p.start_date DESC`,
      params
    );

    return { items, scopeSites: siteIds };
  });

  app.post('/api/v1/projects', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'projects:manage', 'project');
    const body = req.body as {
      siteId: string;
      companyId?: string;
      code: string;
      name: string;
      governmentDept?: string;
      budgetInr: number;
      startDate: string;
      endDate: string;
      location: string;
    };
    await resolveScopedSiteIds(db, ctx, body.siteId, 'project');
    if (!body.code?.trim() || !body.name?.trim() || !body.startDate || !body.endDate) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Project code, name, start date, and end date are required.');
    }
    if (body.endDate < body.startDate) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Project end date cannot be earlier than start date.');
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
      await db.execute(
        `INSERT INTO projects (id, org_id, company_id, site_id, code, name, government_dept, budget_inr, start_date, end_date, status, location, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`,
        [
          id,
          ctx.orgId,
          body.companyId ?? null,
          body.siteId,
          body.code.trim().toUpperCase(),
          body.name.trim(),
          body.governmentDept?.trim() || null,
          Number(body.budgetInr ?? 0),
          body.startDate,
          body.endDate,
          body.location?.trim() || 'India',
          now,
          now,
        ]
      );
    } catch {
      throw new AppError(409, 'DUPLICATE_PROJECT_CODE', `Project code ${body.code} already exists.`);
    }
    reply.code(201);
    return { project: await db.queryOne('SELECT * FROM projects WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.patch('/api/v1/projects/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'projects:manage', 'project');
    const { id } = req.params as { id: string };
    const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM projects WHERE id = ? AND org_id = ?', [
      id,
      ctx.orgId,
    ]);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Project not found.');
    await resolveScopedSiteIds(db, ctx, String(existing.site_id), 'project');

    const body = (req.body ?? {}) as {
      name?: string;
      status?: 'PLANNING' | 'ACTIVE' | 'AT_RISK' | 'COMPLETED';
      budgetInr?: number;
      endDate?: string;
      location?: string;
    };
    const now = new Date().toISOString();
    await db.execute(
      `UPDATE projects SET name = ?, status = ?, budget_inr = ?, end_date = ?, location = ?, updated_at = ?
       WHERE id = ? AND org_id = ?`,
      [
        body.name?.trim() || String(existing.name),
        body.status ?? String(existing.status),
        body.budgetInr !== undefined ? Number(body.budgetInr) : Number(existing.budget_inr),
        body.endDate ?? String(existing.end_date),
        body.location?.trim() || String(existing.location),
        now,
        id,
        ctx.orgId,
      ]
    );
    return { project: await db.queryOne('SELECT * FROM projects WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.delete('/api/v1/projects/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'projects:manage', 'project');
    const { id } = req.params as { id: string };
    const existing = await db.queryOne<{ id: string; site_id: string }>(
      'SELECT * FROM projects WHERE id = ? AND org_id = ?',
      [id, ctx.orgId]
    );
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Project not found.');
    await resolveScopedSiteIds(db, ctx, existing.site_id, 'project');

    const poRef = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM purchase_orders WHERE project_id = ? AND org_id = ?', [id, ctx.orgId]);
    const prRef = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM purchase_requests WHERE project_id = ? AND org_id = ?', [id, ctx.orgId]);
    if (Number(poRef?.cnt ?? 0) > 0 || Number(prRef?.cnt ?? 0) > 0) {
      throw new AppError(409, 'PROJECT_IN_USE', 'Cannot delete a project with linked purchase requests or orders.');
    }
    await db.execute('DELETE FROM projects WHERE id = ? AND org_id = ?', [id, ctx.orgId]);
    return { deleted: true, id };
  });
}
