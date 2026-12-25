"use client";

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams } from 'next/navigation';
import { format, subDays, addDays } from 'date-fns';
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, ClipboardList, Plus, ShoppingCart, X, Package } from 'lucide-react';
import api from '@/lib/api';
import { handleApiError } from '@/utils/api-error';
import { usePermissions } from '@/hooks/usePermissions';
import { toast } from 'react-hot-toast';
import { useDpsStore } from '@/features/planning/stores/dps.store';
import { useDpsData } from '@/features/planning/api/dps.queries';
import SublotWeightDistribution from '@/features/planning/components/dps/SublotWeightDistribution';
import SublotProductionAllocation from '@/features/planning/components/dps/SublotProductionAllocation';
import SublotRmTransfer, { TransferRowInput } from '@/features/planning/components/dps/SublotRmTransfer';
import OutputsSummaryPanel from '@/features/planning/components/shared/OutputsSummaryPanel';
import { DpsHeader } from '@/features/planning/components/dps/DpsHeader';
import { DpsCalendarControls } from '@/features/planning/components/dps/DpsCalendarControls';
import { DpsGlobalOrders } from '@/features/planning/components/dps/DpsGlobalOrders';
import { DpsSupplyModal } from '@/features/planning/components/dps/DpsSupplyModal';
import { DpsDemandModal } from '@/features/planning/components/dps/DpsDemandModal';
import { DpsAutoBatch } from '@/features/planning/components/dps/DpsAutoBatch';
import { shortDate, type LeftoverResult } from '@/features/planning/utils/rmTransfers';

interface OrderLine {
  id: string;
  partName: string;
  planDate: string;
  soNumber: string;
  itemCode: string;
  itemName: string;
  itemCategory: string;
  plannedQty: number;
  allocatedRmSize: string | null;
}

