# Company workspaces and finalized invoice deletion

Run `npm run db:migrate` using the configured migration database connection before deploying this release. Migrations 012–017 add invoice deletion history, the company directory, company branding, and preserve billing metadata when adding customer sites, pending challan rates, and editable invoice dates. Migration 011 adds `invoice_declaration` and was applied separately to resolve the reported live Settings error.

The original company's records remain in `public`. Each new company gets a generated private schema with its own business tables, sequences, settings and audit history. Login accounts and roles remain shared. Owners can access every company; staff need company membership as well as module permissions. Use **Company access** to assign staff. Existing and newly created staff accounts retain original-company membership by default.

Use **Create company** in the workspace toolbar. Optional customer copying includes customer profiles, sites and billing metadata, but resets deposits and balances. Optional item copying includes rental rates but no stock quantities or movements. Invoices, quotations, vouchers, payments, company GST/bank details and export customizations are not copied. Configure the new company's Settings and accounting opening date before entering transactions. The retired manufacturing interface stays retired; its underlying tables are also separated.

The runtime database role needs permission to create schemas. Company creation runs in one transaction and retries use the same creation ID. Deployment tracing includes `db/*.sql` and `manufacturing/*.sql`, which are needed to provision a company. The migration runner applies subsequent rental migrations to every registered schema. Company-directory and identity changes must remain global; review future migrations accordingly. Backups must include all company schemas, not only `public`.

Every business API resolves and authorizes the company before using a transaction-local PostgreSQL search path. There is no public-schema fallback for a new company's business tables. Client requests and download links carry their tab's selected company, so another tab's switch cannot redirect existing forms or PDFs.

**Delete finalized invoice** requires invoice Delete permission and a reason. It hides the invoice from active lists and exports, retains its immutable snapshot and number, and adds an exact reversal of its linked sales voucher. Allocated payments, an active manual sales voucher with the same invoice reference, and closed accounting periods block deletion. Receipt reversal and invoice deletion use the same accounting locks. Challans and stock movements are not deleted. Deleted invoices cannot be re-finalized or printed as active invoices.

Validation:

```sh
npm run build
node --import tsx --test tests/*.test.ts
TEST_DATABASE_URL=postgres://test:test@127.0.0.1:54339/postgres node --import tsx tests/companies.integration.ts --http
TEST_DATABASE_URL=postgres://test:test@127.0.0.1:54339/postgres node --import tsx tests/erp-updates.integration.ts
```

Integration tests require an isolated local PostgreSQL instance and create/drop temporary databases. Never point them at production.

## Challan rates and invoice additions

Users & Permissions includes **Challan rate entry → Edit**. This controls both new challans and rate changes in Edit Challan; direct API submissions are checked too. Missing rates use the most recent dated customer/item dispatch rate, then the effective standard rate. If neither exists, the challan saves as Rate pending. The pending dispatch must be priced before any invoice period containing its billable quantity can be generated. Historical unpriced dispatches retain their previous catalog-rate behavior.

Draft invoices accept an issue date and an optional fixed Extra Expense with a required reason. Expense is added before the existing fixed discount and GST, then the payable is rounded to a whole rupee. The issue date is printed and used for the invoice sales posting, which still respects accounting period closure. Existing finalized posting dates and stored snapshots are not rewritten.

Printed invoice, challan, material-ledger and party-ledger headers use the same company-letterhead renderer. Company Settings controls their logo and business details. Per-document report titles and body-layout settings remain available.
