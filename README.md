# M.M INVOICE STUDIO

An offline Windows desktop application for M.M Industries. The x64 installer bundles Electron and SQLite. Node.js, Python, an external database and internet access are unnecessary on the billing computer.

## Install and open

1. Run `release/M.M-Invoice-Studio-Setup.exe`. Choose the installation folder and finish the setup wizard.
2. Open **M.M INVOICE STUDIO** from the Desktop or Start menu.
3. In **Settings**, check the company, GSTIN and HDFC account information against your current records. These fields and the logo come from the supplied invoice template. Set your preferred printer, payment terms and folders as needed.
4. Add your recurring customers and products in **Customers** and **Products**. You can also enter customer and item details directly on an invoice.

The installer is unsigned. The installer and executable target 64-bit Windows 10 and Windows 11. Run the newer installer over the existing installation to upgrade. The database directory is separate from the application directory and is retained on uninstall.

## Make, print and correct invoices

- Open **New invoice**, find a saved customer or product by typing in its search field, and enter quantity and rate. Choose CGST + SGST, IGST, or **Non-taxable (No GST)**. Non-taxable invoices charge no GST, even when a selected product has a default tax rate.
- **Save draft** keeps the work available in invoice history. **Issue invoice** assigns the next final number after confirmation. The first suggested number is **INV-000040**. Type a different number in **Invoice number**, with or without the `INV-` prefix, or leave it blank to use the next suggestion. A number typed on a draft is saved with the draft and is assigned only on issue. Invoices 38 and 39 are outside this database.
- View the live preview as you type. Short invoices extend the item table so bank details and the signature area sit near the bottom of the A4 sheet. Long invoices flow across pages. After saving, **Print preview** opens the paginated A4 version. **Print** opens the Windows print dialog, where you can select a printer. **Export PDF** saves the same A4 design as a file.
- Search invoice history by number, customer, PO or DC. Use **Duplicate** to start a fresh invoice with copied customer and item details.
- Open an issued invoice to record payments or to make a correction. Use **Correct invoice** to change an issued invoice number. A correction saves the previous number, version and reason in revision history. Previously issued numbers remain reserved. Using a higher number moves the automatic sequence forward.
- Use **Delete draft** or **Void invoice** on a row in **Invoice history**. Both actions are also available when you open the invoice. Confirm draft deletion, or enter a reason and confirm to void an issued invoice. The invoice remains in history with its number and recorded payments, and is excluded from active billing reports. Voiding does not record a refund. Use **Voided only** in Invoice history to find these records.
- Export invoice records or use **Reports** for daily, monthly, customer-wise, GST and outstanding reports. The CSV files open in Excel.

| Shortcut | Action |
| --- | --- |
| Ctrl+N | New invoice |
| Ctrl+S | Save draft or correction |
| Ctrl+P | Print the saved invoice |
| Ctrl+F | Search invoices |

## Company ledger and payment monitoring

- **Customers** stores the company master. Use its permanent ID by selecting an existing company when creating an invoice. You can save a new company from the invoice editor. Archive companies you no longer invoice.
- **Company ledger** shows issued invoices automatically. Use **Add manual entry** for older or externally issued invoices. Enter their original reference and date, add parts, and optionally record historical tax amounts and an initial payment. Historical entries use their own reference and do not advance the automatic sequence.
- **Payment management** records receipts and allocates them to selected invoices, oldest balances, or available advance. Preview the allocation before confirming. Pending cheques affect balances after clearance. Open payment history to clear or bounce a cheque, reverse or correct a payment, apply advance, unallocate a receipt, or export a receipt PDF.
- **Opening balance** records earlier debits and credits with an effective date. Use **Apply opening credit** to allocate available credit against open balances. Use the audit history to trace financial changes.
- **Outstanding payments** and dashboard reminders update from local records. Payment settlement and overdue status are shown separately. Reverse or unallocate payments before voiding or reassigning an invoice.
- **Export Excel** creates a local workbook with one worksheet per company. Select a company or use the all-company view, choose a period, and export the ledger, outstanding balances, or payment history. Use **Print preview**, **Ledger PDF**, or **Outstanding PDF** from a company. Use the date fields for monthly, financial-year and custom statements.
- Settings includes reminder days and automatic backup retention. A retention value of zero keeps dated automatic backups indefinitely. Named exports and the pre-upgrade database copy are retained independently.

Before applying the ledger schema, the installer’s application creates a SQLite snapshot named `invoice-studio.sqlite.before-v3` next to the live database. Existing issued invoices without a company ID are linked by their saved customer details, with separate company records created for ambiguous historical identities. Older backups are upgraded on restore.

## Data and backups

The database is `%APPDATA%\M.M INVOICE STUDIO\invoice-studio.sqlite` for a standard Windows installation. The daily SQLite backup is written on opening the app and refreshed after changes during hourly checks. The default backup folder is `backups` inside the app data directory. You can select another backup folder in Settings.

Use **Save backup as** for a current snapshot or to transfer all invoices, revisions, payments, masters and settings to another computer. Use **Restore backup** to validate and replace the active database. The app keeps a copy of the pre-restore database in the app data directory as `invoice-studio.sqlite.before-restore`. Make a manual backup before an upgrade or a move to another computer.

Invoice and payment amounts are stored in integer paise. The app multiplies quantity and rate in decimal arithmetic, rounds each taxable line to paise using half-up rounding, and calculates and rounds GST per line. Local GST is split in paise between CGST and SGST, with any indivisible paise allocated to SGST so that the split reconciles to the line tax. Each issued record captures its invoice and company details as they stood at issuance.

## Source and build

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run package
npm.cmd run test:windows
.\tests\installer-smoke.ps1 -Setup .\release\M.M-Invoice-Studio-Setup.exe
```

Use a current 64-bit Node.js 24 development installation. The first dependency and installer build downloads build dependencies. The installed software works offline. The NSIS installer is written to `release/M.M-Invoice-Studio-Setup.exe`.

- `src/db.ts` contains the versioned SQLite migration, validations and transactions.
- `src/main.ts` contains the Electron window, constrained IPC handlers, SQLite backup and restore, Windows printing and Chromium PDF export.
- `src/core.ts` contains GST calculations and the shared invoice document renderer.
- `src/ui.tsx` contains the React application.
- `tests/core.test.cjs` and `tests/windows-smoke.cjs` verify the calculation and desktop workflows. The Electron smoke test uses a temporary Windows profile and replaces native file selection with controlled test paths. Its print handoff assertion captures the Windows print invocation.
## Verification

Ledger tests cover automatic and historical invoices, duplicate reference checks, company isolation, partial and full allocation, multi-invoice receipts, advances, opening balances, pending and bounced cheques, and native Excel worksheets. The Windows workflow also covers recording historical invoices and payments, and exporting company ledgers to XLSX and PDF.


The automated calculation tests cover fractional quantities and rates, mixed GST rates, CGST and SGST rounding, IGST, rupees in words and hidden optional fields. The persistence tests cover SQLite transactions, sequential invoice numbers, drafts, payment history, corrections, restart and backup integrity.

The Windows workflow test creates a customer and product through the interface, issues INV-000040, exports A4 PDFs and CSV, records a payment, saves a correction, restarts the application and restores a backup. The single-page and 12-page PDF outputs were rendered and inspected. The paginated preview and printer enumeration were exercised on Windows 11.

The NSIS installer was tested in an isolated installation folder on Windows 11. It installed and launched the app, created both shortcuts, kept invoice and payment data through a same-version reinstall, and uninstalled successfully. Windows 10 and a physical printer were unavailable for testing.
