/**
 * Status of a sale order line (erp_sale_order_lines.erp_line_status):
 * - Oracle FLOW_STATUS_CODE (ENTERED, BOOKED, AWAITING_SHIPPING, CLOSED, …), or CANCELLED when
 *   the line's CANCELLED_FLAG is Y;
 * - DELETED: the line no longer exists in Oracle (lines of an ENTERED order can be deleted);
 * - null: synced before the status was kept / manual or Excel orders.
 * Cancelled and deleted lines are no demand: hidden in Demand Planning, skipped by MPS.
 */
export const INACTIVE_LINE_STATUSES = ['CANCELLED', 'DELETED'];

export const isInactiveLineStatus = (status: string | null | undefined) =>
  !!status && INACTIVE_LINE_STATUSES.includes(status);

/** Prisma filter: lines that are still demand (null status included). */
export const activeLineWhere = () => ({
  OR: [
    { erpLineStatus: null },
    { erpLineStatus: { notIn: INACTIVE_LINE_STATUSES } },
  ],
});
