import { Injectable } from '@nestjs/common';
import { startOfMonth, endOfMonth } from 'date-fns';
import prisma from '../../lib/prisma';

export interface TopbarAlert {
  id: string;
  severity: 'error' | 'warning' | 'info';
  title: string;
  description: string;
  href: string;
  count?: number;
}

@Injectable()
export class TopbarService {
  async globalSearch(q: string) {
    const query = (q || '').trim();
    if (query.length < 2) {
      return { items: [], orders: [] };
    }

    const [items, orders] = await Promise.all([
      prisma.erpItemMaster.findMany({
        where: {
          OR: [
            { erpItemCode: { contains: query } },
            { erpItemDesc: { contains: query } },
          ],
        },
        take: 6,
        orderBy: { erpItemCode: 'asc' },
        select: {
          erpItemCode: true,
          erpItemDesc: true,
          erpItemType: true,
        },
      }),
      prisma.erpSaleOrderHeader.findMany({
        where: {
          OR: [
            { erpOrderNumber: { contains: query } },
            { erpCustomerName: { contains: query } },
          ],
        },
        take: 6,
        orderBy: { erpOrderDate: 'desc' },
        select: {
          id: true,
          erpOrderNumber: true,
          erpCustomerName: true,
          erpOrderStatus: true,
          erpOrderDate: true,
        },
      }),
    ]);

    return { items, orders };
  }

  async getNotificationsSummary() {
    const now = new Date();
    const monthStart = startOfMonth(now);
    const monthEnd = endOfMonth(now);

    const [
      mpsSupplies,
      weeklyRecs,
      monthlyRecs,
      overloadedMachines,
      latestOrderSync,
      latestItemSync,
    ] = await Promise.all([
      prisma.mpsSupply.findMany({
        where: {
          planDate: { gte: monthStart, lte: monthEnd },
          supplyWeight: { gt: 0 },
        },
        select: { planDate: true },
      }),
      prisma.weeklyChickenReceiving.findMany({
        where: { receiveDate: { gte: monthStart, lte: monthEnd } },
        select: { receiveDate: true, totalCount: true },
      }),
      prisma.monthlyChickenReceiving.findMany({
        where: { receiveDate: { gte: monthStart, lte: monthEnd } },
        select: { receiveDate: true, averageWeight: true },
      }),
      prisma.dailyMachineRecord.findMany({
        where: {
          date: { gte: monthStart, lte: monthEnd },
          availableHours: { gt: 0 },
        },
        select: { requiredHours: true, availableHours: true },
      }),
      prisma.erpSaleOrderHeader.findFirst({
        orderBy: { lastSyncedAt: 'desc' },
        select: { lastSyncedAt: true },
      }),
      prisma.erpItemMaster.findFirst({
        orderBy: { lastSyncedAt: 'desc' },
        select: { lastSyncedAt: true },
      }),
    ]);

    const alerts: TopbarAlert[] = [];

    // 1. Missing Chicken Receiving on days with MPS Supply
    const receivingDates = new Set<string>();
    weeklyRecs.forEach((w) => {
      if (Number(w.totalCount || 0) > 0) {
        receivingDates.add(new Date(w.receiveDate).toISOString().slice(0, 10));
      }
    });
    monthlyRecs.forEach((m) => {
      if (Number(m.averageWeight || 0) > 0) {
        receivingDates.add(new Date(m.receiveDate).toISOString().slice(0, 10));
      }
    });

    const missingReceivingDates = new Set<string>();
    mpsSupplies.forEach((s) => {
      const dStr = new Date(s.planDate).toISOString().slice(0, 10);
      if (!receivingDates.has(dStr)) {
        missingReceivingDates.add(dStr);
      }
    });

    if (missingReceivingDates.size > 0) {
      const sampleDates = Array.from(missingReceivingDates)
        .sort()
        .slice(0, 3)
        .join(', ');
      alerts.push({
        id: 'missing-chicken-receiving',
        severity: 'warning',
        title: 'ขาดข้อมูลน้ำหนักไก่ (Chicken Receiving)',
        description: `พบ ${missingReceivingDates.size} วันในเดือนนี้ที่มี MPS Supply แต่ยังไม่มี Avg Weight (${sampleDates}${missingReceivingDates.size > 3 ? '...' : ''})`,
        href: '/chicken-receiving/weekly',
        count: missingReceivingDates.size,
      });
    }

    // 2. Machine Capacity Overload
    const overloadCount = overloadedMachines.filter(
      (r) => Number(r.requiredHours) > Number(r.availableHours),
    ).length;

    if (overloadCount > 0) {
      alerts.push({
        id: 'machine-overload',
        severity: 'error',
        title: 'กำลังการผลิตเครื่องจักรเกินขีดจำกัด',
        description: `พบ ${overloadCount} รายการในเดือนนี้ที่ชั่วโมงผลิตเกิน Available Hours`,
        href: '/machine-capacity',
        count: overloadCount,
      });
    }

    // 3. ERP Sync Freshness (> 24 hours)
    const staleThresholdMs = 24 * 60 * 60 * 1000;
    const lastOrderTime = latestOrderSync?.lastSyncedAt
      ? new Date(latestOrderSync.lastSyncedAt).getTime()
      : 0;
    const lastItemTime = latestItemSync?.lastSyncedAt
      ? new Date(latestItemSync.lastSyncedAt).getTime()
      : 0;

    if (
      !lastOrderTime ||
      now.getTime() - lastOrderTime > staleThresholdMs ||
      !lastItemTime ||
      now.getTime() - lastItemTime > staleThresholdMs
    ) {
      alerts.push({
        id: 'erp-sync-stale',
        severity: 'info',
        title: 'ข้อมูล ERP ยังไม่ได้ Sync เกิน 24 ชั่วโมง',
        description: latestOrderSync?.lastSyncedAt
          ? `Sale Orders Sync ล่าสุด: ${new Date(latestOrderSync.lastSyncedAt).toLocaleString('th-TH')}`
          : 'ยังไม่มีประวัติการ Sync ข้อมูลจาก Oracle ERP',
        href: '/erp/sale-orders',
      });
    }

    return {
      alerts,
      totalCount: alerts.length,
      lastCheckedAt: now.toISOString(),
    };
  }
}
