import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import prisma from '../../lib/prisma';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredPermissions || requiredPermissions.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user || !user.id) {
      throw new ForbiddenException('User not authenticated');
    }

    // Load live permissions from DB so permission/role updates take effect immediately without stale JWT 403s
    let userPermissions: string[] = Array.isArray(user.permissions)
      ? user.permissions
      : [];
    let isSuperAdmin = false;

    if (typeof user.id === 'number') {
      try {
        const dbUser = await prisma.user.findUnique({
          where: { id: user.id },
          select: {
            status: true,
            deletedAt: true,
            userRoles: {
              select: {
                role: {
                  select: {
                    roleCode: true,
                    status: true,
                    deletedAt: true,
                    permissions: {
                      select: {
                        permission: { select: { permissionCode: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        });

        if (dbUser) {
          if (dbUser.status !== 'ACTIVE' || dbUser.deletedAt) {
            throw new ForbiddenException('User account is inactive');
          }
          const activeRoles = dbUser.userRoles
            .map((ur) => ur.role)
            .filter((r) => r && r.status === 'ACTIVE' && !r.deletedAt);

          isSuperAdmin = activeRoles.some((r) => r.roleCode === 'SUPER_ADMIN');
          userPermissions = Array.from(
            new Set(
              activeRoles.flatMap((r) =>
                r.permissions.map((rp) => rp.permission.permissionCode),
              ),
            ),
          );
        }
      } catch (err) {
        if (err instanceof ForbiddenException) throw err;
        // Fallback to JWT permissions if DB lookup is mocked/unavailable in unit tests
      }
    }

    if (isSuperAdmin) {
      return true;
    }

    const hasPermission = requiredPermissions.every((perm) =>
      userPermissions.includes(perm),
    );
    if (!hasPermission) {
      throw new ForbiddenException('Insufficient permissions');
    }

    return true;
  }
}
