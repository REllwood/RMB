import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { NavTargetContext } from "@/app/nav";
import type {
  InvoiceDetail,
  InvoiceRow,
  Item,
  ListQuery,
  QuoteDetail,
  Settings,
  TaxRate,
} from "@/lib/types";

/*
 * What the screens actually send to the backend when money is involved: saving, issuing, paying and
 * voiding. The repositories have their own tests; these cover the step before them.
 */

const settings: Settings = {
  business_name: "Probe Plumbing",
  address: "",
  email: "",
  phone: "",
  logo_path: null,
  currency: "AUD",
  tax_label: "ABN",
  tax_number: "",
  prices_tax_inclusive: false,
  invoice_prefix: "INV-",
  invoice_next_seq: 1,
  quote_prefix: "Q-",
  quote_next_seq: 1,
  number_pad: 4,
  default_tax_rate_id: 2,
  default_due_days: null,
  payment_details: "",
  paper_size: "auto",
  financial_year_start: 1,
  tax_basis: "accrual",
  currency_locked: false,
};
const gstFree: TaxRate = {
  id: 1,
  name: "GST Free",
  rate_ppm: 0,
  inclusive: false,
  archived: false,
};
const gst: TaxRate = {
  id: 2,
  name: "GST 10%",
  rate_ppm: 100_000,
  inclusive: false,
  archived: false,
};

const item = (over: Partial<Item>): Item => ({
  id: 7,
  kind: "product",
  name: "Tap",
  sku: "",
  unit: "each",
  default_price_minor: 10_000,
  default_tax_rate_id: null,
  tracked: true,
  qty_on_hand: 5,
  reorder_point: null,
  has_movements: true,
  ...over,
});
const tap = item({});
const seeds = item({ id: 8, name: "Seeds", default_tax_rate_id: 1 });

const invoice = (over: Partial<InvoiceRow> = {}, paid = 0): InvoiceDetail =>
  ({
    invoice: {
      id: 1,
      customer_id: 1,
      number: null,
      status: "draft",
      issue_date: null,
      due_date: null,
      subtotal_minor: 10_000,
      tax_minor: 1_000,
      total_minor: 11_000,
      notes: "",
      created_at: "2026-12-01",
      source_quote_id: null,
      source_job_id: null,
      void_date: null,
      due_days: null,
      customer_name: "Acme",
      paid_minor: paid,
      ...over,
    },
    lines: [
      {
        id: 1,
        item_id: 7,
        description: "Tap",
        quantity: "1",
        unit_price_minor: 10_000,
        tax_rate_name: "GST 10%",
        tax_rate_ppm: 100_000,
        tax_inclusive: false,
        net_minor: 10_000,
        tax_minor: 1_000,
        gross_minor: 11_000,
      },
    ],
    amount_paid_minor: paid,
    business_snapshot: null,
    customer_snapshot: null,
    tax_summary: "[]",
  }) as InvoiceDetail;

const ipc = vi.hoisted(() => {
  const stubs: Record<string, ReturnType<typeof vi.fn>> = {};
  // Every command exists and resolves; tests set the ones they care about.
  return new Proxy(stubs, {
    get: (target, name: string) => (target[name] ??= vi.fn(async () => undefined)),
  });
});
const filePicker = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/ipc", () => ({ ipc }));
vi.mock("@tauri-apps/plugin-dialog", () => filePicker);

import { Layout } from "@/app/Layout";
import { InvoicesPage } from "@/features/invoices/InvoicesPage";
import { QuotesPage } from "@/features/quotes/QuotesPage";
import { ReportsPage } from "@/features/reports/ReportsPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { ToastProvider } from "@/components/ui/toast";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  ipc.getSettings.mockResolvedValue(settings);
  ipc.listTaxRates.mockResolvedValue([gst, gstFree]);
  ipc.listItems.mockResolvedValue([tap, seeds]);
  ipc.listCustomers.mockResolvedValue([{ id: 1, name: "Acme" }]);
  ipc.listInvoices.mockResolvedValue({ rows: [], total: 0, owed_minor: 0 });
  ipc.listQuotes.mockResolvedValue({ rows: [], total: 0 });
  ipc.listJobs.mockResolvedValue({ rows: [], total: 0 });
  ipc.listRecurring.mockResolvedValue([]);
  ipc.invoicePayments.mockResolvedValue([]);
  ipc.getInvoice.mockResolvedValue(invoice());
  ipc.createInvoice.mockResolvedValue(1);
  ipc.createQuote.mockResolvedValue(1);
  ipc.createRecurring.mockResolvedValue(1);
});
afterEach(cleanup);

