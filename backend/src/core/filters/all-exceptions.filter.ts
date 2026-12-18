import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';

// Prisma error codes that mean the database cannot be reached / timed out
const DB_UNAVAILABLE_CODES = new Set([
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  'P2024',
]);

/**
 * Database errors never go to the screen as-is (they hold file paths, code and queries):
 * - cannot reach the database -> 503 with a short message for the user
 * - any other Prisma error -> 500 with a generic message
 * The full error is still written to the server log.
 */
function databaseErrorResponse(
  exception: unknown,
): { status: number; message: string } | null {
  const unavailable = {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'ไม่สามารถเชื่อมต่อฐานข้อมูลได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง หรือติดต่อผู้ดูแลระบบ',
  };
  if (exception instanceof Prisma.PrismaClientInitializationError) {
    return unavailable;
  }
  if (exception instanceof Prisma.PrismaClientKnownRequestError) {
    if (DB_UNAVAILABLE_CODES.has(exception.code)) return unavailable;
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      message: `เกิดข้อผิดพลาดกับฐานข้อมูล (${exception.code}) กรุณาลองใหม่ หรือติดต่อผู้ดูแลระบบ`,
    };
  }
  if (
    exception instanceof Prisma.PrismaClientUnknownRequestError ||
    exception instanceof Prisma.PrismaClientRustPanicError ||
    exception instanceof Prisma.PrismaClientValidationError
  ) {
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'เกิดข้อผิดพลาดกับฐานข้อมูล กรุณาลองใหม่ หรือติดต่อผู้ดูแลระบบ',
    };
  }
  return null;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const dbError = databaseErrorResponse(exception);
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : (dbError?.status ?? HttpStatus.INTERNAL_SERVER_ERROR);

    if (status >= 500) {
      this.logger.error(
        `[${request.method}] ${request.url} -> ${status}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    const isProd = process.env.NODE_ENV === 'production';

    if (exception instanceof HttpException) {
      const res = exception.getResponse();
      if (typeof res === 'string') {
        response.status(status).json({
          statusCode: status,
          message: status >= 500 && isProd ? 'Internal Server Error' : res,
          timestamp: new Date().toISOString(),
        });
        return;
      }
      const body = res as Record<string, any>;
      response.status(status).json({
        ...body,
        message:
          status >= 500 && isProd ? 'Internal Server Error' : body.message,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (dbError) {
      response.status(status).json({
        statusCode: status,
        message: dbError.message,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    response.status(status).json({
      statusCode: status,
      message:
        isProd || !(exception instanceof Error)
          ? 'Internal Server Error'
          : exception.message,
      timestamp: new Date().toISOString(),
    });
  }
}
