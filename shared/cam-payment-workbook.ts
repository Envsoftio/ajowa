import ExcelJS from 'exceljs'
import {
  camImportLimit,
  camMethods,
  type CamEntry,
  type CamPeriod,
  type CamTemplate,
} from './cam-payment-import'

const headers = [
  'Flat',
  'Billing contact',
  'CAM invoice',
  'Balance (₹)',
  'Paid (₹)',
  'Payment date',
  'Method',
  'Reference',
  'Cheque bank',
  'Cheque date',
  'Notes',
  'Bill ID',
  'Verification',
]
const widths = [19, 29, 35, 16, 16, 18, 21, 26, 22, 17, 35, 40, 68]
const title = (period: CamPeriod) =>
  `CAM payments   |   ${period.start} to ${period.end}`
const currency = '#,##0.00'
const fill = (argb: string): ExcelJS.Fill => ({
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb },
})

export async function buildCamWorkbook({ period, asOf, bills }: CamTemplate) {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('CAM payments', {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 4, showGridLines: false }],
  })
  sheet.columns = widths.map((width, i) => ({ width, hidden: i >= 11 }))
  sheet.mergeCells('A1:G1')
  sheet.getCell('A1').value = title(period)
  sheet.getCell('A1').font = {
    name: 'Helvetica Neue',
    size: 14,
    bold: true,
    color: { argb: 'FFFFFFFF' },
  }
  sheet.getCell('A1').fill = fill('FF153B46')
  sheet.getRow(1).height = 28
  sheet.mergeCells('A2:K2')
  sheet.getCell('A2').value =
    'Fill the blue cells for payments received. Leave unpaid rows blank. Use YYYY-MM-DD for dates and a unique office receipt, bank reference or cheque number.'
  sheet.mergeCells('A3:C3')
  sheet.getCell('A3').value = 'Balances as of'
  sheet.getCell('D3').value = asOf
  sheet.mergeCells('E3:K3')
  sheet.getCell('E3').value =
    'For cheques, include the bank and cheque date. Notes are optional. Use values only.'
  for (const i of [2, 3]) {
    const row = sheet.getRow(i)
    row.font = { name: 'Helvetica Neue', size: 10 }
    row.height = 19
  }
  const header = sheet.getRow(4)
  header.values = headers
  header.height = 22
  header.eachCell((cell, col) => {
    cell.font = {
      name: 'Helvetica Neue',
      size: 10,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    }
    cell.fill = fill(col < 5 ? 'FF445863' : 'FF126960')
    cell.alignment = { vertical: 'middle' }
  })
  for (const bill of bills) {
    const row = sheet.addRow([
      bill.flat,
      bill.resident,
      bill.invoice,
      bill.balance,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      bill.dueId,
      bill.signature,
    ])
    row.height = 18
    row.getCell(4).numFmt = currency
    for (let col = 1; col <= 11; col++) {
      const cell = row.getCell(col)
      const editable = col >= 5
      cell.font = {
        name: 'Helvetica Neue',
        size: 10,
        color: { argb: editable ? 'FF154FAD' : 'FF21333E' },
      }
      cell.fill = fill(
        editable ? 'FFE5F2FF' : row.number % 2 ? 'FFF2F5F6' : 'FFFFFFFF',
      )
      cell.alignment = { vertical: 'middle', shrinkToFit: true }
      if (!editable) continue
      cell.protection = { locked: false }
      cell.numFmt =
        col === 5 ? currency : [6, 10].includes(col) ? 'yyyy-mm-dd' : '@'
    }
    row.getCell(7).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`"${camMethods.join(',')}"`],
      showErrorMessage: true,
      error: 'Select a payment method from the list.',
    }
    row.getCell(5).dataValidation = {
      type: 'decimal',
      operator: 'greaterThan',
      formulae: [0],
      allowBlank: true,
      showErrorMessage: true,
      error: 'Enter a positive payment amount.',
    }
  }
  sheet.getColumn(12).hidden = true
  sheet.getColumn(13).hidden = true
  // Protection prevents accidental edits. The server authenticates the bill fields separately.
  await sheet.protect('CAM', {
    spinCount: 1000,
    selectLockedCells: true,
    selectUnlockedCells: true,
  })
  return book.xlsx.writeBuffer()
}

export async function readCamWorkbook(buffer: ArrayBuffer, period: CamPeriod) {
  const book = new ExcelJS.Workbook()
  if (
    buffer.byteLength < 2 ||
    buffer.byteLength > 3 * 1024 * 1024 ||
    new DataView(buffer).getUint16(0) !== 0x504b
  )
    throw new Error('Choose a CAM .xlsx template up to 3 MB.')
  try {
    await book.xlsx.load(buffer)
  } catch {
    throw new Error(
      'Cannot read this Excel file. Use the downloaded .xlsx template.',
    )
  }
  const sheet = book.worksheets[0]
  if (
    !sheet ||
    book.worksheets.length !== 1 ||
    sheet.name !== 'CAM payments' ||
    sheet.getCell('A1').value !== title(period) ||
    headers.some((h, i) => sheet.getRow(4).getCell(i + 1).value !== h) ||
    sheet.rowCount > camImportLimit + 4 ||
    sheet.columnCount > headers.length
  )
    throw new Error(
      'Wrong period or modified worksheet. Download the template for the selected CAM period.',
    )
  const asOf = sheet.getCell('D3').value
  if (typeof asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(asOf))
    throw new Error('The template date is missing or invalid.')
  const rows: CamEntry[] = []
  sheet.eachRow((line, row) => {
    if (row <= 4) return
    function read(col: number) {
      const value = line.getCell(col).value
      if (value == null) return ''
      if (typeof value === 'string') return value.trim()
      if (
        value instanceof Date &&
        [6, 10].includes(col) &&
        value.getTime() % 86400000 === 0
      )
        return value.toISOString().slice(0, 10)
      if (typeof value === 'number' && [4, 5].includes(col))
        return String(value)
      throw new Error(
        `Row ${row}, ${headers[col - 1]}: use plain values, dates and text references. Formulas and numeric references are not accepted.`,
      )
    }
    const fields = {
      amount: read(5),
      date: read(6),
      method: read(7).toUpperCase(),
      reference: read(8),
      bank: read(9),
      chequeDate: read(10),
      notes: read(11),
    }
    if (!Object.values(fields).some(Boolean)) return
    if (line.hidden)
      throw new Error(
        `Row ${row} contains a hidden payment. Unhide it and check the details.`,
      )
    rows.push({
      row,
      flat: read(1),
      resident: read(2),
      invoice: read(3),
      balance: read(4),
      dueId: read(12),
      signature: read(13),
      ...fields,
    })
  })
  if (!rows.length)
    throw new Error('No payments found. Fill in at least one invoice row.')
  return { asOf, rows }
}
