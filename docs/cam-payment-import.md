# Import offline CAM payments

Admins and managers with billing management permission can open **Import CAM payments** from **CAM Charges** or **Payments**.

## Prepare one deposit account and one billing period

1. Reconcile cleared bank entries or office receipts. Count the payments and total them independently. Separate deposits by destination account.
2. Choose the exact invoice start and end dates. A CAM run can generate several periods for different flat cycles. Download a separate template for each period.
3. Check the flat, billing contact and invoice against the source record. If the payer differs from the billing contact, use **Record payment** and select the actual payer.
4. Fill only the blue cells. Leave every payment field blank for unpaid invoices. Keep the worksheet, headers and prefilled columns intact.

| Excel field | What to enter |
| --- | --- |
| Paid (₹) | One positive payment per invoice, with at most two decimals. Partial payments are allowed. |
| Payment date | Actual date received in YYYY-MM-DD format. Payments after the period ends require a check that the invoice is correct. |
| Method | CASH, UPI, NEFT, IMPS, RTGS, BANK_TRANSFER or CHEQUE. |
| Reference | Unique office receipt for cash, bank reference for a transfer or UPI, or cheque number. Keep as text to preserve leading zeros. |
| Cheque bank and date | Required only for a cleared cheque. The cheque date cannot follow the payment date. |
| Notes | Optional, up to 1,000 characters. |

Use plain values. The limit is 2,000 invoices per period and 3 MB per .xlsx file. For multiple installments on one invoice, enter them chronologically using a fresh template after each posting. Handle payments that span invoices, prepayments, duplicate-reference exceptions and corrections through individual review.

## Review and post

Select the deposit account and upload the sheet. The browser reads the workbook and sends the filled rows for server validation. No payment is recorded during review.

Check every row against the statement or receipt register. Compare the row count and rupee total with your independent totals. The template shows balances as of download. Review calculates them on each payment date, including installment and late fee rules. A valid reference alone does not establish that money was received.

Correct errors in Excel and upload again. If the bill or contact changed, download a fresh template and recheck the affected receipts. Resolve pending online payments, existing coverage, overlapping invoices or accounting discrepancies before proceeding. Never invent a new reference to bypass a duplicate warning.

Confirm only when the period, account, payer, invoice, amount, date and reference agree. Confirmation rechecks the batch. A failed transaction rolls back the entire batch. Successful posting returns a batch ID and receipt numbers, updates the selected invoices and posts their journals. It cannot allocate to another invoice or create an advance.

## Reconcile the result

Keep the batch ID with the source records. Verify the receipt amounts and deposit account in Payments and Finance. Receipt PDFs and notifications use the existing payment reconciliation worker. They may arrive later, especially for large batches.

If the browser times out or loses the confirmation, search **Payments** by the original references before retrying. A lost response can follow a successful commit. Never change references or re-enter the same money to resolve missing PDFs.

Store downloaded files securely. They contain resident names and payment information.
