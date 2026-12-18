-- DPS Auto Create Batch (open batches in Oracle EBS from DPS).
-- Adds dps_batch_requests, dps_batch_request_lines and default recipe fields on product_specs.
-- Safe to run more than once.

IF COL_LENGTH('dbo.product_specs', 'default_recipe_no') IS NULL
    ALTER TABLE [dbo].[product_specs] ADD [default_recipe_no] NVARCHAR(50) NULL;
IF COL_LENGTH('dbo.product_specs', 'default_recipe_version') IS NULL
    ALTER TABLE [dbo].[product_specs] ADD [default_recipe_version] NVARCHAR(10) NULL;

IF OBJECT_ID('dbo.dps_batch_requests', 'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[dps_batch_requests] (
        [id] NVARCHAR(1000) NOT NULL,
        [part_name] NVARCHAR(100) NOT NULL,
        [plan_date] DATE NOT NULL,
        [batch_name] NVARCHAR(100) NOT NULL,
        [status] NVARCHAR(20) NOT NULL,
        [retcode] NVARCHAR(10) NULL,
        [errbuf] NVARCHAR(MAX) NULL,
        [requested_by] INT NULL,
        [requested_by_name] NVARCHAR(100) NULL,
        [created_at] DATETIME2 NOT NULL CONSTRAINT [dps_batch_requests_created_at_df] DEFAULT CURRENT_TIMESTAMP,
        [updated_at] DATETIME2 NOT NULL,
        CONSTRAINT [dps_batch_requests_pkey] PRIMARY KEY CLUSTERED ([id]),
        CONSTRAINT [dps_batch_requests_batch_name_key] UNIQUE NONCLUSTERED ([batch_name])
    );
    CREATE NONCLUSTERED INDEX [dps_batch_requests_part_name_plan_date_idx]
        ON [dbo].[dps_batch_requests]([part_name], [plan_date]);
END;

IF OBJECT_ID('dbo.dps_batch_request_lines', 'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[dps_batch_request_lines] (
        [id] NVARCHAR(1000) NOT NULL,
        [request_id] NVARCHAR(1000) NOT NULL,
        [part_name] NVARCHAR(100) NOT NULL,
        [plan_date] DATE NOT NULL,
        [item_code] NVARCHAR(50) NOT NULL,
        [item_name] NVARCHAR(255) NULL,
        [planned_qty] DECIMAL(15,2) NOT NULL,
        [recipe_no] NVARCHAR(50) NOT NULL,
        [recipe_version] NVARCHAR(10) NOT NULL,
        [status] NVARCHAR(20) NOT NULL,
        [batch_no] NVARCHAR(50) NULL,
        [error_msg] NVARCHAR(MAX) NULL,
        [created_at] DATETIME2 NOT NULL CONSTRAINT [dps_batch_request_lines_created_at_df] DEFAULT CURRENT_TIMESTAMP,
        [updated_at] DATETIME2 NOT NULL,
        CONSTRAINT [dps_batch_request_lines_pkey] PRIMARY KEY CLUSTERED ([id]),
        CONSTRAINT [dps_batch_request_lines_request_id_fkey] FOREIGN KEY ([request_id])
            REFERENCES [dbo].[dps_batch_requests]([id]) ON DELETE CASCADE ON UPDATE CASCADE
    );
    CREATE NONCLUSTERED INDEX [dps_batch_request_lines_request_id_idx]
        ON [dbo].[dps_batch_request_lines]([request_id]);
    CREATE NONCLUSTERED INDEX [dps_batch_request_lines_part_name_plan_date_item_code_idx]
        ON [dbo].[dps_batch_request_lines]([part_name], [plan_date], [item_code]);
END;
