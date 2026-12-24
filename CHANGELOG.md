# Changelog

All notable changes to RMB. Format loosely follows [Keep a Changelog](https://keepachangelog.com).

## [Unreleased] — 0.1.0

First release candidate of the v1 core.

### Sales & work
- Business settings with currency, logo (rendered on PDFs), document numbering, and a configurable
  tax engine (AU / NZ / UK / CA / US presets plus custom rates, inclusive or exclusive, exact to four
  decimal places). The first country preset also sets the currency, which locks at the first invoice.
- Customers with search and a per-customer history showing quotes, jobs, and invoices in one view.
- Catalog of products and services with tracked stock (append-only movement ledger, low-stock alerts).
  Items are picked directly onto documents, applying their default price and tax. An item without a
  tax rate of its own uses the business's default rate, so tax is never dropped by picking it.
- Quotes: draft → sent → accepted, editable drafts, branded PDF, and conversion to an invoice or a job.
- Jobs and timekeeping: dated time entries (hours × rate) plus materials; invoicing a job bills
  un-invoiced work exactly once.
- Invoices: exact per-line tax on integer minor units; due dates with overdue flags; editable and
  deletable drafts. Issuing assigns a gapless number, freezes business and customer snapshots, and
  decrements tracked stock once. Issued invoices are immutable — void and reissue to correct.
- Recurring invoices: weekly through yearly schedules with optional end date and payment terms
  (a schedule without its own terms uses the default payment terms). Due schedules draft themselves
  at startup, catching up on any periods missed while the app was closed.
- Copy any issued invoice or finished quote to a new draft, so a voided invoice can be corrected and
  reissued without retyping it. Issuing warns when it sells more than is in stock.
- Payments: partial or full with method and reference, overpayments rejected, mis-entries removable
  (status re-derives), and per-invoice payment history.

### Reporting & data
- Reports: tax collected per rate for any period, sales by month, and top customers, for months,
  quarters, financial years or custom dates. Tax can count when invoiced (accrual) or when paid (cash).
- CSV exports for invoices, payments, and customers.
- Payment details (such as a bank account) in Settings, printed as "How to pay" on invoices with a
  balance owing, with the invoice number as the reference. They are frozen when an invoice is issued.
- The next invoice and quote numbers can be set, to carry on from another system. Once numbers have
  been given out they can only move forward.
- PDFs are laid out for US Letter or A4, following the currency unless chosen.
- PDF export for invoices, quotes, and payment receipts, generated offline from an embedded template.
  Text the embedded fonts can't draw (such as Japanese or Thai) uses fonts installed on the computer,
  and any character still without one is named instead of silently printing as a box.
  Unit prices before tax always multiply out to the amount printed beside them, and each tax rate
  reads the same in the line table and the totals.
- Dashboard: money owed, overdue, unpaid/draft/paid counts, low stock, and recent invoices. Each
  figure opens the invoices behind it.
- Invoices, quotes and jobs can be searched by number, customer or work, and filtered by status.
- Automatic backups on every launch and every day RMB stays open (newest 7 plus one a day for a
  month), before every upgrade and before every restore, plus manual backup. Every automatic backup
  can also be copied to a second folder, such as another drive, with a warning when it can't be. A restore is validated, copied and upgraded before it
  replaces anything, and the outcome is reported at the next launch. Logos are embedded in SQLite so a
  database backup is portable without a separate asset folder.
- A second launch focuses the running window instead of opening the same database twice, and every
  commit is flushed to disk before it is reported as saved.

### Foundations
- Tauri 2 and React 19 desktop app, fully offline, with all data in one local SQLite file.
- Pure Rust domain crate: money as integer minor units, property-tested tax and rounding, and
  validated status machines for documents and jobs.
- WCAG 2.1 AA: keyboard operable, accessibility-tested screens, dialogs and forms, colour contrast
  checked from the stylesheet (including tinted surfaces, focus rings and field outlines), and light
  and dark themes.
- Money is typed exactly as entered (decimal points or commas, grouping), and every preview uses the
  same per-line rounding as the saved document.
- Voids are reported in their own period, drafts released by a void or delete can be billed again, and
  numbering skips numbers already used after a prefix change.
- A screen that fails to load says so and leaves the rest of the app usable. Problems are kept in a
  small local log, shown under Settings → About & support.
- Forms ask before unsaved changes are discarded, and simple forms submit with Enter.
- Automated tests for the rules, repositories and screens, including repeated concurrency races on
  production-configured databases, a randomised invariants run, and an end-to-end pass over the full
  business flow. CI builds and tests the desktop crate too. Reviewed Rust advisory exceptions are
  documented in `deny.toml`.
