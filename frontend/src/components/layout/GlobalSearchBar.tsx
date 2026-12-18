"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search, FileText, Package, Compass, Loader2 } from "lucide-react";
import api from "@/lib/api";
import { useDebounce } from "@/hooks/useDebounce";
import { useAuthStore } from "@/store/auth";

interface SearchResultItem {
  id: string;
  category: "Page" | "Item" | "Sale Order";
  label: string;
  sublabel?: string;
  href: string;
}

const STATIC_PAGES: SearchResultItem[] = [
  { id: "p-dash", category: "Page", label: "Dashboard", href: "/" },
  { id: "p-so", category: "Page", label: "Sale Orders", href: "/sale-orders" },
  { id: "p-dp", category: "Page", label: "Demand Planning", href: "/demand-planning" },
  { id: "p-ext", category: "Page", label: "External RM Supply", href: "/external-supply" },
  { id: "p-rec-m", category: "Page", label: "Chicken Receiving (Monthly)", href: "/chicken-receiving/monthly" },
  { id: "p-rec-w", category: "Page", label: "Chicken Receiving (Weekly)", href: "/chicken-receiving/weekly" },
  { id: "p-rec-d", category: "Page", label: "Chicken Receiving (Daily)", href: "/chicken-receiving/daily" },
  { id: "p-mp", category: "Page", label: "Manpower Planning", href: "/manpower-planning" },
  { id: "p-mc", category: "Page", label: "Machine Capacity", href: "/machine-capacity" },
  { id: "p-spec", category: "Page", label: "Product Spec", href: "/product-spec" },
  { id: "p-flow", category: "Page", label: "Production Flow", href: "/production-flow" },
  { id: "p-wd", category: "Page", label: "Weight Distribution", href: "/weight-distribution" },
  { id: "p-mach", category: "Page", label: "Machine Sizing", href: "/machine" },
  { id: "p-erp-i", category: "Page", label: "ERP Item Master", href: "/erp/item-master" },
  { id: "p-erp-s", category: "Page", label: "ERP Sale Orders", href: "/erp/sale-orders" },
  { id: "p-users", category: "Page", label: "Users (IAM)", href: "/iam/users" },
  { id: "p-roles", category: "Page", label: "Roles (IAM)", href: "/iam/roles" },
  { id: "p-perms", category: "Page", label: "Permissions (IAM)", href: "/iam/permissions" },
  { id: "p-set", category: "Page", label: "Settings", href: "/settings" },
];

export function GlobalSearchBar() {
  const router = useRouter();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dynamicPages, setDynamicPages] = useState<SearchResultItem[]>([]);
  const [apiResults, setApiResults] = useState<SearchResultItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const debouncedQuery = useDebounce(query, 300);

  // Load dynamic planning parts once for instant navigation
  useEffect(() => {
    if (!isAuthenticated) return;
    api
      .get("/api/v1/simulator/boards/menu")
      .then((res) => {
        if (Array.isArray(res.data)) {
          const pages: SearchResultItem[] = res.data.flatMap((part: any) => [
            {
              id: `mps-${part.name}`,
              category: "Page",
              label: `MPS - ${part.name}`,
              sublabel: "Master Production Schedule",
              href: `/planning/${encodeURIComponent(part.name)}/mps`,
            },
            {
              id: `dps-${part.name}`,
              category: "Page",
              label: `DPS - ${part.name}`,
              sublabel: "Daily Production Schedule",
              href: `/planning/${encodeURIComponent(part.name)}/dps`,
            },
          ]);
          setDynamicPages(pages);
        }
      })
      .catch(() => {});
  }, [isAuthenticated]);

  // Ctrl+K / Cmd+K shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Click outside to close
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

  // Backend search for items & sale orders
  useEffect(() => {
    const trimmed = debouncedQuery.trim();
    if (trimmed.length < 2) {
      setApiResults([]);
      setIsSearching(false);
      return;
    }

    let cancelled = false;
    setIsSearching(true);
    api
      .get("/api/v1/search", { params: { q: trimmed } })
      .then((res) => {
        if (cancelled) return;
        const items: SearchResultItem[] = (res.data?.items || []).map(
          (it: any) => ({
            id: `item-${it.erpItemCode}`,
            category: "Item",
            label: it.erpItemCode,
            sublabel: it.erpItemDesc,
            href: `/product-spec`,
          })
        );
        const orders: SearchResultItem[] = (res.data?.orders || []).map(
          (so: any) => ({
            id: `so-${so.id}`,
            category: "Sale Order",
            label: so.erpOrderNumber,
            sublabel: `${so.erpCustomerName} (${so.erpOrderStatus})`,
            href: `/sale-orders/${so.id}`,
          })
        );
        setApiResults([...items, ...orders]);
      })
      .catch(() => {
        if (!cancelled) setApiResults([]);
      })
      .finally(() => {
        if (!cancelled) setIsSearching(false);
      });

    return () => {
      cancelled = true;
    };
  }, [debouncedQuery]);

  const pageMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const allPages = [...dynamicPages, ...STATIC_PAGES];
    if (!q) return allPages.slice(0, 6);
    return allPages
      .filter(
        (p) =>
          p.label.toLowerCase().includes(q) ||
          (p.sublabel && p.sublabel.toLowerCase().includes(q))
      )
      .slice(0, 6);
  }, [query, dynamicPages]);

  const combinedResults = useMemo(
    () => [...pageMatches, ...apiResults],
    [pageMatches, apiResults]
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [combinedResults.length, query]);

  const navigateTo = (item: SearchResultItem) => {
    setOpen(false);
    setQuery("");
    router.push(item.href);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (!open || combinedResults.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % combinedResults.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex(
        (prev) => (prev - 1 + combinedResults.length) % combinedResults.length
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosen = combinedResults[activeIndex];
      if (chosen) navigateTo(chosen);
    }
  };

  return (
    <div ref={containerRef} className="relative hidden md:block">
      <div className="relative">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={handleInputKeyDown}
          placeholder="Search pages, SO, items... (Ctrl+K)"
          className="h-9 w-72 lg:w-80 rounded-md border border-border bg-background pl-9 pr-10 text-sm focus:outline-none focus:ring-2 focus:ring-primary/50"
        />
        {isSearching && (
          <Loader2 className="w-3.5 h-3.5 animate-spin absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
        )}
      </div>

      {open && (
        <div className="absolute left-0 mt-2 w-96 max-h-96 overflow-y-auto rounded-xl border border-border bg-card shadow-lg py-1.5 z-50">
          {combinedResults.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">
              ไม่พบข้อมูลที่ตรงกับ &ldquo;{query}&rdquo;
            </div>
          ) : (
            combinedResults.map((item, idx) => {
              const Icon =
                item.category === "Page"
                  ? Compass
                  : item.category === "Item"
                    ? Package
                    : FileText;
              const isActive = idx === activeIndex;

              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => navigateTo(item)}
                  className={`w-full flex items-center justify-between gap-3 px-3.5 py-2 text-left transition-colors ${
                    isActive ? "bg-muted/80" : "hover:bg-muted/40"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 text-primary shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground truncate">
                        {item.label}
                      </p>
                      {item.sublabel && (
                        <p className="text-xs text-muted-foreground truncate">
                          {item.sublabel}
                        </p>
                      )}
                    </div>
                  </div>
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-muted text-muted-foreground shrink-0">
                    {item.category}
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
