import ExcelJS from 'exceljs'
import {
  expenseLimit,
  type ExpensePeriod,
  type ExpenseRow,
  type ExpenseTemplate,
} from './expense-import'

const headings = [
  'Date',
  'Title',
  'Vendor',
  'Invoice no.',
  'Expense category',
  'Paid from',
  'Amount (₹)',
  'Mode',
  'Payment reference',
  'Invoice filename',
  'Notes',
]
const title = ({ start, end }: ExpensePeriod) =>
  `Paid expenses    |    ${start} to ${end}`
function band(row: ExcelJS.Row, color: string) {
  row.height = 24
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } }
    cell.alignment = { vertical: 'middle' }
  })
}

export async function buildExpenseWorkbook(template: ExpenseTemplate) {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('Expenses', {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 4, showGridLines: false }],
  })
  const lists = book.addWorksheet('Options', {
    views: [{ state: 'frozen', ySplit: 1 }],
  })
  lists.columns = [68, 22, 58, 22].map((width) => ({ width }))
  band(
    lists.addRow(['Expense category', 'Invoice required', 'Paid from', 'Mode']),
    'FF126960',
  )
  template.categories.forEach(({ label, required }, i) => {
    lists.getCell(i + 2, 1).value = label
    lists.getCell(i + 2, 2).value = required ? 'Yes' : 'Optional'
  })
  template.accounts.forEach(
    (value, i) => (lists.getCell(i + 2, 3).value = value),
  )
  template.modes.forEach((value, i) => (lists.getCell(i + 2, 4).value = value))
  book.definedNames.add(
    `Options!$A$2:$A$${template.categories.length + 1}`,
    'ExpenseCategories',
  )
  book.definedNames.add(
    `Options!$C$2:$C$${template.accounts.length + 1}`,
    'PaidFrom',
  )
  book.definedNames.add(
    `Options!$D$2:$D$${template.modes.length + 1}`,
    'PaymentModes',
  )

  sheet.columns = [17, 30, 26, 20, 48, 42, 18, 21, 25, 30, 42].map((width) => ({
    width,
  }))
  sheet.mergeCells('A1:F1')
  sheet.getCell('A1').value = title(template.period)
  band(sheet.getRow(1), 'FF153B46')
  sheet.getCell('L1').value = template.signature
  sheet.getColumn(12).hidden = true
  sheet.mergeCells('A2:F2')
  sheet.getCell('A2').value =
    `Up to ${expenseLimit} paid expenses. Use YYYY-MM-DD. Enter title, vendor, category and amount. Blank accounts and modes use the defaults on the right.`
  sheet.mergeCells('A3:F3')
  sheet.getCell('A3').value =
    'Enter an invoice number or payment reference as text. Cheques need a reference. Leave Invoice filename blank to attach a document after posting.'
  for (const [row, label, list] of [
    [1, 'Default paid from (optional)', 'PaidFrom'],
    [2, 'Default mode (optional)', 'PaymentModes'],
  ] as const) {
    sheet.mergeCells(`G${row}:H${row}`)
    sheet.getCell(`G${row}`).value = label
    sheet.getCell(`G${row}`).font = { bold: true }
    sheet.mergeCells(`I${row}:K${row}`)
    const cell = sheet.getCell(`I${row}`)
    cell.protection = { locked: false }
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD4EAFF' },
    }
    cell.dataValidation = {
      type: 'list',
      formulae: [list],
      allowBlank: true,
      showErrorMessage: true,
      error: 'Choose a default from the list.',
    }
  }
  for (const n of [2, 3]) sheet.getRow(n).height = 20
  sheet.getRow(4).values = headings
  band(sheet.getRow(4), 'FF126960')
  for (let i = 5; i <= expenseLimit + 4; i++) {
    const line = sheet.getRow(i)
    line.height = 19
    for (let c = 1; c <= headings.length; c++) {
      const cell = line.getCell(c)
      cell.protection = { locked: false }
      cell.numFmt = c === 1 ? 'yyyy-mm-dd' : c === 7 ? '#,##0.00' : '@'
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: i % 2 ? 'FFEAF4FF' : 'FFF6FAFE' },
      }
      cell.font = { color: { argb: 'FF17477D' } }
    }
  }

  // Use whole ranges because ExcelJS can emit overlapping validations for
  // individual cells spanning one-, two- and three-digit row numbers.
  const { dataValidations } = sheet as ExcelJS.Worksheet & {
    dataValidations: {
      add(range: string, validation: ExcelJS.DataValidation): void
    }
  }
  const last = expenseLimit + 4
  for (const [column, name] of Object.entries({
    E: 'ExpenseCategories',
    F: 'PaidFrom',
    H: 'PaymentModes',
  })) {
    dataValidations.add(`${column}5:${column}${last}`, {
      type: 'list',
      formulae: [name],
      allowBlank: true,
      showErrorMessage: true,
      error: 'Choose a value from the list.',
    })
  }
  dataValidations.add(`A5:A${last}`, {
    type: 'date',
    operator: 'between',
    formulae: [new Date(template.period.start), new Date(template.period.end)],
    allowBlank: true,
    showErrorMessage: true,
    error: 'Enter a date in the selected period.',
  })
  dataValidations.add(`G5:G${last}`, {
    type: 'decimal',
    operator: 'between',
    formulae: [0.01, 99999999.99],
    allowBlank: true,
    showErrorMessage: true,
    error: 'Enter a positive amount.',
  })
  for (const tab of [sheet, lists])
    await tab.protect('Expenses', {
      spinCount: 1000,
      selectUnlockedCells: true,
      selectLockedCells: true,
    })
  return book.xlsx.writeBuffer()
}

