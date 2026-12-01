#!/usr/bin/env node
/**
 * Smoke: SA flow + Admin assign / branding
 * Usage: node scripts/smoke.js   (API must already be running on PORT)
 */
const BASE = process.env.API_BASE || 'http://localhost:4090'
const OTP = process.env.DEMO_OTP || '123456'

async function req(method, path, body, token) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(`${method} ${path} → ${res.status} ${json.error || JSON.stringify(json)}`)
  }
  return json
}

async function login(phone) {
  await req('POST', '/api/v1/auth/otp/request', { phone, channel: 'sms' })
  const auth = await req('POST', '/api/v1/auth/otp/verify', { phone, code: OTP })
  if (!auth.accessToken) throw new Error(`No accessToken for ${phone}`)
  return auth
}

async function main() {
  console.log('health…')
  await req('GET', '/health')

  console.log('login-config platform…')
  await req('GET', '/api/v1/login-config')

  console.log('OTP verify (SA)…')
  const sa = await login('7838196550')
  const saToken = sa.accessToken
  console.log('  role=', sa.user.role)

  console.log('me…')
  await req('GET', '/api/v1/auth/me', null, saToken)

  console.log('stats…')
  const stats = await req('GET', '/api/v1/super/stats', null, saToken)
  console.log('  activeAdmins=', stats.stats.total, 'allRoles=', stats.stats.totalAllRoles)

  console.log('create admin + tenant subdomain…')
  const created = await req(
    'POST',
    '/api/v1/super/admins',
    {
      phone: '9998887776',
      name: 'Smoke Admin',
      institutionName: 'Smoke Admin School',
      subdomain: 'smoke-school',
      role: 'admin',
      limits: { teacherLimit: 10, userLimit: 100 },
    },
    saToken
  )
  console.log('  id=', created.membership.id, 'tenant=', created.membership.subdomain)

  console.log('login-config for new tenant…')
  const tenantCfg = await req('GET', '/api/v1/login-config?tenant=smoke-school')
  if (tenantCfg.config?.tenantId !== created.membership.institutionId) {
    throw new Error('Tenant login-config not mapped to new admin institution')
  }

  console.log('list staff memberships…')
  const list = await req('GET', '/api/v1/super/memberships?role=staff', null, saToken)
  console.log('  count=', list.memberships.length)

  console.log('update policy…')
  await req(
    'PATCH',
    `/api/v1/super/admins/${created.membership.id}/policy`,
    {
      permissions: { allowLanguageHi: true, manageBranding: true, createAdmins: true },
      limits: { teacherLimit: 12, userLimit: 200 },
    },
    saToken
  )

  console.log('tenant gate (unmapped on dav)…')
  const bad = await fetch(`${BASE}/api/v1/auth/otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '7838196550', tenant: 'dav' }),
  })
  const badJson = await bad.json()
  if (bad.status !== 403 || badJson.code !== 'LOGIN_NOT_MAPPED_TENANT') {
    throw new Error(`Expected LOGIN_NOT_MAPPED_TENANT, got ${bad.status} ${JSON.stringify(badJson)}`)
  }

  console.log('tenant OK (dav student)…')
  await req('POST', '/api/v1/auth/otp/request', { phone: '7838196518', tenant: 'dav' })

  console.log('Admin login…')
  const admin = await login('7838196516')
  const adminToken = admin.accessToken
  console.log('  role=', admin.user.role)

  console.log('capacity…')
  const cap = await req('GET', '/api/v1/admin/capacity', null, adminToken)
  console.log('  teachers=', cap.usage?.teachers, 'limit=', cap.usage?.teacherLimit)

  console.log('list orgs…')
  const orgs = await req('GET', '/api/v1/admin/orgs', null, adminToken)
  console.log('  count=', orgs.orgs.length)

  console.log('assign membership (parent)…')
  const assigned = await req(
    'POST',
    '/api/v1/admin/memberships',
    {
      phone: '9000111222',
      name: 'Smoke Parent',
      role: 'parent',
      institutionId: 'org-dav',
      institutionName: 'DAV Public School',
    },
    adminToken
  )
  console.log('  id=', assigned.membership.id)

  console.log('list teachers…')
  const teachers = await req('GET', '/api/v1/admin/teachers', null, adminToken)
  console.log('  count=', teachers.teachers.length)
  const davTeacher = teachers.teachers.find((t) => t.id === 't1') || teachers.teachers[0]
  if (!davTeacher) throw new Error('No DAV teacher to suspend')

  console.log('suspend teacher…')
  const suspendedT = await req(
    'POST',
    `/api/v1/admin/teachers/${davTeacher.id}/suspend`,
    { reason: 'Smoke suspend' },
    adminToken
  )
  if (suspendedT.teacher.status !== 'suspended') throw new Error('Teacher suspend failed')

  console.log('list teachers (suspended)…')
  const teachersAfter = await req('GET', '/api/v1/admin/teachers', null, adminToken)
  const listedSuspended = teachersAfter.teachers.find((t) => t.id === davTeacher.id)
  if (listedSuspended?.status !== 'suspended') throw new Error('Suspended status not listed')

  console.log('reinstate teacher…')
  const reinstatedT = await req(
    'POST',
    `/api/v1/admin/teachers/${davTeacher.id}/reinstate`,
    {},
    adminToken
  )
  if (reinstatedT.teacher.status !== 'active') throw new Error('Teacher reinstate failed')

  console.log('list papers…')
  const papers = await req('GET', '/api/v1/admin/papers?status=live', null, adminToken)
  console.log('  live=', papers.counts?.live, 'listed=', papers.papers.length)
  const livePaper = papers.papers[0]
  if (!livePaper) throw new Error('No live paper to suspend')

  console.log('suspend paper…')
  const suspendedP = await req(
    'POST',
    `/api/v1/admin/papers/${livePaper.id}/suspend`,
    { reason: 'Smoke paper suspend' },
    adminToken
  )
  if (suspendedP.paper.status !== 'suspended') throw new Error('Paper suspend failed')

  console.log('reinstate paper…')
  const reinstatedP = await req(
    'POST',
    `/api/v1/admin/papers/${livePaper.id}/reinstate`,
    {},
    adminToken
  )
  if (reinstatedP.paper.status !== 'live') throw new Error('Paper reinstate failed')

  console.log('in-review + approve…')
  const inReview = await req('GET', '/api/v1/admin/papers/in-review', null, adminToken)
  const reviewPaper = inReview.papers[0]
  if (!reviewPaper) throw new Error('No in-review paper')
  const approved = await req(
    'POST',
    `/api/v1/admin/papers/${reviewPaper.id}/approve`,
    {},
    adminToken
  )
  if (approved.paper.status !== 'live') throw new Error('Paper approve failed')
  console.log('  approved=', approved.paper.id)

  console.log('earnings…')
  const earnings = await req('GET', '/api/v1/admin/earnings?period=all', null, adminToken)
  console.log(
    '  sales=',
    earnings.report?.totals?.salesCount,
    'byTeacher=',
    earnings.report?.byTeacher?.length,
    'byTest=',
    earnings.report?.byTest?.length
  )
  if (!earnings.report?.byTeacher?.length) throw new Error('Expected earnings byTeacher rows')

  console.log('teacher dashboard…')
  const td = await req('GET', `/api/v1/admin/teachers/${davTeacher.id}/dashboard`, null, adminToken)
  console.log('  papers=', td.dashboard?.counts?.papersTotal, 'attempts=', td.dashboard?.counts?.attemptsTotal)
  if (!td.dashboard?.teacher) throw new Error('Teacher dashboard missing')

  console.log('student dashboard…')
  const sd = await req(
    'GET',
    '/api/v1/admin/students/dashboard?membershipId=mem-student-dav&phone=7838196518&name=Ananya%20Singh',
    null,
    adminToken
  )
  console.log('  attempts=', sd.dashboard?.counts?.attemptsTotal, 'spent=', sd.dashboard?.counts?.spentInr)
  if (!sd.dashboard?.student) throw new Error('Student dashboard missing')

  console.log('coupons list (tenant admin read OK)…')
  const coupons = await req('GET', '/api/v1/admin/coupons', null, adminToken)
  console.log('  count=', coupons.coupons?.length)
  if (!coupons.coupons?.some((c) => c.code === 'WELCOME10')) throw new Error('Seed coupon missing')
  console.log('coupons save as SA (platform write)…')
  const savedCoupon = await req(
    'POST',
    '/api/v1/admin/coupons',
    {
      id: `cpn-smoke-${Date.now()}`,
      code: 'SMOKE5',
      kind: 'percent',
      value: 5,
      active: true,
      maxUses: 50,
      usedCount: 0,
      labelEn: 'Smoke 5%',
      labelHi: 'स्मोक 5%',
    },
    saToken
  )
  if (savedCoupon.coupon?.code !== 'SMOKE5') throw new Error('Coupon save failed')
  const couponForbid = await fetch(`${BASE}/api/v1/admin/coupons`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      id: `cpn-forbid-${Date.now()}`,
      code: 'FORBID5',
      kind: 'percent',
      value: 5,
      active: true,
    }),
  })
  if (couponForbid.status !== 403) {
    throw new Error(`Expected tenant Admin 403 on coupon write, got ${couponForbid.status}`)
  }

  console.log('moderation list + dismiss…')
  const mods = await req('GET', '/api/v1/admin/moderation?status=open', null, adminToken)
  console.log('  open=', mods.flags?.length)
  const openFlag = mods.flags?.[0]
  if (!openFlag) throw new Error('Expected open moderation flag')
  const dismissed = await req(
    'POST',
    `/api/v1/admin/moderation/${openFlag.id}/resolve`,
    { action: 'dismiss', adminNote: 'Smoke dismiss' },
    adminToken
  )
  if (dismissed.flag?.status !== 'dismissed') throw new Error('Moderation dismiss failed')

  console.log('analytics…')
  const analytics = await req('GET', '/api/v1/admin/analytics', null, adminToken)
  console.log(
    '  live=',
    analytics.analytics?.livePapers,
    'attempts=',
    analytics.analytics?.attemptsTotal,
    'gmv=',
    analytics.analytics?.gmvInr
  )
  if (analytics.analytics?.attemptsTotal == null) throw new Error('Analytics missing')

  console.log('cms list (tenant) + update as SA…')
  const cms = await req('GET', '/api/v1/admin/cms', null, adminToken)
  console.log('  pages=', cms.pages?.length)
  const about = cms.pages?.find((p) => p.slug === 'about')
  if (!about) throw new Error('CMS about page missing')
  const cmsForbid = await fetch(`${BASE}/api/v1/admin/cms/about`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ ...about, titleEn: 'About forbidden' }),
  })
  if (cmsForbid.status !== 403) {
    throw new Error(`Expected tenant Admin 403 on CMS write, got ${cmsForbid.status}`)
  }
  const cmsSaved = await req(
    'PUT',
    '/api/v1/admin/cms/about',
    { ...about, titleEn: 'About the portal (smoke)' },
    saToken
  )
  if (cmsSaved.page?.titleEn !== 'About the portal (smoke)') throw new Error('CMS update failed')

  console.log('notifications list + preview (tenant) + update as SA…')
  const notifs = await req('GET', '/api/v1/admin/notifications', null, adminToken)
  console.log('  templates=', notifs.templates?.length)
  const resultTpl = notifs.templates?.find((t) => t.id === 'result_ready')
  if (!resultTpl) throw new Error('result_ready template missing')
  const notifForbid = await fetch(`${BASE}/api/v1/admin/notifications/result_ready`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ ...resultTpl, subjectEn: 'Forbidden subject' }),
  })
  if (notifForbid.status !== 403) {
    throw new Error(`Expected tenant Admin 403 on notification write, got ${notifForbid.status}`)
  }
  const notifSaved = await req(
    'PUT',
    '/api/v1/admin/notifications/result_ready',
    { ...resultTpl, subjectEn: 'Your result for {{test}} is ready (smoke)' },
    saToken
  )
  if (!notifSaved.template?.subjectEn?.includes('(smoke)')) {
    throw new Error('Notification template update failed')
  }
  const preview = await req(
    'POST',
    '/api/v1/admin/notifications/result_ready/preview',
    { lang: 'en' },
    adminToken
  )
  if (!preview.preview?.subject || !preview.preview?.body) {
    throw new Error('Notification preview failed')
  }

  console.log('feature flags get (tenant) + put as SA…')
  const flagsGet = await req('GET', '/api/v1/admin/feature-flags', null, adminToken)
  if (!flagsGet.flags || typeof flagsGet.flags.certificates !== 'boolean') {
    throw new Error('Feature flags get failed')
  }
  const flagsForbid = await fetch(`${BASE}/api/v1/admin/feature-flags`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ ...flagsGet.flags, glossary: !flagsGet.flags.glossary }),
  })
  if (flagsForbid.status !== 403) {
    throw new Error(`Expected tenant Admin 403 on feature-flags write, got ${flagsForbid.status}`)
  }
  const flagsPut = await req(
    'PUT',
    '/api/v1/admin/feature-flags',
    { ...flagsGet.flags, glossary: !flagsGet.flags.glossary },
    saToken
  )
  if (flagsPut.flags?.glossary === flagsGet.flags.glossary) {
    throw new Error('Feature flags put failed')
  }
  await req(
    'PUT',
    '/api/v1/admin/feature-flags',
    { glossary: flagsGet.flags.glossary },
    saToken
  )

  console.log('signup fields list (tenant) + update as SA…')
  const signup = await req('GET', '/api/v1/admin/signup-fields', null, adminToken)
  console.log('  fields=', signup.fields?.length)
  if (!signup.fields?.length) throw new Error('Signup fields missing')
  const city = signup.fields.find((f) => f.id === 'city')
  const signupForbid = await fetch(`${BASE}/api/v1/admin/signup-fields`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      fields: signup.fields.map((f) =>
        f.id === 'city' ? { ...f, required: !city?.required } : f
      ),
    }),
  })
  if (signupForbid.status !== 403) {
    throw new Error(`Expected tenant Admin 403 on signup-fields write, got ${signupForbid.status}`)
  }
  const signupSaved = await req(
    'PUT',
    '/api/v1/admin/signup-fields',
    {
      fields: signup.fields.map((f) =>
        f.id === 'city' ? { ...f, required: !city?.required } : f
      ),
    },
    saToken
  )
  const citySaved = signupSaved.fields?.find((f) => f.id === 'city')
  if (!citySaved || citySaved.required === Boolean(city?.required)) {
    throw new Error('Signup fields update failed')
  }
  await req('PUT', '/api/v1/admin/signup-fields', { fields: signup.fields }, saToken)

  console.log('plans list (tenant) + update as SA…')
  const plans = await req('GET', '/api/v1/admin/plans', null, adminToken)
  console.log('  plans=', plans.plans?.length)
  const pro = plans.plans?.find((p) => p.id === 'Pro')
  if (!pro) throw new Error('Pro plan missing')
  const planForbid = await fetch(`${BASE}/api/v1/admin/plans/Pro`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ ...pro, maxActiveTests: Number(pro.maxActiveTests) + 1 }),
  })
  if (planForbid.status !== 403) {
    throw new Error(`Expected tenant Admin 403 on plan write, got ${planForbid.status}`)
  }
  const planSaved = await req(
    'PUT',
    '/api/v1/admin/plans/Pro',
    { ...pro, maxActiveTests: Number(pro.maxActiveTests) + 1 },
    saToken
  )
  if (planSaved.plan?.maxActiveTests !== Number(pro.maxActiveTests) + 1) {
    throw new Error('Plan update failed')
  }
  await req('PUT', '/api/v1/admin/plans/Pro', pro, saToken)

  console.log('teacher papers list…')
  const teacher = await login('7838196517')
  const teacherToken = teacher.accessToken
  const teacherPapers = await req('GET', '/api/v1/teacher/papers', null, teacherToken)
  console.log(
    '  all=',
    teacherPapers.counts?.all,
    'live=',
    teacherPapers.counts?.live,
    'draft=',
    teacherPapers.counts?.draft
  )
  if (!teacherPapers.papers?.length) throw new Error('Teacher papers list empty')
  const liveOnly = await req('GET', '/api/v1/teacher/papers?status=live', null, teacherToken)
  if (liveOnly.papers?.some((p) => (p.status || 'draft') !== 'live')) {
    throw new Error('Teacher live filter returned non-live papers')
  }
  const teacherLive = liveOnly.papers[0]
  if (!teacherLive) throw new Error('No teacher live paper')
  const previewPaper = await req(
    'GET',
    `/api/v1/teacher/papers/${teacherLive.id}`,
    null,
    teacherToken
  )
  if (!previewPaper.paper?.questions?.length) {
    throw new Error('Teacher paper preview missing questions')
  }
  console.log('teacher clone live → draft…')
  const cloned = await req(
    'POST',
    `/api/v1/teacher/papers/${teacherLive.id}/clone`,
    {},
    teacherToken
  )
  if (cloned.paper?.status !== 'draft' || !cloned.paper?.id?.startsWith('p-clone-')) {
    throw new Error('Teacher clone failed')
  }
  if ((cloned.paper.questions || []).length !== previewPaper.paper.questions.length) {
    throw new Error('Cloned question count mismatch')
  }
  console.log('  clone=', cloned.paper.id)

  console.log('teacher dashboard (own students)…')
  const teacherDash = await req('GET', '/api/v1/teacher/dashboard', null, teacherToken)
  console.log(
    '  students=',
    teacherDash.dashboard?.counts?.uniqueStudents,
    'attempts=',
    teacherDash.dashboard?.counts?.attemptsTotal
  )
  if (teacherDash.dashboard?.counts?.attemptsTotal == null) {
    throw new Error('Teacher dashboard missing')
  }
  if (!teacherDash.dashboard.students?.length) {
    throw new Error('Teacher dashboard expected students for owned papers')
  }

  console.log('teacher earnings (own tests only)…')
  const teacherEarn = await req('GET', '/api/v1/teacher/earnings?period=all', null, teacherToken)
  const teacherInvs = await req('GET', '/api/v1/teacher/invoices', null, teacherToken)
  console.log(
    '  sales=',
    teacherEarn.report?.totals?.salesCount,
    'byTest=',
    teacherEarn.report?.byTest?.length,
    'invoices=',
    teacherInvs.invoices?.length
  )
  if (!teacherEarn.report?.byTest?.length) {
    throw new Error('Teacher earnings expected byTest rows')
  }
  if (teacherEarn.report.byTeacher?.some((r) => r.teacherName && r.teacherName !== 'Priya Sharma')) {
    throw new Error('Teacher earnings leaked another teacher')
  }
  if (teacherInvs.invoices?.some((i) => i.id === 'inv-ssc-1' || i.teacherName === 'Amit Verma')) {
    throw new Error('Teacher invoices leaked Amit Verma sales')
  }
  if (!teacherInvs.invoices?.some((i) => i.id === 'inv-dav-1')) {
    throw new Error('Teacher invoices missing own inv-dav-1')
  }

  console.log('teacher onboard student…')
  const teacherOnboard = await req(
    'POST',
    '/api/v1/teacher/users/onboard',
    { name: 'Smoke Teacher Student', phone: '9000333444', role: 'student' },
    teacherToken
  )
  if (teacherOnboard.membership?.role !== 'student') {
    throw new Error('Teacher student onboard failed')
  }
  console.log('  membership=', teacherOnboard.membership.id)

  console.log('teacher list onboarded students…')
  const myStudents = await req('GET', '/api/v1/teacher/users?role=student', null, teacherToken)
  if (!myStudents.memberships?.some((m) => m.id === teacherOnboard.membership.id)) {
    throw new Error('Teacher onboarded student list missing new membership')
  }
  console.log('  count=', myStudents.memberships.length)

  console.log('support ticket create + admin resolve…')
  const student = await login('7838196518')
  const studentToken = student.accessToken
  const filed = await req(
    'POST',
    '/api/v1/support/tickets',
    {
      category: 'other',
      subject: 'Smoke ticket',
      message: 'Opened by smoke test',
    },
    studentToken
  )
  if (!filed.ticket?.id) throw new Error('Ticket create failed')
  const mine = await req('GET', '/api/v1/support/tickets', null, studentToken)
  if (!mine.tickets?.some((t) => t.id === filed.ticket.id)) {
    throw new Error('My tickets missing created ticket')
  }
  const allTickets = await req('GET', '/api/v1/admin/tickets', null, adminToken)
  if (!allTickets.tickets?.some((t) => t.id === filed.ticket.id)) {
    throw new Error('Admin tickets missing created ticket')
  }
  const progressed = await req(
    'PATCH',
    `/api/v1/admin/tickets/${filed.ticket.id}`,
    { status: 'in_progress', adminNote: 'Smoke looking' },
    adminToken
  )
  if (progressed.ticket?.status !== 'in_progress') throw new Error('Ticket in_progress failed')
  const resolved = await req(
    'PATCH',
    `/api/v1/admin/tickets/${filed.ticket.id}`,
    { status: 'resolved', adminNote: 'Smoke done' },
    adminToken
  )
  if (resolved.ticket?.status !== 'resolved') throw new Error('Ticket resolve failed')

  console.log('branding save draft…')
  const cfg = await req('GET', '/api/v1/admin/login-configs/dav', null, adminToken)
  const draft = {
    ...cfg.config,
    loginContent: {
      ...cfg.config.loginContent,
      form: {
        ...cfg.config.loginContent.form,
        heading: 'Smoke draft login',
      },
    },
  }
  await req('PUT', '/api/v1/admin/login-configs/dav', draft, adminToken)

  console.log('branding publish…')
  const pub = await req('POST', '/api/v1/admin/login-configs/dav/publish', {}, adminToken)
  console.log('  version=', pub.config?.version)

  console.log('SA scope → one Admin institution…')
  const staff = await req('GET', '/api/v1/super/memberships?role=staff', null, saToken)
  const davAdmin = staff.memberships?.find((m) => m.id === 'mem-admin-dav') || staff.memberships?.[0]
  if (!davAdmin?.institutionId) throw new Error('No Admin membership for SA scope test')
  const scopedTeachers = await fetch(`${BASE}/api/v1/admin/teachers`, {
    headers: {
      Authorization: `Bearer ${saToken}`,
      'X-Scope-Membership': davAdmin.id,
      'X-Scope-Institution': davAdmin.institutionId,
    },
  }).then((r) => r.json())
  if (!scopedTeachers.ok) throw new Error(`SA scoped teachers failed: ${scopedTeachers.error}`)
  const leaked = (scopedTeachers.teachers || []).some(
    (t) => t.orgId && t.orgId !== davAdmin.institutionId
  )
  if (leaked) throw new Error('SA scoped teachers leaked another institution')
  console.log('  scoped teachers=', scopedTeachers.teachers?.length, 'org=', davAdmin.institutionId)

  const badScope = await fetch(`${BASE}/api/v1/admin/teachers`, {
    headers: {
      Authorization: `Bearer ${saToken}`,
      'X-Scope-Membership': davAdmin.id,
      'X-Scope-Institution': 'org-fake',
    },
  })
  if (badScope.status !== 403) {
    throw new Error(`Expected 403 for mismatched SA scope, got ${badScope.status}`)
  }

  console.log('Admin forbidden on /super…')
  const forbid = await fetch(`${BASE}/api/v1/super/stats`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  })
  if (forbid.status !== 403) {
    throw new Error(`Expected Admin 403 on /super/stats, got ${forbid.status}`)
  }

  console.log('SMOKE OK')
}

main().catch((e) => {
  console.error('SMOKE FAIL', e.message)
  process.exit(1)
})
