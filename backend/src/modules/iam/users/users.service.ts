import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import prisma from '../../../lib/prisma';
import * as bcrypt from 'bcrypt';

@Injectable()
export class UsersService {
  async findAll(query: {
    search?: string;
    page?: number;
    limit?: number;
    sortBy?: string;
    sortOrder?: string;
  }) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.search) {
      where.username = { contains: query.search };
    }

    const allowedSortFields = new Set([
      'id',
      'userCode',
      'username',
      'status',
      'createdAt',
      'updatedAt',
    ]);
    const orderBy: any = {};
    if (query.sortBy && allowedSortFields.has(query.sortBy)) {
      orderBy[query.sortBy] = query.sortOrder === 'desc' ? 'desc' : 'asc';
    } else {
      orderBy.createdAt = 'desc';
    }

    const [data, total] = await Promise.all([
      prisma.user.findMany({
        where,
        include: {
          userRoles: {
            include: { role: { select: { id: true, roleName: true } } },
          },
        },
        skip,
        take: limit,
        orderBy,
      }),
      prisma.user.count({ where }),
    ]);

    // Strip passwords from response
    const users = data.map(({ password, ...user }) => user);

    return {
      data: users,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(id: number) {
    const user = await prisma.user.findUnique({
      where: { id },
      include: {
        userRoles: {
          include: { role: { select: { id: true, roleName: true } } },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    const { password, ...result } = user;
    return result;
  }

  async create(data: {
    userCode: string;
    username: string;
    password: string;
    status?: string;
    authProvider?: string;
    roles?: { roleId: number; scopes?: any[] }[];
  }) {
    const existing = await prisma.user.findUnique({
      where: { username: data.username },
    });
    if (existing) throw new ConflictException('Username already exists');

    const hashedPassword = await bcrypt.hash(data.password, 12);

    const user = await prisma.user.create({
      data: {
        userCode: data.userCode,
        username: data.username,
        status: data.status ?? 'ACTIVE',
        authProvider: data.authProvider ?? 'LOCAL',
        password: hashedPassword,
        ...(data.roles && data.roles.length > 0
          ? {
              userRoles: {
                create: data.roles.map((r) => ({
                  roleId: r.roleId,
                })),
              },
            }
          : {}),
      },
      include: {
        userRoles: {
          include: { role: { select: { id: true, roleName: true } } },
        },
      },
    });
    const { password, ...result } = user;
    return result;
  }

  async update(
    id: number,
    data: {
      username?: string;
      status?: string;
      roles?: { roleId: number; scopes?: any[] }[];
    },
  ) {
    await this.findOne(id); // Verify exists
    if (data.username) {
      const existing = await prisma.user.findFirst({
        where: { username: data.username, NOT: { id } },
      });
      if (existing) throw new ConflictException('Username already taken');
    }

    const updateData: { username?: string; status?: string } = {};
    if (data.username !== undefined) updateData.username = data.username;
    if (data.status !== undefined) updateData.status = data.status;

    const user = await prisma.$transaction(async (tx) => {
      if (data.roles) {
        await tx.userRole.deleteMany({ where: { userId: id } });
        if (data.roles.length > 0) {
          await tx.userRole.createMany({
            data: data.roles.map((r) => ({ userId: id, roleId: r.roleId })),
          });
        }
      }

      if (data.status && data.status !== 'ACTIVE') {
        await tx.userSession.deleteMany({ where: { userId: id } });
      }

      return tx.user.update({
        where: { id },
        data: updateData,
        include: {
          userRoles: {
            include: { role: { select: { id: true, roleName: true } } },
          },
        },
      });
    });
    const { password, ...result } = user;
    return result;
  }

  async resetPassword(id: number, newPassword: string) {
    await this.findOne(id);
    const hashedPassword = await bcrypt.hash(newPassword, 12);
    await prisma.$transaction([
      prisma.user.update({
        where: { id },
        data: { password: hashedPassword, passwordChangedAt: new Date() },
      }),
      prisma.userSession.deleteMany({ where: { userId: id } }),
    ]);
    return { message: 'Password reset successfully' };
  }

  async changePassword(
    userId: number,
    currentPassword: string,
    newPassword: string,
  ) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) throw new ConflictException('Current password is incorrect');

    const hashedPassword = await bcrypt.hash(newPassword, 12);
    await prisma.$transaction([
      prisma.user.update({
        where: { id: userId },
        data: { password: hashedPassword, passwordChangedAt: new Date() },
      }),
      prisma.userSession.deleteMany({ where: { userId } }),
    ]);
    return { message: 'Password changed successfully' };
  }

  async disable(id: number) {
    await this.findOne(id);
    await prisma.$transaction([
      prisma.user.update({ where: { id }, data: { status: 'INACTIVE' } }),
      prisma.userSession.deleteMany({ where: { userId: id } }),
    ]);
    return { message: 'User disabled successfully' };
  }
}
