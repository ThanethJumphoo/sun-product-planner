"use client";

import { useLayoutStore } from "@/store/layout";
import { Menu } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { GlobalSearchBar } from "./GlobalSearchBar";
import { NotificationBell } from "./NotificationBell";
import { UserMenuDropdown } from "./UserMenuDropdown";

export function Topbar() {
  const { toggleSidebar } = useLayoutStore();

  return (
    <header className="h-16 bg-card border-b border-border flex items-center justify-between px-6 shrink-0">
      <div className="flex items-center space-x-4">
        <Button variant="ghost" size="icon" onClick={toggleSidebar}>
          <Menu className="w-5 h-5" />
        </Button>
        <GlobalSearchBar />
      </div>

      <div className="flex items-center space-x-3">
        <NotificationBell />
        <UserMenuDropdown />
      </div>
    </header>
  );
}
