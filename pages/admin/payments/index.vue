<script setup lang="ts">
import type { DataTablePageEvent } from 'primevue/datatable'
import type {
  BankAccount,
  BillingPeriod,
  BillingPeriodChargeType,
  FlatDetail,
  FlatResidentRelationship,
  FlatSummary,
  MaintenanceDue,
  ResidentSummary,
} from '~/types/domain'
import ResidentAvatar from '~/components/residents/ResidentAvatar.vue'

definePageMeta({
  layout: 'admin',
  middleware: ['protected'],
  title: 'Payments',
})

type Paginated<T> = {
  items: T[]
  total: number
  page: number
  pageSize: number
}

type PaymentSummary = {
  id: string
  recordType?: 'PAYMENT' | 'CAM_ADVANCE'
  paymentDate: string
  amount: string
  mode: string
  transferKind: string | null
  status: string
  chargeType: BillingPeriodChargeType | null
  payerUserId: string | null
  flatId: string | null
  utrReference: string | null
  bankReference: string | null
  paymentProvider: string | null
  gatewayTransactionId: string | null
  gatewayPaymentId: string | null
  gatewayStatus: string | null
  gatewayPaidAt: string | null
  proofFilePath: string | null
  receiptNumber: string | null
  receiptFilePath: string | null
  createdAt: string
  flatNumber: string | null
  blockName: string | null
  payerName: string | null
  payerProfileImagePath: string | null
  payerProfileUpdatedAt: string | null
  camAdvanceCoverageId?: string | null
  coveredFrom?: string | null
  coveredUntil?: string | null
}

type CamAdvancePaymentSource =
  | 'MANUAL'
  | 'PAYMENT'
  | 'IMPORT'
  | 'OPENING_BALANCE'
  | 'LEGACY_MARKER'

type AdvanceCreditScope = 'ANY_BILL' | BillingPeriodChargeType

type PaymentAllocation = {
  id: string
  dueId: string
  billingPeriodId: string
  billingPeriodLabel: string
  billingPeriodChargeType: BillingPeriodChargeType
  dueAmount: string
  lateFeeComponent: string
  allocatedAmount: string
  remainingBalance: string
  allocationOrder: number
}

type PaymentAdvanceCredit = {
  id: string
  originalAmount: string
  currentBalance: string
  status: string
  applicableChargeType: BillingPeriodChargeType | null
  sourceBillingPeriodId: string | null
  sourceBillingPeriodLabel: string | null
  canClassifyAsDg: boolean
}

type PaymentSnapshot = {
  selectedDueIds?: string[]
  tenureMonths?: number
  advanceCreditScope?: AdvanceCreditScope
  cheque?: {
    chequeNumber?: string
    chequeDate?: string
    bankName?: string
  }
  account?: string
  overrideReason?: string
}

type PaymentDetail = {
  id: string
  payment_date: string
  amount: string
  mode: string
  transfer_kind: string | null
  status: string
  payer_user_id: string
  received_for_flat_id: string
  allocation_mode: string
  charge_type: BillingPeriodChargeType | null
  allocation_snapshot: PaymentSnapshot | null
  utr_reference: string | null
  bank_reference: string | null
  payment_provider: string | null
  gateway_order_id: string | null
  gateway_payment_id: string | null
  gateway_transaction_id: string | null
  gateway_payment_reference: string | null
  gateway_bank_reference: string | null
  gateway_attempt_status: string | null
  gateway_status: string | null
  gateway_paid_at: string | null
  verified_at: string | null
  receipt_number: string | null
  proof_file_path: string | null
  notes: string | null
  flat_number: string | null
  block_name: string | null
  payer_name: string | null
  allocations: PaymentAllocation[]
  advance_credits: PaymentAdvanceCredit[]
}

type PaymentsResponse = {
  ok: true
  data: Paginated<PaymentSummary> & {
    collectedAmount: string
    camAdvanceMatches?: PaymentSummary[]
  }
}
type DetailResponse = { ok: true; data: PaymentDetail }
type GatewayException = {
  paymentId: string
  flatNumber: string
  payerName: string
  amount: string
  reference: string
  gatewayPaymentId: string | null
  gatewayPaidAt: string | null
  attemptStatus: string
  lastError: string | null
  lastAttemptAt: string | null
}
type GatewayExceptionsResponse = { ok: true; data: GatewayException[] }
type PaymentUpdateResponse = {
  ok: true
  data: {
    previousAmount: number
    amount: number
    allocatedAmount: number | null
    advanceAmount: number | null
    advanceApplicableChargeType: BillingPeriodChargeType | null
    receiptInvalidated: boolean
    changed: boolean
  }
}
type DgAdvanceClassificationResponse = {
  ok: true
  data: {
    paymentId: string
    creditId: string
    applicableChargeType: 'DG_SET'
    amount: number
    receiptInvalidated: boolean
    financialValuesChanged: false
    journalRefreshed: false
  }
}
type ProofUploadResponse = {
  ok: true
  data: {
    filePath: string
    downloadUrl: string
  }
}
type FlatsResponse = { ok: true; data: Paginated<FlatSummary> }
type ResidentsResponse = { ok: true; data: Paginated<ResidentSummary> }
type PeriodsResponse = { ok: true; data: Paginated<BillingPeriod> }
type BankAccountsResponse = { ok: true; data: { items: BankAccount[] } }
type FlatDetailResponse = { ok: true; data: FlatDetail }
type DuesResponse = { ok: true; data: Paginated<MaintenanceDue> }
type SaveResponse = { ok: true; data: { id: string; updated?: boolean; deleted?: boolean } }

const api = useApi()
const toast = useToast()
const authStore = useAuthStore()

const query = reactive({
  page: 1,
  pageSize: 25,
  search: '',
  fromDate: '',
  toDate: '',
  flatId: '',
  payerUserId: '',
  billingPeriodId: '',
  chargeType: '',
  mode: '',
  status: '',
  receipt: '',
  proof: '',
  minAmount: '',
  maxAmount: '',
})

usePersistentReactiveState('admin-payments-filters', query, {
  omit: ['page'],
})

const paymentModes = [
  { label: 'All modes', value: '' },
  { label: 'Cash', value: 'CASH' },
  { label: 'UPI', value: 'UPI' },
  { label: 'Bank transfer', value: 'BANK_TRANSFER' },
  { label: 'Cheque', value: 'CHEQUE' },
  { label: 'Online gateway', value: 'ONLINE_GATEWAY' },
  { label: 'Advance credit', value: 'ADVANCE_CREDIT' },
]

const paymentChargeTypes = [
  { label: 'All payment types', value: '' },
  { label: 'CAM', value: 'CAM' },
  { label: 'DG Set', value: 'DG_SET' },
  { label: 'General', value: 'GENERAL' },
]

const editablePaymentModes = [
  { label: 'Cash', value: 'CASH' },
  { label: 'UPI', value: 'UPI' },
  { label: 'Bank transfer', value: 'BANK_TRANSFER' },
  { label: 'Cheque', value: 'CHEQUE' },
]

const transferKinds = [
  { label: 'NEFT', value: 'NEFT' },
  { label: 'IMPS', value: 'IMPS' },
  { label: 'RTGS', value: 'RTGS' },
  { label: 'Bank transfer', value: 'BANK_TRANSFER' },
]

const camAdvanceSourceOptions: Array<{ label: string; value: CamAdvancePaymentSource }> = [
  { label: 'Manual', value: 'MANUAL' },
  { label: 'Payment', value: 'PAYMENT' },
  { label: 'Import', value: 'IMPORT' },
  { label: 'Opening balance', value: 'OPENING_BALANCE' },
  { label: 'Legacy marker', value: 'LEGACY_MARKER' },
]

const allocationModes = [
  { label: 'Oldest unpaid first', value: 'OLDEST_UNPAID_FIRST' },
  { label: 'Selected periods', value: 'SELECTED_PERIODS' },
  { label: 'Tenure pack', value: 'TENURE_PACK' },
  { label: 'Keep entire amount as advance', value: 'ADVANCE_ONLY' },
]

const statusOptions = [
  { label: 'All statuses', value: '' },
  { label: 'Pending', value: 'PENDING' },
  { label: 'Verified', value: 'VERIFIED' },
  { label: 'Failed', value: 'FAILED' },
  { label: 'Cancelled', value: 'CANCELLED' },
]

const stateOptions = [
  { label: 'Any', value: '' },
  { label: 'Available', value: 'with' },
  { label: 'Missing', value: 'missing' },
]

const formatMoney = (value: number | string | null | undefined) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(Number(value ?? 0))

const formatAdvanceCreditScope = (scope: AdvanceCreditScope | null) => {
  if (scope === 'DG_SET') return 'DG Set-only'
  if (scope === 'CAM') return 'CAM-only'
  if (scope === 'GENERAL') return 'general-bill-only'
  return 'non-DG'
}

const formatPaymentChargeType = (chargeType: BillingPeriodChargeType | null) => {
  if (chargeType === 'DG_SET') return 'DG Set'
  if (chargeType === 'CAM') return 'CAM'
  if (chargeType === 'GENERAL') return 'General'
  return 'Unclassified'
}

const formatDate = (value: string | null | undefined) =>
  value
    ? new Date(value.length === 10 ? `${value}T00:00:00` : value).toLocaleDateString('en-IN', {
        dateStyle: 'medium',
      })
    : '-'

const formatContact = (value: string | null | undefined) => value || 'No contact'

const flatLabel = (payment: Pick<PaymentSummary, 'blockName' | 'flatNumber'>) =>
  [payment.blockName, payment.flatNumber].filter(Boolean).join(' ') || '-'

const isOnlineGatewayPayment = (
  payment: Pick<PaymentSummary, 'mode' | 'paymentProvider'>,
) => payment.mode === 'ONLINE_GATEWAY' || payment.paymentProvider === 'EASEBUZZ'

const canRecordOfflineForGateway = (payment: PaymentSummary) =>
  canEditPayment.value &&
  isOnlineGatewayPayment(payment) &&
  ['FAILED', 'CANCELLED'].includes(payment.status) &&
  !payment.gatewayPaidAt &&
  payment.gatewayStatus?.toLowerCase() !== 'success' &&
  Boolean(payment.flatId)

const openingOfflinePaymentId = ref<string | null>(null)

const recordOfflineForGateway = async (payment: PaymentSummary) => {
  if (!canRecordOfflineForGateway(payment)) return

  openingOfflinePaymentId.value = payment.id
  try {
    const { data: current } = await api<DetailResponse>(`/api/payments/${payment.id}`)
    if (
      !['FAILED', 'CANCELLED'].includes(current.status) ||
      current.gateway_paid_at ||
      current.gateway_status?.toLowerCase() === 'success'
    ) {
      toast.add({
        severity: 'warn',
        summary: 'Check gateway payment',
        detail: 'This gateway attempt has changed. Review its latest status before recording an office payment.',
        life: 8000,
      })
      await refresh()
      return
    }

    const selectedDueIds = current.allocation_snapshot?.selectedDueIds
    await navigateTo({
      path: '/admin/payments/new',
      query: {
        flatId: current.received_for_flat_id,
        chargeType: current.charge_type ?? undefined,
        dueId: selectedDueIds?.length === 1 ? selectedDueIds[0] : undefined,
        amount: current.amount,
        offlineReplacement: 'true',
      },
    })
  } catch (error) {
    toast.add({
      severity: 'error',
      summary: 'Could not open payment form',
      detail: getApiErrorMessage(error, 'Try again from the payment record.'),
      life: 8000,
    })
  } finally {
    openingOfflinePaymentId.value = null
  }
}

