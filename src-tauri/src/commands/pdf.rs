//! PDF export commands for invoices, quotes, and payment receipts.

use std::collections::BTreeSet;
use std::str::FromStr;

use rmb_data::db::Db;
use rmb_data::repos::settings::Settings;
use rmb_data::repos::{customers, invoices, payments, quotes, settings};
use rust_decimal::{Decimal, RoundingStrategy};
use serde::Deserialize;
use serde_json::json;
use tauri::State;

use crate::error::AppError;
use crate::pdf;

fn business_lines_from(
    address: &str,
    email: &str,
    phone: &str,
    tax_label: &str,
    tax_number: &str,
) -> Vec<String> {
    let mut v = Vec::new();
    if !address.is_empty() {
        v.push(address.to_owned());
    }
    let contact: Vec<String> = [email, phone]
        .into_iter()
        .filter(|x| !x.is_empty())
        .map(str::to_owned)
        .collect();
    if !contact.is_empty() {
        v.push(contact.join(" · "));
    }
    if !tax_number.is_empty() {
        v.push(format!("{tax_label}: {tax_number}"));
    }
    v
}

fn business_lines(s: &Settings) -> Vec<String> {
    business_lines_from(&s.address, &s.email, &s.phone, &s.tax_label, &s.tax_number)
}

fn customer_lines(c: Option<&customers::Customer>) -> Vec<String> {
    match c {
        Some(c) => {
            let mut v = vec![c.name.clone()];
            if !c.billing_address.is_empty() {
                v.push(c.billing_address.clone());
            }
            if !c.email.is_empty() {
                v.push(c.email.clone());
            }
            v
        }
        None => vec!["(customer removed)".to_string()],
    }
}

#[derive(Debug, Deserialize)]
struct BusinessSnapshot {
    name: String,
    address: String,
    email: String,
    phone: String,
    logo_path: Option<String>,
    tax_label: String,
    tax_number: String,
    #[serde(default)]
    currency: Option<String>,
    #[serde(default)]
    payment_details: String,
}

#[derive(Debug, Deserialize)]
struct CustomerSnapshot {
    name: String,
    email: String,
    #[allow(dead_code)]
    phone: String,
    address: String,
}

#[derive(Debug, Deserialize)]
struct StoredTaxSummary {
    rate_name: String,
    #[serde(default)]
    rate_ppm: Option<i64>,
    /// Basis points (1% = 100), as documents saved before rates had four decimals recorded it.
    #[serde(default)]
    rate_bp: Option<i64>,
    taxable_net: i64,
    tax: i64,
}

impl StoredTaxSummary {
    fn ppm(&self) -> i64 {
        self.rate_ppm
            .or(self.rate_bp.map(|bp| bp.saturating_mul(100)))
            .unwrap_or(0)
    }
}

struct InvoiceIdentity {
    business_name: String,
    business_lines: Vec<String>,
    customer_lines: Vec<String>,
    currency: String,
    logo: Option<(Vec<u8>, String)>,
    /// A tax number is shown, so the document is a tax invoice.
    tax_registered: bool,
    payment_details: String,
}

/// Issued documents use their frozen identity/currency snapshots. Drafts and older invoices that
/// pre-date snapshot fields fall back to current records, preserving backwards compatibility.
fn invoice_identity(
    business_snapshot: Option<&str>,
    customer_snapshot: Option<&str>,
    current: &Settings,
    customer: Option<&customers::Customer>,
    frozen_logo: Option<(Vec<u8>, String)>,
    current_logo: Option<(Vec<u8>, String)>,
) -> InvoiceIdentity {
    let business =
        business_snapshot.and_then(|raw| serde_json::from_str::<BusinessSnapshot>(raw).ok());
    let frozen_customer =
        customer_snapshot.and_then(|raw| serde_json::from_str::<CustomerSnapshot>(raw).ok());

    let (business_name, lines, currency, logo, tax_registered, payment_details) = match business {
        Some(b) => {
            let currency = b
                .currency
                .filter(|c| !c.trim().is_empty())
                .unwrap_or_else(|| current.currency.clone());
            let lines =
                business_lines_from(&b.address, &b.email, &b.phone, &b.tax_label, &b.tax_number);
            let logo = frozen_logo.or_else(|| load_logo_path(b.logo_path.as_deref()));
            let registered = !b.tax_number.trim().is_empty();
            (b.name, lines, currency, logo, registered, b.payment_details)
        }
        None => (
            current.business_name.clone(),
            business_lines(current),
            current.currency.clone(),
            current_logo.or_else(|| load_logo_path(current.logo_path.as_deref())),
            !current.tax_number.trim().is_empty(),
            current.payment_details.clone(),
        ),
    };

    let customer_lines = match frozen_customer {
        Some(c) => {
            let mut lines = vec![c.name];
            if !c.address.is_empty() {
                lines.push(c.address);
            }
            if !c.email.is_empty() {
                lines.push(c.email);
            }
            lines
        }
        None => customer_lines(customer),
    };

    InvoiceIdentity {
        business_name,
        business_lines: lines,
        customer_lines,
        currency,
        logo,
        tax_registered,
        payment_details,
    }
}

