import type { ExpenseRow } from './expense-import'

// Keep every multipart request below the deployment's binary payload ceiling.
export const invoicePartSize = 4 * 1024 * 1024
export const invoiceMaxSize = 10 * 1024 * 1024

export function invoiceMime(bytes: Uint8Array) {
  if ([37, 80, 68, 70, 45].every((n, i) => bytes[i] === n))
    return 'application/pdf'
  if ([255, 216, 255].every((n, i) => bytes[i] === n)) return 'image/jpeg'
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n))
    return 'image/png'
  return null
}

export function invoiceType(name: string) {
  if (/\.pdf$/i.test(name)) return 'application/pdf'
  if (/\.jpe?g$/i.test(name)) return 'image/jpeg'
  if (/\.png$/i.test(name)) return 'image/png'
  return null
}

// Match by explicit filename or an unambiguous invoice number. Never use file order.
export async function matchExpenseInvoices(rows: ExpenseRow[], files: File[]) {
  const invoices = new Map<string, ExpenseRow[]>()
  const explicit = new Map<string, ExpenseRow[]>()
  for (const row of rows) {
    if (row.invoice)
      invoices.set(row.invoice, [...(invoices.get(row.invoice) ?? []), row])
    if (row.file)
      explicit.set(row.file, [...(explicit.get(row.file) ?? []), row])
  }
  const matched = new Map<ExpenseRow, File>()
  const problems: string[] = []
  for (const file of files) {
    const stem = file.name.replace(/\.[^.]+$/, '')
    const byNumber = invoices.get(stem) ?? []
    const candidates = explicit.get(file.name) ?? byNumber
    const row = candidates[0]
    if (
      !row ||
      candidates.length !== 1 ||
      (byNumber.length > 0 && !byNumber.includes(row)) ||
      matched.has(row) ||
      (row.file && row.file !== file.name)
    ) {
      problems.push(file.name)
      continue
    }
    matched.set(row, file)
  }
  if (problems.length)
    throw new Error(
      `Each selected file must match exactly one row. Check the Invoice filename column for ${problems.slice(0, 10).join(', ')}${problems.length > 10 ? ` and ${problems.length - 10} more files` : ''}.`,
    )
  for (const [row, file] of matched) {
    row.checksum = await invoiceChecksum(file)
    row.file = file.name
  }
}

export async function invoiceChecksum(file: File) {
  const type = invoiceType(file.name)
  if (
    !type ||
    !file.size ||
    file.size > invoiceMaxSize ||
    invoiceMime(new Uint8Array(await file.slice(0, 8).arrayBuffer())) !== type
  )
    throw new Error(
      `${file.name} must be a valid PDF, PNG or JPEG up to 10 MB.`,
    )
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(digest), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
}

export async function uploadExpenseInvoice(
  file: File,
  checksum: string,
  send: (body: FormData) => Promise<string>,
) {
  const previous: string[] = []
  for (let offset = 0; offset < file.size; offset += invoicePartSize) {
    const final = offset + invoicePartSize >= file.size
    const form = new FormData()
    form.append(
      'file',
      file.slice(
        offset,
        offset + invoicePartSize,
        invoiceType(file.name) ?? '',
      ),
      'invoice.' + file.name.split('.').pop(),
    )
    // Multipart filename headers can lose punctuation or non-ASCII characters.
    form.append('originalName', file.name)
    form.append('checksum', checksum)
    if (final) {
      for (const id of previous) form.append('partId', id)
      return send(form)
    }
    form.append('chunk', 'true')
    previous.push(await send(form))
  }
  throw new Error('Empty invoice.')
}
