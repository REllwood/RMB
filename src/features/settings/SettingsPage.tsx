import { useEffect, useState, type KeyboardEvent } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { open, save } from "@tauri-apps/plugin-dialog";

import { useUnsavedChanges } from "@/app/nav";
import { ipc } from "@/lib/ipc";
import { useIpcMutation, useIpcQuery } from "@/lib/useIpc";
import type { Settings, TaxBasis, TaxRate } from "@/lib/types";
import { MONTHS } from "@/features/reports/periods";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ErrorState, Loading } from "@/components/ui/states";
import { parsePercentToPpm, parseWholeNumber, ppmToPercent } from "@/lib/money";
import { formatNumberPreview, formatTimestamp } from "@/lib/format";

const CURRENCIES = ["USD", "GBP", "EUR", "AUD", "NZD", "CAD"];
const COUNTRIES: [string, string][] = [
  ["UK", "United Kingdom — VAT"],
  ["AU", "Australia — GST"],
  ["NZ", "New Zealand — GST"],
  ["CA", "Canada — GST/HST"],
  ["US", "United States — configure state/local rates"],
];

type TaxDraft = { id: number; name: string; percent: string; inclusive: boolean };

/** The business fields the settings form saves; everything else is changed elsewhere. */
function businessFields(s: Settings): string {
  return JSON.stringify([
    s.business_name,
    s.address,
    s.email,
    s.phone,
    s.currency,
    s.tax_label,
    s.tax_number,
    s.prices_tax_inclusive,
    s.invoice_prefix,
    s.quote_prefix,
    s.number_pad,
    s.default_due_days,
    s.payment_details,
    s.paper_size,
    s.financial_year_start,
    s.tax_basis,
  ]);
}

const parseSequence = (text: string) => parseWholeNumber(text, { min: 1, max: 999_999_999 });

function sequenceError(text: string | null): string | undefined {
  return text !== null && parseSequence(text) === null
    ? "Enter a whole number from 1 to 999,999,999"
    : undefined;
}

