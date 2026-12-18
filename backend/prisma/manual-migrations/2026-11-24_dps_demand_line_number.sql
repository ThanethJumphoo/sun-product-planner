-- DPS D8: add line_number to dps_demand_transactions and include it in the unique key.
-- Equivalent to what `npx prisma db push` does for the schema change in schema.prisma.
-- Existing rows get line_number = '-' (legacy, matched by SO + item).
-- Safe to run more than once.

BEGIN TRANSACTION;

IF COL_LENGTH('dbo.dps_demand_transactions', 'line_number') IS NULL
BEGIN
    ALTER TABLE [dbo].[dps_demand_transactions]
        ADD [line_number] NVARCHAR(50) NOT NULL
        CONSTRAINT [dps_demand_transactions_line_number_df] DEFAULT '-';
END;

-- Drop the old unique key (part, date, so, item, sublot, split) whatever its name is
DECLARE @oldKey SYSNAME;
SELECT TOP 1 @oldKey = kc.name
FROM sys.key_constraints kc
WHERE kc.parent_object_id = OBJECT_ID('dbo.dps_demand_transactions')
  AND kc.type = 'UQ'
  AND NOT EXISTS (
      SELECT 1 FROM sys.index_columns ic
      JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      WHERE ic.object_id = kc.parent_object_id AND ic.index_id = kc.unique_index_id
        AND c.name = 'line_number'
  );
IF @oldKey IS NOT NULL
    EXEC('ALTER TABLE [dbo].[dps_demand_transactions] DROP CONSTRAINT [' + @oldKey + ']');

IF NOT EXISTS (
    SELECT 1 FROM sys.key_constraints
    WHERE name = 'dps_demand_transactions_part_name_plan_date_so_number_line_number_item_code_sublot_split_index_key'
)
BEGIN
    ALTER TABLE [dbo].[dps_demand_transactions]
        ADD CONSTRAINT [dps_demand_transactions_part_name_plan_date_so_number_line_number_item_code_sublot_split_index_key]
        UNIQUE NONCLUSTERED ([part_name], [plan_date], [so_number], [line_number], [item_code], [sublot], [split_index]);
END;

COMMIT TRANSACTION;
