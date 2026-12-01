#!/usr/bin/env node
/**
 * Authz smoke: platform writes, branding tenant bind, invoice org, impersonation,
 * teacher cascade key / student-config IDOR / suspended gates / papers catalog.
 * Usage: node scripts/smoke-authz.js  (API must already be running on PORT)
 */
const BASE = process.env.API_BASE || 'http://localhost:4090'
const OTP = process.env.DEMO_OTP || '123456'

async function raw(method, path, body, token) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await res.json().catch(() => ({}))
  return { status: res.status, json }
}

async function req(method, path, body, token) {
  const { status, json } = await raw(method, path, body, token)
  if (status < 200 || status >= 300) {
    throw new Error(`${method} ${path} → ${status} ${json.error || JSON.stringify(json)}`)
  }
  return json
}

async function expectForbid(method, path, body, token, label) {
  const { status, json } = await raw(method, path, body, token)
  if (status !== 403) {
    throw new Error(`${label}: expected 403, got ${status} ${JSON.stringify(json)}`)
  }
  if (json.code && json.code !== 'FORBIDDEN') {
    throw new Error(`${label}: expected FORBIDDEN code, got ${json.code}`)
  }
  console.log(`  OK 403 ${label}`)
}

async function login(phone) {
  await req('POST', '/api/v1/auth/otp/request', { phone, channel: 'sms' })
  const auth = await req('POST', '/api/v1/auth/otp/verify', { phone, code: OTP })
  if (!auth.accessToken) throw new Error(`No accessToken for ${phone}`)
  return auth
}

