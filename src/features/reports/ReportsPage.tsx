import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { FileDown } from "lucide-react";

import { ipc } from "@/lib/ipc";
import { useIpcQuery } from "@/lib/useIpc";
import { useMoneyFormat } from "@/lib/money";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ErrorState, Loading } from "@/components/ui/states";
import { taxLabel } from "@/features/shared/lines";
import { describeRange, presetOptions, presetRange, type Preset } from "@/features/reports/periods";
import type { TaxBasis } from "@/lib/types";

export function ReportsPage() {
  const money = useMoneyFormat();
  const toast = useToast();
  const [preset, setPreset] = useState<Preset>("this-year");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [exporting, setExporting] = useState<"invoices" | "payments" | "customers" | null>(null);

  const settingsQ = useIpcQuery(["settings"], ipc.getSettings);
  const yearStart = settingsQ.data?.financial_year_start ?? 1;
  // The business's usual basis, unless another is being looked at.
  const [chosenBasis, setBasis] = useState<TaxBasis | null>(null);
  const basis = chosenBasis ?? settingsQ.data?.tax_basis ?? "accrual";

  const range =
    preset === "custom"
      ? { from: customFrom || null, to: customTo || null }
      : presetRange(preset, yearStart);
  const key = [range.from, range.to];
  const rangeValid = !range.from || !range.to || range.from <= range.to;

  const taxQ = useIpcQuery(
    ["report-tax", basis, ...key],
    () => ipc.reportTaxSummary(basis, range.from, range.to),
    // Wait for the settings, so the first figures shown are on the business's own basis.
    rangeValid && !settingsQ.isLoading,
  );
  const monthQ = useIpcQuery(
    ["report-month", ...key],
    () => ipc.reportSalesMonthly(range.from, range.to),
    rangeValid,
  );
  const custQ = useIpcQuery(
    ["report-cust", ...key],
    () => ipc.reportSalesCustomers(range.from, range.to),
    rangeValid,
  );

  async function exportCsv(kind: "invoices" | "payments" | "customers") {
    if (kind !== "customers" && !rangeValid) return;
    setExporting(kind);
    try {
      const path = await save({
        defaultPath: `rmb-${kind}${range.from ? `-${range.from}-to-${range.to ?? "now"}` : ""}.csv`,
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (!path) return;
      if (kind === "invoices") await ipc.exportInvoicesCsv(path, range.from, range.to);
      else if (kind === "payments") await ipc.exportPaymentsCsv(path, range.from, range.to);
      else await ipc.exportCustomersCsv(path);
      toast("success", `Exported ${kind} CSV`);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(null);
    }
  }

  const invalidRange = (
    <p className="text-sm text-muted-foreground">Fix the date range above to see this report.</p>
  );

  const taxTotals = (taxQ.data ?? []).reduce(
    (acc, r) => ({
      net: acc.net + r.net_minor,
      tax: acc.tax + r.tax_minor,
      gross: acc.gross + r.gross_minor,
    }),
    { net: 0, tax: 0, gross: 0 },
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reports"
        description="Sales count in the period they were issued. A voided invoice is subtracted in the period it was voided, so past periods never change. Drafts never count."
      />

      <div className="flex flex-wrap items-end gap-3">
        <Field label="Period">
          {(p) => (
            <Select
              {...p}
              className="w-52"
              value={preset}
              onChange={(e) => setPreset(e.target.value as Preset)}
            >
              {presetOptions(yearStart).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {preset !== "custom" && (
          <p role="status" className="pb-2 text-sm text-muted-foreground">
            {describeRange(range)}
          </p>
        )}
        {preset === "custom" && (
          <>
            <Field label="From" hint="Leave blank to start from the beginning">
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  className="w-40"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
              )}
            </Field>
            <Field
              label="To"
              hint={rangeValid ? "Leave blank for no end date" : undefined}
              error={!rangeValid ? "End date cannot be before the start date" : undefined}
            >
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  className="w-40"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              )}
            </Field>
          </>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Tax collected</CardTitle>
          <CardDescription>
            {basis === "cash"
              ? "Tax in the payments received in the period. A part-payment covers each rate on its invoice in proportion."
              : "Tax on invoices issued in the period, less any voided in it, whether or not they are paid."}{" "}
            Confirm which basis you report on with your accountant or tax authority.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field label="Tax counts">
            {(p) => (
              <Select
                {...p}
                className="w-64"
                value={basis}
                onChange={(e) => setBasis(e.target.value as TaxBasis)}
              >
                <option value="accrual">When invoiced (accrual)</option>
                <option value="cash">When paid (cash)</option>
              </Select>
            )}
          </Field>
          {!rangeValid ? (
            invalidRange
          ) : taxQ.isLoading ? (
            <Loading />
          ) : taxQ.error ? (
            <ErrorState error={taxQ.error} onRetry={() => taxQ.refetch()} />
          ) : !taxQ.data || taxQ.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">No tax in this period.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Rate</TableHead>
                  <TableHead className="text-right">Net</TableHead>
                  <TableHead className="text-right">Tax</TableHead>
                  <TableHead className="text-right">Gross</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {taxQ.data.map((r) => (
                  <TableRow key={`${r.tax_rate_name}-${r.tax_rate_ppm}`}>
                    <TableCell className="font-medium">
                      {taxLabel({ name: r.tax_rate_name, ppm: r.tax_rate_ppm, inclusive: false })}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.net_minor)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.tax_minor)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(r.gross_minor)}
                    </TableCell>
                  </TableRow>
                ))}
                <TableRow className="font-semibold">
                  <TableCell>Total</TableCell>
                  <TableCell className="text-right tabular-nums">{money(taxTotals.net)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(taxTotals.tax)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money(taxTotals.gross)}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Sales by month</CardTitle>
          </CardHeader>
          <CardContent>
            {!rangeValid ? (
              invalidRange
            ) : monthQ.isLoading ? (
              <Loading />
            ) : monthQ.error ? (
              <ErrorState error={monthQ.error} onRetry={() => monthQ.refetch()} />
            ) : !monthQ.data || monthQ.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing issued in this period.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Month</TableHead>
                    <TableHead className="text-right">Issued</TableHead>
                    <TableHead className="text-right">Voided</TableHead>
                    <TableHead className="text-right">Tax</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {monthQ.data.map((r) => (
                    <TableRow key={r.month}>
                      <TableCell className="font-medium">{r.month}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.invoice_count}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.voided_count}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {money(r.tax_minor)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {money(r.gross_minor)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Top customers</CardTitle>
            <CardDescription>
              Sales in the period, and cash received from each customer in the period.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!rangeValid ? (
              invalidRange
            ) : custQ.isLoading ? (
              <Loading />
            ) : custQ.error ? (
              <ErrorState error={custQ.error} onRetry={() => custQ.refetch()} />
            ) : !custQ.data || custQ.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing issued in this period.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Customer</TableHead>
                    <TableHead className="text-right">Invoices</TableHead>
                    <TableHead className="text-right">Sales</TableHead>
                    <TableHead className="text-right">Received</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {custQ.data.slice(0, 10).map((r) => (
                    <TableRow key={r.customer_id}>
                      <TableCell className="font-medium">{r.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.invoice_count}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {money(r.gross_minor)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {money(r.paid_minor)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Export CSV</CardTitle>
          <CardDescription>
            Spreadsheet-ready files for your accountant. Invoices (issued in the period, never
            drafts; voided ones listed with a zero balance) and payments (received in the period)
            follow the period above. Customers exports every customer, including deleted ones.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Button
            variant="outline"
            onClick={() => exportCsv("invoices")}
            disabled={!rangeValid || exporting !== null}
            loading={exporting === "invoices"}
            loadingLabel="Exporting…"
          >
            <FileDown className="size-4" /> Invoices
          </Button>
          <Button
            variant="outline"
            onClick={() => exportCsv("payments")}
            disabled={!rangeValid || exporting !== null}
            loading={exporting === "payments"}
            loadingLabel="Exporting…"
          >
            <FileDown className="size-4" /> Payments
          </Button>
          <Button
            variant="outline"
            onClick={() => exportCsv("customers")}
            disabled={exporting !== null}
            loading={exporting === "customers"}
            loadingLabel="Exporting…"
          >
            <FileDown className="size-4" /> Customers
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