/// The Typst paper name for a document in `currency`.
fn paper(settings: &Settings, currency: &str) -> &'static str {
    match settings.paper_size.as_str() {
        "a4" => "a4",
        "letter" => "us-letter",
        _ if matches!(currency, "USD" | "CAD") => "us-letter",
        _ => "a4",
    }
}

/// How to pay, while there is something to pay: the business's details and the number to quote.
fn how_to_pay(details: &str, number: Option<&str>, status: &str, owed: i64) -> String {
    if details.trim().is_empty() || status == "void" || owed <= 0 {
        return String::new();
    }
    match number {
        Some(number) => format!("{}\nReference: {number}", details.trim()),
        None => details.trim().to_owned(),
    }
}

fn document_totals(
    subtotal_minor: i64,
    tax_minor: i64,
    total_minor: i64,
    tax_summary: &str,
    currency: &str,
) -> Vec<[String; 2]> {
    let mut rows = vec![["Subtotal".into(), pdf::fmt_money(subtotal_minor, currency)]];
    let summaries = serde_json::from_str::<Vec<StoredTaxSummary>>(tax_summary).unwrap_or_default();
    if summaries.is_empty() {
        rows.push(["Tax".into(), pdf::fmt_money(tax_minor, currency)]);
    } else {
        for summary in &summaries {
            // The same percentage as the line table, added only when the name doesn't say it.
            let percentage = percent_label(summary.ppm());
            let rate = if names_rate(&summary.rate_name, &percentage) {
                summary.rate_name.clone()
            } else {
                format!("{} ({percentage})", summary.rate_name)
            };
            rows.push([
                format!(
                    "{rate} on {}",
                    pdf::fmt_money(summary.taxable_net, currency)
                ),
                pdf::fmt_money(summary.tax, currency),
            ]);
        }
        if summaries.len() > 1 {
            rows.push(["Tax total".into(), pdf::fmt_money(tax_minor, currency)]);
        }
    }
    rows.push(["Total".into(), pdf::fmt_money(total_minor, currency)]);
    rows
}

/// Load the configured logo as (bytes, typst format). Any problem (moved file, odd extension)
/// just means an unbranded PDF — exporting must never fail because of the logo.
fn load_logo_path(path: Option<&str>) -> Option<(Vec<u8>, String)> {
    let path = path?;
    let format = match std::path::Path::new(path)
        .extension()?
        .to_str()?
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "png".to_owned(),
        "jpg" | "jpeg" => "jpg".to_owned(),
        _ => return None,
    };
    let bytes = std::fs::read(path).ok()?;
    Some((bytes, format))
}

/// Render and save a PDF. A logo that can't be rendered (e.g. an old, corrupt file) must never
/// block a document, so a failed render is retried without it. Returns a note for the user when some
/// of the text couldn't be drawn.
fn write_pdf(
    json_data: &str,
    logo: Option<(Vec<u8>, String)>,
    dest: &str,
) -> Result<Option<String>, AppError> {
    let rendered = match pdf::render(json_data, logo.clone()) {
        Ok(rendered) => rendered,
        Err(_) if logo.is_some() => pdf::render(json_data, None).map_err(AppError::Message)?,
        Err(error) => return Err(AppError::Message(error)),
    };
    std::fs::write(dest, rendered.bytes)
        .map_err(|e| AppError::Message(format!("could not save the PDF: {e}")))?;
    Ok(undrawable_note(&rendered.undrawable))
}

