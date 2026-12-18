import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import prisma from '../../../lib/prisma';

@Injectable()
export class RolesService {
  async findAll(query?: {
    page?: number;
    limit?: number;
    search?: string;
    status?: string;
    sortBy?: string;
    sortOrder?: string;
  }) {
    const page = query?.page || 1;
    const limit = query?.limit || 20;
    const skip = (page - 1) * limit;

    const where: any = { deletedAt: null };
    if (query?.search) {
      where.roleName = { contains: query.search };
    }
    if (query?.status) {
      where.status = query.status;
    }

    const allowedSortFields = new Set([
      'id',
      'roleCode',
      'roleName',
      'status',
      'createdAt',
      'updatedAt',
    ]);
    const sortBy =
      query?.sortBy && allowedSortFields.has(query.sortBy)
        ? query.sortBy
        : 'roleName';
    const sortOrder = query?.sortOrder === 'desc' ? 'desc' : 'asc';

    const [data, total] = await Promise.all([
      prisma.role.findMany({
        where,
        include: {
          _count: { select: { userRoles: true } },
          permissions: {
            include: { permission: true },
          },
        },
        orderBy: { [sortBy]: sortOrder },
        skip,
        take: limit,
      }),
      prisma.role.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findOne(id: number) {
    const role = await prisma.role.findUnique({
      where: { id },
      include: {
        userRoles: {
          include: {
            user: { select: { id: true, username: true, status: true } },
          },
        },
        permissions: {
          include: {
            permission: true,
          },
        },
      },
    });
    if (!role) throw new NotFoundException('Role not found');
    return role;
  }

  async getRoleUsers(id: number) {
    const role = await this.findOne(id);
    return role.userRoles.map((ur) => ur.user);
  }

  async create(data: {
    roleCode: string;
    roleName: string;
    description?: string;
    status?: string;
    permissions?: number[];
  }) {
    const existing = await prisma.role.findUnique({
      where: { roleCode: data.roleCode },
    });
    if (existing) throw new ConflictException('Role code already exists');

    return prisma.role.create({
      data: {
        roleCode: data.roleCode,
        roleName: data.roleName,
        description: data.description,
        status: data.status ?? 'ACTIVE',
        ...(data.permissions && data.permissions.length > 0
          ? {
              permissions: {
                create: data.permissions.map((permissionId) => ({
                  permissionId,
                })),
              },
            }
          : {}),
      },
      include: {
        permissions: { include: { permission: true } },
      },
    });
  }

  async update(
    id: number,
    data: {
      roleCode?: string;
      roleName?: string;
      description?: string;
      status?: string;
      permissions?: number[];
    },
  ) {
    const current = await this.findOne(id);
    if (data.roleCode) {
      const existing = await prisma.role.findFirst({
        where: { roleCode: data.roleCode, NOT: { id } },
      });
      if (existing) throw new ConflictException('Role code already taken');
    }
    if (current.isSystemRole && data.status && data.status !== 'ACTIVE') {
      throw new BadRequestException('System roles cannot be deactivated');
    }

    const updateData: {
      roleCode?: string;
      roleName?: string;
      description?: string;
      status?: string;
    } = {};
    if (data.roleCode !== undefined) updateData.roleCode = data.roleCode;
    if (data.roleName !== undefined) updateData.roleName = data.roleName;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.status !== undefined) updateData.status = data.status;

    return prisma.$transaction(async (tx) => {
      if (Array.isArray(data.permissions)) {
        await tx.rolePermission.deleteMany({ where: { roleId: id } });
        if (data.permissions.length > 0) {
          await tx.rolePermission.createMany({
            data: data.permissions.map((permissionId) => ({
              roleId: id,
              permissionId,
            })),
          });
        }
      }

      return tx.role.update({
        where: { id },
        data: updateData,
        include: {
          permissions: { include: { permission: true } },
        },
      });
    });
  }

  async updateStatus(id: number, status: string) {
    const role = await this.findOne(id);
    if (role.isSystemRole && status !== 'ACTIVE') {
      throw new BadRequestException('System roles cannot be deactivated');
    }
    return prisma.role.update({
      where: { id },
      data: { status },
    });
  }

  async remove(id: number) {
    const role = await this.findOne(id);
    if (role.isSystemRole) {
      throw new BadRequestException('System roles cannot be deactivated');
    }
    const nextStatus = role.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    return prisma.role.update({
      where: { id },
      data: { status: nextStatus },
    });
  }

  async assignPermissions(roleId: number, permissionIds: number[]) {
    await this.findOne(roleId);

    // Transaction: Delete all existing, then create new assignments
    await prisma.$transaction([
      prisma.rolePermission.deleteMany({ where: { roleId } }),
      ...permissionIds.map((permissionId) =>
        prisma.rolePermission.create({ data: { roleId, permissionId } }),
      ),
    ]);

    return this.findOne(roleId);
  }
}