async function main() {
  console.log('authz smoke…')
  await req('GET', '/health')

  const sa = await login('7838196550')
  const admin = await login('7838196516')
  const saToken = sa.accessToken
  const adminToken = admin.accessToken

  // --- Platform-only writes: tenant Admin denied, SA allowed ---
  console.log('platform writes denied for tenant Admin…')
  await expectForbid(
    'PUT',
    '/api/v1/admin/feature-flags',
    { impersonation: true },
    adminToken,
    'feature-flags'
  )
  await expectForbid(
    'PUT',
    '/api/v1/admin/cms/about',
    { slug: 'about', titleEn: 'x', titleHi: 'x', bodyEn: 'x', bodyHi: 'x' },
    adminToken,
    'cms'
  )
  await expectForbid(
    'PUT',
    '/api/v1/admin/notifications/result_ready',
    { id: 'result_ready', subjectEn: 'x', subjectHi: 'x', bodyEn: 'x', bodyHi: 'x' },
    adminToken,
    'notifications'
  )
  await expectForbid(
    'POST',
    '/api/v1/admin/coupons',
    { id: `cpn-authz-${Date.now()}`, code: 'AUTHZ1', kind: 'percent', value: 1, active: true },
    adminToken,
    'coupons'
  )
  await expectForbid(
    'PUT',
    '/api/v1/admin/signup-fields',
    { fields: [] },
    adminToken,
    'signup-fields'
  )
  await expectForbid(
    'PUT',
    '/api/v1/admin/plans/Pro',
    { id: 'Pro', maxActiveTests: 99 },
    adminToken,
    'plans'
  )

  console.log('platform write allowed for SA…')
  const flags = await req('GET', '/api/v1/admin/feature-flags', null, saToken)
  await req('PUT', '/api/v1/admin/feature-flags', { ...flags.flags }, saToken)
  console.log('  OK SA feature-flags')

  // --- Branding: own tenant OK, other / platform forbidden ---
  console.log('branding tenant bind…')
  const davCfg = await req('GET', '/api/v1/admin/login-configs/dav', null, adminToken)
  await req(
    'PUT',
    '/api/v1/admin/login-configs/dav',
    {
      ...davCfg.config,
      loginContent: {
        ...davCfg.config.loginContent,
        form: {
          ...davCfg.config.loginContent.form,
          heading: 'Authz own tenant',
        },
      },
    },
    adminToken
  )
  console.log('  OK own tenant branding')

  await expectForbid(
    'PUT',
    '/api/v1/admin/login-configs/lakshya',
    {
      subdomain: 'lakshya',
      tenantId: 'org-ssc-coach',
      loginContent: { form: { heading: 'hack' } },
    },
    adminToken,
    'cross-tenant branding'
  )
  await expectForbid(
    'PUT',
    '/api/v1/admin/login-configs/_platform',
    {
      subdomain: '',
      tenantId: 'platform',
      loginContent: { form: { heading: 'hack platform' } },
    },
    adminToken,
    'platform branding'
  )
  // Body tenantId spoof while path is own subdomain
  await expectForbid(
    'PUT',
    '/api/v1/admin/login-configs/dav',
    {
      ...davCfg.config,
      tenantId: 'org-ssc-coach',
      subdomain: 'dav',
    },
    adminToken,
    'branding tenantId spoof'
  )

  // --- Invoices: own org readable; other org blocked ---
  console.log('invoice org scoping…')
  await req('GET', '/api/v1/admin/invoices/inv-dav-1', null, adminToken)
  console.log('  OK own invoice get')
  await expectForbid('GET', '/api/v1/admin/invoices/inv-ssc-1', null, adminToken, 'cross-org invoice get')
  await expectForbid(
    'POST',
    '/api/v1/admin/invoices/inv-ssc-1/refund',
    { reason: 'authz' },
    adminToken,
    'cross-org invoice refund'
  )
  await expectForbid(
    'POST',
    '/api/v1/admin/invoices/inv-ssc-1/release-payout',
    {},
    adminToken,
    'cross-org invoice payout'
  )

  // --- Impersonation: own teacher OK; other org + staff denied ---
  console.log('impersonation binding…')
  const okImp = await req(
    'POST',
    '/api/v1/admin/impersonate',
    { role: 'teacher', userId: 't1' },
    adminToken
  )
  if (okImp.user?.role !== 'teacher' || !okImp.accessToken) {
    throw new Error('Expected impersonation of own teacher')
  }
  console.log('  OK own teacher impersonate')

  await expectForbid(
    'POST',
    '/api/v1/admin/impersonate',
    { role: 'teacher', userId: 't2' },
    adminToken,
    'cross-org teacher impersonate'
  )
  await expectForbid(
    'POST',
    '/api/v1/admin/impersonate',
    { role: 'admin', userId: 'mem-admin-dav', phone: '7838196516' },
    adminToken,
    'staff impersonate'
  )

  // SA cannot use Admin impersonate (role gate)
  await expectForbid(
    'POST',
    '/api/v1/admin/impersonate',
    { role: 'teacher', userId: 't1' },
    saToken,
    'SA impersonate via admin route'
  )

  // --- SA scoped as Admin: teachers stay in institution ---
  console.log('SA scope institution filter…')
  const scoped = await fetch(`${BASE}/api/v1/admin/teachers`, {
    headers: {
      Authorization: `Bearer ${saToken}`,
      'X-Scope-Membership': 'mem-admin-dav',
      'X-Scope-Institution': 'org-dav',
    },
  })
  const scopedJson = await scoped.json()
  if (!scoped.ok) throw new Error(`SA scoped teachers failed: ${JSON.stringify(scopedJson)}`)
  if ((scopedJson.teachers || []).some((t) => t.orgId && t.orgId !== 'org-dav')) {
    throw new Error('SA scoped teachers leaked another institution')
  }
  console.log('  OK scoped teachers=', scopedJson.teachers?.length)

  const badScope = await fetch(`${BASE}/api/v1/admin/teachers`, {
    headers: {
      Authorization: `Bearer ${saToken}`,
      'X-Scope-Membership': 'mem-admin-dav',
      'X-Scope-Institution': 'org-fake',
    },
  })
  if (badScope.status !== 403) {
    throw new Error(`Expected 403 mismatched SA scope, got ${badScope.status}`)
  }
  console.log('  OK mismatched scope 403')

  // --- Teacher: cascade key, IDOR, suspended gates, papers catalog ---
  console.log('teacher authz…')
  const teacher = await login('7838196517')
  const teacherToken = teacher.accessToken
  if (teacher.user?.id !== 'teacher-6517') {
    throw new Error(`Expected session id teacher-6517, got ${teacher.user?.id}`)
  }

  const markerMax = 71
  const teacherPut = await req(
    'PUT',
    '/api/v1/teacher/student-config',
    {
      priceMin: 1,
      priceMax: markerMax,
      maxActiveTests: 3,
      allowPaidTests: true,
    },
    teacherToken
  )
  if (teacherPut.teacherId !== 't1') {
    throw new Error(`Teacher student-config must key t1, got ${teacherPut.teacherId}`)
  }
  console.log('  OK teacher student-config keyed by t1 (not session id)')

  const adminCfg = await req('GET', '/api/v1/admin/teachers/t1/student-config', null, adminToken)
  if (adminCfg.local?.priceMax !== markerMax) {
    throw new Error(
      `Admin/Teacher cascade mismatch: admin local.priceMax=${adminCfg.local?.priceMax} expected ${markerMax}`
    )
  }
  console.log('  OK Admin↔Teacher same student-config key')

  await req(
    'GET',
    '/api/v1/teacher/students/mem-student-dav/student-config',
    null,
    teacherToken
  )
  console.log('  OK owner student-config get')

  const peerPhone = `9${String(Date.now()).slice(-9)}`
  const peerOnboard = await req(
    'POST',
    '/api/v1/admin/teachers/onboard',
    {
      name: 'Authz Peer Teacher',
      phone: peerPhone,
      kycVerified: true,
      plan: 'Free',
    },
    adminToken
  )
  if (!peerOnboard.teacher?.id) throw new Error('Peer teacher onboard failed')
  const peer = await login(peerPhone)
  await expectForbid(
    'GET',
    '/api/v1/teacher/students/mem-student-dav/student-config',
    null,
    peer.accessToken,
    'peer teacher student-config IDOR'
  )

  await req('POST', '/api/v1/admin/teachers/t1/suspend', { reason: 'authz smoke' }, adminToken)
  await expectForbid(
    'POST',
    '/api/v1/teacher/users/onboard',
    { name: 'Blocked Kid', phone: '9000000022', role: 'student' },
    teacherToken,
    'suspended teacher onboard'
  )
  await expectForbid(
    'PUT',
    '/api/v1/teacher/student-config',
    { priceMin: 0, priceMax: 9, maxActiveTests: 1, allowPaidTests: false },
    teacherToken,
    'suspended teacher student-config'
  )
  await req('POST', '/api/v1/admin/teachers/t1/reinstate', {}, adminToken)
  console.log('  OK suspended gates + reinstate')

  const draft = await req('POST', '/api/v1/teacher/papers', {}, teacherToken)
  if (!draft.paper?.id?.startsWith('p-draft-')) {
    throw new Error(`Expected p-draft-* create, got ${draft.paper?.id}`)
  }
  const drafts = await req('GET', '/api/v1/teacher/papers?status=draft', null, teacherToken)
  if (!(drafts.papers || []).some((p) => p.id === draft.paper.id)) {
    throw new Error('Created draft missing from teacher papers list')
  }
  console.log('  OK teacher paper create in API catalog')

  await expectForbid(
    'POST',
    '/api/v1/teacher/users/onboard',
    { name: 'Staff Spoof', phone: '7838196516', role: 'student' },
    teacherToken,
    'teacher onboard admin phone'
  )
  await expectForbid(
    'POST',
    '/api/v1/teacher/users/onboard',
    { name: 'SA Spoof', phone: '7838196550', role: 'student' },
    teacherToken,
    'teacher onboard SA phone'
  )

  // Cross-org paper: t2 seed paper must not be readable by DAV teacher
  const otherOrgPaper = 'p-ssc-live-1'
  const crossPaper = await raw('GET', `/api/v1/teacher/papers/${otherOrgPaper}`, null, teacherToken)
  if (crossPaper.status !== 403 && crossPaper.status !== 404) {
    throw new Error(
      `Expected 403/404 for other-org paper, got ${crossPaper.status} ${JSON.stringify(crossPaper.json)}`
    )
  }
  console.log(`  OK cross-org paper blocked (${crossPaper.status})`)

  console.log('AUTHZ SMOKE OK')
}

main().catch((e) => {
  console.error('AUTHZ SMOKE FAIL', e.message)
  process.exit(1)
})
