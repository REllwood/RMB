-- 0021 — how this business reports tax: when its financial year starts, and whether tax counts when
-- an invoice is issued (accrual) or when it is paid (cash). The defaults are what reports did before.

ALTER TABLE settings ADD COLUMN financial_year_start INTEGER NOT NULL DEFAULT 1
    CHECK (financial_year_start BETWEEN 1 AND 12);

ALTER TABLE settings ADD COLUMN tax_basis TEXT NOT NULL DEFAULT 'accrual'
    CHECK (tax_basis IN ('accrual', 'cash'));
