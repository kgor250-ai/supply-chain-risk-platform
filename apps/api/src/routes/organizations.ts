import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { authenticateRequest, requireCapability, requireCsrf, resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import { recordAuditEvent } from '../domain/audit.js';
import { AppError } from '../domain/types.js';

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export function registerOrganizationRoutes(app: FastifyInstance, db: DatabaseSync) {
  app.get('/api/v1/companies', async (req) => {
    const ctx = authenticateRequest(db, req);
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
    const companies = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;

    const branchStmt = db.prepare('SELECT * FROM branches WHERE company_id = ? ORDER BY code ASC');
    const docStmt = db.prepare('SELECT * FROM company_documents WHERE company_id = ? ORDER BY created_at DESC');

    return {
      items: companies.map((c) => ({
        ...c,
        branches: branchStmt.all(c.id as string),
        documents: docStmt.all(c.id as string),
      })),
    };
  });

  app.post('/api/v1/companies', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'orgs:manage', 'company');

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
    db.prepare(
      `INSERT INTO companies (
        id, org_id, name, org_type, gstin, gst_verification_note, registration_number,
        contact_person, email, phone, registered_address, state, city, pin_code,
        verification_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'Format validated locally; official GSTN verification API not configured.', ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`
    ).run(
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
      now
    );

    recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'COMPANY_REGISTERED',
      entityType: 'company',
      entityId: id,
      outcome: 'SUCCESS',
      details: { name: body.name, orgType: body.orgType },
    });

    reply.code(201);
    return { company: db.prepare('SELECT * FROM companies WHERE id = ?').get(id) };
  });

  app.patch('/api/v1/companies/:id', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'orgs:manage', 'company');
    const { id } = req.params as { id: string };
    const existing = db.prepare('SELECT * FROM companies WHERE id = ? AND org_id = ?').get(id, ctx.orgId) as
      | Record<string, unknown>
      | undefined;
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
    db.prepare(
      `UPDATE companies
       SET name = ?, gstin = ?, contact_person = ?, email = ?, phone = ?,
           registered_address = ?, city = ?, state = ?, pin_code = ?, updated_at = ?
       WHERE id = ? AND org_id = ?`
    ).run(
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
      ctx.orgId
    );
    recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'COMPANY_UPDATED',
      entityType: 'company',
      entityId: id,
      outcome: 'SUCCESS',
    });
    return { company: db.prepare('SELECT * FROM companies WHERE id = ?').get(id) };
  });

  app.delete('/api/v1/companies/:id', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'orgs:manage', 'company');
    const { id } = req.params as { id: string };
    const existing = db.prepare('SELECT id, name FROM companies WHERE id = ? AND org_id = ?').get(id, ctx.orgId) as
      | { id: string; name: string }
      | undefined;
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Company not found.');

    const linkedProjects = db.prepare('SELECT COUNT(*) AS cnt FROM projects WHERE company_id = ?').get(id) as { cnt: number };
    const linkedMembers = db.prepare('SELECT COUNT(*) AS cnt FROM memberships WHERE company_id = ?').get(id) as { cnt: number };
    if (linkedProjects.cnt > 0 || linkedMembers.cnt > 0) {
      throw new AppError(409, 'COMPANY_IN_USE', 'Cannot delete a company linked to active projects or users.');
    }

    db.prepare('DELETE FROM company_documents WHERE company_id = ?').run(id);
    db.prepare('DELETE FROM branches WHERE company_id = ?').run(id);
    db.prepare('DELETE FROM companies WHERE id = ? AND org_id = ?').run(id, ctx.orgId);

    recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'COMPANY_DELETED',
      entityType: 'company',
      entityId: id,
      outcome: 'SUCCESS',
      details: { name: existing.name },
    });
    return { deleted: true, id };
  });

  app.post('/api/v1/companies/:id/verify', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'orgs:verify', 'company');
    const { id } = req.params as { id: string };
    const body = req.body as {
      status: 'Under Review' | 'Verified' | 'Rejected' | 'Suspended';
      notes?: string;
    };
    const allowed = ['Under Review', 'Verified', 'Rejected', 'Suspended'];
    if (!allowed.includes(body.status)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Invalid verification status.');
    }
    const existing = db.prepare('SELECT * FROM companies WHERE id = ? AND org_id = ?').get(id, ctx.orgId);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Company not found.');

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE companies
       SET verification_status = ?, verification_notes = COALESCE(?, verification_notes),
           verified_by = ?, verified_at = ?, updated_at = ?
       WHERE id = ? AND org_id = ?`
    ).run(body.status, body.notes?.trim() || null, ctx.userId, now, now, id, ctx.orgId);

    recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: `COMPANY_VERIFICATION_${body.status.toUpperCase().replace(/\s+/g, '_')}`,
      entityType: 'company',
      entityId: id,
      outcome: 'SUCCESS',
      details: { status: body.status, notes: body.notes ?? null },
    });

    return { company: db.prepare('SELECT * FROM companies WHERE id = ?').get(id) };
  });

  app.post('/api/v1/companies/:id/branches', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'orgs:manage', 'branch');
    const { id } = req.params as { id: string };
    const body = req.body as { code: string; name: string; city: string; state: string; pinCode: string };
    const branchId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO branches (id, org_id, company_id, code, name, city, state, pin_code, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(branchId, ctx.orgId, id, body.code.trim(), body.name.trim(), body.city.trim(), body.state.trim(), body.pinCode.trim(), new Date().toISOString());
    reply.code(201);
    return { branch: db.prepare('SELECT * FROM branches WHERE id = ?').get(branchId) };
  });

  app.post('/api/v1/companies/:id/documents', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'orgs:manage', 'company_document');
    const { id } = req.params as { id: string };
    const body = req.body as { docType: string; filename: string };
    const docId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO company_documents (id, org_id, company_id, doc_type, filename, file_ref, status, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'SUBMITTED', ?, ?)`
    ).run(docId, ctx.orgId, id, body.docType, body.filename, `local://docs/${docId}_${body.filename}`, ctx.userId, new Date().toISOString());
    reply.code(201);
    return { document: db.prepare('SELECT * FROM company_documents WHERE id = ?').get(docId) };
  });

  // Projects (scoped by permitted sites!)
  app.get('/api/v1/projects', async (req) => {
    const ctx = authenticateRequest(db, req);
    const q = (req.query as Record<string, string>) ?? {};
    const siteIds = resolveScopedSiteIds(db, ctx, q.site_id, 'project');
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

    const items = db
      .prepare(
        `SELECT p.*, s.code AS site_code, s.name AS site_name, c.name AS company_name,
                (SELECT COUNT(*) FROM purchase_orders po WHERE po.project_id = p.id) AS po_count,
                (SELECT COALESCE(SUM(po.total_amount), 0) FROM purchase_orders po WHERE po.project_id = p.id) AS committed_spend_inr
         FROM projects p
         JOIN sites s ON s.id = p.site_id
         LEFT JOIN companies c ON c.id = p.company_id
         ${where}
         ORDER BY p.start_date DESC`
      )
      .all(...params);

    return { items, scopeSites: siteIds };
  });

  app.post('/api/v1/projects', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'projects:manage', 'project');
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
    resolveScopedSiteIds(db, ctx, body.siteId, 'project');
    if (!body.code?.trim() || !body.name?.trim() || !body.startDate || !body.endDate) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Project code, name, start date, and end date are required.');
    }
    if (body.endDate < body.startDate) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Project end date cannot be earlier than start date.');
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
      db.prepare(
        `INSERT INTO projects (id, org_id, company_id, site_id, code, name, government_dept, budget_inr, start_date, end_date, status, location, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`
      ).run(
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
        now
      );
    } catch {
      throw new AppError(409, 'DUPLICATE_PROJECT_CODE', `Project code ${body.code} already exists.`);
    }
    reply.code(201);
    return { project: db.prepare('SELECT * FROM projects WHERE id = ?').get(id) };
  });

  app.patch('/api/v1/projects/:id', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'projects:manage', 'project');
    const { id } = req.params as { id: string };
    const existing = db.prepare('SELECT * FROM projects WHERE id = ? AND org_id = ?').get(id, ctx.orgId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Project not found.');
    resolveScopedSiteIds(db, ctx, String(existing.site_id), 'project');

    const body = (req.body ?? {}) as {
      name?: string;
      status?: 'PLANNING' | 'ACTIVE' | 'AT_RISK' | 'COMPLETED';
      budgetInr?: number;
      endDate?: string;
      location?: string;
    };
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE projects SET name = ?, status = ?, budget_inr = ?, end_date = ?, location = ?, updated_at = ?
       WHERE id = ? AND org_id = ?`
    ).run(
      body.name?.trim() || String(existing.name),
      body.status ?? String(existing.status),
      body.budgetInr !== undefined ? Number(body.budgetInr) : Number(existing.budget_inr),
      body.endDate ?? String(existing.end_date),
      body.location?.trim() || String(existing.location),
      now,
      id,
      ctx.orgId
    );
    return { project: db.prepare('SELECT * FROM projects WHERE id = ?').get(id) };
  });

  app.delete('/api/v1/projects/:id', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'projects:manage', 'project');
    const { id } = req.params as { id: string };
    const existing = db.prepare('SELECT * FROM projects WHERE id = ? AND org_id = ?').get(id, ctx.orgId) as
      | { id: string; site_id: string }
      | undefined;
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Project not found.');
    resolveScopedSiteIds(db, ctx, existing.site_id, 'project');

    const poRef = db.prepare('SELECT COUNT(*) AS cnt FROM purchase_orders WHERE project_id = ?').get(id) as { cnt: number };
    const prRef = db.prepare('SELECT COUNT(*) AS cnt FROM purchase_requests WHERE project_id = ?').get(id) as { cnt: number };
    if (poRef.cnt > 0 || prRef.cnt > 0) {
      throw new AppError(409, 'PROJECT_IN_USE', 'Cannot delete a project with linked purchase requests or orders.');
    }
    db.prepare('DELETE FROM projects WHERE id = ? AND org_id = ?').run(id, ctx.orgId);
    return { deleted: true, id };
  });
}
