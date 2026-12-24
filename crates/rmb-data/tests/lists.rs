//! Finding documents (search, filters, paging) and starting a new one from an old one.

use rmb_data::db::Db;
use rmb_data::repos::invoices::LineInput;
use rmb_data::repos::{customers, invoices, items, jobs, payments, quotes, settings, ListQuery};
use rmb_data::DataError;

async fn customer(db: &Db, name: &str, phone: &str) -> Result<i64, DataError> {
    let mut s = settings::get(db).await?;
    s.business_name = "Test business".into();
    settings::update(db, &s).await?;
    customers::create(
        db,
        &customers::CustomerInput {
            name: name.into(),
            email: String::new(),
            phone: phone.into(),
            billing_address: String::new(),
            notes: String::new(),
        },
    )
    .await
}

fn line(item_id: Option<i64>, description: &str, price: i64) -> LineInput {
    LineInput {
        item_id,
        description: description.into(),
        quantity: "1".into(),
        unit_price_minor: price,
        tax_rate_name: "GST 10%".into(),
        tax_rate_ppm: 100_000,
        tax_inclusive: false,
    }
}

async fn issued(
    db: &Db,
    customer: i64,
    description: &str,
    due: Option<&str>,
) -> Result<i64, DataError> {
    let id =
        invoices::create_draft(db, customer, &[line(None, description, 10_000)], due, "").await?;
    invoices::issue(db, id).await?;
    Ok(id)
}

fn find(status: &str, search: &str) -> ListQuery {
    ListQuery {
        search: Some(search.into()),
        status: status.into(),
        limit: 50,
    }
}

async fn found(db: &Db, status: &str, search: &str) -> Result<Vec<i64>, DataError> {
    let page = invoices::list(db, &find(status, search)).await?.page;
    assert_eq!(page.total as usize, page.rows.len());
    Ok(page.rows.iter().map(|r| r.id).collect())
}

#[sqlx::test]
async fn invoices_are_found_by_filter_and_by_what_was_billed(pool: Db) -> Result<(), DataError> {
    let acme = customer(&pool, "Acme", "").await?;
    let jane = customer(&pool, "Jane 100% Doe", "").await?;
    let late = issued(&pool, acme, "Hot water system", Some("2020-02-01")).await?;
    let later = issued(&pool, jane, "Gutter clean", Some("2020-01-01")).await?;
    let current = issued(&pool, acme, "Gutter repair", Some("2999-01-01")).await?;
    let draft = invoices::create_draft(&pool, jane, &[line(None, "Tap", 500)], None, "").await?;
    let paid = issued(&pool, acme, "Callout", None).await?;
    payments::record_payment(&pool, paid, 11_000, "cash", "").await?;
    let voided = issued(&pool, acme, "Mistake", None).await?;
    invoices::void(&pool, voided).await?;

    assert_eq!(
        found(&pool, "all", "").await?,
        [voided, paid, draft, current, later, late]
    );
    assert_eq!(
        found(&pool, "overdue", "").await?,
        [later, late],
        "longest due first"
    );
    assert_eq!(found(&pool, "unpaid", "").await?, [later, late, current]);
    assert_eq!(found(&pool, "draft", "").await?, [draft]);
    assert_eq!(found(&pool, "paid", "").await?, [paid]);
    assert_eq!(found(&pool, "void", "").await?, [voided]);

    assert_eq!(found(&pool, "all", "gutter").await?, [current, later]);
    assert_eq!(found(&pool, "all", " inv-0002 ").await?, [later]);
    assert_eq!(found(&pool, "unpaid", "acme").await?, [late, current]);
    assert_eq!(
        found(&pool, "all", "100%").await?,
        [draft, later],
        "% is searched for, not a wildcard"
    );
    assert!(found(&pool, "all", "_").await?.is_empty());
    assert!(invoices::list(&pool, &find("overdu", "")).await.is_err());
    Ok(())
}

#[sqlx::test]
async fn totals_cover_every_match_not_only_the_rows_shown(pool: Db) -> Result<(), DataError> {
    let c = customer(&pool, "Acme", "").await?;
    let mut last = 0;
    for _ in 0..5 {
        last = issued(&pool, c, "Work", None).await?;
    }
    payments::record_payment(&pool, last, 1_000, "cash", "").await?;

    let result = invoices::list(&pool, &ListQuery::first(2)).await?;
    assert_eq!(result.page.rows.len(), 2);
    assert_eq!(result.page.total, 5);
    assert_eq!(result.owed_minor, 5 * 11_000 - 1_000);
    assert_eq!(result.page.rows[0].paid_minor, 1_000);
    assert!(invoices::list(&pool, &ListQuery::first(0)).await.is_err());
    Ok(())
}

#[sqlx::test]
async fn a_frozen_name_is_the_one_searched(pool: Db) -> Result<(), DataError> {
    let c = customer(&pool, "Old Name", "").await?;
    let id = issued(&pool, c, "Work", None).await?;
    let renamed = customers::CustomerInput {
        name: "New Name".into(),
        email: String::new(),
        phone: String::new(),
        billing_address: String::new(),
        notes: String::new(),
    };
    customers::update(&pool, c, &renamed).await?;
    assert_eq!(found(&pool, "all", "old name").await?, [id]);
    assert!(found(&pool, "all", "new name").await?.is_empty());
    Ok(())
}

