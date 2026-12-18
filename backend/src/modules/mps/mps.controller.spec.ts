import { Test, TestingModule } from '@nestjs/testing';
import { MpsController } from './mps.controller';
import { MpsService } from './mps.service';
import { MpsExportService } from './services/mps-export.service';

describe('MpsController', () => {
  let controller: MpsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [MpsController],
      providers: [
        { provide: MpsService, useValue: {} },
        { provide: MpsExportService, useValue: {} },
      ],
    }).compile();

    controller = module.get<MpsController>(MpsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
