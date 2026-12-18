-- DPS RM Transfer: mark rows created by "Auto Transfer เนื้อเหลือ" (leftover RM after allocation).
-- Auto rows are rebuilt by the system (after Auto Allocate or the button) and never overwrite
-- manual rows. Existing rows become manual (0). Safe to run more than once.

IF COL_LENGTH('dbo.dps_rm_transfers', 'is_auto_leftover') IS NULL
BEGIN
    ALTER TABLE [dbo].[dps_rm_transfers]
        ADD [is_auto_leftover] BIT NOT NULL
        CONSTRAINT [dps_rm_transfers_is_auto_leftover_df] DEFAULT 0;
END;
