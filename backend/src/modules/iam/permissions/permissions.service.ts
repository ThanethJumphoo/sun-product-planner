import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import prisma from '../../../lib/prisma';
import { SYSTEM_PERMISSIONS } from './permission-catalog';

@Injectable()
export class PermissionsService implements OnModuleInit {
  private readonly logger = new Logger(PermissionsService.name);

  async onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.ensurePermissionsSeeded();
    } catch (err) {
      this.logger.warn(
        'Skipped auto-syncing permissions on startup (DB may not be ready yet)',
      );
    }
  }

  async ensurePermissionsSeeded() {
    const existingPerms = await prisma.permission.findMany({
      select: { id: true, permissionCode: true },
    });
    const permMap = new Map(existingPerms.map((p) => [p.permissionCode, p.id]));

    for (const p of SYSTEM_PERMISSIONS) {
      if (!permMap.has(p.permissionCode)) {
        const created = await prisma.permission.create({ data: p });
        permMap.set(created.permissionCode, created.id);
      }
    }

    const superAdmin = await prisma.role.findFirst({
      where: { roleCode: 'SUPER_ADMIN', deletedAt: null },
      select: { id: true },
    });
    if (superAdmin) {
      const existingRolePerms = await prisma.rolePermission.findMany({
        where: { roleId: superAdmin.id },
        select: { permissionId: true },
      });
      const assignedIds = new Set(existingRolePerms.map((rp) => rp.permissionId));
      const missingIds = Array.from(permMap.values()).filter(
        (id) => !assignedIds.has(id),
      );
      if (missingIds.length > 0) {
        await prisma.rolePermission.createMany({
          data: missingIds.map((permissionId) => ({
            roleId: superAdmin.id,
            permissionId,
          })),
        });
      }
    }
  }

  async findAll() {
    return prisma.permission.findMany({
      orderBy: [{ moduleName: 'asc' }, { permissionCode: 'asc' }],
    });
  }

  // Returns a "permission matrix" grouped by moduleName
  async getPermissionMatrix() {
    const permissions = await prisma.permission.findMany({
      orderBy: [{ moduleName: 'asc' }, { permissionCode: 'asc' }],
    });

    const modules = new Map<string, any[]>();

    for (const p of permissions) {
      if (!modules.has(p.moduleName)) {
        modules.set(p.moduleName, []);
      }
      modules.get(p.moduleName)?.push({
        id: p.id,
        permissionCode: p.permissionCode,
        permissionName: p.permissionName,
        description: p.description,
      });
    }

    return Array.from(modules.entries()).map(([moduleName, perms]) => ({
      moduleName,
      permissions: perms,
    }));
  }
}