const isOnlineGatewayDetail = (
  payment: Pick<PaymentDetail, 'mode' | 'payment_provider'>,
) => payment.mode === 'ONLINE_GATEWAY' || payment.payment_provider === 'EASEBUZZ'

const referenceLabel = (
  payment: Pick<
    PaymentSummary,
    'mode' | 'paymentProvider' | 'gatewayTransactionId' | 'utrReference' | 'bankReference'
  >,
) =>
  isOnlineGatewayPayment(payment)
    ? payment.gatewayTransactionId || '-'
    : payment.utrReference || payment.bankReference || '-'

const isCamAdvancePayment = (payment: Pick<PaymentSummary, 'recordType' | 'id' | 'mode'>) =>
  payment.recordType === 'CAM_ADVANCE' ||
  payment.mode === 'CAM_ADVANCE' ||
  payment.id.startsWith('cam-advance:')

const paymentModeLabel = (payment: Pick<PaymentSummary, 'mode' | 'transferKind'>) =>
  payment.mode === 'CAM_ADVANCE'
    ? [payment.transferKind, 'CAM advance'].filter(Boolean).join(' · ')
    : payment.transferKind || payment.mode

const paymentDisplayModeLabel = (payment: PaymentSummary) =>
  isOnlineGatewayPayment(payment) ? 'Easebuzz online' : paymentModeLabel(payment)

const paymentDateLabel = (payment: PaymentSummary) =>
  isCamAdvancePayment(payment) && payment.coveredFrom && payment.coveredUntil
    ? `${formatDate(payment.coveredFrom)} - ${formatDate(payment.coveredUntil)}`
    : formatDate(payment.paymentDate)

const buildPaymentFilters = () => ({
  search: query.search || undefined,
  fromDate: query.fromDate || undefined,
  toDate: query.toDate || undefined,
  flatId: query.flatId || undefined,
  payerUserId: query.payerUserId || undefined,
  billingPeriodId: query.billingPeriodId || undefined,
  chargeType: query.chargeType || undefined,
  mode: query.mode || undefined,
  status: query.status || undefined,
  receipt: query.receipt || undefined,
  proof: query.proof || undefined,
  minAmount: query.minAmount || undefined,
  maxAmount: query.maxAmount || undefined,
})

const paymentExcelExportUrl = computed(() => {
  const params = new URLSearchParams({ export: 'xlsx' })
  Object.entries(buildPaymentFilters()).forEach(([key, value]) => {
    if (value) params.set(key, value)
  })
  return `/api/payments?${params.toString()}`
})

const loadPayments = () =>
  api<PaymentsResponse>('/api/payments', {
    query: { page: query.page, pageSize: query.pageSize, ...buildPaymentFilters() },
  })

const [
  paymentsAsyncData,
  flatsAsyncData,
  residentsAsyncData,
  periodsAsyncData,
  bankAccountsAsyncData,
] = await Promise.all([
  useAsyncData('admin-payments', loadPayments, {
    watch: [query],
  }),
  useAsyncData('payment-flat-options', () =>
    api<FlatsResponse>('/api/admin/flats', {
      query: { page: 1, pageSize: 2000, sortBy: 'flatNumber', sortDirection: 'asc' },
    }),
  ),
  useAsyncData('payment-resident-options', () =>
    api<ResidentsResponse>('/api/admin/residents', {
      query: { page: 1, pageSize: 2000, sortBy: 'fullName', sortDirection: 'asc' },
    }),
  ),
  useAsyncData('payment-period-options', () =>
    api<PeriodsResponse>('/api/admin/billing/periods', {
      query: { page: 1, pageSize: 2000, sortBy: 'startDate', sortDirection: 'desc' },
    }),
  ),
  useAsyncData('payment-bank-account-options', () =>
    api<BankAccountsResponse>('/api/admin/finance/bank-accounts', {
      query: { isActive: 'true' },
    }),
  ),
])

const { data, pending, refresh } = paymentsAsyncData
const { data: gatewayExceptionsData, refresh: refreshGatewayExceptions } =
  await useAsyncData('admin-payment-gateway-exceptions', () =>
    api<GatewayExceptionsResponse>('/api/admin/payments/exceptions'),
  )
const gatewayExceptions = computed(() => gatewayExceptionsData.value?.data ?? [])
const retryingGatewayPaymentId = ref<string | null>(null)
const retryGatewayPayment = async (paymentId: string) => {
  retryingGatewayPaymentId.value = paymentId
  try {
    await api(`/api/admin/payments/${paymentId}/retry`, { method: 'POST' })
    toast.add({ severity: 'success', summary: 'Payment reconciled', detail: 'Receipt processing has been queued.', life: 7000 })
  } catch (error) {
    toast.add({ severity: 'error', summary: 'Recovery needs attention', detail: getApiErrorMessage(error, 'Check the latest processing error and retry after fixing it.'), life: 9000 })
  } finally {
    retryingGatewayPaymentId.value = null
    await Promise.all([refresh(), refreshGatewayExceptions()])
  }
}
const { data: flatsData } = flatsAsyncData
const { data: residentsData } = residentsAsyncData
const { data: periodsData } = periodsAsyncData
const { data: bankAccountsData } = bankAccountsAsyncData

const payments = computed(() => data.value?.data.items ?? [])
const camAdvanceMatches = computed(() => data.value?.data.camAdvanceMatches ?? [])
const totalRecords = computed(() => data.value?.data.total ?? 0)

const flatOptions = computed(() => [
  { label: 'All flats', value: '' },
  ...(flatsData.value?.data.items ?? []).map((flat) => ({
    label: `${flat.blockName} ${flat.flatNumber}`,
    value: flat.id,
  })),
])

const residentOptions = computed(() => [
  { label: 'All residents', value: '' },
  ...(residentsData.value?.data.items ?? []).map((resident) => ({
    label: resident.fullName,
    value: resident.id,
  })),
])

const periodOptions = computed(() => [
  { label: 'All periods', value: '' },
  ...(periodsData.value?.data.items ?? []).map((period) => ({
    label: period.label,
    value: period.id,
  })),
])

const accountOptions = computed(() =>
  (bankAccountsData.value?.data.items ?? []).map((account) => ({
    label: `${account.accountName} · ${account.bankName} · ${account.accountNumberMasked}`,
    value: account.id,
  })),
)

const autoDepositAccountId = computed(() => {
  const accounts = bankAccountsData.value?.data.items ?? []
  if (accounts.length === 1) return accounts[0]?.id ?? ''
  return accounts.find((account) => account.isDefault)?.id ?? ''
})

const kpis = computed(() => ({
  verified: payments.value.filter((payment) => payment.status === 'VERIFIED').length,
  missingReceipts: payments.value.filter((payment) => !payment.receiptNumber).length,
  missingProof: payments.value.filter(
    (payment) =>
      !isCamAdvancePayment(payment) &&
      !isOnlineGatewayPayment(payment) &&
      !payment.proofFilePath,
  ).length,
}))

const hasActiveFilters = computed(() =>
  Object.entries(query).some(([key, value]) => !['page', 'pageSize'].includes(key) && Boolean(value)),
)
const canEditPayment = computed(() => ['ADMIN', 'MANAGER'].includes(authStore.me?.user.role ?? ''))
const canRecoverGatewayPayment = computed(() =>
  authStore.me?.user.permissions?.includes('dues.manage') ?? false,
)

watch(
  () => [
    query.search,
    query.fromDate,
    query.toDate,
    query.flatId,
    query.payerUserId,
    query.billingPeriodId,
    query.chargeType,
    query.mode,
    query.status,
    query.receipt,
    query.proof,
    query.minAmount,
    query.maxAmount,
  ],
  () => {
    query.page = 1
  },
)

const selectedPayment = ref<PaymentDetail | null>(null)
const detailVisible = ref(false)
const detailPending = ref(false)
const dgClassificationVisible = ref(false)
const dgClassificationSaving = ref(false)
const dgClassificationCredit = ref<PaymentAdvanceCredit | null>(null)
const dgClassificationReason = ref('')
const proofInput = ref<HTMLInputElement | null>(null)
const proofTargetPaymentId = ref<string | null>(null)
const proofUploadingId = ref<string | null>(null)
const paymentEditVisible = ref(false)
const paymentEditLoading = ref(false)
const paymentEditSaving = ref(false)
const paymentEditPayment = ref<PaymentDetail | null>(null)
const paymentEditWaivedAllocations = ref<PaymentAllocation[]>([])
const isOnlineGatewayEdit = computed(
  () => paymentEditPayment.value?.mode === 'ONLINE_GATEWAY',
)
const paymentEditFlat = ref<FlatDetail | null>(null)
const paymentEditDues = ref<MaintenanceDue[]>([])
const paymentEditForm = reactive({
  flatId: '',
  chargeType: 'CAM' as BillingPeriodChargeType,
  payerUserId: '',
  amount: null as number | null,
  paymentDate: '',
  account: '',
  mode: 'UPI',
  transferKind: '',
  utrReference: '',
  bankReference: '',
  chequeNumber: '',
  chequeDate: '',
  bankName: '',
  allocationMode: 'OLDEST_UNPAID_FIRST',
  advanceCreditScope: 'DG_SET' as AdvanceCreditScope,
  selectedDueIds: [] as string[],
  tenureMonths: '3',
  notes: '',
  allowDuplicateUtr: false,
  overrideReason: '',
})
const proofAccept = 'application/pdf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,image/jpeg,image/png,image/webp'
const proofAllowedMimeTypes = proofAccept.split(',')
const proofMaxSizeBytes = 10 * 1024 * 1024
const paymentEditSubmitted = ref(false)
const paymentEditFieldErrors = reactive<Record<string, string>>({})
const camAdvanceEditVisible = ref(false)
const camAdvanceEditSaving = ref(false)
const camAdvanceEditPayment = ref<PaymentSummary | null>(null)
const camAdvanceEditForm = reactive({
  flatId: '',
  amount: null as number | null,
  coveredFrom: '',
  coveredUntil: '',
  source: 'MANUAL' as CamAdvancePaymentSource,
  reference: '',
  notes: '',
  isActive: true,
})

const paymentEditFieldError = (field: string) => paymentEditFieldErrors[field] ?? ''

const setPaymentEditFieldError = (field: string, message: string) => {
  if (!paymentEditFieldErrors[field]) {
    paymentEditFieldErrors[field] = message
  }
}

const clearPaymentEditFieldErrors = () => {
  for (const key of Object.keys(paymentEditFieldErrors)) {
    paymentEditFieldErrors[key] = ''
  }
}

const requirePaymentEditField = (field: string, value: unknown, message: string) => {
  if (
    value == null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  ) {
    setPaymentEditFieldError(field, message)
  }
}

const openDetail = async (payment: Pick<PaymentSummary, 'id'>) => {
  detailPending.value = true
  detailVisible.value = true

  try {
    const response = await api<DetailResponse>(`/api/payments/${payment.id}`)
    selectedPayment.value = response.data
  } finally {
    detailPending.value = false
  }
}