/// What to tell the user about characters that print as boxes.
fn undrawable_note(characters: &BTreeSet<char>) -> Option<String> {
    const SHOWN: usize = 8;
    if characters.is_empty() {
        return None;
    }
    let mut list = characters
        .iter()
        .take(SHOWN)
        .map(char::to_string)
        .collect::<Vec<_>>()
        .join(" ");
    if characters.len() > SHOWN {
        list.push_str(" …");
    }
    Some(format!(
        "The PDF was saved, but this computer has no font for some of its characters, so they print \
         as boxes: {list}. Install a font for that language, then export it again."
    ))
}

/// One document line as the PDF needs it.
struct PdfLine<'a> {
    description: &'a str,
    quantity: &'a str,
    unit_price_minor: i64,
    tax_rate_ppm: i64,
    tax_inclusive: bool,
    net_minor: i64,
}

/// "20%", "12.5%", "8.875%", "0%".
fn percent_label(rate_ppm: i64) -> String {
    format!("{}%", Decimal::new(rate_ppm, 4).normalize())
}

/// Whether a tax-rate name already states its percentage: "VAT 20%" for 20%, but not "VAT 120%".
fn names_rate(name: &str, percentage: &str) -> bool {
    name.match_indices(percentage)
        .any(|(at, _)| !name[..at].ends_with(|c: char| c.is_ascii_digit() || c == '.' || c == ','))
}

/// Most decimal places a unit price before tax may add beyond the currency's own two.
const MAX_UNIT_PRICE_EXTRA_DECIMALS: u32 = 4;

/// The unit price before tax, in minor units, so that unit price × quantity rounds to the line's
/// amount before tax printed beside it. A tax-exclusive price is the entered one (the amount was
/// computed from it). A tax-inclusive line's price is its pre-tax amount ÷ quantity, with the fewest
/// extra decimal places that still multiply back to that amount: $10.00 incl. 15% × 3 is $26.09
/// before tax, so the unit price shows as $8.697, where a rounded $8.70 × 3 would be $26.10.
fn unit_ex_tax(line: &PdfLine<'_>) -> Decimal {
    let entered = Decimal::from(line.unit_price_minor);
    if !line.tax_inclusive || line.tax_rate_ppm == 0 {
        return entered;
    }
    let Some(quantity) = Decimal::from_str(line.quantity.trim())
        .ok()
        .filter(|q| q.is_sign_positive() && !q.is_zero())
    else {
        return entered;
    };
    let net = Decimal::from(line.net_minor);
    let Some(exact) = net.checked_div(quantity) else {
        return entered;
    };
    let round = |value: Decimal, places: u32| {
        value.round_dp_with_strategy(places, RoundingStrategy::MidpointAwayFromZero)
    };
    let mut unit = exact;
    for places in 0..=MAX_UNIT_PRICE_EXTRA_DECIMALS {
        unit = round(exact, places);
        if unit.checked_mul(quantity).map(|amount| round(amount, 0)) == Some(net) {
            break;
        }
    }
    unit
}

