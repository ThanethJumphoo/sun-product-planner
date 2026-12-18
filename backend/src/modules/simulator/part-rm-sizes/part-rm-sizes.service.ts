import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import prisma from '../../../lib/prisma';
import { MpsService } from '../../mps/mps.service';

export interface SizeMappingInput {
  parentRmSizeId: number;
  childRmSizeId: number | null;
}

@Injectable()
export class PartRmSizesService {
  constructor(private readonly mpsService: MpsService) {}

  async findAllByPart(partName: string) {
    return prisma.partRmSize.findMany({
      where: { partName },
      orderBy: { minSize: 'asc' },
    });
  }

  async create(partName: string, data: any) {
    return prisma.partRmSize.create({
      data: {
        partName,
        minSize: data.minSize ?? null,
        maxSize: data.maxSize ?? null,
      },
    });
  }

  async update(id: number, data: any) {
    const existing = await prisma.partRmSize.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Part RM Size not found');

    return prisma.partRmSize.update({
      where: { id },
      data: {
        minSize: data.minSize ?? null,
        maxSize: data.maxSize ?? null,
      },
    });
  }

  async remove(id: number) {
    const existing = await prisma.partRmSize.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Part RM Size not found');

    // Size mappings that use this size go with it
    await prisma.partRmSizeMapping.deleteMany({
      where: { OR: [{ parentRmSizeId: id }, { childRmSizeId: id }] },
    });
    return prisma.partRmSize.delete({
      where: { id },
    });
  }

  /** Parent part that feeds this part through a Toridas machine, or null. */
  private async toridasParentOf(childPartName: string) {
    const info =
      await this.mpsService.findParentFlowForChildPart(childPartName);
    if (!info) return null;
    const { parentBoard, parentPartName } = info;
    if (
      parentPartName.trim().toLowerCase() === childPartName.trim().toLowerCase()
    )
      return null;
    const child = this.mpsService
      .getChildSubBoardNodes(parentBoard)
      .find(
        (c) =>
          c.name?.trim().toLowerCase() === childPartName.trim().toLowerCase(),
      );
    if (!child) return null;
    const flow = await this.mpsService.extractToridasFlowConfig(
      parentBoard,
      parentPartName,
      child,
    );
    return flow.hasMachine ? parentPartName : null;
  }

  /** Size mapping screen data of a child part (parentPartName null = not a child part). */
  async getMapping(childPartName: string) {
    const parentPartName = await this.toridasParentOf(childPartName);
    if (!parentPartName) {
      return {
        parentPartName: null,
        parentSizes: [],
        childSizes: [],
        mappings: [],
      };
    }
    const [parentSizes, childSizes, rows] = await Promise.all([
      this.findAllByPart(parentPartName),
      this.findAllByPart(childPartName),
      prisma.partRmSizeMapping.findMany({
        where: { childPartName, parentPartName },
      }),
    ]);
    return {
      parentPartName,
      parentSizes,
      childSizes,
      mappings: rows.map((r) => ({
        parentRmSizeId: r.parentRmSizeId,
        childRmSizeId: r.childRmSizeId,
      })),
    };
  }

  /** Replaces the size mapping of a child part (1 parent size -> 1 child size). */
  async saveMapping(childPartName: string, mappings: SizeMappingInput[]) {
    const parentPartName = await this.toridasParentOf(childPartName);
    if (!parentPartName) {
      throw new BadRequestException(
        `${childPartName} ไม่ได้รับ RM จาก Part อื่นผ่าน Toridas ใน Production Flow จึงไม่ต้อง Mapping ไซซ์`,
      );
    }
    const [parentSizes, childSizes] = await Promise.all([
      this.findAllByPart(parentPartName),
      this.findAllByPart(childPartName),
    ]);
    const parentIds = new Set(parentSizes.map((s) => s.id));
    const childIds = new Set(childSizes.map((s) => s.id));
    const seen = new Set<number>();
    const rows: Array<{ parentRmSizeId: number; childRmSizeId: number }> = [];
    for (const m of mappings) {
      const parentId = Number(m.parentRmSizeId);
      if (!parentIds.has(parentId)) {
        throw new BadRequestException(
          `ไม่พบไซซ์ของ ${parentPartName} (id ${String(m.parentRmSizeId)})`,
        );
      }
      if (seen.has(parentId)) {
        throw new BadRequestException(
          'ไซซ์ของ Part ต้นทางจับคู่ได้ไซซ์เดียว (ซ้ำในรายการ)',
        );
      }
      seen.add(parentId);
      if (m.childRmSizeId === null || m.childRmSizeId === undefined) continue;
      const childId = Number(m.childRmSizeId);
      if (!childIds.has(childId)) {
        throw new BadRequestException(
          `ไม่พบไซซ์ของ ${childPartName} (id ${String(m.childRmSizeId)})`,
        );
      }
      rows.push({ parentRmSizeId: parentId, childRmSizeId: childId });
    }

    await prisma.$transaction([
      prisma.partRmSizeMapping.deleteMany({ where: { childPartName } }),
      ...(rows.length > 0
        ? [
            prisma.partRmSizeMapping.createMany({
              data: rows.map((r) => ({ ...r, parentPartName, childPartName })),
            }),
          ]
        : []),
    ]);
    return { success: true, parentPartName, count: rows.length };
  }
}
