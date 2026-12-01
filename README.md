# Exam Portal API (tester/api)

In-memory Node + Express API for **Login + Super Admin + Admin** (Postgres later).  
Separate from Zipnny `backend/`.

## Run

```bash
cd tester/api
cp .env.example .env
npm install
npm run dev
```

Default: `http://localhost:4090`

## Database (PostgreSQL)

Single script creates the DB + MVP schema (TECH-GUIDE aligned):

```bash
# defaults: localhost:5432, user postgres, db exam_portal
npm run db:create

# or
DB_NAME=exam_portal DB_USER=postgres DB_PASSWORD=secret ./scripts/create-db.sh
```

Requires `psql` on PATH. Idempotent (`IF NOT EXISTS`). API still uses in-memory store until wired to Postgres.

Schema-only (single SQL file):

```bash
createdb exam_portal   # once
psql -d exam_portal -f scripts/create-schema.sql
# or: npm run db:schema
```

Wire FE (`tester/web`): Vite proxies `/api` → this server. Run API first, then:

```bash
cd tester/web && npm run dev
```

## Demo

| Phone | Role |
|-------|------|
| `7838196550` (alias `783819655`) | Super Admin |
| `7838196516` | Admin @ DAV |
| `7838196517` | Teacher |
| `7838196518` | Student |
| `7838196519` | Parent |

OTP: `123456` (override with `DEMO_OTP`).

Tenant query / body: empty / omit = platform; `dav` = org-dav (whitelisted).

## Endpoints

### Public
- `GET /health`
- `GET /api/v1/login-config?tenant=`
- `GET /api/v1/orgs/:id` — org brand
- `POST /api/v1/auth/otp/request` `{ phone, channel?, tenant? }`
- `POST /api/v1/auth/otp/verify` `{ phone, code, tenant?, membershipId?, preferredRole? }` → `{ accessToken, user }`

### Auth
- `GET /api/v1/auth/me` — `Authorization: Bearer <token>`
- `GET /api/v1/feature-flags` — any authenticated role
- `GET /api/v1/signup-fields` — enabled student profile fields (admin-managed)

### Teacher
- `GET /api/v1/teacher/dashboard` — student performance on this teacher’s papers only
- `GET /api/v1/teacher/earnings?period=today|7d|30d|all|custom` — earnings for this teacher’s tests only
- `GET /api/v1/teacher/invoices` — invoices for this teacher’s tests only
- `GET /api/v1/teacher/papers?status=all|live|draft|in_review|rejected|suspended` — own tests
- `GET /api/v1/teacher/papers/:id` — own paper (preview / edit load)
- `PUT /api/v1/teacher/papers/:id` — save draft / rejected edits
- `POST /api/v1/teacher/papers/:id/clone` — copy into a new draft
- `GET /api/v1/teacher/users?role=student|parent` — users this teacher onboarded
- `POST /api/v1/teacher/users/onboard` `{ name, phone, role: student|parent }` — onboard under teacher’s institution

### Support (any authenticated role)
- `GET /api/v1/support/tickets` — my tickets
- `POST /api/v1/support/tickets` `{ category, subject, message, paperId?, attemptId? }`

### Super Admin only
- `GET /api/v1/super/stats`
- `GET /api/v1/super/memberships?role=staff|admin|…`
- `POST /api/v1/super/admins` `{ phone, name, role, institutionName, subdomain, limits? }` — maps tenant subdomain + published login-config for multi-tenant `?tenant=`
- `PATCH /api/v1/super/admins/:membershipId/policy` `{ permissions?, limits?, active? }`
- `POST /api/v1/super/memberships/:id/deactivate`
- `GET /api/v1/super/audit?action=`

### Admin / Sub-admin / Super Admin
- Super Admin **Admin scope**: send `X-Scope-Membership` + `X-Scope-Institution` on `/api/v1/admin/*` to filter to one Admin’s org (required pair; mismatch → 403).
- `GET /api/v1/admin/orgs` · `PATCH /orgs/:id` · `POST /orgs/:id/whitelist`
- `GET /api/v1/admin/teachers` · `POST /teachers/onboard` · `PATCH /teachers/:id/kyc|plan|limits`
- `POST /api/v1/admin/teachers/:id/suspend` `{ reason }` · `POST …/reinstate`
- `GET /api/v1/admin/papers?status=&teacherId=` · `GET /papers/in-review`
- `POST /api/v1/admin/papers/:id/suspend` `{ reason }` · `POST …/reinstate`
- `POST /api/v1/admin/papers/:id/approve` · `POST …/reject` `{ note }`
- `POST /api/v1/admin/papers/:id/reassign` `{ toTeacherId }`
- `GET /api/v1/admin/earnings?period=&teacherName=&fromAt=&toAt=`
- `GET /api/v1/admin/analytics`
- `GET /api/v1/admin/teachers/:id/dashboard`
- `GET /api/v1/admin/students/dashboard?membershipId=&phone=&name=`
- `GET /api/v1/admin/coupons` · `POST /coupons` (create/update)
- `GET /api/v1/admin/cms` · `PUT /cms/:slug`
- `GET /api/v1/admin/moderation?status=` · `POST /moderation/:id/resolve` `{ action: dismiss|takedown, adminNote? }`
- `GET /api/v1/admin/notifications` · `PUT /notifications/:id` · `POST /notifications/:id/preview` `{ lang }`
- `GET|PUT /api/v1/admin/feature-flags`
- `GET /api/v1/admin/plans` · `PUT /plans/:id`
- `GET|PUT /api/v1/admin/signup-fields` — student profile field enable/require (not teacher-managed)
- `GET /api/v1/admin/tickets` · `PATCH /tickets/:id` `{ status, adminNote? }`
- `GET /api/v1/admin/capacity`
- `POST /api/v1/admin/memberships` · `POST /memberships/:id/deactivate`
- `GET|PUT /api/v1/admin/login-configs/:tenant` · `POST …/publish` · `POST …/restore`
- `GET /api/v1/admin/audit`
- `GET /api/v1/admin/platform-config`
- `POST /api/v1/admin/impersonate`

**Suspend rules:** Suspended teacher/paper hidden from student browse (when wired); in-flight attempts may finish; reinstate teacher does **not** auto-reinstate individually suspended papers; cannot impersonate a suspended teacher.

## Smoke

```bash
npm run dev   # terminal 1
npm run smoke # terminal 2
```

## Rules (v1)

- Platform: phone must have an active membership.
- Whitelisted tenant (`dav`): membership must be for that institution.
- Only Super Admin can hit `/api/v1/super/*`.
- Admin assign membership cannot create Admin / Super Admin.
- `createAdmins` is always forced off for Admin accounts.
- Set `PERSIST_JSON=1` to save state to `src/data/runtime.json`.