export default function DPSPage() {
  const params = useParams();
  const { hasPermission } = usePermissions();
  const canEdit = hasPermission('DPS.EDIT');
  const partName = params.part as string;
  
  // Zustand Store (Client State)
  const { 
    currentDay, setCurrentDay,
    activeSublot, setActiveSublot,
    sublotAllocations, setSublotAllocations, setAllSublotAllocations,
    sublotRmTransfers, setAllSublotRmTransfers,
    dirtySublots, setSublotDirty, clearDirtySublots
  } = useDpsStore();
  const hasUnsavedAllocations = Object.keys(dirtySublots).length > 0;

  // React Query (Server State)
  const { 
    supplies: savedSupplies, 
    orders: allDemands, 
    wdMatrix, 
    transfers: savedTransfers,
    crossDay,
    toridasOutputs,
    specs: specMap,
    locations,
    itemLocationMap,
    mpsSyncStatus,
    isLoading,
    refetchAll
  } = useDpsData(partName, currentDay);

  const globalOrders = allDemands.filter((d: any) => d.sublot === 'GLOBAL');
  const [isCalculating, setIsCalculating] = useState(false);

  // Modal states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [mpsDemands, setMpsDemands] = useState<OrderLine[]>([]);
  const [activeDemandTab, setActiveDemandTab] = useState<'product' | 'coproduct' | 'byproduct'>('product');
  const [isFetchingDemands, setIsFetchingDemands] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const [isSupplyModalOpen, setIsSupplyModalOpen] = useState(false);
  const [mpsSupplies, setMpsSupplies] = useState<any[]>([]);
  const [isFetchingSupplies, setIsFetchingSupplies] = useState(false);

  // Initialize Zustand state when Server Data changes
  useEffect(() => {
    if (!isLoading) {
      // 1. Initialize Allocations
      const allocationsBySublot: Record<string, any[]> = {};
      savedSupplies.forEach((s: any) => allocationsBySublot[s.sublot] = []);

      allDemands.forEach((d: any) => {
        if (d.sublot !== 'GLOBAL') {
          if (!allocationsBySublot[d.sublot]) allocationsBySublot[d.sublot] = [];
          
          const spec = specMap[d.itemCode];
          const isMainProduct = (d.itemCategory || spec?.itemCategory || '').toLowerCase() === 'product';
          let allowedKeys: string[] = [];
          if (spec && spec.rmSizesJson) {
            try { 
              const parsed = JSON.parse(spec.rmSizesJson);
              if (Array.isArray(parsed)) {
                allowedKeys = parsed.map((item: any) => {
                  if (typeof item === 'object' && item !== null) return String(item.rmSize || '').trim();
                  return String(item).trim();
                });
              }
            } catch(e){}
          }
          
          let allSizes: any[] = [];
          if (Array.isArray(wdMatrix) && wdMatrix.length > 0) {
            allSizes = wdMatrix[0].rmSizes.map((rm: any) => rm.rmSize);
          }
          
          let availableSizes = [];
          if (!isMainProduct) {
            availableSizes = ['-'];
          } else if (allowedKeys.length === 0 || allowedKeys.includes('Unsize') || allowedKeys.includes('All')) {
            availableSizes = allSizes.map((s: any) => 
              s.minSize && s.maxSize ? `${s.minSize}-${s.maxSize}g` : s.minSize ? `>${s.minSize}g` : s.maxSize ? `<${s.maxSize}g` : 'Unsize'
            );
          } else {
            availableSizes = allSizes
              .filter((s: any) => {
                const szName = s.minSize && s.maxSize ? `${s.minSize}-${s.maxSize}` : s.minSize ? `>${s.minSize}` : s.maxSize ? `<${s.maxSize}` : 'Unsize';
                const szNameWithG = `${szName}g`;
                const idStr = s.id ? s.id.toString() : '';
                return allowedKeys.includes(idStr) || allowedKeys.includes(szName) || allowedKeys.includes(szNameWithG);
              })
              .map((s: any) => 
                s.minSize && s.maxSize ? `${s.minSize}-${s.maxSize}g` : s.minSize ? `>${s.minSize}g` : s.maxSize ? `<${s.maxSize}g` : 'Unsize'
              );
          }

          if (availableSizes.length === 0) {
            availableSizes = ['-'];
          }

          allocationsBySublot[d.sublot].push({
            id: d.id || Math.random().toString(),
            soNumber: d.soNumber,
            lineNumber: d.lineNumber || '-',
            itemCode: d.itemCode,
            itemName: d.itemName,
            itemCategory: d.itemCategory,
            shipDate: d.planDate,
            requiredQty: 0,
            plannedQty: d.plannedQty,
            rmSize: d.allocatedRmSize || availableSizes[0],
            availableRmSizes: availableSizes,
            location: d.location || itemLocationMap?.[d.itemCode] || '-',
          });
        }
      });
      
      const prevAlloc = useDpsStore.getState().sublotAllocations;
      // Keep unsaved local edits: a refetch (e.g. after saving transfers) must not overwrite them
      const currentDirty = useDpsStore.getState().dirtySublots;
      Object.keys(currentDirty).forEach((sublot) => {
        if (prevAlloc[sublot] && savedSupplies.some((s: any) => s.sublot === sublot)) {
          allocationsBySublot[sublot] = prevAlloc[sublot];
        }
      });
      // Simple deep compare to prevent infinite loop
      if (JSON.stringify(prevAlloc) !== JSON.stringify(allocationsBySublot)) {
        setAllSublotAllocations(allocationsBySublot);
      }
      
      // 2. Initialize Transfers
      const transfersBySublot: Record<string, any[]> = {};
      if (savedTransfers) {
        savedTransfers.forEach((t: any) => {
          if (!transfersBySublot[t.sublot]) transfersBySublot[t.sublot] = [];
          transfersBySublot[t.sublot].push(t);
        });
      }
      
      const prevTransfers = useDpsStore.getState().sublotRmTransfers;
      if (JSON.stringify(prevTransfers) !== JSON.stringify(transfersBySublot)) {
        setAllSublotRmTransfers(transfersBySublot);
      }
      
      // 3. Setup active sublot
      const currentStateActiveSublot = useDpsStore.getState().activeSublot;
      let currentSublot = currentStateActiveSublot;
      
      if (savedSupplies.length > 0 && !savedSupplies.find((s: any) => s.sublot === currentSublot)) {
        currentSublot = savedSupplies[0].sublot;
        if (currentSublot !== currentStateActiveSublot) {
          setActiveSublot(currentSublot);
        }
      } else if (savedSupplies.length === 0 && currentStateActiveSublot !== '') {
        setActiveSublot('');
      }
    }
  }, [allDemands, savedTransfers, savedSupplies, wdMatrix, specMap, itemLocationMap, isLoading]);

  // Same order line: SO + item, and line number when both have one ('-' = legacy row without line)
  const isSameLine = (a: any, soNumber: string, itemCode: string, lineNumber?: string) => {
    if (a.soNumber !== soNumber || a.itemCode !== itemCode) return false;
    const la = a.lineNumber || '-';
    const lb = lineNumber || '-';
    return la === '-' || lb === '-' || la === lb;
  };

  const getOrderProducedQty = (soNumber: string, itemCode: string, lineNumber?: string) => {
    let total = 0;
    // Only count sublots that still have supply; allocations of removed sublots are not real production
    const activeSublots = new Set(savedSupplies.map((s: any) => s.sublot));
    Object.entries(sublotAllocations).forEach(([sublot, allocations]) => {
      if (!activeSublots.has(sublot)) return;
      allocations.forEach(a => {
        if (isSameLine(a, soNumber, itemCode, lineNumber)) {
          total += Number(a.plannedQty || 0);
        }
      });
    });
    return total;
  };

  const handleAllocationsChange = (sublot: string, newAllocations: any[]) => {
    setIsCalculating(true);
    setSublotAllocations(sublot, newAllocations);
    setSublotDirty(sublot, true);
    setTimeout(() => {
      setIsCalculating(false);
    }, 400); // Short delay to simulate calculation/loading
  };

  const handleAllocationsSaved = (sublot: string) => {
    setSublotDirty(sublot, false);
    refetchAll();
  };

  // Ask before leaving the current day while there are unsaved allocation edits
  const confirmDiscardUnsaved = () => {
    if (!hasUnsavedAllocations) return true;
    const sublots = Object.keys(dirtySublots).join(', ');
    if (!window.confirm(`มี Allocation ที่ยังไม่ได้บันทึก (Sublot ${sublots}) ต้องการออกจากวันนี้และทิ้งการแก้ไขหรือไม่?`)) {
      return false;
    }
    clearDirtySublots();
    return true;
  };

  useEffect(() => {
    if (!hasUnsavedAllocations) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedAllocations]);

  // Sublots that would be removed by saving this supply selection and still have allocations/transfers
  const getSublotsLosingData = (nextSublots: string[]) => {
    const next = new Set(nextSublots);
    return savedSupplies
      .map((s: any) => s.sublot as string)
      .filter((sublot: string) => !next.has(sublot))
      .filter((sublot: string) =>
        (sublotAllocations[sublot] || []).length > 0 ||
        (sublotRmTransfers[sublot] || []).length > 0
      );
  };

  const warnNextDayAllocated = (date: string) => {
    const [y, m, d] = date.split('-');
    toast(
      `RM ที่ส่งไป Next Day เปลี่ยน — วันที่ ${d}/${m}/${y} มี Allocation แล้ว ควรกด Auto Allocate ของวันนั้นใหม่`,
      { icon: '⚠️', duration: 8000 },
    );
  };

  // Result of Auto Transfer (leftover RM -> next production day)
  const notifyLeftover = (leftover: LeftoverResult | null | undefined, opts: { quiet?: boolean } = {}) => {
    if (!leftover) return;
    if (leftover.nextDayHasAllocations && leftover.nextDate) {
      warnNextDayAllocated(leftover.nextDate);
      return;
    }
    if (opts.quiet) return;
    const kg = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
    if (leftover.totalKg > 0) {
      const to = leftover.nextDate ? `วันที่ ${shortDate(leftover.nextDate)}` : 'วันผลิตถัดไป (ยังไม่มี Supply)';
      const child = leftover.reservedForChildKg > 0 ? ` (กันไว้ให้ Part ลูก ${kg(leftover.reservedForChildKg)} kg)` : '';
      toast(`Auto Transfer: ส่งเนื้อเหลือ ${kg(leftover.totalKg)} kg ไป ${to}${child}`, { icon: '➡️', duration: 6000 });
    } else {
      toast('Auto Transfer: ไม่มีเนื้อเหลือส่งไปวันถัดไป', { icon: 'ℹ️' });
    }
  };

  // Parent part (e.g. BIL): RM left was sent to the DPS supply of its child parts (e.g. BL)
  const notifyChildSupplies = (
    results: Array<{ partName: string; totalKg: number; sublots: number; hasAllocations: boolean; skipped?: string; error?: string }> | undefined,
  ) => {
    for (const r of results || []) {
      if (r.error) {
        toast.error(`ส่ง RM ไป DPS ของ ${r.partName} ไม่สำเร็จ: ${r.error}`);
      } else if (r.skipped) {
        continue; // child not fed through a machine: nothing to send
      } else {
        const kg = r.totalKg.toLocaleString(undefined, { maximumFractionDigits: 2 });
        toast(
          `ส่ง RM ไป DPS ของ ${r.partName} แล้ว ${kg} kg (${r.sublots} Sublot)` +
            (r.hasAllocations ? ` — ${r.partName} มี Allocation อยู่แล้ว ควรกด Auto Allocate ของ ${r.partName} ใหม่` : ''),
          { icon: r.hasAllocations ? '⚠️' : '🔁', duration: r.hasAllocations ? 8000 : 5000 },
        );
      }
    }
  };

  const [isAutoTransferring, setIsAutoTransferring] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  // Excel of the saved DPS day (shift summary + manpower, RM per sublot, allocations, Toridas outputs)
  const handleExportExcel = async () => {
    if (hasUnsavedAllocations) {
      toast('มี Allocation ที่ยังไม่ได้บันทึก — ไฟล์จะใช้ข้อมูลที่บันทึกแล้วเท่านั้น', { icon: '⚠️' });
    }
    setIsExporting(true);
    const dateString = format(currentDay, 'yyyy-MM-dd');
    const toastId = toast.loading('กำลังสร้างไฟล์ Excel...');
    try {
      const res = await api.get(`/api/v1/dps/${encodeURIComponent(partName)}/export`, {
        params: { date: dateString },
        responseType: 'blob',
      });
      const url = window.URL.createObjectURL(
        new Blob([res.data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `DPS_${partName}_${dateString}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      toast.success('Export Excel สำเร็จ', { id: toastId });
    } catch (error) {
      console.error('DPS export error:', error);
      toast.error('Export Excel ไม่สำเร็จ', { id: toastId });
    } finally {
      setIsExporting(false);
    }
  };
  const handleAutoTransfer = async () => {
    if (hasUnsavedAllocations) {
      toast.error('มี Allocation ที่ยังไม่บันทึก กรุณาบันทึกก่อน (Auto Transfer คำนวณจากข้อมูลที่บันทึกแล้ว)');
      return;
    }
    setIsAutoTransferring(true);
    try {
      const res = await api.post(`/api/v1/dps/${encodeURIComponent(partName)}/transfers/auto-leftover`, null, {
        params: { date: format(currentDay, 'yyyy-MM-dd') }
      });
      notifyLeftover(res.data?.leftover);
      notifyChildSupplies(res.data?.childSupplies);
      refetchAll();
    } catch (error) {
      toast.error(handleApiError(error).message || 'Auto Transfer ไม่สำเร็จ');
    } finally {
      setIsAutoTransferring(false);
    }
  };

  const handleClearAutoTransfer = async () => {
    if (!window.confirm('ล้างรายการ Auto Transfer ของวันนี้? (รายการที่กรอกเองไม่ถูกลบ)')) return;
    setIsAutoTransferring(true);
    try {
      await api.delete(`/api/v1/dps/${encodeURIComponent(partName)}/transfers/auto-leftover`, {
        params: { date: format(currentDay, 'yyyy-MM-dd') }
      });
      toast.success('ล้าง Auto Transfer แล้ว');
      refetchAll();
    } catch (error) {
      toast.error(handleApiError(error).message || 'ล้าง Auto Transfer ไม่สำเร็จ');
    } finally {
      setIsAutoTransferring(false);
    }
  };

  // RM Transfer row CRUD: saved right away; source and destination (incl. the next day) change together
  const runTransferOp = async (request: () => Promise<any>, okMessage: string): Promise<boolean> => {
    setIsCalculating(true);
    try {
      const res = await request();
      const data = res.data || {};
      toast.success(okMessage);
      if (data.detachedAuto) {
        toast('รายการ Auto ของวันนั้นถูกเปลี่ยนเป็นรายการปกติแล้ว (ระบบจะไม่คำนวณทับอีก)', { icon: 'ℹ️', duration: 6000 });
      }
      const nextDay = data.nextDay as { date: string; hasAllocations: boolean } | null | undefined;
      if (nextDay?.hasAllocations) warnNextDayAllocated(nextDay.date);
      else notifyLeftover(data.leftover, { quiet: true });
      notifyChildSupplies(data.childSupplies);
      refetchAll();
      return true;
    } catch (error) {
      toast.error(handleApiError(error).message || 'บันทึก RM Transfer ไม่สำเร็จ');
      return false;
    } finally {
      setIsCalculating(false);
    }
  };

  const transfersBase = `/api/v1/dps/${encodeURIComponent(partName)}/transfers/rows`;
  const handleCreateTransfer = (row: TransferRowInput) =>
    runTransferOp(
      () => api.post(transfersBase, row, { params: { date: format(currentDay, 'yyyy-MM-dd'), sublot: activeSublot } }),
      'เพิ่ม RM Transfer แล้ว',
    );
  const handleUpdateTransfer = (id: string, row: Partial<TransferRowInput>) =>
    runTransferOp(() => api.put(`${transfersBase}/${encodeURIComponent(id)}`, row), 'แก้ไข RM Transfer แล้ว');
  const handleDeleteTransfer = (id: string) =>
    runTransferOp(() => api.delete(`${transfersBase}/${encodeURIComponent(id)}`), 'ลบ RM Transfer แล้ว');

  const openDemandModal = async () => {
    setIsModalOpen(true);
    setIsFetchingDemands(true);
    try {
      const dateString = format(currentDay, 'yyyy-MM-dd');
      const [response] = await Promise.all([
        api.get(`/api/v1/dps/${encodeURIComponent(partName)}/mps-demands`, {
          params: { date: dateString }
        }),
        new Promise(resolve => setTimeout(resolve, 500))
      ]);
      const demands = response.data || [];
      setMpsDemands(demands);
      
      // Default to product tab
      setActiveDemandTab('product');
    } catch (error) {
      console.error(error);
      toast.error('Failed to fetch MPS demands');
    } finally {
      setIsFetchingDemands(false);
    }
  };

  const openSupplyModal = async () => {
    setIsSupplyModalOpen(true);
    setIsFetchingSupplies(true);
    try {
      const dateString = format(currentDay, 'yyyy-MM-dd');
      const [response] = await Promise.all([
        api.get(`/api/v1/dps/${encodeURIComponent(partName)}/mps-supplies`, {
          params: { date: dateString }
        }),
        new Promise(resolve => setTimeout(resolve, 500))
      ]);
      const supplies = response.data || [];
      setMpsSupplies(supplies);
      if (supplies.some((s: any) => s.missingAvgWeight)) {
        toast.error('ไม่มีน้ำหนักไก่เฉลี่ยของ Sublot ต้นทาง จึงคำนวณผ่านเครื่อง Toridas ไม่ได้ (RM = 0)');
      }
    } catch (error) {
      console.error(error);
      toast.error(handleApiError(error).message || 'Failed to fetch MPS supplies');
    } finally {
      setIsFetchingSupplies(false);
    }
  };

  const handleConfirmDemands = async (selectedData: any[]) => {
    setIsSaving(true);
    try {
      if (selectedData.length === 0) {
        toast.error("No demands selected");
        return;
      }
      
      const dateString = format(currentDay, 'yyyy-MM-dd');
      await api.post(`/api/v1/dps/${encodeURIComponent(partName)}/demands`, selectedData, {
        params: { date: dateString, sublot: 'GLOBAL' } // Global sublot for daily demands
      });
      toast.success('Demands saved successfully!');
      setIsModalOpen(false);
      refetchAll();
    } catch (error) {
      console.error(error);
      toast.error('Failed to save demands');
    } finally {
      setIsSaving(false);
    }
  };

  const handleClearDemands = async () => {
    if (!confirm(`คุณแน่ใจหรือไม่ว่าต้องการล้าง Production Demands ทั้งหมดของวันที่ ${format(currentDay, 'dd/MM/yyyy')}?`)) {
      return;
    }
    setIsSaving(true);
    try {
      const dateString = format(currentDay, 'yyyy-MM-dd');
      await api.delete(`/api/v1/dps/${encodeURIComponent(partName)}/demands`, {
        params: { date: dateString }
      });
      toast.success('Production Demands cleared successfully');
      setIsModalOpen(false);
      refetchAll();
    } catch (error: any) {
      console.error(error);
      toast.error(`Failed to clear demands: ${error.message || 'Unknown error'}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmSupplies = async (selectedData: any[]) => {
    setIsSaving(true);
    try {
      if (selectedData.length === 0) {
        toast.error("No supplies selected");
        return;
      }

      const losing = getSublotsLosingData(selectedData.map((s: any) => s.sublot || 'Unknown'));
      if (losing.length > 0 && !window.confirm(
        `Sublot ${losing.join(', ')} จะถูกนำออก และ Allocation / RM Transfer ของ Sublot เหล่านี้จะถูกลบด้วย ต้องการดำเนินการต่อหรือไม่?`
      )) {
        return;
      }

      const dateString = format(currentDay, 'yyyy-MM-dd');
      await api.post(`/api/v1/dps/${encodeURIComponent(partName)}/supplies`, selectedData, {
        params: { date: dateString }
      });
      const keptSublots = new Set(selectedData.map((s: any) => s.sublot || 'Unknown'));
      Object.keys(dirtySublots).forEach((sublot) => {
        if (!keptSublots.has(sublot)) setSublotDirty(sublot, false);
      });
      toast.success('Supplies saved successfully!');
      setIsSupplyModalOpen(false);
      refetchAll();
    } catch (error) {
      console.error(error);
      toast.error('Failed to save supplies');
    } finally {
      setIsSaving(false);
    }
  };

  const handleClearSupplies = async () => {
    if (!confirm(`คุณแน่ใจหรือไม่ว่าต้องการล้างข้อมูล Supply ของวันที่ ${format(currentDay, 'dd/MM/yyyy')}?\nAllocation และ RM Transfer ของทุก Sublot ในวันนี้จะถูกลบด้วย`)) {
      return;
    }
    setIsSaving(true);
    try {
      const dateString = format(currentDay, 'yyyy-MM-dd');
      await api.post(`/api/v1/dps/${encodeURIComponent(partName)}/supplies`, [], {
        params: { date: dateString }
      });
      clearDirtySublots();
      toast.success('Supply cleared successfully');
      setIsSupplyModalOpen(false);
      refetchAll();
    } catch (error) {
      console.error(error);
      toast.error('Failed to clear supply');
    } finally {
      setIsSaving(false);
    }
  };

  // Auto allocation runs on the backend with the same Product Spec rules as MPS
  // (RM size priority, size-specific yield, batch rounding, I-Cut capacity).
  // Current allocations (including unsaved edits) are sent so they are kept.
  const handleAutoAllocate = async () => {
    if (savedSupplies.length === 0) {
      toast.error('No sublots available for allocation');
      return;
    }

    setIsCalculating(true);
    try {
      const dateString = format(currentDay, 'yyyy-MM-dd');
      const activeSublots = new Set(savedSupplies.map((s: any) => s.sublot));
      const allocations: Record<string, any[]> = {};
      Object.entries(sublotAllocations).forEach(([sublot, rows]) => {
        if (!activeSublots.has(sublot)) return;
        allocations[sublot] = rows.map((a: any) => ({
          soNumber: a.soNumber,
          lineNumber: a.lineNumber || '-',
          itemCode: a.itemCode,
          itemName: a.itemName,
          itemCategory: a.itemCategory || 'product',
          plannedQty: Number(a.plannedQty) || 0,
          rmSize: a.rmSize,
        }));
      });

      // Current RM transfers (may include unsaved rows) so allocation uses the same RM as the screen
      const transfers: Record<string, any[]> = {};
      Object.entries(sublotRmTransfers).forEach(([sublot, rows]) => {
        if (!activeSublots.has(sublot)) return;
        transfers[sublot] = (rows || [])
          .filter((t: any) => !t.isAuto && !t.autoLeftover)
          .map((t: any) => ({ type: t.type, rmSize: t.rmSize, qty: Number(t.qty) || 0, sourceDest: t.sourceDest }));
      });

      const res = await api.post(
        `/api/v1/dps/${encodeURIComponent(partName)}/auto-allocate`,
        { allocations, transfers },
        { params: { date: dateString } },
      );
      // Existing (including unsaved) rows were included, so everything is saved now
      clearDirtySublots();
      const missingExt: string[] = res.data?.missingExternalSublots || [];
      if (missingExt.length > 0) {
        toast(
          `ไม่พบ External RM ต้นทางของ ${missingExt.join(', ')} (ถูกแก้ไข/ลบไปแล้ว) จึงไม่ได้นำมาจัดสรร — กรุณาสร้าง Supply ของวันนี้ใหม่`,
          { icon: '⚠️', duration: 8000 },
        );
      }
      const shortages = res.data?.shortages || [];
      if (shortages.length > 0) {
        const totalShort = shortages.reduce((sum: number, s: any) => sum + Number(s.shortQty || 0), 0);
        toast(
          `จัดสรรแล้ว แต่ RM/เวลา I-Cut/Co-By product ไม่พอ ${shortages.length} รายการ (ขาดรวม ${totalShort.toLocaleString(undefined, { maximumFractionDigits: 2 })} kg) — ดูยอดคงเหลือในตาราง Production Demands`,
          { icon: '⚠️', duration: 6000 },
        );
      } else {
        toast.success('Auto allocation completed successfully!');
      }
      notifyLeftover(res.data?.leftover);
      notifyChildSupplies(res.data?.childSupplies);
      refetchAll();
    } catch (error) {
      console.error(error);
      toast.error(handleApiError(error).message || 'Failed to auto allocate demands');
    } finally {
      setIsCalculating(false);
    }
  };

  const handleClearAllocate = async () => {
    if (savedSupplies.length === 0) {
      toast.error('No sublots to clear');
      return;
    }
    
    if (!window.confirm('Are you sure you want to clear all allocations for today? This cannot be undone.')) {
      return;
    }
    
    setIsCalculating(true);
    try {
      const dateString = format(currentDay, 'yyyy-MM-dd');
      // Remove the automatic leftover transfers first, otherwise each sublot save would
      // rebuild them (and send the whole day's RM to the next day)
      await api.delete(`/api/v1/dps/${encodeURIComponent(partName)}/transfers/auto-leftover`, {
        params: { date: dateString }
      });

      const promises = savedSupplies.map((s: any) =>
        api.post(`/api/v1/dps/${encodeURIComponent(partName)}/demands`, [], {
          params: { date: dateString, sublot: s.sublot }
        })
      );
      
      await Promise.all(promises);
      clearDirtySublots();
      toast.success('All sublot allocations cleared successfully!');
      refetchAll();
    } catch (error) {
      console.error(error);
      toast.error('Failed to clear allocations');
    } finally {
      setIsCalculating(false);
    }
  };

  const changeDay = (date: Date) => {
    if (!confirmDiscardUnsaved()) return;
    setCurrentDay(date);
  };
  const prevDay = () => changeDay(subDays(currentDay, 1));
  const nextDay = () => changeDay(addDays(currentDay, 1));
  const goToToday = () => changeDay(new Date());

  return (
    <div className="p-6 flex flex-col bg-slate-50/50 relative min-h-full">
      <DpsHeader 
        partName={partName} 
        openSupplyModal={openSupplyModal} 
        openDemandModal={openDemandModal} 
        onExport={handleExportExcel}
        isExporting={isExporting}
      />

      {/* Calendar Controls */}
      <DpsCalendarControls 
        currentDay={currentDay}
        prevDay={prevDay}
        nextDay={nextDay}
        goToToday={goToToday}
        onSelectDate={changeDay}
        onAutoAllocate={canEdit ? handleAutoAllocate : undefined}
        onClearAllocate={canEdit ? handleClearAllocate : undefined}
      />

      {!canEdit && (
        <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
          คุณมีสิทธิ์ดูอย่างเดียว (ไม่มีสิทธิ์ DPS.EDIT) จึงแก้ไขหรือบันทึกข้อมูล DPS ไม่ได้
        </div>
      )}

      {/* Content */}
      <div className="flex-1 bg-white border border-slate-200 rounded-b-xl flex flex-col overflow-hidden">
        {isLoading ? (
          <div className="flex-1 flex items-center justify-center h-full min-h-[400px]">
            <div className="flex flex-col items-center justify-center bg-white p-8 rounded-2xl shadow-sm border border-slate-200 min-w-[300px]">
              <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-primary mb-4"></div>
              <p className="text-slate-500 font-medium">Loading schedule data...</p>
            </div>
          </div>
        ) : (
          <>
            {/* Global Orders Table (Production Demands) */}
            {mpsSyncStatus?.hasDemands && !mpsSyncStatus.inSync && (
              <div className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
                <div className="text-sm text-amber-800">
                  <p className="font-semibold">
                    MPS ของวันนี้เปลี่ยนไปหลังจากเลือก Production Demands ({mpsSyncStatus.changes.length} รายการ)
                  </p>
                  <p className="mt-0.5 text-xs text-amber-700">
                    {mpsSyncStatus.changes.slice(0, 3).map((c: any) =>
                      `${c.soNumber}${c.lineNumber && c.lineNumber !== '-' ? `/${c.lineNumber}` : ''} ${c.itemCode}: ${
                        c.type === 'NEW_IN_MPS' ? 'เพิ่มใน MPS' : c.type === 'REMOVED_FROM_MPS' ? 'ไม่มีใน MPS แล้ว' : `${c.dpsQty.toLocaleString()} → ${c.mpsQty.toLocaleString()} kg`
                      }`
                    ).join(' · ')}
                    {mpsSyncStatus.changes.length > 3 ? ' · …' : ''}
                  </p>
                </div>
                {canEdit && <button
                  onClick={openDemandModal}
                  className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100"
                >
                  ดึง Demand จาก MPS ใหม่
                </button>}
              </div>
            )}

            <DpsGlobalOrders
              globalOrders={globalOrders}
              getOrderProducedQty={getOrderProducedQty}
              openDemandModal={openDemandModal}
            />

            {/* Auto Create Batch (Oracle EBS) for the whole day: same place on every Part, under Production Demands */}
            <div className="px-4 pb-4 border-b border-slate-200 shrink-0 [&>div]:mt-4">
              <DpsAutoBatch
                key={`${partName}-${format(currentDay, 'yyyy-MM-dd')}`}
                partName={partName}
                currentDay={currentDay}
                savedOrders={allDemands}
                hasUnsavedChanges={hasUnsavedAllocations}
                canSend={true}
              />
            </div>

        {/* Sublot Tabs */}
        {savedSupplies.length > 0 && (
          <div className="bg-slate-50 border-b border-slate-200 flex overflow-x-auto px-4 pt-2 shrink-0">
            {savedSupplies.map((supply: any) => (
              <button
                key={supply.id}
                onClick={() => setActiveSublot(supply.sublot)}
                className={`px-6 py-3 font-medium text-sm rounded-t-lg transition-colors border-b-2 whitespace-nowrap ${
                  activeSublot === supply.sublot
                    ? 'bg-white text-primary border-primary'
                    : 'text-slate-600 border-transparent hover:text-slate-800 hover:bg-slate-100'
                }`}
              >
                Sublot: {supply.sublot}
                {supply.shift && (
                  <span className="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-600 align-middle">
                    กะ {supply.shift}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        <div className="flex-1 p-4 flex flex-col gap-6 overflow-y-auto">
          {savedSupplies.length === 0 ? (
            <div className="flex flex-col justify-center items-center h-40 text-slate-500">
              <Package className="w-12 h-12 text-slate-300 mb-2" />
              <p>No supplies selected. Click "Supply" to load chicken receiving data.</p>
            </div>
          ) : (
            <>
              {/* Orders Table */}

              {/* Supply Details & Weight Distribution */}
              {savedSupplies.find((s: any) => s.sublot === activeSublot) && (
                <div className="flex flex-col gap-4 mt-4">
                    <div className="bg-blue-50/50 border border-blue-100 rounded-xl p-4 flex flex-wrap gap-6 items-center w-full">
                      <div className="flex items-center gap-3">
                        <div className="p-2 bg-blue-100 text-blue-700 rounded-lg">
                          <Package size={20} />
                        </div>
                        <div>
                          <p className="text-sm font-medium text-blue-900">Sublot {activeSublot} Supply</p>
                          <p className="text-xs text-blue-700 mt-0.5">
                            Chicken Receiving Data
                            {(() => {
                              const s = savedSupplies.find((x: any) => x.sublot === activeSublot);
                              return s?.shift ? ` · กะ ${s.shift}` : '';
                            })()}
                          </p>
                          {savedSupplies.find((x: any) => x.sublot === activeSublot)?.farmName && (
                            <p className="text-[11px] text-slate-500 mt-0.5 max-w-[320px] truncate" title={savedSupplies.find((x: any) => x.sublot === activeSublot)?.farmName}>
                              {savedSupplies.find((x: any) => x.sublot === activeSublot)?.farmName}
                            </p>
                          )}
                        </div>
                      </div>
                      
                      <div className="h-10 w-px bg-blue-200 hidden sm:block"></div>
                      
                      <div className="flex gap-8">
                        <div>
                          <p className="text-xs text-slate-500 font-medium">Birds (Count)</p>
                          <p className="text-lg font-bold text-slate-800">{Number(savedSupplies.find((s: any) => s.sublot === activeSublot)?.count || 0).toLocaleString()}</p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500 font-medium">Avg Weight (Kg)</p>
                          <p className="text-lg font-bold text-slate-800">{Number(savedSupplies.find((s: any) => s.sublot === activeSublot)?.avgWeight || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500 font-medium">RM Weight (Kg)</p>
                          <p className="text-lg font-bold text-slate-800">{Number(savedSupplies.find((s: any) => s.sublot === activeSublot)?.totalWeight || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</p>
                        </div>
                      </div>
                    </div>

                  {/* Weight Distribution & Generated Outputs (same row) */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start relative">
                    {isCalculating && (
                      <div className="absolute inset-0 z-10 bg-white/60 backdrop-blur-[1px] flex flex-col items-center justify-center rounded-xl transition-all duration-200">
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mb-2"></div>
                        <span className="text-sm font-medium text-primary">Calculating...</span>
                      </div>
                    )}
                    <SublotWeightDistribution 
                      partName={partName}
                      sublot={activeSublot}
                      avgWeight={Number(savedSupplies.find((s: any) => s.sublot === activeSublot)?.avgWeight || 0)}
                      totalWeight={Number(savedSupplies.find((s: any) => s.sublot === activeSublot)?.totalWeight || 0)}
                      allocations={sublotAllocations[activeSublot] || []}
                      transfers={sublotRmTransfers[activeSublot] || []}
                      allTransfers={sublotRmTransfers}
                      allSublots={savedSupplies.map((s: any) => s.sublot)}
                      crossDay={crossDay}
                      wdMatrix={wdMatrix}
                      sizeBreakdown={savedSupplies.find((s: any) => s.sublot === activeSublot)?.sizeBreakdown ?? null}
                      specs={specMap}
                    />

                    <OutputsSummaryPanel 
                      selectedDate={currentDay}
                      partName={partName}
                      dailyPlans={sublotAllocations[activeSublot] || []}
                      specs={specMap}
                      toridasByProducts={toridasOutputs ? (toridasOutputs.sublots[activeSublot] || []) : null}
                    />
                  </div>

                  <SublotRmTransfer
                    sublot={activeSublot}
                    allSublots={savedSupplies.map((s: any) => s.sublot)}
                    transfers={sublotRmTransfers[activeSublot] || []}
                    allTransfers={sublotRmTransfers}
                    crossDay={crossDay}
                    planDate={format(currentDay, 'yyyy-MM-dd')}
                    onAutoTransfer={handleAutoTransfer}
                    onClearAutoTransfer={handleClearAutoTransfer}
                    isAutoTransferring={isAutoTransferring}
                    hasAutoTransfers={Object.values(sublotRmTransfers).some((rows: any[]) => (rows || []).some((t: any) => t.autoLeftover))}
                    onCreate={handleCreateTransfer}
                    onUpdate={handleUpdateTransfer}
                    onDelete={handleDeleteTransfer}
                    isBusy={isCalculating}
                    readOnly={!canEdit}
                  />
                </div>
              )}

              {/* Schedule Details / Production Allocation */}
              {savedSupplies.find((s: any) => s.sublot === activeSublot) && (
                <div className="relative mt-4">
                  {isCalculating && (
                    <div className="absolute inset-0 z-10 bg-white/60 backdrop-blur-[1px] flex flex-col items-center justify-center rounded-xl transition-all duration-200">
                      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mb-2"></div>
                      <span className="text-sm font-medium text-primary">Updating schedule...</span>
                    </div>
                  )}
                  <SublotProductionAllocation 
                    key={activeSublot}
                    partName={partName}
                    sublot={activeSublot}
                    currentDate={currentDay}
                    orders={globalOrders.map((o: any) => {
                      const producedQty = getOrderProducedQty(o.soNumber, o.itemCode, o.lineNumber);
                      const remainingQty = Math.max(0, Number(o.plannedQty) - producedQty);
                      return { ...o, remainingQty, location: o.location || itemLocationMap?.[o.itemCode] || '-' };
                    })}
                    allocations={sublotAllocations[activeSublot] || []}
                    onAllocationsChange={(newAllocations) => handleAllocationsChange(activeSublot, newAllocations)}
                    onSaved={() => handleAllocationsSaved(activeSublot)}
                    specs={specMap}
                    locations={locations}
                    itemLocationMap={itemLocationMap}
                    readOnly={!canEdit}
                  />
                </div>
              )}
            </>
          )}

        </div>
        </>
        )}
      </div>

      <DpsDemandModal 
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        currentDay={currentDay}
        partName={partName}
        mpsDemands={mpsDemands}
        isFetchingDemands={isFetchingDemands}
        onConfirm={handleConfirmDemands}
        onClear={canEdit ? handleClearDemands : undefined}
        isSaving={isSaving}
        readOnly={!canEdit}
        activeDemandTab={activeDemandTab}
        setActiveDemandTab={setActiveDemandTab}
      />

      <DpsSupplyModal
        isOpen={isSupplyModalOpen}
        onClose={() => setIsSupplyModalOpen(false)}
        currentDay={currentDay}
        mpsSupplies={mpsSupplies}
        isFetchingSupplies={isFetchingSupplies}
        onConfirm={handleConfirmSupplies}
        onClear={canEdit ? handleClearSupplies : undefined}
        isSaving={isSaving}
        readOnly={!canEdit}
      />
    </div>
  );
}
