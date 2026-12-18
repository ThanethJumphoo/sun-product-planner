import { BadRequestException, Injectable } from '@nestjs/common';
import prisma from '../../lib/prisma';

// Oracle connection settings are managed only through /api/v1/oracle/connection
// (tested before saving, password encrypted) and are never listed here.
const RESERVED_PREFIX = 'oracle_db_';

@Injectable()
export class SystemSettingsService {
  async getSettings() {
    return prisma.systemSetting.findMany({
      where: { NOT: { key: { startsWith: RESERVED_PREFIX } } },
      orderBy: { category: 'asc' },
    });
  }

  async getSettingByKey(
    key: string,
    defaultValue: string = '',
  ): Promise<string> {
    const setting = await prisma.systemSetting.findUnique({
      where: { key },
    });
    return setting?.value ?? defaultValue;
  }

  async updateSettings(
    settings: {
      key: string;
      value: string;
      description?: string;
      category?: string;
    }[],
  ) {
    const reserved = settings.filter((s) => s.key?.startsWith(RESERVED_PREFIX));
    if (reserved.length > 0) {
      throw new BadRequestException(
        'Oracle connection settings must be changed from the Oracle connection screen',
      );
    }
    await prisma.$transaction(
      settings.map((s) =>
        prisma.systemSetting.upsert({
          where: { key: s.key },
          update: {
            value: s.value,
            description: s.description ?? undefined,
            category: s.category ?? undefined,
          },
          create: {
            key: s.key,
            value: s.value,
            description: s.description ?? '',
            category: s.category ?? 'GENERAL',
          },
        }),
      ),
    );
    return { success: true };
  }
}