const openDgAdvanceClassification = (credit: PaymentAdvanceCredit) => {
  if (!credit.canClassifyAsDg) return

  dgClassificationCredit.value = credit
  dgClassificationReason.value = ''
  dgClassificationVisible.value = true
}

const classifyAdvanceAsDg = async () => {
  const payment = selectedPayment.value
  const credit = dgClassificationCredit.value
  const reason = dgClassificationReason.value.trim()
  if (!payment || !credit || reason.length < 5) {
    toast.add({
      severity: 'warn',
      summary: 'Reason required',
      detail: 'Enter a clear reason for classifying this receipt as DG advance.',
      life: 8000,
    })
    return
  }

  dgClassificationSaving.value = true
  try {
    const response = await api<DgAdvanceClassificationResponse>(
      `/api/admin/payments/${payment.id}/advance-credits/${credit.id}/classify-dg`,
      {
        method: 'POST',
        body: { reason },
      },
    )
    dgClassificationVisible.value = false
    toast.add({
      severity: 'success',
      summary: 'DG advance classified',
      detail: response.data.receiptInvalidated
        ? `${formatMoney(response.data.amount)} is now DG Set-only. The cached receipt was invalidated and will regenerate on download; financial entries were unchanged.`
        : `${formatMoney(response.data.amount)} is now DG Set-only. Financial entries were unchanged.`,
      life: 12000,
    })
    await refresh()
    await openDetail({ id: payment.id })
  } finally {
    dgClassificationSaving.value = false
  }
}

const resetFilters = () => {
  query.page = 1
  query.search = ''
  query.fromDate = ''
  query.toDate = ''
  query.flatId = ''
  query.payerUserId = ''
  query.billingPeriodId = ''
  query.chargeType = ''
  query.mode = ''
  query.status = ''
  query.receipt = ''
  query.proof = ''
  query.minAmount = ''
  query.maxAmount = ''
}

const copyReceipt = async (payment: PaymentSummary) => {
  if (isCamAdvancePayment(payment) || !payment.receiptNumber) return
  await navigator.clipboard.writeText(payment.receiptNumber)
  toast.add({ severity: 'success', summary: 'Receipt copied', life: 10000 })
}

const getPayerOptionTag = (relationship: FlatResidentRelationship) => {
  if (relationship.isBillingContact) return 'Billing contact'
  if (relationship.isPrimaryContact) return 'Primary contact'
  return relationship.relationshipType
}

const paymentEditPayerRelationships = computed(() =>
  (paymentEditFlat.value?.relationships ?? []).filter(
    (relationship) => relationship.isActive,
  ),
)

const paymentEditPayerOptions = computed(() =>
  paymentEditPayerRelationships.value.map((relationship) => ({
    label: [
      relationship.residentName,
      getPayerOptionTag(relationship),
      formatContact(relationship.residentMobileNumber ?? relationship.residentEmail),
    ].filter(Boolean).join(' · '),
    value: relationship.userId,
  })),
)

const paymentEditDefaultPayerUserId = computed(
  () =>
    paymentEditPayerRelationships.value.find((relationship) => relationship.isBillingContact)?.userId ??
    paymentEditPayerRelationships.value.find((relationship) => relationship.isPrimaryContact)?.userId ??
    paymentEditPayerRelationships.value[0]?.userId ??
    '',
)

const paymentEditDueOptions = computed(() => {
  const options = new Map<string, string>()

  for (const due of paymentEditDues.value) {
    if (due.isAdvanceCoverageRow || due.isCamAdvanceCovered) continue
    if (due.billingPeriodChargeType !== paymentEditForm.chargeType) continue
    if (['PAID', 'WAIVED', 'CANCELLED'].includes(due.status)) continue
    options.set(
      due.id,
      `${due.billingPeriodLabel} · ${formatMoney(due.balanceAmount)} balance`,
    )
  }

  for (const allocation of paymentEditForm.flatId === paymentEditPayment.value?.received_for_flat_id
    ? paymentEditPayment.value?.allocations ?? []
    : []) {
    if (allocation.billingPeriodChargeType !== paymentEditForm.chargeType) continue
    if (options.has(allocation.dueId)) continue
    options.set(
      allocation.dueId,
      `${allocation.billingPeriodLabel} · current allocation`,
    )
  }

  return Array.from(options, ([value, label]) => ({ value, label }))
})

const paymentEditAmount = computed(() => Number(paymentEditForm.amount ?? 0))
const paymentEditChangesAllocation = computed(() => {
  const payment = paymentEditPayment.value
  if (!payment || payment.status !== 'VERIFIED') return false

  const previousMode = payment.allocation_mode || 'OLDEST_UNPAID_FIRST'
  const previousChargeType = payment.charge_type ?? payment.allocations[0]?.billingPeriodChargeType
  const previousDueIds = payment.allocation_snapshot?.selectedDueIds?.length
    ? payment.allocation_snapshot.selectedDueIds
    : payment.allocations.map((allocation) => allocation.dueId)
  const selectedDuesChanged = paymentEditForm.allocationMode === 'SELECTED_PERIODS' &&
    (paymentEditForm.selectedDueIds.length !== previousDueIds.length ||
      paymentEditForm.selectedDueIds.some((dueId, index) => dueId !== previousDueIds[index]))

  return paymentEditAmount.value !== Number(payment.amount) ||
    paymentEditForm.paymentDate !== payment.payment_date ||
    paymentEditForm.flatId !== payment.received_for_flat_id ||
    paymentEditForm.chargeType !== previousChargeType ||
    paymentEditForm.allocationMode !== previousMode ||
    selectedDuesChanged ||
    (paymentEditForm.allocationMode === 'TENURE_PACK' &&
      Number(paymentEditForm.tenureMonths) !== payment.allocation_snapshot?.tenureMonths)
})
const paymentEditNeedsReference = computed(() =>
  ['UPI', 'BANK_TRANSFER'].includes(paymentEditForm.mode),
)
const paymentEditNeedsCheque = computed(() => paymentEditForm.mode === 'CHEQUE')
const paymentEditReferenceValue = computed(() =>
  paymentEditForm.utrReference.trim() || paymentEditForm.bankReference.trim(),
)
const paymentEditAdvanceCredits = computed(() => paymentEditPayment.value?.advance_credits ?? [])
const paymentEditHasExistingAdvanceCredit = computed(
  () => paymentEditAdvanceCredits.value.length > 0,
)
const paymentEditShowsAdvanceScope = computed(() =>
  paymentEditForm.allocationMode === 'ADVANCE_ONLY' &&
  !paymentEditHasExistingAdvanceCredit.value,
)

const validatePaymentEditForm = (showToast = false) => {
  clearPaymentEditFieldErrors()

  requirePaymentEditField('flatId', paymentEditForm.flatId, 'Select a flat.')
  requirePaymentEditField('chargeType', paymentEditForm.chargeType, 'Select CAM, DG Set, or general payment type.')
  requirePaymentEditField('payerUserId', paymentEditForm.payerUserId, 'Select a payer.')
  if (paymentEditAmount.value <= 0) {
    setPaymentEditFieldError('amount', 'Enter a payment amount greater than zero.')
  }
  requirePaymentEditField('paymentDate', paymentEditForm.paymentDate, 'Select a payment date.')
  requirePaymentEditField('account', paymentEditForm.account, 'Select the deposit account.')
  requirePaymentEditField('mode', paymentEditForm.mode, 'Select the payment mode.')

  if (paymentEditForm.mode === 'BANK_TRANSFER') {
    requirePaymentEditField('transferKind', paymentEditForm.transferKind, 'Select NEFT, IMPS, RTGS, or bank transfer.')
  }

  if (paymentEditNeedsReference.value && !paymentEditReferenceValue.value) {
    setPaymentEditFieldError('reference', 'Enter UTR or bank reference.')
  }

  if (paymentEditNeedsCheque.value) {
    requirePaymentEditField('chequeNumber', paymentEditForm.chequeNumber, 'Enter the cheque number.')
    requirePaymentEditField('chequeDate', paymentEditForm.chequeDate, 'Select the cheque date.')
    requirePaymentEditField('bankName', paymentEditForm.bankName, 'Enter the cheque bank.')
  }

  if (paymentEditForm.allocationMode === 'SELECTED_PERIODS') {
    requirePaymentEditField('selectedDueIds', paymentEditForm.selectedDueIds, 'Select at least one due row.')
    const availableDueIds = new Set(paymentEditDueOptions.value.map((option) => option.value))
    if (paymentEditForm.selectedDueIds.some((dueId) => !availableDueIds.has(dueId))) {
      setPaymentEditFieldError('selectedDueIds', 'Select a bill for the chosen flat.')
    }
  }

  if (paymentEditForm.allocationMode === 'TENURE_PACK') {
    const months = Number(paymentEditForm.tenureMonths)
    if (!Number.isInteger(months) || months <= 0) {
      setPaymentEditFieldError('tenureMonths', 'Enter a valid tenure in months.')
    }
  }

  if (paymentEditForm.allowDuplicateUtr) {
    requirePaymentEditField('overrideReason', paymentEditForm.overrideReason, 'Enter the duplicate reference approval reason.')
  }

  if (paymentEditWaivedAllocations.value.length && paymentEditChangesAllocation.value) {
    setPaymentEditFieldError(
      'allocation',
      'Undo the linked bill waiver in Billing Dues before changing this payment’s date, amount, or allocation.',
    )
  }

  const messages = Object.values(paymentEditFieldErrors).filter(Boolean)
  if (showToast && messages.length > 0) {
    toast.add({
      severity: 'warn',
      summary: paymentEditFieldErrors.allocation ? 'Payment change blocked' : 'Complete required fields',
      detail: messages[0],
      life: 8000,
    })
  }

  return messages.length === 0
}

const loadPaymentEditFlatContext = async (flatId: string) => {
  const [flatResponse, duesResponse] = await Promise.all([
    api<FlatDetailResponse>(`/api/admin/flats/${flatId}`),
    api<DuesResponse>('/api/admin/billing/dues', {
      query: {
        page: 1,
        pageSize: 500,
        flatId,
        sortBy: 'dueDate',
        sortDirection: 'asc',
      },
    }),
  ])

  paymentEditFlat.value = flatResponse.data
  paymentEditDues.value = duesResponse.data.items
  if (flatId === paymentEditPayment.value?.received_for_flat_id) {
    const dueById = new Map(paymentEditDues.value.map((due) => [due.id, due]))
    paymentEditWaivedAllocations.value = paymentEditPayment.value.allocations.filter(
      (allocation) => dueById.get(allocation.dueId)?.status === 'WAIVED',
    )
  }
}

