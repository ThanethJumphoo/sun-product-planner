import { UnauthorizedException } from '@nestjs/common';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'test', JWT_SECRET: 'test-secret' };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('preserves permissions from access token payload', async () => {
    const strategy = new JwtStrategy();
    const result = await strategy.validate({
      sub: 1,
      username: 'admin',
      tokenType: 'access',
      permissions: ['USER.VIEW', 'ROLE.EDIT'],
    });
    expect(result).toEqual({
      id: 1,
      username: 'admin',
      roleId: undefined,
      permissions: ['USER.VIEW', 'ROLE.EDIT'],
    });
  });

  it('rejects refresh tokens used as access tokens', async () => {
    const strategy = new JwtStrategy();
    await expect(
      strategy.validate({
        sub: 1,
        username: 'admin',
        tokenType: 'refresh',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });
});
