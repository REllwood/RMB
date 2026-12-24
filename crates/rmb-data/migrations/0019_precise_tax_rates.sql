-- 0019 — tax rates to four decimal places.
--
-- Rates were whole basis points (1% = 100), which can't hold 8.875% (New York City) or 9.975%
-- (Quebec): they were stored as 8.88% and 9.98%, and taxed at that. The unit is now parts per
-- million (1% = 10,000). The columns are renamed with it, so a value in the old unit can never be
-- read as one in the new.
--
-- Amounts on existing documents don't change. The rate lines frozen in invoice.tax_summary and
-- quote.tax_summary keep the unit they were written in ("rate_bp"); new ones record "rate_ppm".

ALTER TABLE tax_rate RENAME COLUMN rate_bp TO rate_ppm;
UPDATE tax_rate SET rate_ppm = rate_ppm * 100;

ALTER TABLE invoice_line RENAME COLUMN tax_rate_bp TO tax_rate_ppm;
UPDATE invoice_line SET tax_rate_ppm = tax_rate_ppm * 100;

ALTER TABLE quote_line RENAME COLUMN tax_rate_bp TO tax_rate_ppm;
UPDATE quote_line SET tax_rate_ppm = tax_rate_ppm * 100;

ALTER TABLE time_entry RENAME COLUMN tax_rate_bp TO tax_rate_ppm;
UPDATE time_entry SET tax_rate_ppm = tax_rate_ppm * 100;

ALTER TABLE job_material RENAME COLUMN tax_rate_bp TO tax_rate_ppm;
UPDATE job_material SET tax_rate_ppm = tax_rate_ppm * 100;

ALTER TABLE recurring_invoice_line RENAME COLUMN tax_rate_bp TO tax_rate_ppm;
UPDATE recurring_invoice_line SET tax_rate_ppm = tax_rate_ppm * 100;
