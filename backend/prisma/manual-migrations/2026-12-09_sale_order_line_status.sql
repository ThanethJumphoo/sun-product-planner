-- Sale order line status from Oracle (FLOW_STATUS_CODE, or CANCELLED when CANCELLED_FLAG = 'Y').
-- DELETED = the line no longer exists in Oracle. NULL = not known yet (filled by the next sync).
-- Cancelled / deleted lines are hidden from Demand Planning and skipped by MPS Auto Generate.
-- Safe to run again.
IF COL_LENGTH('erp_sale_order_lines', 'erp_line_status') IS NULL
BEGIN
  ALTER TABLE erp_sale_order_lines ADD erp_line_status NVARCHAR(30) NULL;
END