const applyPaymentDetailToEditForm = (payment: PaymentDetail) => {
  const snapshot = payment.allocation_snapshot ?? {}
  const cheque = snapshot.cheque ?? {}
  const selectedDueIds =
    Array.isArray(snapshot.selectedDueIds) && snapshot.selectedDueIds.length > 0
      ? snapshot.selectedDueIds
      : payment.allocations.map((allocation) => allocation.dueId)

  paymentEditForm.flatId = payment.received_for_flat_id
  paymentEditForm.chargeType = payment.charge_type ?? payment.allocations[0]?.billingPeriodChargeType ?? 'CAM'
  paymentEditForm.payerUserId = payment.payer_user_id
  paymentEditForm.amount = Number(payment.amount)
  paymentEditForm.paymentDate = payment.payment_date
  paymentEditForm.account = snapshot.account ?? autoDepositAccountId.value
  paymentEditForm.mode = payment.mode
  paymentEditForm.transferKind = payment.transfer_kind ?? ''
  paymentEditForm.utrReference = payment.utr_reference ?? ''
  paymentEditForm.bankReference = payment.bank_reference ?? ''
  paymentEditForm.chequeNumber = cheque.chequeNumber ?? ''
  paymentEditForm.chequeDate = cheque.chequeDate ?? ''
  paymentEditForm.bankName = cheque.bankName ?? ''
  paymentEditForm.allocationMode = payment.allocation_mode || 'OLDEST_UNPAID_FIRST'
  paymentEditForm.advanceCreditScope = paymentEditForm.chargeType
  paymentEditForm.selectedDueIds = selectedDueIds
  paymentEditForm.tenureMonths = String(snapshot.tenureMonths ?? '3')
  paymentEditForm.notes = payment.notes ?? ''
  paymentEditForm.allowDuplicateUtr = false
  paymentEditForm.overrideReason = ''
  paymentEditSubmitted.value = false
  clearPaymentEditFieldErrors()
}

const openPaymentEdit = async (payment: PaymentSummary) => {
  if (isCamAdvancePayment(payment)) {
    openCamAdvanceEdit(payment)
    return
  }
  paymentEditVisible.value = true
  paymentEditLoading.value = true
  paymentEditPayment.value = null
  paymentEditWaivedAllocations.value = []
  paymentEditFlat.value = null
  paymentEditDues.value = []
  paymentEditSubmitted.value = false
  clearPaymentEditFieldErrors()

  try {
    const response = await api<DetailResponse>(`/api/payments/${payment.id}`)
    paymentEditPayment.value = response.data
    applyPaymentDetailToEditForm(response.data)
    if (response.data.mode !== 'ONLINE_GATEWAY') {
      await loadPaymentEditFlatContext(response.data.received_for_flat_id)
    }
  } catch {
    // useApi already displays the request error; leave the page usable.
    paymentEditVisible.value = false
  } finally {
    paymentEditLoading.value = false
  }
}

const openPaymentView = (payment: PaymentSummary) =>
  isOnlineGatewayPayment(payment)
    ? openPaymentEdit(payment)
    : openDetail(payment)

const openCamAdvanceEdit = (payment: PaymentSummary) => {
  if (!isCamAdvancePayment(payment) || !payment.camAdvanceCoverageId || !payment.flatId) return

  const source = camAdvanceSourceOptions.some((option) => option.value === payment.transferKind)
    ? payment.transferKind as CamAdvancePaymentSource
    : 'MANUAL'

  camAdvanceEditPayment.value = payment
  camAdvanceEditForm.flatId = payment.flatId
  camAdvanceEditForm.amount = payment.amount ? Number(payment.amount) : null
  camAdvanceEditForm.coveredFrom = payment.coveredFrom ?? payment.paymentDate
  camAdvanceEditForm.coveredUntil = payment.coveredUntil ?? payment.paymentDate
  camAdvanceEditForm.source = source
  camAdvanceEditForm.reference = payment.utrReference ?? ''
  camAdvanceEditForm.notes = payment.bankReference ?? ''
  camAdvanceEditForm.isActive = payment.status !== 'INACTIVE'
  camAdvanceEditVisible.value = true
}

const saveCamAdvanceEdit = async () => {
  const payment = camAdvanceEditPayment.value
  if (!payment?.camAdvanceCoverageId || !camAdvanceEditForm.flatId) return

  camAdvanceEditSaving.value = true
  try {
    await api<SaveResponse>(`/api/admin/billing/cam-advance-coverages/${payment.camAdvanceCoverageId}`, {
      method: 'PATCH',
      body: {
        flatId: camAdvanceEditForm.flatId,
        coveredFrom: camAdvanceEditForm.coveredFrom,
        coveredUntil: camAdvanceEditForm.coveredUntil,
        amount: camAdvanceEditForm.amount,
        source: camAdvanceEditForm.source,
        reference: camAdvanceEditForm.reference || null,
        notes: camAdvanceEditForm.notes || null,
        isActive: camAdvanceEditForm.isActive,
      },
    })

    toast.add({
      severity: 'success',
      summary: 'Advance payment updated',
      detail: 'The CAM advance record was updated from Payments.',
      life: 10000,
    })
    camAdvanceEditVisible.value = false
    await refresh()
  } finally {
    camAdvanceEditSaving.value = false
  }
}

const onPaymentEditFlatChange = async () => {
  const flatId = paymentEditForm.flatId
  if (!flatId) return

  paymentEditLoading.value = true
  try {
    await loadPaymentEditFlatContext(flatId)
    if (!paymentEditPayerOptions.value.some((option) => option.value === paymentEditForm.payerUserId)) {
      paymentEditForm.payerUserId = paymentEditDefaultPayerUserId.value
    }
    if (!paymentEditForm.account && autoDepositAccountId.value) {
      paymentEditForm.account = autoDepositAccountId.value
    }
    paymentEditForm.selectedDueIds = []
  } finally {
    paymentEditLoading.value = false
  }
}

watch(
  () => paymentEditForm.mode,
  () => {
    if (paymentEditForm.mode !== 'BANK_TRANSFER') paymentEditForm.transferKind = ''
    if (paymentEditForm.mode !== 'CHEQUE') {
      paymentEditForm.chequeNumber = ''
      paymentEditForm.chequeDate = ''
      paymentEditForm.bankName = ''
    }
  },
)

watch(autoDepositAccountId, (accountId) => {
  if (!paymentEditForm.account && accountId) {
    paymentEditForm.account = accountId
  }
}, { immediate: true })

watch(
  () => [
    paymentEditForm.flatId,
    paymentEditForm.chargeType,
    paymentEditForm.payerUserId,
    paymentEditForm.amount,
    paymentEditForm.paymentDate,
    paymentEditForm.account,
    paymentEditForm.mode,
    paymentEditForm.transferKind,
    paymentEditForm.utrReference,
    paymentEditForm.bankReference,
    paymentEditForm.chequeNumber,
    paymentEditForm.chequeDate,
    paymentEditForm.bankName,
    paymentEditForm.allocationMode,
    paymentEditForm.selectedDueIds.join(','),
    paymentEditForm.tenureMonths,
    paymentEditForm.allowDuplicateUtr,
    paymentEditForm.overrideReason,
  ],
  () => {
    if (paymentEditSubmitted.value) {
      validatePaymentEditForm(false)
    }
  },
)

const savePaymentEdit = async () => {
  const payment = paymentEditPayment.value
  if (!payment || payment.mode === 'ONLINE_GATEWAY') return

  paymentEditSubmitted.value = true
  if (!validatePaymentEditForm(true)) {
    return
  }

  paymentEditSaving.value = true
  try {
    const response = await api<PaymentUpdateResponse>(`/api/payments/${payment.id}`, {
      method: 'PATCH',
      body: {
        flatId: paymentEditForm.flatId,
        chargeType: paymentEditForm.chargeType,
        payerUserId: paymentEditForm.payerUserId,
        amount: paymentEditAmount.value,
        paymentDate: paymentEditForm.paymentDate,
        account: paymentEditForm.account || null,
        mode: paymentEditForm.mode,
        transferKind: paymentEditForm.mode === 'BANK_TRANSFER'
          ? paymentEditForm.transferKind || null
          : null,
        utrReference: paymentEditNeedsReference.value ? paymentEditForm.utrReference || null : null,
        bankReference: paymentEditNeedsReference.value ? paymentEditForm.bankReference || null : null,
        chequeNumber: paymentEditNeedsCheque.value ? paymentEditForm.chequeNumber || null : null,
        chequeDate: paymentEditNeedsCheque.value ? paymentEditForm.chequeDate || null : null,
        bankName: paymentEditNeedsCheque.value ? paymentEditForm.bankName || null : null,
        allocationMode: paymentEditForm.allocationMode,
        advanceCreditScope: paymentEditShowsAdvanceScope.value ? paymentEditForm.chargeType : undefined,
        selectedDueIds: paymentEditForm.allocationMode === 'SELECTED_PERIODS'
          ? paymentEditForm.selectedDueIds
          : [],
        tenureMonths: paymentEditForm.allocationMode === 'TENURE_PACK'
          ? Number(paymentEditForm.tenureMonths)
          : null,
        notes: paymentEditForm.notes || null,
        allowDuplicateUtr: paymentEditForm.allowDuplicateUtr,
        overrideReason: paymentEditForm.allowDuplicateUtr
          ? paymentEditForm.overrideReason || null
          : null,
      },
    })
    toast.add({
      severity: 'success',
      summary: 'Payment updated',
      detail: response.data.advanceAmount && response.data.advanceAmount > 0
        ? `${formatMoney(response.data.advanceAmount)} kept as ${formatAdvanceCreditScope(response.data.advanceApplicableChargeType)} advance.`
        : undefined,
      life: 10000,
    })
    paymentEditVisible.value = false
    await refresh()
    if (detailVisible.value && selectedPayment.value?.id === payment.id) {
      await openDetail({ id: payment.id })
    }
  } catch {
    // useApi already displays the request error; keep the edit form available.
  } finally {
    paymentEditSaving.value = false
  }
}

const pickProofFileById = (paymentId: string) => {
  proofTargetPaymentId.value = paymentId
  proofInput.value?.click()
}

const pickProofFile = (payment: Pick<PaymentSummary, 'id'>) => {
  if (payment.id.startsWith('cam-advance:')) return
  pickProofFileById(payment.id)
}

const onProofFileChange = async (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  const paymentId = proofTargetPaymentId.value
  proofTargetPaymentId.value = null

  if (!file || !paymentId) {
    return
  }

  if (!proofAllowedMimeTypes.includes(file.type)) {
    toast.add({
      severity: 'warn',
      summary: 'Unsupported file',
      detail: 'Upload a PDF, Excel, JPG, PNG, or WebP proof file.',
      life: 10000,
    })
    return
  }

  if (file.size <= 0 || file.size > proofMaxSizeBytes) {
    toast.add({
      severity: 'warn',
      summary: 'File too large',
      detail: 'Payment proof files must be 10 MB or smaller.',
      life: 10000,
    })
    return
  }

  proofUploadingId.value = paymentId
  try {
    const formData = new FormData()
    formData.append('file', file)
    const response = await api<ProofUploadResponse>(`/api/payments/${paymentId}/proof`, {
      method: 'POST',
      body: formData,
    })
    toast.add({ severity: 'success', summary: 'Proof uploaded', life: 10000 })
    if (paymentEditPayment.value?.id === paymentId) {
      paymentEditPayment.value.proof_file_path = response.data.filePath
    }
    await refresh()
    if (selectedPayment.value?.id === paymentId) {
      await openDetail({ id: paymentId })
    }
  } finally {
    proofUploadingId.value = null
  }
}
</script>

