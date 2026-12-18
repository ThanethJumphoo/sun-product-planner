import { useQuery } from '@tanstack/react-query';
import { format } from 'date-fns';
import api from '@/lib/api';
import type { CrossDayInfo } from '@/features/planning/utils/rmTransfers';

export interface ToridasByProduct {
  name: string;
  itemCode?: string;
  yieldPercent?: number;
  weightKg: number;
}
export interface ToridasOutputs {
  sublots: Record<string, ToridasByProduct[]>;
  day: ToridasByProduct[];
}

export function useDpsData(partName: string, currentDay: Date) {
  const dateString = format(currentDay, 'yyyy-MM-dd');

  // Fetch Supplies
  const { data: supplies = [], isLoading: isLoadingSupplies, refetch: refetchSupplies } = useQuery({
    queryKey: ['dps', partName, 'supplies', dateString],
    queryFn: async () => {
      const res = await api.get(`/api/v1/dps/${encodeURIComponent(partName)}/supplies`, {
        params: { date: dateString }
      });
      return res.data || [];
    }
  });

  // Fetch Orders
  const { data: orders = [], isLoading: isLoadingOrders, refetch: refetchOrders } = useQuery({
    queryKey: ['dps', partName, 'orders', dateString],
    queryFn: async () => {
      const res = await api.get(`/api/v1/dps/${encodeURIComponent(partName)}/orders`, {
        params: { date: dateString }
      });
      return res.data || [];
    }
  });

  // Fetch Weight Distribution
  const { data: wdMatrix = [], isLoading: isLoadingWd } = useQuery({
    queryKey: ['weight-distribution', partName],
    queryFn: async () => {
      const res = await api.get(`/api/v1/weight-distribution`, {
        params: { partName }
      });
      return res.data || [];
    }
  });

  // Fetch RM Transfers
  const { data: transfers = [], isLoading: isLoadingTransfers, refetch: refetchTransfers } = useQuery({
    queryKey: ['dps', partName, 'transfers', dateString],
    queryFn: async () => {
      const res = await api.get(`/api/v1/dps/${encodeURIComponent(partName)}/transfers`, {
        params: { date: dateString }
      });
      return res.data || [];
    }
  });

  // RM carried in from the previous production day / next production day (cross-day transfers)
  const { data: crossDay = null, refetch: refetchCrossDay } = useQuery({
    queryKey: ['dps', partName, 'transfers-cross-day', dateString],
    queryFn: async () => {
      const res = await api.get(`/api/v1/dps/${encodeURIComponent(partName)}/transfers/cross-day`, {
        params: { date: dateString }
      });
      return (res.data || null) as CrossDayInfo | null;
    }
  });

  // Toridas by-products of the day split per sublot (parent parts such as BIL; empty otherwise)
  const { data: toridasOutputs = null, refetch: refetchToridasOutputs } = useQuery({
    queryKey: ['dps', partName, 'toridas-outputs', dateString],
    queryFn: async () => {
      const res = await api.get(`/api/v1/dps/${encodeURIComponent(partName)}/toridas-outputs`, {
        params: { date: dateString }
      });
      return (res.data || null) as ToridasOutputs | null;
    }
  });

  // Fetch Product Specs for all unique items in orders
  const uniqueItemCodes = Array.from(new Set(orders.map((d: any) => d.itemCode))) as string[];
  
  const { data: specs = {}, isLoading: isLoadingSpecs } = useQuery({
    queryKey: ['product-specs', uniqueItemCodes],
    queryFn: async () => {
      if (uniqueItemCodes.length === 0) return {};
      
      const specPromises = uniqueItemCodes.map(code => 
        api.get(`/api/v1/product-spec/${encodeURIComponent(code)}`).catch(() => ({ data: null }))
      );
      const specResponses = await Promise.all(specPromises);
      
      const specMap: Record<string, any> = {};
      specResponses.forEach((res, index) => {
        if (res.data) {
          specMap[uniqueItemCodes[index]] = res.data;
        }
      });
      return specMap;
    },
    enabled: uniqueItemCodes.length > 0
  });

  // Fetch Process Locations for this part
  const { data: locationsData = { locations: [], itemLocationMap: {} } } = useQuery({
    queryKey: ['dps', partName, 'locations'],
    queryFn: async () => {
      const res = await api.get(`/api/v1/dps/${encodeURIComponent(partName)}/locations`);
      return res.data || { locations: [], itemLocationMap: {} };
    }
  });

  // Has MPS of this day changed since GLOBAL demands were picked? (D9)
  const { data: mpsSyncStatus, refetch: refetchMpsSync } = useQuery({
    queryKey: ['dps', partName, 'mps-sync-status', dateString],
    queryFn: async () => {
      const res = await api.get(`/api/v1/dps/${encodeURIComponent(partName)}/mps-sync-status`, {
        params: { date: dateString }
      });
      return res.data as { hasDemands: boolean; inSync: boolean; changes: any[] };
    }
  });

  const isLoading = isLoadingSupplies || isLoadingOrders || isLoadingWd || isLoadingTransfers || isLoadingSpecs;

  const refetchAll = () => {
    refetchSupplies();
    refetchOrders();
    refetchTransfers();
    refetchCrossDay();
    refetchToridasOutputs();
    refetchMpsSync();
  };

  return {
    supplies,
    orders,
    wdMatrix,
    transfers,
    crossDay,
    toridasOutputs,
    specs,
    locations: (locationsData.locations || []) as string[],
    itemLocationMap: (locationsData.itemLocationMap || {}) as Record<string, string>,
    mpsSyncStatus,
    isLoading,
    refetchAll
  };
}
