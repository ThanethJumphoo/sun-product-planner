import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import prisma from '../../lib/prisma';
import * as bcrypt from 'bcrypt';
import { getJwtAccessSecret, getJwtRefreshSecret } from './jwt-config';

@Injectable()
export class AuthService {
  constructor(private jwtService: JwtService) {}

  async validateUser(username: string, pass: string): Promise<any> {
    if (typeof username !== 'string' || typeof pass !== 'string') {
      return null;
    }
    const user = await prisma.user.findUnique({ where: { username } });
    if (
      user &&
      user.status === 'ACTIVE' &&
      !user.deletedAt &&
      (await bcrypt.compare(pass, user.password))
    ) {
      const { password, ...result } = user;
      return result;
    }
    return null;
  }

  private async getUserPermissions(userId: number): Promise<string[]> {
    const userData = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        userRoles: {
          include: {
            role: {
              include: { permissions: { include: { permission: true } } },
            },
          },
        },
      },
    });

    if (!userData || userData.status !== 'ACTIVE' || userData.deletedAt) {
      return [];
    }

    const activeUserRoles = userData.userRoles.filter(
      (ur) => ur.role?.status === 'ACTIVE' && !ur.role?.deletedAt,
    );
    const codes = new Set(
      activeUserRoles.flatMap((ur) =>
        ur.role.permissions.map((rp) => rp.permission.permissionCode),
      ),
    );
    // SUPER_ADMIN passes every permission check on the server (PermissionsGuard);
    // '*' lets the frontend show the same actions.
    if (activeUserRoles.some((ur) => ur.role.roleCode === 'SUPER_ADMIN')) {
      codes.add('*');
    }
    return Array.from(codes);
  }

  private signTokenPair(
    userId: number,
    username: string,
    permissions: string[],
    sessionId: string,
  ) {
    const accessPayload = {
      username,
      sub: userId,
      permissions,
      sid: sessionId,
      tokenType: 'access',
    };
    const refreshPayload = {
      username,
      sub: userId,
      sid: sessionId,
      tokenType: 'refresh',
    };

    return {
      accessToken: this.jwtService.sign(accessPayload, {
        secret: getJwtAccessSecret(),
        expiresIn: '2h',
      }),
      refreshToken: this.jwtService.sign(refreshPayload, {
        secret: getJwtRefreshSecret(),
        expiresIn: '7d',
      }),
    };
  }

  async login(
    user: any,
    meta?: { ipAddress?: string; deviceId?: string },
  ) {
    const permissions = await this.getUserPermissions(user.id);
    const sessionId = randomUUID();

    await prisma.userSession.create({
      data: {
        sessionId,
        userId: user.id,
        ipAddress: meta?.ipAddress?.slice(0, 50) ?? null,
        deviceId: meta?.deviceId?.slice(0, 255) ?? null,
      },
    });

    const tokens = this.signTokenPair(
      user.id,
      user.username,
      permissions,
      sessionId,
    );

    return {
      ...tokens,
      permissions,
    };
  }

  async refresh(refreshToken: string) {
    try {
      const payload = this.jwtService.verify(refreshToken, {
        secret: getJwtRefreshSecret(),
      });

      if (payload.tokenType !== 'refresh' || !payload.sid || !payload.sub) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      const session = await prisma.userSession.findUnique({
        where: { sessionId: payload.sid },
        include: { user: true },
      });

      if (
        !session ||
        !session.user ||
        session.user.status !== 'ACTIVE' ||
        session.user.deletedAt
      ) {
        throw new UnauthorizedException('Session expired or user inactive');
      }

      const permissions = await this.getUserPermissions(session.user.id);

      await prisma.userSession.update({
        where: { sessionId: session.sessionId },
        data: { lastActive: new Date() },
      });

      return this.signTokenPair(
        session.user.id,
        session.user.username,
        permissions,
        session.sessionId,
      );
    } catch (e) {
      if (e instanceof UnauthorizedException) throw e;
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
  }

  async logout(refreshToken?: string) {
    if (!refreshToken) return;
    try {
      const payload = this.jwtService.verify(refreshToken, {
        secret: getJwtRefreshSecret(),
      });
      if (payload?.sid) {
        await prisma.userSession.deleteMany({
          where: { sessionId: payload.sid },
        });
      }
    } catch {
      // Ignore invalid/expired token on logout
    }
  }
}
