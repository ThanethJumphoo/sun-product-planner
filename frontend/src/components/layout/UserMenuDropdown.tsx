"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, LogOut, Settings, User } from "lucide-react";
import { useAuthStore } from "@/store/auth";
import { PermissionGate } from "@/components/auth/PermissionGate";
import { ChangePasswordModal } from "./ChangePasswordModal";

export function UserMenuDropdown() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [open, setOpen] = useState(false);
  const [changePwOpen, setChangePwOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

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

  const handleLogout = async () => {
    setOpen(false);
    await logout();
    router.push("/login");
  };

  return (
    <>
      <div ref={containerRef} className="relative">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          className="flex items-center gap-2 rounded-full pl-1 pr-2 py-1 hover:bg-muted/60 transition-colors"
          title={user?.username || "User Menu"}
        >
          <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center border border-primary/20">
            <User className="w-4 h-4 text-primary" />
          </div>
          {user?.username && (
            <span className="hidden sm:inline text-sm font-medium text-foreground max-w-[120px] truncate">
              {user.username}
            </span>
          )}
        </button>

        {open && (
          <div className="absolute right-0 mt-2 w-56 rounded-xl border border-border bg-card shadow-lg py-1.5 z-50">
            <div className="px-3.5 py-2 border-b border-border">
              <p className="text-sm font-semibold text-foreground truncate">
                {user?.username || "User"}
              </p>
              <p className="text-xs text-muted-foreground">Signed in</p>
            </div>

            <div className="py-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setChangePwOpen(true);
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-sm text-foreground hover:bg-muted/60 transition-colors"
              >
                <KeyRound className="w-4 h-4 text-muted-foreground" />
                Change Password
              </button>

              <PermissionGate permission="SYSTEM_SETTING.EDIT">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    router.push("/settings");
                  }}
                  className="w-full flex items-center gap-2.5 px-3.5 py-2 text-sm text-foreground hover:bg-muted/60 transition-colors"
                >
                  <Settings className="w-4 h-4 text-muted-foreground" />
                  Settings
                </button>
              </PermissionGate>
            </div>

            <div className="border-t border-border pt-1">
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-sm text-red-600 hover:bg-red-50 transition-colors"
              >
                <LogOut className="w-4 h-4" />
                Logout
              </button>
            </div>
          </div>
        )}
      </div>

      <ChangePasswordModal open={changePwOpen} onOpenChange={setChangePwOpen} />
    </>
  );
}