/// The line table: prices and amounts before tax with each line's rate, as a tax invoice needs.
/// A document with no tax on any line keeps the simpler four-column layout.
fn line_table(lines: &[PdfLine<'_>], currency: &str) -> (Vec<&'static str>, Vec<Vec<String>>) {
    let taxed = lines.iter().any(|l| l.tax_rate_ppm != 0);
    let rows = lines
        .iter()
        .map(|l| {
            let mut row = vec![
                l.description.to_owned(),
                l.quantity.to_owned(),
                pdf::fmt_money_exact(unit_ex_tax(l), currency),
            ];
            if taxed {
                row.push(percent_label(l.tax_rate_ppm));
            }
            row.push(pdf::fmt_money(l.net_minor, currency));
            row
        })
        .collect();
    let columns = if taxed {
        vec![
            "Description",
            "Qty",
            "Unit price (ex. tax)",
            "Tax rate",
            "Amount (ex. tax)",
        ]
    } else {
        vec!["Description", "Qty", "Unit price", "Amount"]
    };
    (columns, rows)
}

#[tauri::command]
pub async fn export_invoice_pdf(
    db: State<'_, Db>,
    id: i64,
    dest: String,
) -> Result<Option<String>, AppError> {
    crate::commands::backup::ensure_extension(&dest, &["pdf"])?;
    let detail = invoices::get_detail(&db, id)
        .await?
        .ok_or_else(|| AppError::Message("invoice not found".into()))?;
    let s = settings::get(&db).await?;
    let current_logo = settings::get_logo_asset(&db)
        .await?
        .map(|asset| (asset.data, asset.format));
    let customer = customers::get_including_deleted(&db, detail.invoice.customer_id).await?;
    let frozen_logo = match (
        detail.business_logo_data.clone(),
        detail.business_logo_format.clone(),
    ) {
        (Some(data), Some(format)) if matches!(format.as_str(), "png" | "jpg") => {
            Some((data, format))
        }
        _ => None,
    };
    let identity = invoice_identity(
        detail.business_snapshot.as_deref(),
        detail.customer_snapshot.as_deref(),
        &s,
        customer.as_ref(),
        frozen_logo,
        current_logo,
    );
    let cur = &identity.currency;

    let number = detail
        .invoice
        .number
        .clone()
        .unwrap_or_else(|| format!("Draft #{}", detail.invoice.id));
    let status = detail.invoice.status.as_str();

    let pdf_lines: Vec<PdfLine<'_>> = detail
        .lines
        .iter()
        .map(|l| PdfLine {
            description: &l.description,
            quantity: &l.quantity,
            unit_price_minor: l.unit_price_minor,
            tax_rate_ppm: l.tax_rate_ppm,
            tax_inclusive: l.tax_inclusive,
            net_minor: l.net_minor,
        })
        .collect();
    let (columns, lines) = line_table(&pdf_lines, cur);

    let mut totals = document_totals(
        detail.invoice.subtotal_minor,
        detail.invoice.tax_minor,
        detail.invoice.total_minor,
        &detail.tax_summary,
        cur,
    );
    if detail.amount_paid_minor > 0 {
        totals.push(["Paid".into(), pdf::fmt_money(detail.amount_paid_minor, cur)]);
    }
    let owed = if status == "void" {
        0
    } else {
        detail.invoice.total_minor - detail.amount_paid_minor
    };
    totals.push(["Balance due".into(), pdf::fmt_money(owed, cur)]);

    let mut meta = vec![number.clone()];
    if let Some(date) = &detail.invoice.issue_date {
        meta.push(format!("Date: {date}"));
    }
    if let Some(due) = detail
        .invoice
        .due_date
        .as_ref()
        .filter(|_| status != "void")
    {
        meta.push(format!("Due: {due}"));
    }
    if let Some(voided) = &detail.invoice.void_date {
        meta.push(format!("Voided: {voided}"));
    }

    let (kind, banner) = match status {
        "draft" => ("DRAFT INVOICE", Some("DRAFT — NOT YET ISSUED")),
        "void" => ("INVOICE", Some("VOID — NOTHING IS OWED")),
        _ if identity.tax_registered => ("TAX INVOICE", None),
        _ => ("INVOICE", None),
    };

    let data = json!({
        "title": format!("Invoice {number}"),
        "paper": paper(&s, cur),
        "kind": kind,
        "how_to_pay": how_to_pay(
            &identity.payment_details,
            detail.invoice.number.as_deref(),
            status,
            owed,
        ),
        "banner": banner,
        "business_name": identity.business_name,
        "business_lines": identity.business_lines,
        "meta": meta,
        "customer_block": identity.customer_lines,
        "columns": columns,
        "lines": lines,
        "totals": totals,
        "notes": detail.invoice.notes,
    })
    .to_string();

    write_pdf(&data, identity.logo, &dest)
}

/// Receipt for an invoice's recorded payments — proof of what was paid and what remains.
#[tauri::command]
pub async fn export_receipt_pdf(
    db: State<'_, Db>,
    id: i64,
    dest: String,
) -> Result<Option<String>, AppError> {
    crate::commands::backup::ensure_extension(&dest, &["pdf"])?;
    let detail = invoices::get_detail(&db, id)
        .await?
        .ok_or_else(|| AppError::Message("invoice not found".into()))?;
    let pays = payments::list_for_invoice(&db, id).await?;
    if pays.is_empty() {
        return Err(AppError::Message(
            "no payments recorded — nothing to receipt".into(),
        ));
    }
    let s = settings::get(&db).await?;
    let current_logo = settings::get_logo_asset(&db)
        .await?
        .map(|asset| (asset.data, asset.format));
    let customer = customers::get_including_deleted(&db, detail.invoice.customer_id).await?;
    let frozen_logo = match (
        detail.business_logo_data.clone(),
        detail.business_logo_format.clone(),
    ) {
        (Some(data), Some(format)) if matches!(format.as_str(), "png" | "jpg") => {
            Some((data, format))
        }
        _ => None,
    };
    let identity = invoice_identity(
        detail.business_snapshot.as_deref(),
        detail.customer_snapshot.as_deref(),
        &s,
        customer.as_ref(),
        frozen_logo,
        current_logo,
    );
    let cur = &identity.currency;

    let number = detail
        .invoice
        .number
        .clone()
        .unwrap_or_else(|| format!("Draft #{}", detail.invoice.id));
    let today = rmb_data::db::today_local(&db).await?;

    // Payments listed oldest-first on the receipt.
    let lines: Vec<[String; 3]> = pays
        .iter()
        .rev()
        .map(|p| {
            let method = if p.method.is_empty() {
                "payment".to_string()
            } else {
                p.method.clone()
            };
            [
                format!(
                    "Payment — {method}{}",
                    if p.reference.is_empty() {
                        String::new()
                    } else {
                        format!(" ({})", p.reference)
                    }
                ),
                p.date.chars().take(10).collect(),
                pdf::fmt_money(p.amount_minor, cur),
            ]
        })
        .collect();

    let totals: Vec<[String; 2]> = vec![
        [
            format!("Invoice total ({number})"),
            pdf::fmt_money(detail.invoice.total_minor, cur),
        ],
        ["Paid".into(), pdf::fmt_money(detail.amount_paid_minor, cur)],
        [
            "Balance".into(),
            pdf::fmt_money(detail.invoice.total_minor - detail.amount_paid_minor, cur),
        ],
    ];

    let data = json!({
        "title": format!("Receipt — {number}"),
        "paper": paper(&s, cur),
        "kind": "RECEIPT",
        "business_name": identity.business_name,
        "business_lines": identity.business_lines,
        "meta": [format!("For {number}"), format!("Date: {today}")],
        "party_label": "Received from",
        "customer_block": identity.customer_lines,
        "columns": ["Payment", "Date", "Amount"],
        "lines": lines,
        "totals": totals,
        "notes": "Thank you for your payment.",
    })
    .to_string();

    write_pdf(&data, identity.logo, &dest)
}

#[tauri::command]
pub async fn export_quote_pdf(
    db: State<'_, Db>,
    id: i64,
    dest: String,
) -> Result<Option<String>, AppError> {
    crate::commands::backup::ensure_extension(&dest, &["pdf"])?;
    let detail = quotes::get_detail(&db, id)
        .await?
        .ok_or_else(|| AppError::Message("quote not found".into()))?;
    let s = settings::get(&db).await?;
    let logo = settings::get_logo_asset(&db)
        .await?
        .map(|asset| (asset.data, asset.format))
        .or_else(|| load_logo_path(s.logo_path.as_deref()));
    let customer = customers::get_including_deleted(&db, detail.quote.customer_id).await?;
    let cur = &s.currency;

    let number = detail
        .quote
        .number
        .clone()
        .unwrap_or_else(|| format!("Quote #{}", detail.quote.id));

    let pdf_lines: Vec<PdfLine<'_>> = detail
        .lines
        .iter()
        .map(|l| PdfLine {
            description: &l.description,
            quantity: &l.quantity,
            unit_price_minor: l.unit_price_minor,
            tax_rate_ppm: l.tax_rate_ppm,
            tax_inclusive: l.tax_inclusive,
            net_minor: l.net_minor,
        })
        .collect();
    let (columns, lines) = line_table(&pdf_lines, cur);

    let totals = document_totals(
        detail.quote.subtotal_minor,
        detail.quote.tax_minor,
        detail.quote.total_minor,
        &detail.tax_summary,
        cur,
    );

    let mut meta = vec![
        number.clone(),
        format!(
            "Date: {}",
            detail.quote.created_at.chars().take(10).collect::<String>()
        ),
    ];
    if let Some(valid) = &detail.quote.valid_until {
        meta.push(format!("Valid until: {valid}"));
    }
    let banner = match detail.quote.status.as_str() {
        "draft" => Some("DRAFT"),
        "declined" => Some("DECLINED"),
        "expired" => Some("EXPIRED"),
        _ => None,
    };

    let data = json!({
        "title": format!("Quote {number}"),
        "paper": paper(&s, cur),
        "kind": "QUOTE",
        "banner": banner,
        "business_name": s.business_name,
        "business_lines": business_lines(&s),
        "meta": meta,
        "party_label": "Prepared for",
        "customer_block": customer_lines(customer.as_ref()),
        "columns": columns,
        "lines": lines,
        "totals": totals,
        "notes": detail.quote.notes,
    })
    .to_string();

    write_pdf(&data, logo, &dest)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn current_settings() -> Settings {
        Settings {
            business_name: "New business".into(),
            address: "New address".into(),
            email: "new@example.com".into(),
            phone: "222".into(),
            logo_path: None,
            currency: "USD".into(),
            tax_label: "Tax".into(),
            tax_number: "NEW".into(),
            prices_tax_inclusive: false,
            invoice_prefix: "INV-".into(),
            invoice_next_seq: 2,
            quote_prefix: "Q-".into(),
            quote_next_seq: 2,
            number_pad: 4,
            default_tax_rate_id: None,
            default_due_days: None,
            payment_details: "New bank".into(),
            paper_size: "auto".into(),
            financial_year_start: 1,
            tax_basis: "accrual".into(),
            currency_locked: false,
        }
    }

    #[test]
    fn issued_identity_uses_frozen_snapshot() {
        let business = json!({
            "name": "Original business",
            "address": "Original address",
            "email": "old@example.com",
            "phone": "111",
            "logo_path": null,
            "tax_label": "GST",
            "tax_number": "OLD",
            "currency": "AUD"
        })
        .to_string();
        let customer = json!({
            "name": "Original customer",
            "email": "customer@example.com",
            "phone": "333",
            "address": "Customer address"
        })
        .to_string();

        let identity = invoice_identity(
            Some(&business),
            Some(&customer),
            &current_settings(),
            None,
            Some((b"frozen-logo".to_vec(), "png".into())),
            Some((b"current-logo".to_vec(), "jpg".into())),
        );
        assert_eq!(identity.business_name, "Original business");
        assert_eq!(identity.currency, "AUD");
        assert_eq!(
            identity.payment_details, "",
            "an invoice issued before there were payment details doesn't gain today's"
        );
        assert!(identity
            .business_lines
            .iter()
            .any(|line| line == "GST: OLD"));
        assert_eq!(identity.customer_lines[0], "Original customer");
        assert_eq!(identity.logo, Some((b"frozen-logo".to_vec(), "png".into())));
    }

    #[test]
    fn tax_summary_is_rendered_per_rate() {
        let raw = json!([
            {"rate_name":"GST","rate_ppm":100000,"inclusive":false,"taxable_net":10000,"tax":1000},
            {"rate_name":"GST Free","rate_ppm":0,"inclusive":false,"taxable_net":5000,"tax":0}
        ])
        .to_string();
        let rows = document_totals(15000, 1000, 16000, &raw, "AUD");
        assert_eq!(rows[1], ["GST (10%) on A$100.00", "A$10.00"]);
        assert_eq!(rows[2], ["GST Free (0%) on A$50.00", "A$0.00"]);
        assert!(rows
            .iter()
            .any(|row| row[0] == "Tax total" && row[1] == "A$10.00"));

        // A name that already states its rate isn't repeated; a different rate in it still is.
        let named = json!([
            {"rate_name":"VAT 20%","rate_ppm":200000,"inclusive":false,"taxable_net":10000,"tax":2000},
            {"rate_name":"VAT 120%","rate_ppm":200000,"inclusive":false,"taxable_net":100,"tax":20},
            {"rate_name":"Sales tax","rate_ppm":88750,"inclusive":false,"taxable_net":0,"tax":0}
        ])
        .to_string();
        let rows = document_totals(10100, 2020, 12120, &named, "GBP");
        assert_eq!(rows[1][0], "VAT 20% on £100.00");
        assert_eq!(rows[2][0], "VAT 120% (20%) on £1.00");
        assert_eq!(rows[3][0], "Sales tax (8.875%) on £0.00");

        // Documents saved before rates had four decimals recorded basis points.
        let legacy = json!([
            {"rate_name":"GST","rate_bp":1000,"inclusive":false,"taxable_net":10000,"tax":1000}
        ])
        .to_string();
        let rows = document_totals(10000, 1000, 11000, &legacy, "AUD");
        assert_eq!(rows[1], ["GST (10%) on A$100.00", "A$10.00"]);
    }

    #[test]
    fn line_table_shows_pre_tax_prices_and_rates() {
        let lines = [
            PdfLine {
                description: "Labour",
                quantity: "2",
                unit_price_minor: 5000,
                tax_rate_ppm: 200_000,
                tax_inclusive: false,
                net_minor: 10000,
            },
            PdfLine {
                description: "Part",
                quantity: "1",
                unit_price_minor: 1200,
                tax_rate_ppm: 200_000,
                tax_inclusive: true,
                net_minor: 1000,
            },
        ];
        let (columns, rows) = line_table(&lines, "GBP");
        assert_eq!(columns.len(), 5);
        assert_eq!(rows[0], ["Labour", "2", "£50.00", "20%", "£100.00"]);
        // Tax-inclusive £12.00 at 20% is £10.00 before tax.
        assert_eq!(rows[1], ["Part", "1", "£10.00", "20%", "£10.00"]);

        let untaxed = [PdfLine {
            tax_rate_ppm: 0,
            ..lines[0]
        }];
        assert_eq!(line_table(&untaxed, "GBP").0.len(), 4);
    }

    #[test]
    fn rates_and_unit_prices_are_formatted_exactly() {
        assert_eq!(percent_label(200_000), "20%");
        assert_eq!(percent_label(125_000), "12.5%");
        assert_eq!(percent_label(88_750), "8.875%");
        assert_eq!(percent_label(0), "0%");

        let line = |unit_price_minor, quantity, tax_rate_ppm, tax_inclusive, net_minor| PdfLine {
            description: "Line",
            quantity,
            unit_price_minor,
            tax_rate_ppm,
            tax_inclusive,
            net_minor,
        };
        assert_eq!(
            unit_ex_tax(&line(11500, "1", 150_000, true, 10000)),
            Decimal::from(10000)
        );
        assert_eq!(
            unit_ex_tax(&line(-11500, "1", 150_000, true, -10000)),
            Decimal::from(-10000)
        );
        assert_eq!(
            unit_ex_tax(&line(999, "3", 200_000, false, 2997)),
            Decimal::from(999)
        );
        // $10.00 incl. 15% × 3 is $26.09 before tax: $8.70 × 3 would print as $26.10.
        let three = line(1000, "3", 150_000, true, 2609);
        assert_eq!(unit_ex_tax(&three), Decimal::new(8697, 1));
        let (_, rows) = line_table(&[three], "AUD");
        assert_eq!(rows[0], ["Line", "3", "A$8.697", "15%", "A$26.09"]);
    }

    #[test]
    fn inclusive_unit_prices_multiply_out_to_the_printed_amount() {
        use rmb_domain::document::DocumentLine;
        use rmb_domain::tax::{line_tax, TaxRate};
        use rmb_domain::Money;

        let round = |value: Decimal| {
            value.round_dp_with_strategy(0, RoundingStrategy::MidpointAwayFromZero)
        };
        for price in [1, 99, 1000, 1999, 12_345, -2_500] {
            for ppm in [50_000, 88_750, 100_000, 150_000, 200_000] {
                for quantity in (1..100).map(Decimal::from).chain([Decimal::new(25, 1)]) {
                    let rate = TaxRate::new("R", ppm, true);
                    let doc = DocumentLine::new("x", quantity, Money::from_minor(price), rate);
                    let net = line_tax(doc.line_amount(), &doc.tax_rate).net.minor();
                    let qty = quantity.to_string();
                    let unit = unit_ex_tax(&PdfLine {
                        description: "x",
                        quantity: &qty,
                        unit_price_minor: price,
                        tax_rate_ppm: ppm,
                        tax_inclusive: true,
                        net_minor: net,
                    });
                    assert_eq!(
                        round(unit * quantity),
                        Decimal::from(net),
                        "{price} × {qty} at {ppm} ppm incl. shows {unit}"
                    );
                    assert!(
                        unit.scale() <= 2,
                        "{price} × {qty} at {ppm} ppm needs {unit}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_banner_notes_and_five_columns_render() {
        let data = json!({
            "title": "Invoice INV-0001",
            "kind": "TAX INVOICE",
            "banner": "VOID — NOTHING IS OWED",
            "business_name": "Acme",
            "business_lines": ["VAT: GB123"],
            "meta": ["INV-0001"],
            "customer_block": ["Jane"],
            "columns": ["Description", "Qty", "Unit price (ex. tax)", "Tax rate", "Amount (ex. tax)"],
            "lines": [["Labour", "2", "£50.00", "20%", "£100.00"]],
            "totals": [["Subtotal", "£100.00"], ["Total", "£120.00"]],
            "how_to_pay": "BSB 000-000\nReference: INV-0001",
            "paper": "us-letter",
            "notes": "Line one\nLine two #not-markup $x$",
        })
        .to_string();
        assert!(pdf::render(&data, None).unwrap().bytes.starts_with(b"%PDF"));
    }

    #[test]
    fn payment_details_show_only_while_something_is_owed() {
        let bank = "BSB 000-000\nAcct 1234\n";
        assert_eq!(
            how_to_pay(bank, Some("INV-0007"), "issued", 100),
            "BSB 000-000\nAcct 1234\nReference: INV-0007"
        );
        assert_eq!(
            how_to_pay(bank, None, "draft", 100),
            "BSB 000-000\nAcct 1234"
        );
        assert_eq!(how_to_pay(bank, Some("INV-0007"), "paid", 0), "");
        assert_eq!(how_to_pay(bank, Some("INV-0007"), "void", 100), "");
        assert_eq!(how_to_pay(" ", Some("INV-0007"), "issued", 100), "");
    }

    #[test]
    fn paper_follows_the_currency_unless_chosen() {
        let mut s = current_settings();
        assert_eq!(paper(&s, "USD"), "us-letter");
        assert_eq!(paper(&s, "CAD"), "us-letter");
        assert_eq!(paper(&s, "AUD"), "a4");
        s.paper_size = "letter".into();
        assert_eq!(paper(&s, "AUD"), "us-letter");
        s.paper_size = "a4".into();
        assert_eq!(paper(&s, "USD"), "a4");
    }

    #[test]
    fn characters_without_a_font_are_named() {
        assert_eq!(undrawable_note(&BTreeSet::new()), None);
        let note = undrawable_note(&BTreeSet::from(['株', '式'])).unwrap();
        assert!(note.contains("boxes: 式 株."), "{note}");
        let many = undrawable_note(&('一'..='丏').collect()).unwrap();
        assert!(many.contains('…'));
    }

    #[test]
    fn an_unreadable_logo_falls_back_to_an_unbranded_pdf() {
        let data = json!({
            "title": "t", "kind": "INVOICE", "business_name": "Acme", "business_lines": [],
            "meta": [], "customer_block": [], "lines": [], "totals": [], "notes": "",
        })
        .to_string();
        let dest =
            std::env::temp_dir().join(format!("rmb-logo-fallback-{}.pdf", std::process::id()));
        write_pdf(
            &data,
            Some((b"not an image".to_vec(), "png".into())),
            dest.to_str().unwrap(),
        )
        .expect("a broken logo must not block the PDF");
        assert!(std::fs::read(&dest).unwrap().starts_with(b"%PDF"));
        let _ = std::fs::remove_file(dest);
    }
}
