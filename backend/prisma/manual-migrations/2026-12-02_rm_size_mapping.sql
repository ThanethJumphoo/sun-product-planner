-- RM size mapping between a parent part and its child part (e.g. BIL 180Down -> BL 140Down).
-- RM the parent sends to the child through Toridas keeps its size via this mapping (DPS + MPS).
-- Adds part_rm_size_mappings and mps_supplies.size_breakdown. Safe to run more than once.

IF OBJECT_ID('dbo.part_rm_size_mappings', 'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[part_rm_size_mappings] (
        [id] INT NOT NULL IDENTITY(1,1),
        [parent_part_name] NVARCHAR(100) NOT NULL,
        [parent_rm_size_id] INT NOT NULL,
        [child_part_name] NVARCHAR(100) NOT NULL,
        [child_rm_size_id] INT NOT NULL,
        [created_at] DATETIME2 NOT NULL CONSTRAINT [part_rm_size_mappings_created_at_df] DEFAULT CURRENT_TIMESTAMP,
        [updated_at] DATETIME2 NOT NULL,
        CONSTRAINT [part_rm_size_mappings_pkey] PRIMARY KEY CLUSTERED ([id]),
        CONSTRAINT [part_rm_size_mappings_child_parent_size_key] UNIQUE NONCLUSTERED ([child_part_name], [parent_rm_size_id])
    );
    CREATE NONCLUSTERED INDEX [part_rm_size_mappings_parent_part_name_idx]
        ON [dbo].[part_rm_size_mappings]([parent_part_name]);
END;

-- Child part supply in MPS split by RM size (JSON: [{"partRmSizeId":1,"kg":12.5}, ...]; NULL = use Weight Distribution)
IF COL_LENGTH('dbo.mps_supplies', 'size_breakdown') IS NULL
    ALTER TABLE [dbo].[mps_supplies] ADD [size_breakdown] NVARCHAR(MAX) NULL;