function renderPage(ui: ReactNode, recordId: number | null = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <NavTargetContext.Provider value={recordId}>{ui}</NavTargetContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const dialog = (name: string) => screen.getByRole("dialog", { name, hidden: true });

describe("saving documents", () => {
  it("charges the business's default tax for an item without a rate of its own", async () => {
    const user = renderPage(<InvoicesPage />);
    await user.click((await screen.findAllByRole("button", { name: /New invoice/ }))[0]);
    await user.selectOptions(await screen.findByLabelText(/^Customer/), "Acme");
    await user.selectOptions(screen.getByLabelText("Catalog item"), screen.getByText(/^Tap/));
    await user.click(screen.getByRole("button", { name: "Save draft" }));

    expect(ipc.createInvoice).toHaveBeenCalledExactlyOnceWith(
      1,
      [
        {
          item_id: 7,
          description: "Tap",
          quantity: "1",
          unit_price_minor: 10_000,
          tax_rate_name: "GST 10%",
          tax_rate_ppm: 100_000,
          tax_inclusive: false,
        },
      ],
      null,
      "",
    );
  });

  it("keeps an item's own 0% rate", async () => {
    const user = renderPage(<InvoicesPage />);
    await user.click((await screen.findAllByRole("button", { name: /New invoice/ }))[0]);
    await user.selectOptions(await screen.findByLabelText(/^Customer/), "Acme");
    await user.selectOptions(screen.getByLabelText("Catalog item"), screen.getByText(/^Seeds/));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(ipc.createInvoice.mock.calls[0][1][0]).toMatchObject({
      tax_rate_name: "GST Free",
      tax_rate_ppm: 0,
    });
  });

  it("doesn't send a document with an invalid line, and says what is wrong", async () => {
    const user = renderPage(<InvoicesPage />);
    await user.click((await screen.findAllByRole("button", { name: /New invoice/ }))[0]);
    await user.selectOptions(await screen.findByLabelText(/^Customer/), "Acme");
    await user.type(screen.getByLabelText("Description"), "Work");
    await user.clear(screen.getByLabelText("Unit price"));
    await user.type(screen.getByLabelText("Unit price"), "abc");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Line 1: Enter a valid price");
    expect(ipc.createInvoice).not.toHaveBeenCalled();
  });

  it("saves an edited draft", async () => {
    const user = renderPage(<InvoicesPage />, 1);
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const quantity = await screen.findByLabelText("Quantity");
    await user.clear(quantity);
    await user.type(quantity, "2,5");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    // A tracked product can't be sold in part, so nothing is sent until it's a whole number.
    expect(ipc.updateInvoiceDraft).not.toHaveBeenCalled();
    await user.clear(quantity);
    await user.type(quantity, "3");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(ipc.updateInvoiceDraft).toHaveBeenCalledExactlyOnceWith(
      1,
      1,
      [expect.objectContaining({ item_id: 7, quantity: "3", unit_price_minor: 10_000 })],
      null,
      "",
    );
  });

  it("saves a quote", async () => {
    const user = renderPage(<QuotesPage />);
    await user.click((await screen.findAllByRole("button", { name: /New quote/ }))[0]);
    await user.selectOptions(await screen.findByLabelText(/^Customer/), "Acme");
    await user.type(screen.getByLabelText("Description"), "Bathroom");
    await user.clear(screen.getByLabelText("Unit price"));
    await user.type(screen.getByLabelText("Unit price"), "1,250.50");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(ipc.createQuote).toHaveBeenCalledExactlyOnceWith(
      1,
      [expect.objectContaining({ description: "Bathroom", unit_price_minor: 125_050 })],
      null,
      "",
    );
  });

  it("saves a recurring schedule", async () => {
    const user = renderPage(<InvoicesPage />);
    await user.click(await screen.findByRole("button", { name: /Recurring/ }));
    await user.click((await screen.findAllByRole("button", { name: /New schedule/ }))[0]);
    await user.selectOptions(await screen.findByLabelText(/^Customer/), "Acme");
    await user.type(screen.getByLabelText("Description"), "Mowing");
    await user.clear(screen.getByLabelText("Unit price"));
    await user.type(screen.getByLabelText("Unit price"), "60");
    await user.click(screen.getByRole("button", { name: /Create schedule|Save/ }));
    await waitFor(() => expect(ipc.createRecurring).toHaveBeenCalledOnce());
    const [input, lines] = ipc.createRecurring.mock.calls[0];
    expect(input).toMatchObject({ customer_id: 1, frequency: "monthly", due_days: 14 });
    expect(lines).toEqual([
      expect.objectContaining({ description: "Mowing", unit_price_minor: 6_000 }),
    ]);
  });
});

describe("finding and reusing documents", () => {
  it("asks the database for a search and filter, and says when nothing matches", async () => {
    ipc.listInvoices.mockImplementation(async (q: ListQuery) =>
      q.status === "all" && !q.search
        ? {
            rows: [invoice({ number: "INV-0001", status: "issued" }).invoice],
            total: 73,
            owed_minor: 11_000,
          }
        : { rows: [], total: 0, owed_minor: 0 },
    );
    const user = renderPage(<InvoicesPage />);
    expect(await screen.findByText(/^73 invoices · .*110\.00 owed$/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() =>
      expect(ipc.listInvoices).toHaveBeenLastCalledWith({ search: "", status: "all", limit: 100 }),
    );

    await user.type(screen.getByLabelText("Search invoices"), "gutter");
    await user.selectOptions(screen.getByLabelText("Show"), "Overdue");
    expect(await screen.findByText("No invoices match")).toBeInTheDocument();
    await waitFor(() =>
      expect(ipc.listInvoices).toHaveBeenLastCalledWith({
        search: "gutter",
        status: "overdue",
        limit: 50,
      }),
    );
    await user.click(screen.getByRole("button", { name: "Clear search and filter" }));
    expect(await screen.findByText("INV-0001")).toBeInTheDocument();
  });

  it("copies a voided invoice to a new draft and opens it for editing", async () => {
    ipc.getInvoice.mockImplementation(async (id: number) =>
      id === 1 ? invoice({ status: "void", number: "INV-0001" }) : invoice({ id: 2 }),
    );
    ipc.copyInvoice.mockResolvedValue(2);
    const user = renderPage(<InvoicesPage />, 1);
    await user.click(await screen.findByRole("button", { name: "Copy to new draft" }));
    expect(ipc.copyInvoice).toHaveBeenCalledExactlyOnceWith(1);
    expect(await screen.findByRole("heading", { name: "Edit draft invoice" })).toBeInTheDocument();
  });

  it("doesn't offer a copy when voiding returned the work to its job", async () => {
    ipc.getInvoice.mockResolvedValue(
      invoice({ status: "void", number: "INV-0001", source_job_id: 4 }),
    );
    renderPage(<InvoicesPage />, 1);
    await screen.findByRole("button", { name: "From a job" });
    expect(screen.queryByRole("button", { name: "Copy to new draft" })).not.toBeInTheDocument();
  });

  it("opens the invoices behind a dashboard figure", async () => {
    ipc.dashboardSummary.mockResolvedValue({
      outstanding_minor: 11_000,
      draft_count: 0,
      unpaid_count: 2,
      overdue_count: 1,
      paid_count: 0,
      low_stock: [],
    });
    const user = renderPage(<Layout initialTheme="light" />);
    await user.click(await screen.findByRole("button", { name: /^Overdue/ }));
    await waitFor(() =>
      expect(ipc.listInvoices).toHaveBeenLastCalledWith({
        search: "",
        status: "overdue",
        limit: 50,
      }),
    );
    expect(await screen.findByLabelText("Show")).toHaveValue("overdue");
  });

  it("starts an invoice for the customer being looked at", async () => {
    ipc.getCustomer.mockResolvedValue({
      id: 1,
      name: "Acme",
      email: "",
      phone: "",
      billing_address: "",
      notes: "",
      created_at: "2026-01-01",
    });
    ipc.customerHistory.mockResolvedValue({
      quotes: [],
      jobs: [],
      invoices: [invoice({ status: "part_paid", number: "INV-0001" }, 4_000).invoice],
    });
    const user = renderPage(<Layout initialTheme="light" />);
    await user.click(await screen.findByRole("button", { name: "Customers" }));
    await user.click(await screen.findByRole("button", { name: "Open Acme" }));
    expect(await screen.findByText(/owes .*70\.00/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "New invoice" }));
    expect(await screen.findByLabelText(/^Customer/)).toHaveValue("1");
  });
});

describe("issuing, paying and voiding", () => {
  it("warns when an invoice sells more than is in stock", async () => {
    ipc.listItems.mockResolvedValue([item({ qty_on_hand: 0 })]);
    const user = renderPage(<InvoicesPage />, 1);
    await user.click(await screen.findByRole("button", { name: "Issue invoice" }));
    await waitFor(() =>
      expect(dialog("Issue this invoice?")).toHaveAccessibleDescription(
        /Not enough stock of Tap: this sells 1 and 0 are on hand/,
      ),
    );
  });

  it("warns that the first invoice fixes the currency, then issues once confirmed", async () => {
    const user = renderPage(<InvoicesPage />, 1);
    await user.click(await screen.findByRole("button", { name: "Issue invoice" }));
    const confirm = dialog("Issue this invoice?");
    expect(confirm).toHaveAccessibleDescription(/your currency \(AUD\) can't be changed/);
    expect(ipc.issueInvoice).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Issue invoice", hidden: true }));
    expect(ipc.issueInvoice).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("records a part payment and refuses more than is owed", async () => {
    ipc.getInvoice.mockResolvedValue(invoice({ status: "part_paid", number: "INV-0001" }, 5_000));
    const user = renderPage(<InvoicesPage />, 1);
    await user.click(await screen.findByRole("button", { name: "Record payment" }));
    const pay = dialog("Record payment");
    const amount = within(pay).getByLabelText(/^Amount/);
    expect(amount).toHaveValue("60.00");
    const submit = within(pay).getByRole("button", { name: "Record payment", hidden: true });

    await user.clear(amount);
    await user.type(amount, "60.01");
    expect(submit).toBeDisabled();
    await user.clear(amount);
    await user.type(amount, "25");
    await user.click(submit);
    expect(ipc.recordPayment).toHaveBeenCalledExactlyOnceWith(
      1,
      2_500,
      "bank transfer",
      "",
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    );
  });

  it("voids an unpaid invoice once confirmed", async () => {
    ipc.getInvoice.mockResolvedValue(invoice({ status: "issued", number: "INV-0001" }));
    const user = renderPage(<InvoicesPage />, 1);
    await user.click(await screen.findByRole("button", { name: "Void" }));
    await user.click(
      within(dialog("Void this invoice?")).getByRole("button", {
        name: "Void invoice",
        hidden: true,
      }),
    );
    expect(ipc.voidInvoice).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("keeps the dialog open and shows why when the backend refuses", async () => {
    ipc.issueInvoice.mockRejectedValue("add your business name in Settings before issuing");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const user = renderPage(<InvoicesPage />, 1);
    await user.click(await screen.findByRole("button", { name: "Issue invoice" }));
    const confirm = dialog("Issue this invoice?");
    await user.click(within(confirm).getByRole("button", { name: "Issue invoice", hidden: true }));
    expect(await screen.findByText(/add your business name/)).toBeInTheDocument();
    expect(confirm).toHaveAttribute("open");
  });

  it("converts an accepted quote to an invoice once confirmed", async () => {
    ipc.convertQuoteToInvoice.mockResolvedValue(9);
    ipc.getQuote.mockResolvedValue({
      quote: {
        id: 3,
        customer_id: 1,
        number: "Q-0003",
        status: "accepted",
        valid_until: null,
        subtotal_minor: 10_000,
        tax_minor: 1_000,
        total_minor: 11_000,
        notes: "",
        converted_invoice_id: null,
        created_at: "2026-12-01",
        customer_name: "Acme",
        converted_invoice_number: null,
        converted_job_id: null,
        converted_job_title: null,
      },
      lines: [],
      tax_summary: "[]",
    } as QuoteDetail);
    const user = renderPage(<QuotesPage />, 3);
    await user.click(await screen.findByRole("button", { name: /Convert to invoice/ }));
    await user.click(screen.getByRole("button", { name: "Create draft invoice", hidden: true }));
    expect(ipc.convertQuoteToInvoice).toHaveBeenCalledExactlyOnceWith(3);
  });
});

describe("second backup folder", () => {
  const setUp = (second_folder: string | null) => {
    ipc.getSettings.mockResolvedValue(settings);
    ipc.listTaxRates.mockResolvedValue([]);
    ipc.listArchivedTaxRates.mockResolvedValue([]);
    ipc.backupInfo.mockResolvedValue({
      automatic_folder: "/data/backups",
      second_folder,
      second_copied_at: second_folder && "2026-12-24 01:02:03",
    });
    return renderPage(<SettingsPage />);
  };

  it("explains the risk, and copies to the folder chosen", async () => {
    const user = setUp(null);
    expect(await screen.findByText(/on the same disk as your data/)).toBeInTheDocument();
    const choose = screen.getByRole("button", { name: "Choose a second folder…" });

    filePicker.open.mockResolvedValueOnce(null); // cancelled
    await user.click(choose);
    expect(ipc.setSecondBackupFolder).not.toHaveBeenCalled();

    filePicker.open.mockResolvedValueOnce("/media/usb");
    await user.click(choose);
    expect(ipc.setSecondBackupFolder).toHaveBeenCalledExactlyOnceWith("/media/usb");
  });

  it("shows when a copy was last made, and can stop making them", async () => {
    const user = setUp("/media/usb");
    expect(await screen.findByText("/media/usb")).toBeInTheDocument();
    expect(screen.getByText(/last copied 2026-12-/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Stop second copies" }));
    expect(ipc.setSecondBackupFolder).toHaveBeenCalledExactlyOnceWith(null);
  });
});

describe("tax report", () => {
  it("opens on the business's own basis and can show the other", async () => {
    ipc.getSettings.mockResolvedValue({ ...settings, tax_basis: "cash", financial_year_start: 7 });
    ipc.reportTaxSummary.mockResolvedValue([]);
    ipc.reportSalesMonthly.mockResolvedValue([]);
    ipc.reportSalesCustomers.mockResolvedValue([]);
    const user = renderPage(<ReportsPage />);
    await waitFor(() => expect(ipc.reportTaxSummary).toHaveBeenCalled());
    // Never asked on another basis first, which would flash the wrong figures.
    expect(ipc.reportTaxSummary.mock.calls.every(([basis]) => basis === "cash")).toBe(true);
    expect(ipc.reportTaxSummary.mock.lastCall![1]).toMatch(/-07-01$/);
    expect(screen.getByRole("option", { name: "Last financial year" })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Tax counts"), "When invoiced (accrual)");
    await waitFor(() => expect(ipc.reportTaxSummary.mock.lastCall![0]).toBe("accrual"));
  });
});

describe("business setup", () => {
  it("saves payment details and carries numbering on from another system", async () => {
    ipc.getSettings.mockResolvedValue(settings);
    ipc.listTaxRates.mockResolvedValue([]);
    ipc.listArchivedTaxRates.mockResolvedValue([]);
    const user = renderPage(<SettingsPage />);
    await user.type(await screen.findByLabelText("Payment details"), "BSB 000-000");
    const next = screen.getByLabelText("Next invoice number");
    await user.clear(next);
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
    await user.type(next, "1044");
    expect(screen.getByText(/Next invoice: INV-1044/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(ipc.updateSettings).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ payment_details: "BSB 000-000" }),
    );
    // Only the number that was changed is sent.
    await waitFor(() => expect(ipc.setNextNumber).toHaveBeenCalledExactlyOnceWith("invoice", 1044));
  });

  it("keeps the preset's currency when the settings form is saved afterwards", async () => {
    const usd = {
      ...settings,
      address: "",
      email: "",
      phone: "",
      logo_path: null,
      currency: "USD",
      tax_label: "Tax",
      tax_number: "",
      prices_tax_inclusive: false,
      invoice_prefix: "INV-",
      invoice_next_seq: 1,
      quote_prefix: "Q-",
      quote_next_seq: 1,
      number_pad: 4,
      default_tax_rate_id: null,
      payment_details: "",
      paper_size: "auto",
      financial_year_start: 1,
      tax_basis: "accrual",
    } as Settings;
    ipc.getSettings.mockResolvedValue(usd);
    ipc.listTaxRates.mockResolvedValue([]);
    ipc.listArchivedTaxRates.mockResolvedValue([]);
    ipc.applyTaxPreset.mockResolvedValue({
      currency: "AUD",
      tax_label: "ABN",
      financial_year_start: 7,
      currency_changed: true,
    });
    const user = renderPage(<SettingsPage />);
    await user.selectOptions(await screen.findByLabelText("Add a country preset"), "AU");
    await user.click(screen.getByRole("button", { name: "Add preset rates" }));
    expect(await screen.findByText(/your currency is now AUD/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(ipc.updateSettings).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        currency: "AUD",
        tax_label: "ABN",
        financial_year_start: 7,
      }),
    );
  });
});
