import { BadRequestException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AllExceptionsFilter } from './all-exceptions.filter';

describe('AllExceptionsFilter', () => {
  const run = (exception: unknown) => {
    const json = jest.fn();
    const status = jest.fn((_code: number) => ({ json }));
    const host: any = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ method: 'POST', url: '/api/v1/auth/login' }),
      }),
    };
    new AllExceptionsFilter().catch(exception, host);
    return { code: status.mock.calls[0]?.[0], body: json.mock.calls[0]?.[0] };
  };

  beforeEach(() => jest.spyOn(Logger.prototype, 'error').mockImplementation());
  afterEach(() => jest.restoreAllMocks());

  it('database not reachable: 503 with a short message, no Prisma details', () => {
    const err = new Prisma.PrismaClientInitializationError(
      "Invalid `prisma.user.findUnique()` invocation in C:\\x\\auth.service.ts:16:36 Can't reach database server at `localhost:1433`",
      '6.0.0',
      'P1001',
    );
    const { code, body } = run(err);
    expect(code).toBe(503);
    expect(body.message).toContain('ไม่สามารถเชื่อมต่อฐานข้อมูลได้');
    expect(body.message).not.toContain('prisma');
    expect(body.message).not.toContain('localhost');
  });

  it('other database errors: generic message with the error code only', () => {
    const err = new Prisma.PrismaClientKnownRequestError('Unique constraint failed on users_username_key', {
      code: 'P2002',
      clientVersion: '6.0.0',
    });
    const { code, body } = run(err);
    expect(code).toBe(500);
    expect(body.message).toContain('P2002');
    expect(body.message).not.toContain('users_username_key');
  });

  it('keeps normal API errors (e.g. validation) as they are', () => {
    const { code, body } = run(new BadRequestException('กรุณาเลือก RM Size'));
    expect(code).toBe(400);
    expect(body.message).toBe('กรุณาเลือก RM Size');
  });
});
