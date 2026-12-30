<script setup lang="ts">
import {
  invoiceChecksum,
  uploadExpenseInvoice,
} from '~/shared/expense-invoices'
const props = defineProps<{
  id: string
  date: string
  amount: number
  title: string
  vendor?: string | null
}>()
const emit = defineEmits<{ attached: [filename: string, checksum: string] }>()
const api = useApi()
const toast = useToast()
const { formatMoney, formatDate } = useFinanceFormatters()
const open = ref(false)
const saving = ref(false)
const file = shallowRef<File>()
const error = ref('')
function showUpload() {
  file.value = undefined
  error.value = ''
  open.value = true
}
function select(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0]
  error.value = ''
}
async function attach() {
  const selected = file.value
  if (!selected || saving.value) return
  const { id, date, amount } = props
  saving.value = true
  error.value = ''
  try {
    const checksum = await invoiceChecksum(selected)
    await uploadExpenseInvoice(selected, checksum, async (body) => {
      if (!body.has('chunk')) {
        body.append('transactionId', id)
        body.append('date', date)
        body.append('amount', String(amount))
      }
      const response = await api<{ data: { id: string; attached: boolean } }>(
        '/api/admin/finance/expense-import/invoice',
        { method: 'POST', body, retry: 0, showErrorToast: false },
      )
      if (!body.has('chunk') && !response.data.attached)
        throw new Error(
          'Invoice attachment was not confirmed. Refresh the expense before retrying.',
        )
      return response.data.id
    })
    open.value = false
    toast.add({
      severity: 'success',
      summary: 'Invoice attached',
      detail: selected.name,
      life: 5000,
    })
    emit('attached', selected.name, checksum)
  } catch (e) {
    error.value = getApiErrorMessage(
      e,
      e instanceof Error && !('data' in e)
        ? e.message
        : 'Could not confirm the upload. Check the expense before retrying.',
    )
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <Button
    type="button"
    label="Attach invoice"
    icon="pi pi-paperclip"
    severity="secondary"
    size="small"
    outlined
    @click="showUpload"
  />
  <Dialog
    v-model:visible="open"
    modal
    header="Attach invoice"
    :closable="!saving"
    :close-on-escape="!saving"
    :style="{ width: 'min(28rem,94vw)' }"
  >
    <div class="admin-form-layout">
      <p>
        <strong>{{ title }} · {{ formatMoney(amount) }}</strong
        ><br >{{ vendor }} · {{ formatDate(date) }}
      </p>
      <label
        >PDF, JPEG or PNG up to 10 MB<input
          type="file"
          accept=".pdf,.jpg,.jpeg,.png"
          :disabled="saving"
          style="display: block; max-width: 100%; margin-top: 0.5rem"
          @change="select"
      ></label>
      <p>
        This adds the document only. The expense and payment stay unchanged.
      </p>
      <Message v-if="error" severity="error">{{ error }}</Message>
    </div>
    <template #footer>
      <Button
        type="button"
        label="Cancel"
        severity="secondary"
        outlined
        :disabled="saving"
        @click="open = false"
      />
      <Button
        type="button"
        label="Save invoice"
        :loading="saving"
        :disabled="!file || saving"
        @click="attach"
      />
    </template>
  </Dialog>
</template>
