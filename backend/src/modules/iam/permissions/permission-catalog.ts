export interface PermissionDefinition {
  permissionCode: string;
  permissionName: string;
  moduleName: string;
  description: string;
}

export const SYSTEM_PERMISSIONS: PermissionDefinition[] = [
  { permissionCode: 'USER.VIEW', permissionName: 'View Users', moduleName: 'USER', description: 'View user list and details' },
  { permissionCode: 'USER.CREATE', permissionName: 'Create User', moduleName: 'USER', description: 'Create new users' },
  { permissionCode: 'USER.EDIT', permissionName: 'Edit User', moduleName: 'USER', description: 'Edit existing users' },
  { permissionCode: 'ROLE.VIEW', permissionName: 'View Roles', moduleName: 'ROLE', description: 'View role list and details' },
  { permissionCode: 'ROLE.CREATE', permissionName: 'Create Role', moduleName: 'ROLE', description: 'Create new roles' },
  { permissionCode: 'ROLE.EDIT', permissionName: 'Edit Role', moduleName: 'ROLE', description: 'Edit existing roles' },
  { permissionCode: 'PERMISSION.VIEW', permissionName: 'View Permissions', moduleName: 'PERMISSION', description: 'View permission list' },
  { permissionCode: 'CHICKEN_YIELD.VIEW', permissionName: 'View Chicken Yields', moduleName: 'CHICKEN_YIELD', description: 'View chicken yield master' },
  { permissionCode: 'CHICKEN_YIELD.CREATE', permissionName: 'Create Chicken Yield', moduleName: 'CHICKEN_YIELD', description: 'Create chicken yield master' },
  { permissionCode: 'CHICKEN_YIELD.EDIT', permissionName: 'Edit Chicken Yield', moduleName: 'CHICKEN_YIELD', description: 'Edit chicken yield master' },
  { permissionCode: 'CHICKEN_YIELD.STATUS_CHANGE', permissionName: 'Toggle Chicken Yield Status', moduleName: 'CHICKEN_YIELD', description: 'Activate, deactivate, or delete chicken yield master' },
  { permissionCode: 'CHICKEN_YIELD.DELETE', permissionName: 'Delete Chicken Yield', moduleName: 'CHICKEN_YIELD', description: 'Delete chicken yield master' },
  { permissionCode: 'SYSTEM_SETTING.VIEW', permissionName: 'View System Settings', moduleName: 'SYSTEM_SETTING', description: 'View system settings' },
  { permissionCode: 'SYSTEM_SETTING.EDIT', permissionName: 'Edit System Settings', moduleName: 'SYSTEM_SETTING', description: 'Edit system settings' },
  { permissionCode: 'EXTERNAL_SUPPLY.VIEW', permissionName: 'View External Supply', moduleName: 'EXTERNAL_SUPPLY', description: 'View external RM supplies' },
  { permissionCode: 'EXTERNAL_SUPPLY.EDIT', permissionName: 'Edit External Supply', moduleName: 'EXTERNAL_SUPPLY', description: 'Manage external RM supplies' },
  { permissionCode: 'MANPOWER.VIEW', permissionName: 'View Manpower', moduleName: 'MANPOWER', description: 'View manpower plans and actuals' },
  { permissionCode: 'MANPOWER.EDIT', permissionName: 'Edit Manpower', moduleName: 'MANPOWER', description: 'Manage manpower roles and records' },
  { permissionCode: 'MACHINE_CAPACITY.VIEW', permissionName: 'View Machine Capacity', moduleName: 'MACHINE_CAPACITY', description: 'View machine capacity plans and actuals' },
  { permissionCode: 'MACHINE_CAPACITY.EDIT', permissionName: 'Edit Machine Capacity', moduleName: 'MACHINE_CAPACITY', description: 'Manage machines and capacity records' },
  { permissionCode: 'CHICKEN_RECEIVING.VIEW', permissionName: 'View Chicken Receiving', moduleName: 'CHICKEN_RECEIVING', description: 'View chicken receiving records' },
  { permissionCode: 'CHICKEN_RECEIVING.EDIT', permissionName: 'Edit Chicken Receiving', moduleName: 'CHICKEN_RECEIVING', description: 'Manage chicken receiving records' },
  { permissionCode: 'ERP_SYNC.VIEW', permissionName: 'View ERP Data', moduleName: 'ERP_SYNC', description: 'View synced ERP items and sale orders' },
  { permissionCode: 'ERP_SYNC.EDIT', permissionName: 'Sync ERP Data', moduleName: 'ERP_SYNC', description: 'Trigger ERP sync jobs' },
  { permissionCode: 'SIMULATOR.VIEW', permissionName: 'View Simulator', moduleName: 'SIMULATOR', description: 'View flow boards and weight distribution' },
  { permissionCode: 'SIMULATOR.EDIT', permissionName: 'Edit Simulator', moduleName: 'SIMULATOR', description: 'Manage flow boards and weight distribution' },
  { permissionCode: 'DEMAND_PLANNING.VIEW', permissionName: 'View Demand Planning', moduleName: 'DEMAND_PLANNING', description: 'View demand plans and sales orders' },
  { permissionCode: 'DEMAND_PLANNING.EDIT', permissionName: 'Edit Demand Planning', moduleName: 'DEMAND_PLANNING', description: 'Manage demand plans and manual orders' },
  { permissionCode: 'DPS.VIEW', permissionName: 'View DPS', moduleName: 'DPS', description: 'View daily production schedule' },
  { permissionCode: 'DPS.EDIT', permissionName: 'Edit DPS', moduleName: 'DPS', description: 'Manage daily production schedule' },
  { permissionCode: 'DPS_BATCH.CREATE', permissionName: 'Create ERP Batch from DPS', moduleName: 'DPS', description: 'Open batches in Oracle EBS from DPS (not enforced yet: DPS.VIEW is enough)' },
  { permissionCode: 'MPS.VIEW', permissionName: 'View MPS', moduleName: 'MPS', description: 'View master production schedule and export' },
  { permissionCode: 'MPS.EDIT', permissionName: 'Edit MPS', moduleName: 'MPS', description: 'Generate and lock MPS plans' },
  { permissionCode: 'MACHINE_SIZING.VIEW', permissionName: 'View Machine Sizing', moduleName: 'MACHINE_SIZING', description: 'View machine sizing matrix' },
  { permissionCode: 'MACHINE_SIZING.EDIT', permissionName: 'Edit Machine Sizing', moduleName: 'MACHINE_SIZING', description: 'Manage machine sizing matrix' },
  { permissionCode: 'PRODUCT_SPEC.VIEW', permissionName: 'View Product Spec', moduleName: 'PRODUCT_SPEC', description: 'View product specifications' },
  { permissionCode: 'PRODUCT_SPEC.EDIT', permissionName: 'Edit Product Spec', moduleName: 'PRODUCT_SPEC', description: 'Manage product specifications' },
];
