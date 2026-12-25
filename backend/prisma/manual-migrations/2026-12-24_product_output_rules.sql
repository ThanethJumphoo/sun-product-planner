-- Co-/By-product settings per main product (Product Spec page).
-- Only what differs from the Flow Board is stored; no row = the board values are used.
-- Used by MPS Auto Generate, DPS Auto Allocate and Generated Outputs.
-- Safe to run again.
IF OBJECT_ID('product_output_rules', 'U') IS NULL
BEGIN
  CREATE TABLE product_output_rules (
    id              INT IDENTITY(1,1) NOT NULL CONSTRAINT product_output_rules_pkey PRIMARY KEY,
    main_item_code  NVARCHAR(50)  NOT NULL,
    source_node_id  NVARCHAR(100) NOT NULL,
    rm_node_id      NVARCHAR(100) NULL,
    rm_name         NVARCHAR(100) NOT NULL,
    output_type     NVARCHAR(20)  NOT NULL,
    yield_percent   FLOAT         NULL,
    item_codes_json NVARCHAR(MAX) NULL,
    is_removed      BIT           NOT NULL CONSTRAINT product_output_rules_is_removed_df DEFAULT 0,
    created_at      DATETIME2     NOT NULL CONSTRAINT product_output_rules_created_at_df DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME2     NOT NULL
  );
  CREATE INDEX product_output_rules_main_item_code_idx ON product_output_rules (main_item_code);
END
