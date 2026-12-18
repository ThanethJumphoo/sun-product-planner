import { Test, TestingModule } from '@nestjs/testing';
import { ErpItemMasterController } from './erp-item-master.controller';
import { ErpItemMasterService } from './erp-item-master.service';

describe('ErpItemMasterController', () => {
  let controller: ErpItemMasterController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ErpItemMasterController],
      providers: [{ provide: ErpItemMasterService, useValue: {} }],
    }).compile();

    controller = module.get<ErpItemMasterController>(ErpItemMasterController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