<template>
  <div class="landing-page">
    <section v-if="gatewayExceptions.length" class="surface-card" role="alert">
      <h2>Gateway paid · AJOWA processing needed</h2>
      <p>Easebuzz confirmed these payments, but AJOWA has not posted them or generated receipts. Recovery checks the same transaction with Easebuzz before posting it. Do not record another payment.</p>
      <div v-for="item in gatewayExceptions" :key="item.paymentId" class="list-card">
        <strong>{{ item.flatNumber }} · {{ item.payerName }} · {{ formatMoney(item.amount) }}</strong>
        <p>Transaction: {{ item.reference }} · Easebuzz ID: {{ item.gatewayPaymentId || '-' }}</p>
        <p>AJOWA status: {{ item.attemptStatus }}<template v-if="item.lastError"> · Latest error: {{ item.lastError }}</template></p>
        <Button
          label="View payment" icon="pi pi-eye" size="small" severity="secondary" outlined
          @click="openDetail({ id: item.paymentId })" />
        <Button
          label="Check Easebuzz and recover" icon="pi pi-refresh" size="small"
          :loading="retryingGatewayPaymentId === item.paymentId"
          :disabled="Boolean(retryingGatewayPaymentId) || !canRecoverGatewayPayment"
          @click="retryGatewayPayment(item.paymentId)" />
      </div>
    </section>
    <input
      ref="proofInput"
      type="file"
      :accept="proofAccept"
      class="finance-upload-card__input"
      @change="onProofFileChange"
    >

    <div class="surface-grid">
      <section class="surface-card">
        <p class="eyebrow">Collected in filtered payments</p>
        <h3>{{ formatMoney(data?.data.collectedAmount) }}</h3>
        <p>{{ totalRecords }} payment records match the current filters. Only verified payments count toward collected.</p>
      </section>
      <section class="surface-card">
        <p class="eyebrow">Verified</p>
        <h3>{{ kpis.verified }}</h3>
        <p>Payments on this page ready for allocation or already allocated.</p>
      </section>
      <section class="surface-card">
        <p class="eyebrow">Exceptions</p>
        <h3>{{ kpis.missingReceipts + kpis.missingProof }}</h3>
        <p>{{ kpis.missingReceipts }} missing receipts, {{ kpis.missingProof }} missing proof files.</p>
      </section>
    </div>

    <section class="list-page surface-card">
      <header class="list-page__header">
        <div>
          <h1>Payments</h1>
          <p>Review maintenance collections, references, receipts, proof files, and period allocations.</p>
        </div>
        <div class="list-page__exports">
          <Button as="router-link" to="/admin/payments/new" label="Record payment" icon="pi pi-plus" />
          <Button as="router-link" to="/admin/payments/cam-import" label="Import CAM payments" icon="pi pi-file-excel" severity="secondary" outlined />
          <Button label="Refresh" icon="pi pi-refresh" severity="secondary" outlined :loading="pending" @click="() => refresh()" />
          <Button
            as="a"
            :href="paymentExcelExportUrl"
            label="Excel"
            icon="pi pi-file-excel"
            severity="secondary"
            outlined
            target="_blank"
            rel="noopener"
            title="Export up to 10,000 payments matching the current filters."
          />
          <Button label="Clear filters" icon="pi pi-filter-slash" severity="secondary" outlined :disabled="!hasActiveFilters" @click="resetFilters" />
        </div>
      </header>

      <div class="list-page__toolbar">
        <label class="list-page__search">
          <span class="field-label">Search</span>
          <IconField>
            <InputIcon class="pi pi-search" />
            <InputText v-model="query.search" placeholder="Receipt, UTR, payer, flat" />
          </IconField>
        </label>
        <div class="list-page__filters">
          <label>
            <span class="field-label">From payment date</span>
            <InputText v-model="query.fromDate" type="date" />
          </label>
          <label>
            <span class="field-label">To payment date</span>
            <InputText v-model="query.toDate" type="date" />
          </label>
          <label>
            <span class="field-label">Flat</span>
            <Select v-model="query.flatId" :options="flatOptions" option-label="label" option-value="value" />
          </label>
          <label>
            <span class="field-label">Resident</span>
            <Select v-model="query.payerUserId" :options="residentOptions" option-label="label" option-value="value" filter />
          </label>
          <label>
            <span class="field-label">Period</span>
            <Select v-model="query.billingPeriodId" :options="periodOptions" option-label="label" option-value="value" />
          </label>
          <label>
            <span class="field-label">Payment type</span>
            <Select v-model="query.chargeType" :options="paymentChargeTypes" option-label="label" option-value="value" />
          </label>
          <label>
            <span class="field-label">Mode</span>
            <Select v-model="query.mode" :options="paymentModes" option-label="label" option-value="value" />
          </label>
          <label>
            <span class="field-label">Status</span>
            <Select v-model="query.status" :options="statusOptions" option-label="label" option-value="value" />
          </label>
          <label>
            <span class="field-label">Receipt</span>
            <Select v-model="query.receipt" :options="stateOptions" option-label="label" option-value="value" />
          </label>
          <label>
            <span class="field-label">Proof</span>
            <Select v-model="query.proof" :options="stateOptions" option-label="label" option-value="value" />
          </label>
          <label>
            <span class="field-label">Min amount</span>
            <InputText v-model="query.minAmount" inputmode="decimal" />
          </label>
          <label>
            <span class="field-label">Max amount</span>
            <InputText v-model="query.maxAmount" inputmode="decimal" />
          </label>
        </div>
      </div>

      <AppDataTable
        :value="payments"
        :exportable="false"
        :loading="pending"
        paginator
        :first="(query.page - 1) * query.pageSize"
        :rows="query.pageSize"
        :total-records="totalRecords"
        :lazy="true"
        responsive-layout="scroll"
        class="list-page__table"
        data-key="id"
        @page="
          (event: DataTablePageEvent) => {
            query.page = Math.floor(event.first / event.rows) + 1
            query.pageSize = event.rows
          }
        "
      >
        <Column field="paymentDate" header="Date">
          <template #body="{ data: row }">
            {{ paymentDateLabel(row) }}
          </template>
        </Column>
        <Column field="flatNumber" header="Flat">
          <template #body="{ data: row }">
            <div class="payment-payer">
              <ResidentAvatar
                :name="row.payerName"
                :resident-id="row.payerUserId"
                :profile-image-path="row.payerProfileImagePath"
                :updated-at="row.payerProfileUpdatedAt"
                :size="40"
                previewable
              />
              <div>
                <strong>{{ flatLabel(row) }}</strong>
                <p class="table-muted">
                  {{ row.payerName || '-' }}<template v-if="isCamAdvancePayment(row)"> · CAM advance</template>
                </p>
              </div>
            </div>
          </template>
        </Column>
        <Column field="amount" header="Amount">
          <template #body="{ data: row }">
            <strong>{{ formatMoney(row.amount) }}</strong>
          </template>
        </Column>
        <Column field="chargeType" header="Payment type">
          <template #body="{ data: row }">
            <Tag :value="formatPaymentChargeType(row.chargeType)" :severity="row.chargeType === 'DG_SET' ? 'info' : row.chargeType === 'CAM' ? 'success' : 'secondary'" rounded />
          </template>
        </Column>
        <Column field="mode" header="Mode">
          <template #body="{ data: row }">
            <strong>{{ paymentDisplayModeLabel(row) }}</strong>
            <template v-if="isOnlineGatewayPayment(row)">
              <p class="table-muted">Txn: {{ row.gatewayTransactionId || '-' }}</p>
              <p v-if="row.gatewayPaymentId" class="table-muted">Easebuzz ID: {{ row.gatewayPaymentId }}</p>
              <p v-if="row.bankReference" class="table-muted">Bank ref: {{ row.bankReference }}</p>
            </template>
            <p v-else class="table-muted">{{ referenceLabel(row) }}</p>
          </template>
        </Column>
        <Column field="status" header="Status">
          <template #body="{ data: row }">
            <AppStatusBadge :status="row.status" />
            <Tag
              v-if="row.status !== 'VERIFIED' && row.gatewayStatus?.toLowerCase() === 'success'"
              value="Gateway paid · AJOWA pending" severity="warn" rounded />
          </template>
        </Column>
        <Column field="receiptNumber" header="Receipt">
          <template #body="{ data: row }">
            <Tag v-if="isCamAdvancePayment(row)" value="Advance register" severity="info" rounded />
            <button v-else-if="row.receiptNumber" class="text-button" type="button" @click="copyReceipt(row)">
              {{ row.receiptNumber }}
            </button>
            <span v-else>-</span>
          </template>
        </Column>
        <Column header="Files">
          <template #body="{ data: row }">
            <div class="admin-inline-actions">
              <Tag
                v-if="isCamAdvancePayment(row)"
                severity="info"
                value="CAM advance"
                rounded
              />
              <template v-else>
                <Tag
                  v-if="isOnlineGatewayPayment(row)"
                  severity="info"
                  value="Gateway record"
                  rounded
                />
                <Tag v-else :severity="row.proofFilePath ? 'success' : 'warn'" :value="row.proofFilePath ? 'Proof' : 'No proof'" rounded />
                <Tag :severity="row.receiptNumber ? 'success' : 'warn'" :value="row.receiptNumber ? 'Receipt' : 'No receipt'" rounded />
              </template>
              <Button
                v-if="!isCamAdvancePayment(row) && !isOnlineGatewayPayment(row) && row.proofFilePath"
                as="a"
                :href="`/api/payments/${row.id}/proof`"
                target="_blank"
                icon="pi pi-paperclip"
                severity="secondary"
                text
                rounded
                aria-label="Open proof"
                title="Open proof"
              />
              <Button
                v-if="!isCamAdvancePayment(row) && !isOnlineGatewayPayment(row)"
                type="button"
                icon="pi pi-upload"
                severity="secondary"
                text
                rounded
                :loading="proofUploadingId === row.id"
                :aria-label="row.proofFilePath ? 'Replace proof' : 'Upload proof'"
                :title="row.proofFilePath ? 'Replace proof' : 'Upload proof'"
                @click="pickProofFile(row)"
              />
            </div>
          </template>
        </Column>
        <Column header="Actions" style="min-width: 260px">
          <template #body="{ data: row }">
            <div class="admin-inline-actions">
              <Button
                v-if="isCamAdvancePayment(row)"
                icon="pi pi-pencil"
                severity="secondary"
                text
                rounded
                aria-label="Edit advance payment"
                title="Edit advance payment"
                @click="openCamAdvanceEdit(row)"
              />
              <Button
                v-else
                icon="pi pi-eye"
                severity="secondary"
                text
                rounded
                :aria-label="isOnlineGatewayPayment(row) ? 'View gateway details' : 'View payment'"
                :title="isOnlineGatewayPayment(row) ? 'View gateway details' : 'View payment'"
                @click="openPaymentView(row)"
              />
              <Button
                v-if="canRecordOfflineForGateway(row)"
                label="Record office payment"
                icon="pi pi-plus-circle"
                size="small"
                severity="secondary"
                outlined
                title="Record office payment for this flat and bill"
                :loading="openingOfflinePaymentId === row.id"
                @click="recordOfflineForGateway(row)"
              />
              <Button
                v-if="canEditPayment && !isCamAdvancePayment(row) && !isOnlineGatewayPayment(row)"
                icon="pi pi-pencil"
                severity="secondary"
                text
                rounded
                aria-label="Edit payment"
                title="Edit payment"
                @click="openPaymentEdit(row)"
              />
              <AppDocumentLink
                v-if="!isCamAdvancePayment(row)"
                :href="`/api/payments/${row.id}/receipt`"
                viewer-title="Receipt PDF"
                icon="pi pi-download"
                severity="secondary"
                text
                rounded
                aria-label="Download receipt"
                title="Download receipt"
                :disabled="!row.receiptNumber"
              />
            </div>
          </template>
        </Column>
      </AppDataTable>

      <div class="list-page__cards">
        <article v-for="payment in payments" :key="payment.id" class="list-card">
          <div class="list-card__header">
            <div>
              <h3>{{ formatMoney(payment.amount) }}</h3>
              <p>{{ flatLabel(payment) }} · {{ paymentDateLabel(payment) }}</p>
            </div>
            <AppStatusBadge :status="payment.status" />
          </div>
          <div class="list-card__row">
            <span>Payer</span>
            <div class="payment-payer">
              <ResidentAvatar
                :name="payment.payerName"
                :resident-id="payment.payerUserId"
                :profile-image-path="payment.payerProfileImagePath"
                :updated-at="payment.payerProfileUpdatedAt"
                :size="36"
                previewable
              />
              <strong>{{ payment.payerName || '-' }}<template v-if="isCamAdvancePayment(payment)"> · CAM advance</template></strong>
            </div>
          </div>
          <div class="list-card__row">
            <span>Payment type</span>
            <strong>{{ formatPaymentChargeType(payment.chargeType) }}</strong>
          </div>
          <div class="list-card__row">
            <span>{{ isOnlineGatewayPayment(payment) ? 'Transaction ID' : 'Reference' }}</span>
            <strong>{{ referenceLabel(payment) }}</strong>
          </div>
          <template v-if="isOnlineGatewayPayment(payment)">
            <div class="list-card__row">
              <span>Easebuzz payment ID</span>
              <strong>{{ payment.gatewayPaymentId || '-' }}</strong>
            </div>
            <div class="list-card__row">
              <span>Bank reference</span>
              <strong>{{ payment.bankReference || '-' }}</strong>
            </div>
          </template>
          <div class="list-card__row">
            <span>Receipt</span>
            <strong>{{ isCamAdvancePayment(payment) ? 'Advance register' : payment.receiptNumber || '-' }}</strong>
          </div>
          <div class="admin-inline-actions">
            <Button
              v-if="isCamAdvancePayment(payment)"
              label="Edit advance"
              icon="pi pi-pencil"
              size="small"
              severity="secondary"
              outlined
              @click="openCamAdvanceEdit(payment)"
            />
            <Button
              v-else
              :label="isOnlineGatewayPayment(payment) ? 'Gateway details' : 'View'"
              icon="pi pi-eye"
              size="small"
              severity="secondary"
              outlined
              @click="openPaymentView(payment)"
            />
            <Button
              v-if="canRecordOfflineForGateway(payment)"
              label="Record office payment"
              icon="pi pi-plus-circle"
              size="small"
              severity="secondary"
              outlined
              :loading="openingOfflinePaymentId === payment.id"
              @click="recordOfflineForGateway(payment)"
            />
            <Button
              v-if="canEditPayment && !isCamAdvancePayment(payment) && !isOnlineGatewayPayment(payment)"
              label="Edit payment"
              icon="pi pi-pencil"
              size="small"
              severity="secondary"
              outlined
              @click="openPaymentEdit(payment)"
            />
            <Button
              v-if="!isCamAdvancePayment(payment) && !isOnlineGatewayPayment(payment) && payment.proofFilePath"
              as="a"
              :href="`/api/payments/${payment.id}/proof`"
              target="_blank"
              label="Proof"
              icon="pi pi-paperclip"
              size="small"
              severity="secondary"
              outlined
            />
            <Button
              v-if="!isCamAdvancePayment(payment) && !isOnlineGatewayPayment(payment)"
              type="button"
              :label="payment.proofFilePath ? 'Replace proof' : 'Upload proof'"
              icon="pi pi-upload"
              size="small"
              severity="secondary"
              outlined
              :loading="proofUploadingId === payment.id"
              @click="pickProofFile(payment)"
            />
            <AppDocumentLink
              v-if="!isCamAdvancePayment(payment)"
              :href="`/api/payments/${payment.id}/receipt`"
              viewer-title="Receipt PDF"
              label="Receipt"
              icon="pi pi-download"
              size="small"
              severity="secondary"
              outlined
              :disabled="!payment.receiptNumber"
            />
          </div>
        </article>
      </div>
    </section>

    <section v-if="camAdvanceMatches.length > 0" class="list-page surface-card">
      <header class="list-page__header">
        <div>
          <p class="eyebrow">Separate register</p>
          <h2>CAM advances</h2>
        </div>
        <Tag :value="`${camAdvanceMatches.length} matching`" severity="info" rounded />
      </header>
      <AppDataTable :value="camAdvanceMatches" responsive-layout="scroll" data-key="id">
        <Column field="coveredFrom" header="Coverage">
          <template #body="{ data: row }">
            {{ formatDate(row.coveredFrom) }} - {{ formatDate(row.coveredUntil) }}
          </template>
        </Column>
        <Column field="flatNumber" header="Flat">
          <template #body="{ data: row }">{{ flatLabel(row) }}</template>
        </Column>
        <Column field="amount" header="Advance amount">
          <template #body="{ data: row }"><strong>{{ formatMoney(row.amount) }}</strong></template>
        </Column>
        <Column field="transferKind" header="Source" />
        <Column field="bankReference" header="Reference">
          <template #body="{ data: row }">{{ row.utrReference || row.bankReference || '-' }}</template>
        </Column>
        <Column v-if="canEditPayment" header="Actions" style="width: 80px">
          <template #body="{ data: row }">
            <Button icon="pi pi-pencil" severity="secondary" text rounded aria-label="Edit CAM advance" title="Edit CAM advance" @click="openCamAdvanceEdit(row)" />
          </template>
        </Column>
      </AppDataTable>
    </section>

    <Dialog v-model:visible="detailVisible" header="Payment detail" modal :style="{ width: '720px' }">
      <AppSkeletonState v-if="detailPending" />
      <div v-else-if="selectedPayment" class="admin-form-layout">
        <div class="surface-grid">
          <section class="surface-card">
            <p class="eyebrow">Amount</p>
            <h3>{{ formatMoney(selectedPayment.amount) }}</h3>
            <template v-if="isOnlineGatewayDetail(selectedPayment)">
              <p><strong>Easebuzz online</strong></p>
              <p>Transaction ID: {{ selectedPayment.gateway_transaction_id || selectedPayment.gateway_order_id || '-' }}</p>
              <p>Easebuzz payment ID: {{ selectedPayment.gateway_payment_reference || selectedPayment.gateway_payment_id || '-' }}</p>
              <p>Bank reference: {{ selectedPayment.gateway_bank_reference || selectedPayment.bank_reference || '-' }}</p>
              <p>Gateway status: {{ selectedPayment.gateway_status || selectedPayment.gateway_attempt_status || '-' }}</p>
              <p>Paid at: {{ formatDate(selectedPayment.gateway_paid_at) }}</p>
              <p>Verified at: {{ formatDate(selectedPayment.verified_at) }}</p>
            </template>
            <p v-else>{{ selectedPayment.transfer_kind || selectedPayment.mode }} · {{ selectedPayment.utr_reference || selectedPayment.bank_reference || '-' }}</p>
          </section>
          <section class="surface-card">
            <p class="eyebrow">Receipt</p>
            <h3>{{ selectedPayment.receipt_number || '-' }}</h3>
            <p>{{ formatDate(selectedPayment.payment_date) }}</p>
            <Button
              v-if="!isOnlineGatewayDetail(selectedPayment) && selectedPayment.proof_file_path"
              as="a"
              :href="`/api/payments/${selectedPayment.id}/proof`"
              target="_blank"
              icon="pi pi-paperclip"
              label="Open proof"
              severity="secondary"
              outlined
            />
          </section>
        </div>
        <AppDataTable :value="selectedPayment.allocations" responsive-layout="scroll">
          <Column field="billingPeriodLabel" header="Period" />
          <Column field="billingPeriodChargeType" header="Type">
            <template #body="{ data: row }">{{ formatPaymentChargeType(row.billingPeriodChargeType) }}</template>
          </Column>
          <Column field="dueAmount" header="Due">
            <template #body="{ data: row }">{{ formatMoney(row.dueAmount) }}</template>
          </Column>
          <Column field="lateFeeComponent" header="Late fee">
            <template #body="{ data: row }">{{ formatMoney(row.lateFeeComponent) }}</template>
          </Column>
          <Column field="allocatedAmount" header="Allocated">
            <template #body="{ data: row }">{{ formatMoney(row.allocatedAmount) }}</template>
          </Column>
          <Column field="remainingBalance" header="Balance">
            <template #body="{ data: row }">{{ formatMoney(row.remainingBalance) }}</template>
          </Column>
        </AppDataTable>
        <section v-if="selectedPayment.advance_credits.length > 0" class="surface-card">
          <p class="eyebrow">Advance retained</p>
          <AppDataTable :value="selectedPayment.advance_credits" responsive-layout="scroll">
            <Column field="applicableChargeType" header="Applies to">
              <template #body="{ data: row }">
                {{ formatAdvanceCreditScope(row.applicableChargeType) }}
              </template>
            </Column>
            <Column field="sourceBillingPeriodLabel" header="Source period">
              <template #body="{ data: row }">{{ row.sourceBillingPeriodLabel || '-' }}</template>
            </Column>
            <Column field="originalAmount" header="Original">
              <template #body="{ data: row }">{{ formatMoney(row.originalAmount) }}</template>
            </Column>
            <Column field="currentBalance" header="Available">
              <template #body="{ data: row }">{{ formatMoney(row.currentBalance) }}</template>
            </Column>
            <Column field="status" header="Status" />
            <Column v-if="canEditPayment" header="DG scope">
              <template #body="{ data: row }">
                <Button
                  v-if="row.canClassifyAsDg"
                  type="button"
                  label="Classify as DG"
                  icon="pi pi-bolt"
                  size="small"
                  severity="secondary"
                  outlined
                  @click="openDgAdvanceClassification(row)"
                />
                <Tag
                  v-else-if="row.applicableChargeType === 'DG_SET'"
                  value="DG Set-only"
                  severity="info"
                  rounded
                />
                <span v-else>-</span>
              </template>
            </Column>
          </AppDataTable>
        </section>
      </div>
    </Dialog>

    <Dialog
      v-model:visible="dgClassificationVisible"
      header="Classify advance as DG"
      modal
      :style="{ width: '560px' }"
    >
      <form
        v-if="dgClassificationCredit"
        class="admin-form-layout"
        novalidate
        @submit.prevent="classifyAdvanceAsDg"
      >
        <section class="admin-form-section">
          <div class="admin-form-section__header">
            <div>
              <p class="eyebrow">Untouched legacy advance</p>
              <h2>{{ formatMoney(dgClassificationCredit.currentBalance) }}</h2>
              <p>
                This makes the selected unused credit available to DG Set bills only.
                Payment amount, allocations, CAM advances, liability accounting, and journal entries stay unchanged.
                Generate or retry the DG period afterward; an existing open DG bill can consume the newly classified credit without creating a duplicate bill.
              </p>
            </div>
          </div>
          <label>
            <span class="field-label">Classification reason <span class="required-marker">*</span></span>
            <Textarea
              v-model="dgClassificationReason"
              rows="3"
              auto-resize
              maxlength="500"
              placeholder="Example: Advance received specifically for future DG Set bills"
              autofocus
              required
            />
            <small class="field-help">
              The admin, reason, amount, and before/after scope are stored in audit history.
            </small>
          </label>
        </section>
        <div class="admin-form-actions">
          <Button
            type="button"
            label="Cancel"
            severity="secondary"
            outlined
            @click="dgClassificationVisible = false"
          />
          <Button
            type="submit"
            label="Classify as DG Set-only"
            icon="pi pi-bolt"
            :loading="dgClassificationSaving"
            :disabled="dgClassificationSaving || dgClassificationReason.trim().length < 5"
          />
        </div>
      </form>
    </Dialog>

    <Dialog v-model:visible="camAdvanceEditVisible" header="Edit advance payment" modal :style="{ width: '640px' }">
      <form v-if="camAdvanceEditPayment" class="admin-form-layout" novalidate @submit.prevent="saveCamAdvanceEdit">
        <section class="admin-form-section">
          <div class="admin-form-section__header">
            <div>
              <p class="eyebrow">CAM advance</p>
              <h2>{{ flatLabel(camAdvanceEditPayment) }}</h2>
              <p>
                This updates the advance record used by dues for CAM advance deduction.
              </p>
            </div>
          </div>
          <div class="admin-form-grid">
            <label class="admin-form-grid__full">
              <span class="field-label">Flat <span class="required-marker">*</span></span>
              <Select
                v-model="camAdvanceEditForm.flatId"
                :options="flatOptions"
                option-label="label"
                option-value="value"
                filter
                required
              />
            </label>
            <label>
              <span class="field-label">Amount</span>
              <InputNumber
                v-model="camAdvanceEditForm.amount"
                mode="currency"
                currency="INR"
                locale="en-IN"
                :min="0"
                :max-fraction-digits="2"
                fluid
                autofocus
              />
            </label>
            <label>
              <span class="field-label">Source <span class="required-marker">*</span></span>
              <Select
                v-model="camAdvanceEditForm.source"
                :options="camAdvanceSourceOptions"
                option-label="label"
                option-value="value"
                required
              />
            </label>
            <label>
              <span class="field-label">Covered from <span class="required-marker">*</span></span>
              <InputText v-model="camAdvanceEditForm.coveredFrom" type="date" required />
            </label>
            <label>
              <span class="field-label">Covered until <span class="required-marker">*</span></span>
              <InputText v-model="camAdvanceEditForm.coveredUntil" type="date" required />
            </label>
            <label>
              <span class="field-label">Reference</span>
              <InputText v-model="camAdvanceEditForm.reference" placeholder="Receipt, cash, UTR, import ref" />
            </label>
            <label>
              <span class="field-label">Notes</span>
              <InputText v-model="camAdvanceEditForm.notes" placeholder="Cash, bank, remarks" />
            </label>
            <label class="admin-toggle-card admin-form-grid__full">
              <span>Active advance record</span>
              <Checkbox v-model="camAdvanceEditForm.isActive" binary />
              <small class="field-help">
                Turn off only if this advance should no longer reduce CAM dues.
              </small>
            </label>
          </div>
        </section>
        <div class="admin-form-actions">
          <Button type="button" label="Cancel" severity="secondary" outlined @click="camAdvanceEditVisible = false" />
          <Button type="submit" label="Save advance payment" icon="pi pi-check" :loading="camAdvanceEditSaving" />
        </div>
      </form>
    </Dialog>

    <Dialog
      v-model:visible="paymentEditVisible"
      :header="isOnlineGatewayEdit ? 'Online payment details' : 'Edit payment'"
      modal
      :style="{
        width: isOnlineGatewayEdit ? 'min(880px, 96vw)' : '760px',
        maxWidth: '96vw',
      }"
    >
      <AppSkeletonState v-if="paymentEditLoading && !paymentEditPayment" />
      <form v-else-if="paymentEditPayment" class="admin-form-layout" novalidate @submit.prevent="savePaymentEdit">
        <p v-if="!isOnlineGatewayEdit" class="field-help">
          Editing receipt {{ paymentEditPayment.receipt_number || 'pending' }} for
          {{ [paymentEditPayment.block_name, paymentEditPayment.flat_number].filter(Boolean).join(' ') }}.
        </p>
        <section v-if="isOnlineGatewayEdit" class="admin-form-section gateway-payment-panel">
          <div class="gateway-payment-header">
            <div>
              <p class="eyebrow">Easebuzz gateway record</p>
              <div class="gateway-payment-title">
                <h2>{{ formatMoney(paymentEditPayment.amount) }}</h2>
                <AppStatusBadge :status="paymentEditPayment.status" />
              </div>
              <p class="gateway-payment-intro">
                Verified gateway fields are read-only. Use reconciliation or an audited reversal for corrections.
              </p>
            </div>
          </div>
          <dl class="gateway-detail-grid">
            <div class="gateway-detail-item gateway-detail-item--wide">
              <dt>Merchant transaction ID</dt>
              <dd class="gateway-detail-reference">
                {{ paymentEditPayment.gateway_transaction_id || paymentEditPayment.gateway_order_id || '-' }}
              </dd>
              <small>AJOWA reference sent to Easebuzz</small>
            </div>
            <div class="gateway-detail-item">
              <dt>Easebuzz payment ID</dt>
              <dd class="gateway-detail-reference">
                {{ paymentEditPayment.gateway_payment_reference || paymentEditPayment.gateway_payment_id || '-' }}
              </dd>
              <small>Provider payment reference</small>
            </div>
            <div class="gateway-detail-item gateway-detail-item--wide">
              <dt>Bank reference</dt>
              <dd class="gateway-detail-reference">
                {{ paymentEditPayment.gateway_bank_reference || paymentEditPayment.bank_reference || '-' }}
              </dd>
              <small>Separate from manually entered UTR</small>
            </div>
            <div class="gateway-detail-item">
              <dt>Gateway status</dt>
              <dd>{{ paymentEditPayment.gateway_status || paymentEditPayment.gateway_attempt_status || '-' }}</dd>
              <small>Attempt: {{ paymentEditPayment.gateway_attempt_status || '-' }}</small>
            </div>
            <div class="gateway-detail-item">
              <dt>Gateway paid at</dt>
              <dd>{{ formatDate(paymentEditPayment.gateway_paid_at) }}</dd>
              <small>Verified: {{ formatDate(paymentEditPayment.verified_at) }}</small>
            </div>
            <div class="gateway-detail-item gateway-detail-item--receipt">
              <dt>Receipt</dt>
              <dd class="gateway-detail-reference">{{ paymentEditPayment.receipt_number || '-' }}</dd>
              <AppDocumentLink
                :href="`/api/payments/${paymentEditPayment.id}/receipt`"
                viewer-title="Receipt PDF"
                label="Open receipt"
                icon="pi pi-download"
                severity="secondary"
                outlined
                :disabled="!paymentEditPayment.receipt_number"
              />
            </div>
          </dl>
          <AppDataTable
            v-if="paymentEditPayment.allocations.length > 0"
            class="gateway-allocation-table"
            :value="paymentEditPayment.allocations"
            responsive-layout="scroll"
          >
            <Column field="billingPeriodLabel" header="Allocated period" />
            <Column field="billingPeriodChargeType" header="Type">
              <template #body="{ data: row }">{{ formatPaymentChargeType(row.billingPeriodChargeType) }}</template>
            </Column>
            <Column field="allocatedAmount" header="Allocated">
              <template #body="{ data: row }">{{ formatMoney(row.allocatedAmount) }}</template>
            </Column>
          </AppDataTable>
        </section>

        <section v-if="!isOnlineGatewayEdit" class="admin-form-section">
          <div class="admin-form-section__header">
            <div>
              <p class="eyebrow">Payment target</p>
              <h2>{{ formatMoney(paymentEditForm.amount) }}</h2>
            </div>
          </div>
          <Message v-if="paymentEditWaivedAllocations.length" severity="warn" :closable="false">
            This payment includes a waived bill:
            {{ paymentEditWaivedAllocations.map((allocation) => allocation.billingPeriodLabel).join(', ') }}.
            Undo the waiver in Billing Dues before changing this payment's date,
            amount, or allocation. Recheck the late fee after saving.
            <NuxtLink to="/admin/billing/dues">Open Billing Dues</NuxtLink>
          </Message>
          <small v-if="paymentEditFieldError('allocation')" class="field-error">
            {{ paymentEditFieldError('allocation') }}
          </small>
          <div class="admin-form-grid">
            <label>
              <span class="field-label">Flat <span class="required-marker">*</span></span>
              <Select
                v-model="paymentEditForm.flatId"
                :options="flatOptions"
                option-label="label"
                option-value="value"
                filter
                required
                :disabled="paymentEditLoading"
                :invalid="Boolean(paymentEditFieldError('flatId'))"
                @change="onPaymentEditFlatChange"
              />
              <small v-if="paymentEditFieldError('flatId')" class="field-error">{{ paymentEditFieldError('flatId') }}</small>
            </label>
            <label>
              <span class="field-label">Payer <span class="required-marker">*</span></span>
              <Select
                v-model="paymentEditForm.payerUserId"
                :options="paymentEditPayerOptions"
                option-label="label"
                option-value="value"
                filter
                required
                :loading="paymentEditLoading"
                :disabled="paymentEditLoading || paymentEditPayerOptions.length === 0"
                :invalid="Boolean(paymentEditFieldError('payerUserId'))"
              />
              <small v-if="paymentEditFieldError('payerUserId')" class="field-error">{{ paymentEditFieldError('payerUserId') }}</small>
            </label>
            <label>
              <span class="field-label">Amount <span class="required-marker">*</span></span>
              <InputNumber
                v-model="paymentEditForm.amount"
                mode="currency"
                currency="INR"
                locale="en-IN"
                :min="1"
                :max-fraction-digits="2"
                fluid
                autofocus
                :invalid="Boolean(paymentEditFieldError('amount'))"
              />
              <small v-if="paymentEditFieldError('amount')" class="field-error">{{ paymentEditFieldError('amount') }}</small>
            </label>
            <label>
              <span class="field-label">Payment date <span class="required-marker">*</span></span>
              <InputText v-model="paymentEditForm.paymentDate" type="date" required :invalid="Boolean(paymentEditFieldError('paymentDate'))" />
              <small v-if="paymentEditFieldError('paymentDate')" class="field-error">{{ paymentEditFieldError('paymentDate') }}</small>
            </label>
            <label class="admin-form-grid__full">
              <span class="field-label">Deposit account <span class="required-marker">*</span></span>
              <Select
                v-model="paymentEditForm.account"
                :options="accountOptions"
                option-label="label"
                option-value="value"
                filter
                required
                :invalid="Boolean(paymentEditFieldError('account'))"
              />
              <small v-if="paymentEditFieldError('account')" class="field-error">{{ paymentEditFieldError('account') }}</small>
            </label>
          </div>
        </section>

        <section v-if="!isOnlineGatewayEdit" class="admin-form-section">
          <div class="admin-form-section__header">
            <div>
              <p class="eyebrow">Proof</p>
              <h2>{{ paymentEditPayment.proof_file_path ? 'Proof attached' : 'No proof attached' }}</h2>
            </div>
            <div class="admin-inline-actions">
              <Button
                v-if="paymentEditPayment.proof_file_path"
                as="a"
                :href="`/api/payments/${paymentEditPayment.id}/proof`"
                target="_blank"
                label="Open proof"
                icon="pi pi-paperclip"
                severity="secondary"
                outlined
              />
              <Button
                type="button"
                :label="paymentEditPayment.proof_file_path ? 'Replace proof' : 'Upload proof'"
                icon="pi pi-upload"
                severity="secondary"
                outlined
                :loading="proofUploadingId === paymentEditPayment.id"
                @click="pickProofFileById(paymentEditPayment.id)"
              />
            </div>
          </div>
          <div class="resident-file-upload">
            <div class="resident-file-upload__preview">
              <i class="pi pi-paperclip" aria-hidden="true" />
            </div>
            <div class="resident-file-upload__body">
              <div class="resident-file-upload__header">
                <strong>{{ paymentEditPayment.proof_file_path ? 'Payment proof uploaded' : 'Upload payment proof' }}</strong>
              </div>
              <span class="muted-line">
                PDF, Excel, PNG, JPG, JPEG, or WebP up to 10 MB. The proof file uploads immediately after selection.
              </span>
            </div>
          </div>
        </section>

        <section v-if="!isOnlineGatewayEdit" class="admin-form-section">
          <div class="admin-form-section__header">
            <div>
              <p class="eyebrow">Mode and reference</p>
              <h2>{{ paymentEditForm.mode }}</h2>
            </div>
          </div>
          <div class="admin-form-grid">
            <label>
              <span class="field-label">Mode <span class="required-marker">*</span></span>
              <Select
                v-model="paymentEditForm.mode"
                :options="editablePaymentModes"
                option-label="label"
                option-value="value"
                required
                :invalid="Boolean(paymentEditFieldError('mode'))"
              />
              <small v-if="paymentEditFieldError('mode')" class="field-error">{{ paymentEditFieldError('mode') }}</small>
            </label>
            <label v-if="paymentEditForm.mode === 'BANK_TRANSFER'">
              <span class="field-label">Transfer kind <span class="required-marker">*</span></span>
              <Select
                v-model="paymentEditForm.transferKind"
                :options="transferKinds"
                option-label="label"
                option-value="value"
                required
                :invalid="Boolean(paymentEditFieldError('transferKind'))"
              />
              <small v-if="paymentEditFieldError('transferKind')" class="field-error">{{ paymentEditFieldError('transferKind') }}</small>
            </label>
            <label v-if="paymentEditNeedsReference">
              <span class="field-label">UTR / reference <span class="required-marker">*</span></span>
              <InputText v-model="paymentEditForm.utrReference" :invalid="Boolean(paymentEditFieldError('reference'))" />
            </label>
            <label v-if="paymentEditNeedsReference">
              <span class="field-label">Bank reference</span>
              <InputText v-model="paymentEditForm.bankReference" :invalid="Boolean(paymentEditFieldError('reference'))" />
              <small v-if="paymentEditFieldError('reference')" class="field-error">{{ paymentEditFieldError('reference') }}</small>
            </label>
            <label v-if="paymentEditNeedsCheque">
              <span class="field-label">Cheque number <span class="required-marker">*</span></span>
              <InputText v-model="paymentEditForm.chequeNumber" required :invalid="Boolean(paymentEditFieldError('chequeNumber'))" />
              <small v-if="paymentEditFieldError('chequeNumber')" class="field-error">{{ paymentEditFieldError('chequeNumber') }}</small>
            </label>
            <label v-if="paymentEditNeedsCheque">
              <span class="field-label">Cheque date <span class="required-marker">*</span></span>
              <InputText v-model="paymentEditForm.chequeDate" type="date" required :invalid="Boolean(paymentEditFieldError('chequeDate'))" />
              <small v-if="paymentEditFieldError('chequeDate')" class="field-error">{{ paymentEditFieldError('chequeDate') }}</small>
            </label>
            <label v-if="paymentEditNeedsCheque" class="admin-form-grid__full">
              <span class="field-label">Cheque bank <span class="required-marker">*</span></span>
              <InputText v-model="paymentEditForm.bankName" required :invalid="Boolean(paymentEditFieldError('bankName'))" />
              <small v-if="paymentEditFieldError('bankName')" class="field-error">{{ paymentEditFieldError('bankName') }}</small>
            </label>
            <label v-if="paymentEditNeedsReference" class="admin-toggle-card">
              <span>Allow duplicate reference</span>
              <Checkbox v-model="paymentEditForm.allowDuplicateUtr" binary />
              <small class="field-help">
                Enable only when this UTR/reference is intentionally shared with another approved payment record, such as a correction or split entry. Leave it off to block accidental duplicates.
              </small>
            </label>
            <label v-if="paymentEditForm.allowDuplicateUtr" class="admin-form-grid__full">
              <span class="field-label">Override reason <span class="required-marker">*</span></span>
              <Textarea v-model="paymentEditForm.overrideReason" rows="2" auto-resize required :invalid="Boolean(paymentEditFieldError('overrideReason'))" />
              <small class="field-help">
                Required for audit history. Mention who approved the duplicate reference and why this payment should still be saved.
              </small>
              <small v-if="paymentEditFieldError('overrideReason')" class="field-error">{{ paymentEditFieldError('overrideReason') }}</small>
            </label>
          </div>
        </section>

        <section v-if="!isOnlineGatewayEdit" class="admin-form-section">
          <div class="admin-form-section__header">
            <div>
              <p class="eyebrow">Allocation</p>
              <h2>{{ paymentEditForm.allocationMode }}</h2>
            </div>
          </div>
          <div class="admin-form-grid">
            <label>
              <span class="field-label">Payment type <span class="required-marker">*</span></span>
              <Select v-model="paymentEditForm.chargeType" :options="paymentChargeTypes.slice(1)" option-label="label" option-value="value" :invalid="Boolean(paymentEditFieldError('chargeType'))" @change="paymentEditForm.selectedDueIds = []" />
              <small v-if="paymentEditFieldError('chargeType')" class="field-error">{{ paymentEditFieldError('chargeType') }}</small>
            </label>
            <label>
              <span class="field-label">Allocation mode <span class="required-marker">*</span></span>
              <Select
                v-model="paymentEditForm.allocationMode"
                :options="allocationModes"
                option-label="label"
                option-value="value"
              />
            </label>
            <label v-if="paymentEditForm.allocationMode === 'TENURE_PACK'">
              <span class="field-label">Tenure months <span class="required-marker">*</span></span>
              <InputText v-model="paymentEditForm.tenureMonths" inputmode="numeric" :invalid="Boolean(paymentEditFieldError('tenureMonths'))" />
              <small class="field-help">Earlier unpaid late fees are covered first; they do not use a tenure slot.</small>
              <small v-if="paymentEditFieldError('tenureMonths')" class="field-error">{{ paymentEditFieldError('tenureMonths') }}</small>
            </label>
            <label v-if="paymentEditShowsAdvanceScope">
              <span class="field-label">Advance applies to</span>
              <InputText :model-value="formatPaymentChargeType(paymentEditForm.chargeType)" disabled />
              <small class="field-help">
                Any excess remains available only for future bills of this payment type.
              </small>
            </label>
            <label v-else-if="paymentEditHasExistingAdvanceCredit">
              <span class="field-label">Existing advance scope</span>
              <InputText
                :model-value="formatAdvanceCreditScope(paymentEditAdvanceCredits[0]?.applicableChargeType ?? null)"
                disabled
              />
              <small class="field-help">
                Existing advance scope cannot be changed through payment editing. For an eligible untouched legacy receipt, open Payment detail and use “Classify as DG”.
              </small>
            </label>
            <label v-if="paymentEditForm.allocationMode === 'SELECTED_PERIODS'" class="admin-form-grid__full">
              <span class="field-label">Selected periods <span class="required-marker">*</span></span>
              <MultiSelect
                v-model="paymentEditForm.selectedDueIds"
                :options="paymentEditDueOptions"
                option-label="label"
                option-value="value"
                display="chip"
                filter
                :invalid="Boolean(paymentEditFieldError('selectedDueIds'))"
              />
              <small class="field-help">
                This reallocates the original receipt to the selected bill; any unused balance remains advance credit under the selected scope.
              </small>
              <small v-if="paymentEditFieldError('selectedDueIds')" class="field-error">{{ paymentEditFieldError('selectedDueIds') }}</small>
            </label>
            <label class="admin-form-grid__full">
              <span class="field-label">Notes</span>
              <Textarea v-model="paymentEditForm.notes" rows="3" auto-resize />
            </label>
          </div>

          <AppDataTable
            v-if="paymentEditPayment.allocations.length > 0"
            :value="paymentEditPayment.allocations"
            responsive-layout="scroll"
          >
            <Column field="billingPeriodLabel" header="Current period" />
            <Column field="allocatedAmount" header="Allocated">
              <template #body="{ data: row }">{{ formatMoney(row.allocatedAmount) }}</template>
            </Column>
            <Column field="remainingBalance" header="Balance">
              <template #body="{ data: row }">{{ formatMoney(row.remainingBalance) }}</template>
            </Column>
          </AppDataTable>
        </section>

        <div v-if="!isOnlineGatewayEdit" class="admin-form-actions">
          <Button type="button" label="Cancel" severity="secondary" outlined @click="paymentEditVisible = false" />
          <Button
            type="submit"
            label="Save payment"
            icon="pi pi-check"
            :loading="paymentEditSaving"
            :disabled="paymentEditSaving || paymentEditLoading"
          />
        </div>
        <div v-else class="admin-form-actions">
          <Button type="button" label="Close" severity="secondary" outlined @click="paymentEditVisible = false" />
        </div>
      </form>
    </Dialog>
  </div>
