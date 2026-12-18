import { useCallback } from 'react';
import { useAuthStore } from '@/store/auth';

export const usePermissions = () => {
  const permissions = useAuthStore((state) => state.permissions);

  // '*' = SUPER_ADMIN (the server bypasses permission checks for this role)
  const isSuperAdmin = permissions.includes('*');

  const hasPermission = useCallback(
    (permissionCode: string) => {
      return isSuperAdmin || permissions.includes(permissionCode);
    },
    [permissions, isSuperAdmin]
  );

  const hasAnyPermission = useCallback(
    (permissionCodes: string[]) => {
      return isSuperAdmin || permissionCodes.some((code) => permissions.includes(code));
    },
    [permissions, isSuperAdmin]
  );

  const hasAllPermissions = useCallback(
    (permissionCodes: string[]) => {
      return isSuperAdmin || permissionCodes.every((code) => permissions.includes(code));
    },
    [permissions, isSuperAdmin]
  );

  return {
    permissions,
    hasPermission,
    hasAnyPermission,
    hasAllPermissions,
  };
};
