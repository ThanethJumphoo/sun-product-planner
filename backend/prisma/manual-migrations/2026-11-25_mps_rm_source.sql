-- External RM: mark each MPS production plan with the RM type it consumes.
-- INTERNAL = RM from own chicken supply, EXTERNAL = RM from External RM Supply.
-- Existing rows become INTERNAL. Safe to run more than once.

IF COL_LENGTH('dbo.mps_production_transactions', 'rm_source') IS NULL
BEGIN
    ALTER TABLE [dbo].[mps_production_transactions]
        ADD [rm_source] NVARCHAR(20) NOT NULL
        CONSTRAINT [mps_production_transactions_rm_source_df] DEFAULT 'INTERNAL';
END;
