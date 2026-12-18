'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import { usePermissions } from '@/hooks/usePermissions';

interface AuthGuardProps {
  children: React.ReactNode;
  requiredPermissions?: string[];
  requireAll?: boolean;
}

export function AuthGuard({
  children,
  requiredPermissions = [],
  requireAll = false,
}: AuthGuardProps) {
  const router = useRouter();
  const pathname = usePathname();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const { hasAllPermissions, hasAnyPermission } = usePermissions();
  const [hydrated, setHydrated] = useState(false);
  const [isAuthorized, setIsAuthorized] = useState(false);

  useEffect(() => {
    if (useAuthStore.persist?.hasHydrated()) {
      setHydrated(true);
    } else {
      const unsub = useAuthStore.persist?.onFinishHydration(() => {
        setHydrated(true);
      });
      return () => unsub?.();
    }
  }, []);

  useEffect(() => {
    if (!hydrated) return;

    if (!isAuthenticated) {
      setIsAuthorized(false);
      router.replace(`/login?callbackUrl=${encodeURIComponent(pathname)}`);
      return;
    }

    if (requiredPermissions.length > 0) {
      const isAllowed = requireAll
        ? hasAllPermissions(requiredPermissions)
        : hasAnyPermission(requiredPermissions);

      if (!isAllowed) {
        setIsAuthorized(false);
        router.replace('/');
        return;
      }
    }

    setIsAuthorized(true);
  }, [
    hydrated,
    isAuthenticated,
    router,
    pathname,
    requiredPermissions,
    requireAll,
    hasAllPermissions,
    hasAnyPermission,
  ]);

  if (!hydrated || !isAuthorized) {
    return null;
  }

  return <>{children}</>;
}
