-- 0020 — how customers pay, printed on invoices, and the paper PDFs are laid out for.
--
-- Payment details are frozen onto an invoice when it is issued, like the rest of the business's
-- details. "auto" paper is US Letter for US and Canadian dollars, and A4 for everything else.

ALTER TABLE settings ADD COLUMN payment_details TEXT NOT NULL DEFAULT '';

ALTER TABLE settings ADD COLUMN paper_size TEXT NOT NULL DEFAULT 'auto'
    CHECK (paper_size IN ('auto', 'a4', 'letter'));