</template>

<style scoped>
.payment-payer {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  min-width: 0;
}

.gateway-payment-panel {
  min-width: 0;
  overflow: hidden;
}

.gateway-payment-header {
  padding-bottom: 1rem;
  border-bottom: 1px solid var(--color-border);
}

.gateway-payment-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
}

.gateway-payment-title h2 {
  margin: 0.2rem 0;
}

.gateway-payment-intro {
  max-width: 62ch;
  margin: 0.35rem 0 0;
  color: var(--color-muted);
  line-height: 1.5;
}

.gateway-detail-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
  margin: 0;
}

.gateway-detail-item {
  min-width: 0;
  padding: 0.9rem 1rem;
  border: 1px solid var(--color-border);
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--color-bg) 54%, var(--color-surface));
}

.gateway-detail-item dt {
  margin-bottom: 0.35rem;
  color: var(--color-muted);
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.gateway-detail-item dd {
  min-width: 0;
  margin: 0;
  color: var(--color-text);
  font-size: 0.95rem;
  font-weight: 700;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.gateway-detail-reference {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.85rem !important;
  word-break: break-word;
}

.gateway-detail-item small {
  display: block;
  margin-top: 0.3rem;
  color: var(--color-muted);
  line-height: 1.35;
}

.gateway-detail-item--receipt :deep(.p-button) {
  margin-top: 0.65rem;
}

.gateway-allocation-table {
  min-width: 0;
  margin-top: 0.25rem;
}

@media (max-width: 640px) {
  .gateway-detail-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .gateway-detail-item {
    padding: 0.8rem;
  }
}
</style>