export function SettingsPage() {
  const toast = useToast();
  const settingsQ = useIpcQuery(["settings"], () => ipc.getSettings());
  const taxQ = useIpcQuery(["tax-rates"], () => ipc.listTaxRates());
  const backupQ = useIpcQuery(["backup-info"], () => ipc.backupInfo());
  const versionQ = useIpcQuery(["version"], () => getVersion());
  const logFileQ = useIpcQuery(["log-file"], () => ipc.logFile());
  const [form, setForm] = useState<Settings | null>(null);
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (settingsQ.data) setForm((f) => f ?? settingsQ.data);
  }, [settingsQ.data]);

  const saveMut = useIpcMutation((v: Settings) => ipc.updateSettings(v), [["settings"]]);
  const numberMut = useIpcMutation(
    (v: { document: "invoice" | "quote"; next: number }) => ipc.setNextNumber(v.document, v.next),
    [["settings"]],
  );
  const setLogoMut = useIpcMutation((src: string) => ipc.setLogo(src), [["settings"]], {
    successMessage: "Logo updated — it now appears on your PDFs",
  });
  const clearLogoMut = useIpcMutation(() => ipc.clearLogo(), [["settings"]], {
    successMessage: "Logo removed",
  });
  const presetMut = useIpcMutation(
    (c: string) => ipc.applyTaxPreset(c),
    [["tax-rates"], ["settings"]],
  );
  const defaultTaxMut = useIpcMutation(
    (id: number | null) => {
      const saved = settingsQ.data;
      if (!saved) throw new Error("Settings are still loading");
      return ipc.updateSettings({ ...saved, default_tax_rate_id: id });
    },
    [["settings"]],
    { successMessage: "Default tax rate saved" },
  );
  const addTaxMut = useIpcMutation(
    (r: { name: string; ppm: number; inc: boolean }) => ipc.createTaxRate(r.name, r.ppm, r.inc),
    [["tax-rates"]],
  );
  const editTaxMut = useIpcMutation(
    (r: { id: number; name: string; ppm: number; inc: boolean }) =>
      ipc.updateTaxRate(r.id, r.name, r.ppm, r.inc),
    [["tax-rates"]],
    { successMessage: "Tax rate updated" },
  );
  const archivedTaxQ = useIpcQuery(["tax-rates", "archived"], () => ipc.listArchivedTaxRates());
  // Archiving the default rate clears the default, so settings are refreshed too.
  const archiveMut = useIpcMutation(
    (id: number) => ipc.archiveTaxRate(id),
    [["tax-rates"], ["settings"]],
    { successMessage: "Tax rate archived — existing documents keep it" },
  );
  const restoreTaxMut = useIpcMutation((id: number) => ipc.restoreTaxRate(id), [["tax-rates"]], {
    successMessage: "Tax rate restored",
  });
  const backupMut = useIpcMutation((path: string) => ipc.backupDatabase(path), [], {
    successMessage: "Backup written",
  });
  const restoreMut = useIpcMutation((path: string) => ipc.restoreDatabase(path));

  const [taxName, setTaxName] = useState("");
  const [taxPct, setTaxPct] = useState("");
  const [taxInclusive, setTaxInclusive] = useState<boolean | null>(null);
  const [padText, setPadText] = useState<string | null>(null);
  const [termsText, setTermsText] = useState<string | null>(null);
  // Next document numbers, only once edited; issuing moves the saved ones on.
  const [nextInvoice, setNextInvoice] = useState<string | null>(null);
  const [nextQuote, setNextQuote] = useState<string | null>(null);
  const [taxDraft, setTaxDraft] = useState<TaxDraft | null>(null);
  const [presetCountry, setPresetCountry] = useState("");
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null);
  const secondFolderMut = useIpcMutation(
    (folder: string | null) => ipc.setSecondBackupFolder(folder),
    [["backup-info"]],
  );
  const [choosingBackup, setChoosingBackup] = useState(false);
  const [choosingRestore, setChoosingRestore] = useState(false);
  const [choosingLogo, setChoosingLogo] = useState(false);
  const [archiving, setArchiving] = useState<TaxRate | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  useUnsavedChanges(
    (form !== null &&
      settingsQ.data !== undefined &&
      businessFields(form) !== businessFields(settingsQ.data)) ||
      padText !== null ||
      termsText !== null ||
      nextInvoice !== null ||
      nextQuote !== null ||
      taxName.trim() !== "" ||
      taxPct.trim() !== "",
  );

  if (settingsQ.isLoading || !form) return <Loading label="Loading settings…" />;
  if (settingsQ.error)
    return <ErrorState error={settingsQ.error} onRetry={() => settingsQ.refetch()} />;

  const padError =
    padText !== null && parseWholeNumber(padText, { min: 1, max: 12 }) === null
      ? "Enter a whole number from 1 to 12"
      : undefined;
  const termsError =
    termsText !== null &&
    termsText.trim() !== "" &&
    parseWholeNumber(termsText, { min: 0, max: 3_650 }) === null
      ? "Enter a whole number of days from 0 to 3,650, or leave blank"
      : undefined;

  const nextInvoiceError = sequenceError(nextInvoice);
  const nextQuoteError = sequenceError(nextQuote);
  const formInvalid = Boolean(padError || termsError || nextInvoiceError || nextQuoteError);

  function set<K extends keyof Settings>(key: K, value: Settings[K]) {
    setForm((f) => (f ? { ...f, [key]: value } : f));
  }

  async function onSave() {
    if (!form) return;
    setStatus("");
    try {
      // The default tax rate is saved on its own (and changed by presets and archiving), so the
      // latest value is kept rather than the one this form loaded with.
      await saveMut.mutateAsync({
        ...form,
        default_tax_rate_id: settingsQ.data?.default_tax_rate_id ?? null,
      });
      const invoiceNumber = nextInvoice === null ? null : parseSequence(nextInvoice);
      if (invoiceNumber !== null)
        await numberMut.mutateAsync({ document: "invoice", next: invoiceNumber });
      const quoteNumber = nextQuote === null ? null : parseSequence(nextQuote);
      if (quoteNumber !== null)
        await numberMut.mutateAsync({ document: "quote", next: quoteNumber });
      setPadText(null);
      setTermsText(null);
      setNextInvoice(null);
      setNextQuote(null);
      // Show what was stored (e.g. trimmed prefixes), which also clears the unsaved state.
      const saved = await settingsQ.refetch();
      if (saved.data) setForm(saved.data);
      setStatus("Settings saved.");
    } catch {
      // useIpcMutation has already shown the backend error.
    }
  }

  async function onChooseSecondFolder() {
    let folder: string | null;
    try {
      folder = await open({
        directory: true,
        multiple: false,
        defaultPath: backupQ.data?.second_folder ?? undefined,
      });
    } catch (err) {
      toast("error", err instanceof Error ? err.message : String(err));
      return;
    }
    if (folder === null) return;
    try {
      await secondFolderMut.mutateAsync(folder);
      toast("success", "Backed up there now, and with every automatic backup from here on.");
    } catch {
      // useIpcMutation has already shown the backend error.
    }
  }

  async function onBackup() {
    setChoosingBackup(true);
    let path: string | null = null;
    try {
      const now = new Date();
      const two = (value: number) => String(value).padStart(2, "0");
      const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
      path = await save({
        defaultPath: `rmb-backup-${stamp}.sqlite`,
        filters: [{ name: "SQLite", extensions: ["sqlite"] }],
      });
    } catch (error) {
      toast("error", error instanceof Error ? error.message : String(error));
    } finally {
      setChoosingBackup(false);
    }
    if (path) {
      try {
        await backupMut.mutateAsync(path);
      } catch {
        // useIpcMutation has already shown the backend error.
      }
    }
  }

  async function onRestore() {
    setChoosingRestore(true);
    try {
      const path = await open({
        multiple: false,
        defaultPath: backupQ.data?.automatic_folder,
        filters: [{ name: "RMB backup", extensions: ["sqlite", "db"] }],
      });
      if (typeof path === "string") setConfirmRestore(path);
    } catch (error) {
      toast("error", error instanceof Error ? error.message : String(error));
    } finally {
      setChoosingRestore(false);
    }
  }

  const newRatePpm = parsePercentToPpm(taxPct);
  const newRateError =
    taxPct.trim() && newRatePpm === null
      ? "Enter a percentage from 0 to 1,000 with at most four decimal places"
      : undefined;
  // New rates follow the saved "prices include tax" setting unless changed here.
  const newRateInclusive = taxInclusive ?? settingsQ.data?.prices_tax_inclusive ?? false;

  async function onAddTax() {
    if (!taxName.trim() || newRatePpm === null) return;
    try {
      await addTaxMut.mutateAsync({
        name: taxName.trim(),
        ppm: newRatePpm,
        inc: newRateInclusive,
      });
      setTaxName("");
      setTaxPct("");
      setTaxInclusive(null);
    } catch {
      // useIpcMutation has already shown the backend error.
    }
  }

  async function onApplyPreset(country: string) {
    try {
      const outcome = await presetMut.mutateAsync(country);
      // The form keeps its own copy; saving it later must not undo what the preset set.
      setForm(
        (f) =>
          f && {
            ...f,
            currency: outcome.currency,
            tax_label: outcome.tax_label,
            financial_year_start: outcome.financial_year_start,
          },
      );
      toast(
        "success",
        outcome.currency_changed
          ? `Preset rates added, and your currency is now ${outcome.currency}`
          : "Preset rates added",
      );
      setPresetCountry("");
    } catch {
      // useIpcMutation has already shown the backend error.
    }
  }

  function onTaxEditKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!editTaxMut.isPending) void onSaveTax();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setTaxDraft(null);
    }
  }

  function startTaxEdit(rate: TaxRate) {
    setTaxDraft({
      id: rate.id,
      name: rate.name,
      percent: ppmToPercent(rate.rate_ppm),
      inclusive: rate.inclusive,
    });
  }

  const draftRatePpm = taxDraft ? parsePercentToPpm(taxDraft.percent) : null;
  const draftRateError =
    taxDraft && draftRatePpm === null
      ? "Enter a percentage from 0 to 1,000 with at most four decimal places"
      : taxDraft && !taxDraft.name.trim()
        ? "Enter a name"
        : undefined;

  async function onSaveTax() {
    if (!taxDraft || draftRateError || draftRatePpm === null) return;
    try {
      await editTaxMut.mutateAsync({
        id: taxDraft.id,
        name: taxDraft.name.trim(),
        ppm: draftRatePpm,
        inc: taxDraft.inclusive,
      });
      setTaxDraft(null);
    } catch {
      // useIpcMutation has already shown the backend error.
    }
  }

  async function onChooseLogo() {
    setChoosingLogo(true);
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg"] }],
      });
      if (typeof path === "string") {
        try {
          const stored = await setLogoMut.mutateAsync(path);
          set("logo_path", stored);
        } catch {
          // useIpcMutation has already shown the backend error.
        }
      }
    } catch (error) {
      toast("error", error instanceof Error ? error.message : String(error));
    } finally {
      setChoosingLogo(false);
    }
  }
  async function onClearLogo() {
    try {
      await clearLogoMut.mutateAsync(undefined);
      set("logo_path", null);
    } catch {
      // useIpcMutation has already shown the backend error.
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Settings" description="Your business details, tax setup, and data." />

      <Card>
        <CardHeader>
          <CardTitle>Business</CardTitle>
          <CardDescription>Appears on your quotes and invoices.</CardDescription>
        </CardHeader>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!saveMut.isPending && !formInvalid) void onSave();
          }}
        >
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Business name"
              required
              error={
                !form.business_name.trim() ? "Required before an invoice can be issued" : undefined
              }
            >
              {(p) => (
                <Input
                  {...p}
                  value={form.business_name}
                  onChange={(e) => set("business_name", e.target.value)}
                />
              )}
            </Field>
            <Field label="Email">
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  value={form.email}
                  onChange={(e) => set("email", e.target.value)}
                />
              )}
            </Field>
            <Field label="Phone">
              {(p) => (
                <Input {...p} value={form.phone} onChange={(e) => set("phone", e.target.value)} />
              )}
            </Field>
            <Field
              label="Currency"
              hint={
                form.currency_locked
                  ? "Locked once an invoice has been issued, so totals never mix currencies."
                  : "Choose before you issue your first invoice."
              }
            >
              {(p) => (
                <Select
                  {...p}
                  disabled={form.currency_locked}
                  value={form.currency}
                  onChange={(e) => set("currency", e.target.value)}
                >
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Address">
              {(p) => (
                <Textarea
                  {...p}
                  value={form.address}
                  onChange={(e) => set("address", e.target.value)}
                />
              )}
            </Field>
            <Field
              label="Default payment terms (days)"
              hint="New invoices without a due date become due this many days after they're issued. Blank for none."
              error={termsError}
            >
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  className="w-24"
                  value={
                    termsText ??
                    (form.default_due_days === null ? "" : String(form.default_due_days))
                  }
                  onChange={(e) => {
                    setTermsText(e.target.value);
                    const days =
                      e.target.value.trim() === ""
                        ? null
                        : parseWholeNumber(e.target.value, { min: 0, max: 3_650 });
                    if (e.target.value.trim() === "" || days !== null)
                      set("default_due_days", days);
                  }}
                />
              )}
            </Field>
            <Field
              label="Payment details"
              hint="Printed as “How to pay” on invoices, e.g. your bank account. The invoice number is added as the reference."
            >
              {(p) => (
                <Textarea
                  {...p}
                  placeholder={"Bank transfer\nBSB 000-000\nAccount 1234 5678"}
                  value={form.payment_details}
                  onChange={(e) => set("payment_details", e.target.value)}
                />
              )}
            </Field>
            <Field label="Paper size" hint="Automatic is US Letter for USD and CAD, otherwise A4.">
              {(p) => (
                <Select
                  {...p}
                  value={form.paper_size}
                  onChange={(e) => set("paper_size", e.target.value)}
                >
                  <option value="auto">Automatic</option>
                  <option value="a4">A4</option>
                  <option value="letter">US Letter</option>
                </Select>
              )}
            </Field>
            <Field
              label="Tax number label"
              hint="Shown before your tax number, e.g. ABN or VAT No."
            >
              {(p) => (
                <Input
                  {...p}
                  value={form.tax_label}
                  onChange={(e) => set("tax_label", e.target.value)}
                />
              )}
            </Field>
            <Field label="Tax number">
              {(p) => (
                <Input
                  {...p}
                  value={form.tax_number}
                  onChange={(e) => set("tax_number", e.target.value)}
                />
              )}
            </Field>
            <Field label="Invoice number prefix">
              {(p) => (
                <Input
                  {...p}
                  value={form.invoice_prefix}
                  onChange={(e) => set("invoice_prefix", e.target.value)}
                />
              )}
            </Field>
            <Field label="Quote number prefix">
              {(p) => (
                <Input
                  {...p}
                  value={form.quote_prefix}
                  onChange={(e) => set("quote_prefix", e.target.value)}
                />
              )}
            </Field>
            <Field label="Financial year starts in" hint="Used for quarters and years in Reports.">
              {(p) => (
                <Select
                  {...p}
                  value={form.financial_year_start}
                  onChange={(e) => set("financial_year_start", Number(e.target.value))}
                >
                  {MONTHS.map((month, i) => (
                    <option key={month} value={i + 1}>
                      {month}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label="Report tax"
              hint="The basis the tax report opens on. Ask your accountant if you're not sure."
            >
              {(p) => (
                <Select
                  {...p}
                  value={form.tax_basis}
                  onChange={(e) => set("tax_basis", e.target.value as TaxBasis)}
                >
                  <option value="accrual">When invoiced (accrual)</option>
                  <option value="cash">When paid (cash)</option>
                </Select>
              )}
            </Field>
            <Field
              label="Next invoice number"
              hint="Change it to carry on from another system. It can't go back over used numbers."
              error={nextInvoiceError}
            >
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  className="w-32"
                  value={nextInvoice ?? String(form.invoice_next_seq)}
                  onChange={(e) => setNextInvoice(e.target.value)}
                />
              )}
            </Field>
            <Field label="Next quote number" error={nextQuoteError}>
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  className="w-32"
                  value={nextQuote ?? String(form.quote_next_seq)}
                  onChange={(e) => setNextQuote(e.target.value)}
                />
              )}
            </Field>
            <Field
              label="Number padding"
              error={padError}
              hint={
                padError
                  ? undefined
                  : `Digits after the prefix. Next invoice: ${formatNumberPreview(form.invoice_prefix, (nextInvoice !== null && parseSequence(nextInvoice)) || form.invoice_next_seq, form.number_pad)}`
              }
            >
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  className="w-24"
                  value={padText ?? String(form.number_pad)}
                  onChange={(e) => {
                    setPadText(e.target.value);
                    const pad = parseWholeNumber(e.target.value, { min: 1, max: 12 });
                    if (pad !== null) set("number_pad", pad);
                  }}
                />
              )}
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.prices_tax_inclusive}
                onChange={(e) => set("prices_tax_inclusive", e.target.checked)}
              />
              New tax rates are tax-inclusive (prices already include the tax)
            </label>
            <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
              <span className="text-sm font-medium">Logo</span>
              {form.logo_path ? (
                <>
                  <span className="max-w-56 truncate text-sm text-muted-foreground">
                    {form.logo_path.split(/[\\/]/).pop()}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={onClearLogo}
                    loading={clearLogoMut.isPending}
                    loadingLabel="Removing…"
                  >
                    Remove
                  </Button>
                </>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onChooseLogo}
                  loading={choosingLogo || setLogoMut.isPending}
                  loadingLabel={choosingLogo ? "Opening…" : "Importing…"}
                >
                  Choose logo…
                </Button>
              )}
              <span className="text-xs text-muted-foreground">
                PNG or JPEG — shown on your quote &amp; invoice PDFs
              </span>
            </div>
          </CardContent>
          <CardContent className="flex items-center gap-3 border-t pt-4">
            <Button
              type="submit"
              disabled={formInvalid}
              loading={saveMut.isPending}
              loadingLabel="Saving…"
            >
              Save settings
            </Button>
            {status && (
              <span role="status" className="text-sm text-muted-foreground">
                {status}
              </span>
            )}
          </CardContent>
        </form>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Tax rates</CardTitle>
          <CardDescription>
            Configure your own, or add a current starting preset. Confirm the rates that apply to
            your location and business with your tax authority or adviser.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Add a country preset">
              {(p) => (
                <Select
                  {...p}
                  value={presetCountry}
                  disabled={presetMut.isPending}
                  onChange={(e) => setPresetCountry(e.target.value)}
                  className="w-72"
                >
                  <option value="" disabled>
                    Choose a country…
                  </option>
                  {COUNTRIES.map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Button
              variant="outline"
              onClick={() => presetCountry && void onApplyPreset(presetCountry)}
              disabled={!presetCountry}
              loading={presetMut.isPending}
              loadingLabel="Adding rates…"
            >
              Add preset rates
            </Button>
            {taxQ.data && taxQ.data.length > 0 && (
              <Field
                label="Default for new lines"
                hint="The tax new invoice, quote and job lines start with"
              >
                {(p) => (
                  <Select
                    {...p}
                    className="w-56"
                    value={settingsQ.data?.default_tax_rate_id ?? ""}
                    disabled={defaultTaxMut.isPending}
                    onChange={(e) =>
                      defaultTaxMut.mutate(e.target.value ? Number(e.target.value) : null)
                    }
                  >
                    <option value="">Automatic (first non-zero rate)</option>
                    {taxQ.data.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
          </div>

          {taxQ.isLoading ? (
            <Loading label="Loading tax rates…" />
          ) : taxQ.error ? (
            <ErrorState error={taxQ.error} onRetry={() => taxQ.refetch()} />
          ) : taxQ.data && taxQ.data.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Rate</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {taxQ.data.map((r) =>
                  taxDraft?.id === r.id ? (
                    <TableRow key={r.id}>
                      <TableCell>
                        <Input
                          aria-label="Tax rate name"
                          onKeyDown={onTaxEditKey}
                          value={taxDraft.name}
                          onChange={(e) => setTaxDraft({ ...taxDraft, name: e.target.value })}
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          aria-label="Tax rate percentage"
                          onKeyDown={onTaxEditKey}
                          aria-invalid={Boolean(draftRateError)}
                          aria-describedby={draftRateError ? "tax-edit-error" : undefined}
                          className="w-24"
                          inputMode="decimal"
                          value={taxDraft.percent}
                          onChange={(e) => setTaxDraft({ ...taxDraft, percent: e.target.value })}
                        />
                        {draftRateError && (
                          <p
                            id="tax-edit-error"
                            role="alert"
                            className="mt-1 text-xs text-destructive"
                          >
                            {draftRateError}
                          </p>
                        )}
                      </TableCell>
                      <TableCell>
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={taxDraft.inclusive}
                            onChange={(e) =>
                              setTaxDraft({ ...taxDraft, inclusive: e.target.checked })
                            }
                          />
                          Inclusive
                        </label>
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        <Button
                          size="sm"
                          onClick={onSaveTax}
                          disabled={Boolean(draftRateError)}
                          loading={editTaxMut.isPending}
                          loadingLabel="Saving…"
                        >
                          Save
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setTaxDraft(null)}>
                          Cancel
                        </Button>
                      </TableCell>
                    </TableRow>
                  ) : (
                    <TableRow key={r.id}>
                      <TableCell>{r.name}</TableCell>
                      <TableCell>{ppmToPercent(r.rate_ppm)}%</TableCell>
                      <TableCell>
                        <Badge variant={r.inclusive ? "secondary" : "outline"}>
                          {r.inclusive ? "Inclusive" : "Exclusive"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Edit ${r.name}`}
                          onClick={() => startTaxEdit(r)}
                        >
                          Edit
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Archive ${r.name}`}
                          onClick={() => setArchiving(r)}
                        >
                          Archive
                        </Button>
                      </TableCell>
                    </TableRow>
                  ),
                )}
              </TableBody>
            </Table>
          ) : (
            <p className="rounded-lg border border-dashed px-4 py-5 text-sm text-muted-foreground">
              No active tax rates. Add one below or use a country preset.
            </p>
          )}

          <form
            noValidate
            className="flex flex-wrap items-end gap-2 border-t pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!addTaxMut.isPending) void onAddTax();
            }}
          >
            <Field label="New rate name">
              {(p) => (
                <Input
                  {...p}
                  className="w-44"
                  value={taxName}
                  onChange={(e) => setTaxName(e.target.value)}
                  placeholder="VAT 20%"
                />
              )}
            </Field>
            <Field label="Rate %" error={newRateError}>
              {(p) => (
                <Input
                  {...p}
                  className="w-24"
                  inputMode="decimal"
                  value={taxPct}
                  onChange={(e) => setTaxPct(e.target.value)}
                  placeholder="20"
                />
              )}
            </Field>
            <label className="flex h-9 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={newRateInclusive}
                onChange={(e) => setTaxInclusive(e.target.checked)}
              />
              Prices include this tax
            </label>
            <Button
              type="submit"
              variant="outline"
              disabled={!taxName.trim() || newRatePpm === null}
              loading={addTaxMut.isPending}
              loadingLabel="Adding…"
            >
              Add rate
            </Button>
          </form>

          {archivedTaxQ.data && archivedTaxQ.data.length > 0 && (
            <div className="border-t pt-4">
              <Button
                variant="link"
                className="h-auto px-0"
                aria-expanded={showArchived}
                aria-controls="archived-tax-rates"
                onClick={() => setShowArchived((v) => !v)}
              >
                {showArchived ? "Hide" : "Show"} archived rates ({archivedTaxQ.data.length})
              </Button>
              {showArchived && (
                <ul id="archived-tax-rates" className="mt-2 divide-y rounded-lg border">
                  {archivedTaxQ.data.map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="text-sm">
                        {r.name}{" "}
                        <span className="text-muted-foreground">
                          · {ppmToPercent(r.rate_ppm)}% · {r.inclusive ? "inclusive" : "exclusive"}
                        </span>
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Restore ${r.name}`}
                        onClick={() => restoreTaxMut.mutate(r.id)}
                        loading={restoreTaxMut.isPending && restoreTaxMut.variables === r.id}
                        loadingLabel="Restoring…"
                      >
                        Restore
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={archiving !== null}
        onClose={() => !archiveMut.isPending && setArchiving(null)}
        onConfirm={async () => {
          if (!archiving) return;
          try {
            await archiveMut.mutateAsync(archiving.id);
            setArchiving(null);
          } catch {
            // useIpcMutation has already shown the backend error.
          }
        }}
        title={archiving ? `Archive ${archiving.name}?` : "Archive tax rate?"}
        description="It stops appearing for new lines. Documents that already use it keep it, and you can restore it later."
        confirmLabel="Archive"
        pending={archiveMut.isPending}
      />

      <Card>
        <CardHeader>
          <CardTitle>Backup &amp; restore</CardTitle>
          <CardDescription>
            Your data lives in a single local file. RMB backs it up every time it opens and every
            day it stays open (keeping the latest seven, plus one a day for a month), and before
            every update.
          </CardDescription>
        </CardHeader>
        {backupQ.data && (
          <CardContent className="space-y-3 pb-5 text-sm">
            <p>
              <span className="text-muted-foreground">Automatic backups: </span>
              <span className="break-all font-mono text-xs">{backupQ.data.automatic_folder}</span>
            </p>
            {backupQ.data.second_folder ? (
              <p>
                <span className="text-muted-foreground">Second copy: </span>
                <span className="break-all font-mono text-xs">{backupQ.data.second_folder}</span>
                {backupQ.data.second_copied_at && (
                  <span className="text-muted-foreground">
                    {" "}
                    · last copied {formatTimestamp(backupQ.data.second_copied_at)}
                  </span>
                )}
              </p>
            ) : (
              <p className="text-muted-foreground">
                Those are on the same disk as your data, so they won't help if this computer is lost
                or its disk fails. Choose a folder on another drive, or one that syncs to the cloud,
                and RMB will copy every backup there too.
              </p>
            )}
            <div className="flex gap-3">
              <Button
                variant="outline"
                size="sm"
                onClick={onChooseSecondFolder}
                loading={secondFolderMut.isPending}
                loadingLabel="Copying…"
              >
                {backupQ.data.second_folder ? "Change folder…" : "Choose a second folder…"}
              </Button>
              {backupQ.data.second_folder && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={secondFolderMut.isPending}
                  onClick={() => secondFolderMut.mutate(null)}
                >
                  Stop second copies
                </Button>
              )}
            </div>
          </CardContent>
        )}
        <CardContent className="flex gap-3">
          <Button
            variant="outline"
            onClick={onBackup}
            loading={choosingBackup || backupMut.isPending}
            loadingLabel={choosingBackup ? "Choosing location…" : "Writing backup…"}
          >
            Back up…
          </Button>
          <Button
            variant="outline"
            onClick={onRestore}
            loading={choosingRestore}
            loadingLabel="Choosing backup…"
          >
            Restore…
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>About &amp; support</CardTitle>
          <CardDescription>
            RMB {versionQ.data ?? ""} · free and open source. Report a problem at
            github.com/REllwood/RMB/issues.
          </CardDescription>
        </CardHeader>
        {logFileQ.data && (
          <CardContent className="text-sm">
            <span className="text-muted-foreground">
              Problem log (error messages only, kept on this computer):{" "}
            </span>
            <span className="break-all font-mono text-xs">{logFileQ.data}</span>
          </CardContent>
        )}
      </Card>

      <ConfirmDialog
        open={confirmRestore !== null}
        onClose={() => !restoreMut.isPending && setConfirmRestore(null)}
        onConfirm={async () => {
          if (!confirmRestore) return;
          try {
            await restoreMut.mutateAsync(confirmRestore);
            setConfirmRestore(null);
          } catch {
            // useIpcMutation has already shown the validation or restore error.
          }
        }}
        title="Restore from backup?"
        description="All current data is replaced by the backup and the app restarts. Back up first if unsure."
        confirmLabel="Restore"
        destructive
        pending={restoreMut.isPending}
      />
    </div>
  );
}
