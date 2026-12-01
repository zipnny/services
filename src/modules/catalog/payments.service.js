/**
 * Student entitlement check + mock checkout unlock.
 */
const store = require('../../store/memoryStore')
const { getPublicPaper } = require('./catalog.service')

const GST_RATE = 18
const DEMO_GSTIN = '29AAAAA0000A1Z5'

function studentUserIds(user) {
  const digits = String(user.phone || '').replace(/\D/g, '')
  const membership = store
    .listInstitutionMemberships({ role: 'student', activeOnly: false })
    .find((m) => store.normalizePhone(m.phone) === store.normalizePhone(user.phone))
  return [
    user.id,
    user.membershipId,
    membership?.id,
    digits ? `student-${digits.slice(-4)}` : null,
    digits || null,
  ].filter(Boolean)
}

function requireStudent(user) {
  if (!user || user.role !== 'student') {
    const err = new Error('Students only')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
}

function primaryStudentId(user) {
  const membership = store
    .listInstitutionMemberships({ role: 'student', activeOnly: true })
    .find((m) => store.normalizePhone(m.phone) === store.normalizePhone(user.phone))
  return membership?.id || user.id
}

function buildInvoiceAmounts(taxableInr, commissionPercent, gstRatePercent, tdsPercent) {
  const taxable = Math.max(0, Number(taxableInr) || 0)
  const gst = Math.round(taxable * (gstRatePercent / 100) * 100) / 100
  const total = Math.round((taxable + gst) * 100) / 100
  const platformFee = Math.round(taxable * (commissionPercent / 100) * 100) / 100
  const teacherNet = Math.round((taxable - platformFee) * 100) / 100
  const tdsAmount = Math.round(teacherNet * (tdsPercent / 100) * 100) / 100
  const teacherPayout = Math.round((teacherNet - tdsAmount) * 100) / 100
  return {
    gstRatePercent,
    gstAmountInr: gst,
    totalInr: total,
    platformFeeInr: platformFee,
    teacherNetInr: teacherNet,
    tdsPercent,
    tdsAmountInr: tdsAmount,
    teacherPayoutInr: teacherPayout,
  }
}

function computeDiscount(coupon, priceInr) {
  if (!coupon) return 0
  if (coupon.kind === 'flat') return Math.min(priceInr, Math.max(0, Number(coupon.value) || 0))
  const pct = Math.min(100, Math.max(0, Number(coupon.value) || 0))
  return Math.round(priceInr * (pct / 100) * 100) / 100
}

function checkEntitlement(user, paperId) {
  requireStudent(user)
  const paper = getPublicPaper(paperId, user)
  const free = !(Number(paper.priceInr) > 0)
  if (free) {
    return {
      unlocked: true,
      free: true,
      paper,
      commissionPercent: store.getPlatformConfig().commissionPercent ?? 15,
    }
  }
  const unlocked = store.hasEntitlement(new Set(studentUserIds(user)), paperId)
  return {
    unlocked,
    free: false,
    paper,
    commissionPercent: store.getPlatformConfig().commissionPercent ?? 15,
  }
}

function previewCoupon(user, paperId, code) {
  requireStudent(user)
  const paper = getPublicPaper(paperId, user)
  const priceInr = Number(paper.priceInr) || 0
  if (priceInr <= 0) {
    const err = new Error('Coupon not needed for free tests')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Coupon not needed for free tests']
    throw err
  }
  const coupon = store.findCouponByCode(code)
  if (!coupon) {
    const err = new Error('Invalid coupon code')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Invalid coupon code']
    throw err
  }
  if (!coupon.active) {
    const err = new Error('Coupon is inactive')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Coupon is inactive']
    throw err
  }
  if (coupon.usedCount >= coupon.maxUses) {
    const err = new Error('Coupon usage limit reached')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Coupon usage limit reached']
    throw err
  }
  const discountInr = computeDiscount(coupon, priceInr)
  const payableInr = Math.max(0, Math.round((priceInr - discountInr) * 100) / 100)
  return {
    preview: {
      code: coupon.code,
      discountInr,
      payableInr,
      labelEn: coupon.labelEn,
      labelHi: coupon.labelHi,
    },
  }
}

function checkout(user, paperId, { outcome = 'success', couponCode } = {}) {
  requireStudent(user)
  const platform = store.getPlatformConfig()
  if (platform.maintenanceMode) {
    const err = new Error('Maintenance mode — payments are paused.')
    err.status = 503
    err.code = 'MAINTENANCE'
    throw err
  }
  const paper = getPublicPaper(paperId, user)
  const userId = primaryStudentId(user)
  const idSet = new Set(studentUserIds(user))

  if (!(Number(paper.priceInr) > 0)) {
    const entitlement = store.upsertEntitlement({
      userId,
      paperId,
      amountInr: 0,
      status: 'unlocked',
    })
    return {
      entitlement,
      payment: {
        id: `pay-free-${Date.now()}`,
        userId,
        paperId,
        amountInr: 0,
        status: 'success',
        createdAt: Date.now(),
      },
      invoice: null,
    }
  }

  if (store.hasEntitlement(idSet, paperId)) {
    const existing = store.listEntitlements({ paperIds: [paperId], userIds: idSet })[0]
    return {
      entitlement: existing,
      payment: {
        id: `pay-existing-${Date.now()}`,
        userId,
        paperId,
        amountInr: existing.amountInr,
        status: 'success',
        createdAt: Date.now(),
      },
      invoice: null,
    }
  }

  let taxableInr = Number(paper.priceInr) || 0
  let discountInr = 0
  let appliedCode
  if (couponCode?.trim()) {
    const { preview } = previewCoupon(user, paperId, couponCode)
    discountInr = preview.discountInr
    taxableInr = preview.payableInr
    appliedCode = preview.code
  }

  const payment = {
    id: `pay-${Date.now()}`,
    userId,
    paperId,
    amountInr: taxableInr,
    status: outcome === 'success' ? 'success' : 'failed',
    createdAt: Date.now(),
  }

  if (outcome !== 'success') {
    const err = new Error('Payment failed. You can retry — no amount was charged in this mock.')
    err.status = 402
    err.code = 'PAYMENT_FAILED'
    err.errors = [err.message]
    err.payment = payment
    throw err
  }

  if (appliedCode) store.incrementCouponUse(appliedCode)

  const entitlement = store.upsertEntitlement({
    userId,
    paperId,
    amountInr: taxableInr,
    status: 'unlocked',
  })

  const commissionPercent = Number(platform.commissionPercent) || 15
  const tdsPercent = Number(platform.tdsPercent) || 0
  const amounts = buildInvoiceAmounts(taxableInr, commissionPercent, GST_RATE, tdsPercent)
  const teacher = store.getTeacher(paper.ownerTeacherId || paper.teacherId)
  const kycOk = teacher?.kycVerified !== false
  const hold = platform.holdPayoutWithoutKyc !== false && !kycOk
  const invoice = store.upsertInvoice({
    id: `inv-${payment.id}`,
    paymentId: payment.id,
    userId,
    paperId: paper.id,
    paperTitleEn: paper.titleEn,
    paperTitleHi: paper.titleHi,
    teacherName: paper.teacherName || teacher?.name,
    teacherId: teacher?.id,
    taxableInr,
    gstRatePercent: amounts.gstRatePercent,
    gstAmountInr: amounts.gstAmountInr,
    totalInr: amounts.totalInr,
    commissionPercent,
    platformFeeInr: amounts.platformFeeInr,
    teacherNetInr: amounts.teacherNetInr,
    tdsPercent: amounts.tdsPercent,
    tdsAmountInr: amounts.tdsAmountInr,
    teacherPayoutInr: amounts.teacherPayoutInr,
    payoutStatus: hold ? 'held' : 'released',
    payoutHoldReason: hold ? 'KYC incomplete' : undefined,
    couponCode: appliedCode,
    discountInr: discountInr || undefined,
    createdAt: Date.now(),
    gstinDemo: DEMO_GSTIN,
  })

  store.appendAudit({
    action: 'payment',
    summaryEn: `Unlocked “${paper.titleEn}” for ₹${taxableInr}`,
    summaryHi: `अनलॉक “${paper.titleHi || paper.titleEn}” ₹${taxableInr}`,
    target: paper.id,
    actor: user,
  })

  return { entitlement, payment, invoice }
}

module.exports = {
  checkEntitlement,
  previewCoupon,
  checkout,
}
