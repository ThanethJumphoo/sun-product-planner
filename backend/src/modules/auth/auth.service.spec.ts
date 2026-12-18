import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import prisma from '../../lib/prisma';

describe('AuthService', () => {
  const originalEnv = process.env;
  let authService: AuthService;
  let jwtService: JwtService;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      JWT_SECRET: 'test-access-secret',
      JWT_REFRESH_SECRET: 'test-refresh-secret',
    };
    jwtService = new JwtService({});
    authService = new AuthService(jwtService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('rejects refresh when session is missing or user is inactive', async () => {
    const refreshToken = jwtService.sign(
      { sub: 1, username: 'alice', sid: 'sess-1', tokenType: 'refresh' },
      { secret: 'test-refresh-secret', expiresIn: '7d' },
    );

    jest.spyOn(prisma.userSession, 'findUnique').mockResolvedValueOnce({
      sessionId: 'sess-1',
      userId: 1,
      user: { id: 1, username: 'alice', status: 'INACTIVE', deletedAt: null },
    } as any);

    await expect(authService.refresh(refreshToken)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects access token passed to refresh()', async () => {
    const accessToken = jwtService.sign(
      { sub: 1, username: 'alice', sid: 'sess-1', tokenType: 'access' },
      { secret: 'test-refresh-secret', expiresIn: '2h' },
    );

    await expect(authService.refresh(accessToken)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('deletes UserSession on logout()', async () => {
    const refreshToken = jwtService.sign(
      { sub: 1, username: 'alice', sid: 'sess-xyz', tokenType: 'refresh' },
      { secret: 'test-refresh-secret', expiresIn: '7d' },
    );
    const deleteSpy = jest
      .spyOn(prisma.userSession, 'deleteMany')
      .mockResolvedValueOnce({ count: 1 } as any);

    await authService.logout(refreshToken);
    expect(deleteSpy).toHaveBeenCalledWith({ where: { sessionId: 'sess-xyz' } });
  });
});