export async function readExpenseWorkbook(
  buffer: ArrayBuffer,
  period: ExpensePeriod,
) {
  if (
    buffer.byteLength < 2 ||
    buffer.byteLength > 3 * 1024 * 1024 ||
    new DataView(buffer).getUint16(0) !== 0x504b
  )
    throw new Error('Choose an expenses .xlsx template up to 3 MB.')
  const book = new ExcelJS.Workbook()
  try {
    await book.xlsx.load(buffer)
  } catch {
    throw new Error('Cannot read this file. Use the downloaded Excel template.')
  }
  const [sheet, lists] = book.worksheets
  const signature = sheet?.getCell('L1').value
  if (
    !sheet ||
    sheet.name !== 'Expenses' ||
    sheet.state !== 'visible' ||
    book.worksheets.length !== 2 ||
    lists?.name !== 'Options' ||
    sheet.getCell('A1').value !== title(period) ||
    typeof signature !== 'string' ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    sheet.rowCount > expenseLimit + 4 ||
    sheet.columnCount > 12 ||
    [1, 2, 3, 4].some((n) => sheet.getRow(n).hidden) ||
    headings.some(
      (h, i) =>
        sheet.getColumn(i + 1).hidden ||
        sheet.getRow(4).getCell(i + 1).value !== h,
    )
  )
    throw new Error(
      'Wrong period or modified template. Download the template for the selected dates.',
    )
  const defaultAccount = sheet.getCell('I1').value ?? ''
  const defaultMode = sheet.getCell('I2').value ?? ''
  if (typeof defaultAccount !== 'string' || typeof defaultMode !== 'string')
    throw new Error('Select defaults from the dropdowns or leave them blank.')
  const rows: ExpenseRow[] = []
  const invalidCells: string[] = []
  sheet.eachRow((line, row) => {
    if (row <= 4) return
    if (line.getCell(12).value != null)
      throw new Error(`Row ${row} has unexpected data beyond Notes.`)
    function read(col: number) {
      const cell = line.getCell(col)
      // ExcelJS returns the top-left value for every cell in a merged range.
      if (cell.isMerged)
        throw new Error(
          `Row ${row} contains merged cells. Unmerge them and check each value before importing.`,
        )
      const v = cell.value
      if (v == null) return ''
      if (typeof v === 'string') return v.trim()
      if (col === 1 && v instanceof Date && v.getTime() % 86400000 === 0)
        return v.toISOString().slice(0, 10)
      if (col === 7 && typeof v === 'number') {
        if (cell.numFmt?.includes('%'))
          throw new Error(
            `Row ${row} has a percentage in Amount. Enter the actual amount in rupees.`,
          )
        return String(v)
      }
      invalidCells.push(`Row ${row}, ${headings[col - 1]}`)
      return ''
    }
    const fields = {
      date: read(1),
      title: read(2),
      vendor: read(3),
      invoice: read(4),
      category: read(5),
      account: read(6),
      amount: read(7),
      mode: read(8),
      reference: read(9),
      file: read(10),
      notes: read(11),
    }
    if (!Object.values(fields).some(Boolean)) return
    if (line.hidden)
      throw new Error(`Unhide and review row ${row} before importing.`)
    fields.account ||= defaultAccount.trim()
    fields.mode = (fields.mode || defaultMode.trim())
      .toUpperCase()
      .replace(/[ -]+/g, '_')
    rows.push({ row, ...fields })
  })
  if (invalidCells.length)
    throw new Error(
      `Use plain values, text invoice and reference numbers, and no formulas. Check ${invalidCells.slice(0, 20).join(' · ')}${invalidCells.length > 20 ? ` and ${invalidCells.length - 20} more cells` : ''}.`,
    )
  if (!rows.length) throw new Error('Fill in at least one expense.')
  return { period, signature, rows }
}
