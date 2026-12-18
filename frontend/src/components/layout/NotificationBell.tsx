"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Bell,
  AlertTriangle,
  AlertCircle,
  Info,
  CheckCircle2,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import api from "@/lib/api";
import { useAuthStore } from "@/store/auth";

interface TopbarAlert {
  id: string;
  severity: "error" | "warning" | "info";
  title: string;
  description: string;
  href: string;
  count?: number;
}

const READ_STORAGE_KEY = "topbar_read_alerts";

export function NotificationBell() {
  const router = useRouter();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [open, setOpen] = useState(false);
  const [alerts, setAlerts] = useState<TopbarAlert[]>([]);
  const [readIds, setReadIds] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      try {
        const raw = localStorage.getItem(READ_STORAGE_KEY);
        if (raw) setReadIds(JSON.parse(raw));
      } catch {}
    }
  }, []);

  const fetchAlerts = useCallback(async () => {
    if (!isAuthenticated) return;
    setIsLoading(true);
    try {
      const res = await api.get("/api/v1/notifications/summary");
      setAlerts(Array.isArray(res.data?.alerts) ? res.data.alerts : []);
    } catch {
      // Silently ignore if network temporarily unavailable
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    fetchAlerts();
  }, [fetchAlerts]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const unreadCount = alerts.filter((a) => !readIds.includes(a.id)).length;

  const markAllRead = () => {
    const ids = alerts.map((a) => a.id);
    setReadIds(ids);
    if (typeof window !== "undefined") {
      localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(ids));
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <Button
        variant="ghost"
        size="icon"
        className="relative"
        onClick={() => setOpen((prev) => !prev)}
        title="Notifications"
      >
        <Bell className="w-5 h-5" />
        {unreadCount > 0 && (
          <span className="absolute top-1.5 right-1.5 min-w-[16px] h-4 px-1 bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center">
            {unreadCount}
          </span>
        )}
      </Button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-xl border border-border bg-card shadow-lg z-50 overflow-hidden">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <span className="text-sm font-semibold text-foreground">
              System & Planning Alerts
            </span>
            <div className="flex items-center gap-2">
              {alerts.length > 0 && unreadCount > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  className="text-xs text-primary hover:underline"
                >
                  Mark read
                </button>
              )}
              <button
                type="button"
                onClick={fetchAlerts}
                className="p-1 rounded hover:bg-muted text-muted-foreground"
                title="Refresh alerts"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`}
                />
              </button>
            </div>
          </div>

          <div className="max-h-80 overflow-y-auto divide-y divide-border">
            {alerts.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <CheckCircle2 className="w-8 h-8 text-green-500 mx-auto mb-2" />
                <p className="text-sm font-medium text-foreground">
                  All systems normal
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  ไม่พบรายการแจ้งเตือนผิดปกติในเดือนนี้
                </p>
              </div>
            ) : (
              alerts.map((alert) => {
                const Icon =
                  alert.severity === "error"
                    ? AlertCircle
                    : alert.severity === "warning"
                      ? AlertTriangle
                      : Info;
                const iconColor =
                  alert.severity === "error"
                    ? "text-red-500"
                    : alert.severity === "warning"
                      ? "text-amber-500"
                      : "text-blue-500";
                const isUnread = !readIds.includes(alert.id);

                return (
                  <button
                    key={alert.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      router.push(alert.href);
                    }}
                    className={`w-full flex items-start gap-3 px-4 py-3 text-left hover:bg-muted/50 transition-colors ${
                      isUnread ? "bg-primary/5" : ""
                    }`}
                  >
                    <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconColor}`} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-foreground">
                        {alert.title}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                        {alert.description}
                      </p>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
