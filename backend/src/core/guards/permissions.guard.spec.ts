import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './permissions.guard';
import prisma from '../../lib/prisma';

describe('PermissionsGuard', () => {
  let guard: PermissionsGuard;
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new PermissionsGuard(reflector);
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const createMockContext = (user: any): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ user }),
      }),
    }) as unknown as ExecutionContext;

  it('allows access when route is marked @Public()', async () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValueOnce(true);
    await expect(guard.canActivate(createMockContext(null))).resolves.toBe(true);
  });

  it('allows access when no permissions are required', async () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(undefined);
    await expect(guard.canActivate(createMockContext({ id: 1 }))).resolves.toBe(
      true,
    );
  });

  it('denies access with ForbiddenException when user lacks required permission', async () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(['USER.EDIT']);

    await expect(
      guard.canActivate(
        createMockContext({ id: 1, permissions: ['USER.VIEW'] }),
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows access when user has all required permissions', async () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(['USER.VIEW', 'USER.EDIT']);

    await expect(
      guard.canActivate(
        createMockContext({ id: 1, permissions: ['USER.VIEW', 'USER.EDIT'] }),
      ),
    ).resolves.toBe(true);
  });
});
