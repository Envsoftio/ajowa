import type { PoolClient } from 'pg'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  invoiceMaxSize,
  invoiceMime,
  invoicePartSize,
  invoiceType,
} from '../../shared/expense-invoices'
import { getDatabasePool } from './database'
import { AppError } from './errors'
import type { MultipartFormPart } from './multipart'
import {
  createStorageObjectKey,
  deletePrivateFile,
  downloadPrivateFile,
  uploadPrivateFile,
} from './storage'

const invalid = (message: string) =>
  new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, message })
const target = 'finance_attachments'
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function stageExpenseInvoice(
  user: { id: string; societyId: string },
  parts: MultipartFormPart[],
) {
  const file = parts.find((p) => p.name === 'file')
  const filename =
    parts.find((p) => p.name === 'originalName')?.data.toString() ??
    file?.filename
  if (
    filename &&
    (filename.length > 255 ||
      /[\\/]/.test(filename) ||
      Array.from(filename).some(
        (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
      ))
  )
    throw invalid(
      'Choose an invoice filename up to 255 characters without path separators or control characters.',
    )
  const checksum =
    parts.find((p) => p.name === 'checksum')?.data.toString() ?? ''
  const chunk = parts.some((p) => p.name === 'chunk')
  const ids = parts
    .filter((p) => p.name === 'partId')
    .map((p) => p.data.toString())
  const mime = filename && invoiceType(filename)
  if (
    !file ||
    !filename ||
    !mime ||
    file.type !== mime ||
    !file.data.length ||
    file.data.length > invoicePartSize ||
    !/^[a-f0-9]{64}$/.test(checksum) ||
    ids.length > 2 ||
    ids.some((id) => !z.string().uuid().safeParse(id).success) ||
    (chunk && (ids.length || file.data.length !== invoicePartSize)) ||
    ids.length * invoicePartSize + file.data.length > invoiceMaxSize
  )
    throw invalid('Select a PDF, JPEG or PNG invoice up to 10 MB.')

  // Parts cannot be linked to transactions. Only the complete verified file can be claimed.
  const scope = `${user.societyId}:${checksum}`
  let bytes = file.data
  let earlier: { id: string; storage_object_key: string }[] = []
  if (ids.length) {
    const result = await getDatabasePool().query<{
      id: string
      storage_object_key: string
    }>(
      `
      select id,storage_object_key from file_objects
      where id=any($1::uuid[]) and uploaded_by=$2 and related_record_type='expense_import_part'
        and related_record_id=$3 and storage_target_key='finance_attachments' and original_file_name=$4
        and upload_status='READY' and uploaded_at>now()-interval '2 hours' and size_bytes=$5
      order by array_position($1::uuid[],id)
    `,
      [ids, user.id, scope, filename, invoicePartSize],
    )
    earlier = result.rows
    if (earlier.length !== ids.length)
      throw invalid('Missing or expired invoice parts. Retry this invoice.')
    const buffers = await Promise.all(
      earlier.map(async (p) => {
        const blob = await downloadPrivateFile({
          storageTargetKey: target,
          storageObjectKey: p.storage_object_key,
        })
        return Buffer.from(await blob.arrayBuffer())
      }),
    )
    bytes = Buffer.concat([...buffers, file.data])
  }
  const actual = hash(bytes)
  if (
    !chunk &&
    (bytes.length > invoiceMaxSize ||
      invoiceMime(bytes) !== mime ||
      actual !== checksum)
  )
    throw invalid(
      'The invoice does not match the reviewed document. Select it again.',
    )

  const saved = await uploadPrivateFile({
    storageTargetKey: target,
    storageObjectKey: createStorageObjectKey({
      recordType: chunk ? 'expense-part' : 'finance-transaction',
      recordId: randomUUID(),
      fileName: filename,
    }),
    originalFileName: filename,
    mimeType: mime,
    sizeBytes: bytes.length,
    body: bytes,
    uploadedBy: user.id,
    checksum: actual,
    relation: chunk
      ? { recordType: 'expense_import_part', recordId: scope }
      : { recordType: 'expense_import', recordId: user.societyId },
  })
  // The existing storage cleanup worker also expires abandoned parts.
  await Promise.allSettled(
    earlier.map((p) =>
      deletePrivateFile({
        fileId: p.id,
        storageTargetKey: target,
        storageObjectKey: p.storage_object_key,
      }),
    ),
  )
  return { id: saved.id, filename, checksum: actual }
}

// Bulk imports claim staged documents only when the reviewed batch commits.
// A manual upload names an existing expense on its final request.
export async function receiveExpenseInvoice(
  user: { id: string; societyId: string },
  parts: MultipartFormPart[],
) {
  const field = (key: string) =>
    parts.find((part) => part.name === key)?.data.toString()
  const transactionId = field('transactionId')
  if (
    transactionId !== undefined &&
    (!z.string().uuid().safeParse(transactionId).success ||
      field('chunk') !== undefined)
  )
    throw invalid('Invalid expense for this attachment.')
  const saved = await stageExpenseInvoice(user, parts)
  if (!transactionId) return { id: saved.id, attached: false }
  const input = invoiceLinkSchema.safeParse({
    fileId: saved.id,
    filename: saved.filename,
    checksum: saved.checksum,
    date: field('date'),
    amount: Number(field('amount')),
  })
  if (!input.success)
    throw invalid('Check the invoice filename and expense details.')
  const client = await getDatabasePool().connect()
  try {
    await linkExpenseInvoice(
      client,
      { societyId: user.societyId, userId: user.id },
      transactionId,
      input.data,
    )
    return { id: saved.id, attached: true }
  } finally {
    client.release()
  }
}

type InvoiceActor = { societyId: string; userId: string }
export async function claimExpenseInvoices(
  client: PoolClient,
  actor: InvoiceActor,
  entries: { id: string; filename: string | null; checksum: string | null }[],
  files: string[],
) {
  const expected = entries.filter((e) => e.checksum).length
  if (expected || files.length) {
    const attached = await client.query(
      `
      with incoming as (select * from jsonb_to_recordset($1::jsonb) as x(id uuid, filename text, checksum text)), claimed as (
        update file_objects f set related_record_type='transactions',related_record_id=x.id::text,updated_at=now()
        from incoming x where f.id=any($4::uuid[]) and f.storage_target_key='finance_attachments'
          and f.related_record_type='expense_import' and f.related_record_id=$2::text
          and f.uploaded_by=$3::text and f.upload_status='READY' and f.uploaded_at>now()-interval '2 hours'
          and f.original_file_name=x.filename and f.checksum=x.checksum
        returning f.*,x.id as tx_id
      )
      insert into transaction_attachments(transaction_id,file_name,file_path,mime_type,size_bytes,checksum,uploaded_by_user_id)
      select tx_id,original_file_name,storage_object_key,mime_type,size_bytes,checksum,$3::uuid from claimed
    `,
      [JSON.stringify(entries), actor.societyId, actor.userId, files],
    )
    if (files.length !== expected || attached.rowCount !== expected)
      throw new AppError({
        code: 'CONFLICT',
        statusCode: 409,
        message:
          'Invoice files expired or do not match the reviewed rows. Review and upload them again.',
      })
  }
}

const invoiceLinkSchema = z
  .object({
    fileId: z.string().uuid(),
    filename: z.string().min(1).max(255),
    checksum: z.string().regex(/^[0-9a-f]{64}$/),
    date: z.string().date(),
    amount: z.number().positive(),
  })
  .strict()

// Attach evidence to an existing posted expense without editing or re-posting it.
export async function linkExpenseInvoice(
  client: PoolClient,
  actor: InvoiceActor,
  id: string,
  input: z.infer<typeof invoiceLinkSchema>,
) {
  await client.query('begin')
  try {
    const existing = await client.query(
      `
      select id from transactions where id=$1 and society_id=$2 and transaction_type='EXPENSE'
        and status='POSTED' and transaction_date=$3::date and amount=$4::numeric for update
    `,
      [id, actor.societyId, input.date, input.amount],
    )
    if (!existing.rows.length)
      throw invalid(
        'The posted expense is unavailable or changed. Refresh before attaching an invoice.',
      )
    const duplicate = await client.query(
      `
      select a.id from transaction_attachments a join transactions t on t.id=a.transaction_id
      where t.society_id=$2 and t.transaction_type='EXPENSE' and a.replaced_at is null
        and (t.id=$1 or a.checksum=$3) limit 1
    `,
      [id, actor.societyId, input.checksum],
    )
    if (duplicate.rows.length)
      throw invalid(
        'This expense already has an attachment or the invoice is linked to another expense.',
      )
    await claimExpenseInvoices(
      client,
      actor,
      [{ id, filename: input.filename, checksum: input.checksum }],
      [input.fileId],
    )
    await client.query(
      `
      with event as (
        insert into audit_events(society_id,module,event_key,action,actor_user_id,metadata)
        values($1,'FINANCE','finance.expenses.invoice_attached','CREATED',$2,$3::jsonb) returning id
      )
      insert into audit_event_entities(audit_event_id,entity_table,entity_id,entity_label)
      select id,'transactions',$4,$5 from event
    `,
      [
        actor.societyId,
        actor.userId,
        JSON.stringify({ fileId: input.fileId }),
        id,
        input.filename,
      ],
    )
    await client.query('commit')
  } catch (error) {
    await client.query('rollback')
    throw error
  }
}