#[sqlx::test]
async fn quotes_and_jobs_can_be_searched_and_link_to_each_other(pool: Db) -> Result<(), DataError> {
    let c = customer(&pool, "Acme", "").await?;
    let q = quotes::create_draft(&pool, c, &[line(None, "Deck", 10_000)], None, "").await?;
    quotes::create_draft(&pool, c, &[line(None, "Fence", 10_000)], None, "").await?;
    quotes::set_status(&pool, q, "accepted").await?;
    let job = jobs::create_from_quote(&pool, q).await?;

    let converted = quotes::list(&pool, &find("converted", "deck")).await?;
    assert_eq!(converted.total, 1);
    assert_eq!(converted.rows[0].converted_job_id, Some(job));
    assert_eq!(quotes::list(&pool, &find("draft", "")).await?.total, 1);

    assert_eq!(
        jobs::list(&pool, &find("to_invoice", "acme")).await?.total,
        1
    );
    jobs::invoice_from_job(&pool, job).await?;
    assert_eq!(jobs::list(&pool, &find("to_invoice", "")).await?.total, 0);
    assert_eq!(jobs::list(&pool, &find("invoiced", "")).await?.total, 1);
    Ok(())
}

#[sqlx::test]
async fn customers_are_found_by_phone(pool: Db) -> Result<(), DataError> {
    let c = customer(&pool, "Acme", "0400 123 456").await?;
    let hits = customers::list(&pool, Some("123 456")).await?;
    assert_eq!(hits.iter().map(|h| h.id).collect::<Vec<_>>(), [c]);
    Ok(())
}

#[sqlx::test]
async fn a_voided_invoice_can_be_copied_to_correct_it(pool: Db) -> Result<(), DataError> {
    let c = customer(&pool, "Acme", "").await?;
    let item = items::create(
        &pool,
        &items::ItemInput {
            kind: "product".into(),
            name: "Tap".into(),
            sku: String::new(),
            unit: "each".into(),
            default_price_minor: 10_000,
            default_tax_rate_id: None,
            tracked: true,
            reorder_point: None,
        },
    )
    .await?;
    let lines = [
        line(Some(item), "Tap", 10_000),
        line(None, "Fitting", 5_000),
    ];
    let id = invoices::create_draft(&pool, c, &lines, Some("2020-01-01"), "Thanks").await?;
    invoices::issue(&pool, id).await?;
    invoices::void(&pool, id).await?;

    let copy = invoices::copy(&pool, id).await?;
    let detail = invoices::get_detail(&pool, copy).await?.unwrap();
    assert_eq!(detail.invoice.status, "draft");
    assert_eq!(detail.invoice.number, None);
    assert_eq!(
        detail.invoice.due_date, None,
        "an old due date isn't copied"
    );
    assert_eq!(detail.invoice.notes, "Thanks");
    assert_eq!(detail.invoice.total_minor, 16_500);
    assert_eq!(detail.lines[0].item_id, Some(item), "still moves stock");

    // The item can be archived later without making old invoices impossible to copy.
    invoices::delete_draft(&pool, copy).await?;
    items::soft_delete(&pool, item).await?;
    let copy = invoices::copy(&pool, id).await?;
    let detail = invoices::get_detail(&pool, copy).await?.unwrap();
    assert_eq!(detail.lines[0].item_id, None);
    assert_eq!(detail.lines[0].description, "Tap");
    Ok(())
}

#[sqlx::test]
async fn copying_can_never_bill_returned_work_twice(pool: Db) -> Result<(), DataError> {
    let c = customer(&pool, "Acme", "").await?;
    let q = quotes::create_draft(&pool, c, &[line(None, "Deck", 10_000)], None, "").await?;
    quotes::set_status(&pool, q, "accepted").await?;
    let id = quotes::convert_to_invoice(&pool, q).await?;
    invoices::issue(&pool, id).await?;
    invoices::copy(&pool, id).await?; // billing the same thing again is fine while it stands

    invoices::void(&pool, id).await?;
    let refused = invoices::copy(&pool, id).await.unwrap_err();
    assert!(refused.user_message().contains("invoice that again"));
    Ok(())
}

#[sqlx::test]
async fn a_finished_quote_can_be_copied_to_revise_it(pool: Db) -> Result<(), DataError> {
    let c = customer(&pool, "Acme", "").await?;
    let q = quotes::create_draft(
        &pool,
        c,
        &[line(None, "Deck", 10_000)],
        Some("2020-01-01"),
        "n",
    )
    .await?;
    quotes::set_status(&pool, q, "declined").await?;
    let copy = quotes::get_detail(&pool, quotes::copy(&pool, q).await?)
        .await?
        .unwrap();
    assert_eq!(copy.quote.status, "draft");
    assert_eq!(copy.quote.number.as_deref(), Some("Q-0002"));
    assert_eq!(copy.quote.valid_until, None);
    assert_eq!(copy.lines[0].description, "Deck");
    Ok(())
}
