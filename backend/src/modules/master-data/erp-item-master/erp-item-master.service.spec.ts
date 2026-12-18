import { Test, TestingModule } from '@nestjs/testing';
import { SchedulerRegistry } from '@nestjs/schedule';
import { ErpItemMasterService } from './erp-item-master.service';
import { OracleService } from '../../oracle/oracle.service';
import { SystemSettingsService } from '../../system-settings/system-settings.service';

describe('ErpItemMasterService', () => {
  let service: ErpItemMasterService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ErpItemMasterService,
        { provide: OracleService, useValue: { executeQuery: jest.fn() } },
        {
          provide: SystemSettingsService,
          useValue: { getSettingByKey: jest.fn() },
        },
        {
          provide: SchedulerRegistry,
          useValue: {
            doesExist: jest.fn(),
            addCronJob: jest.fn(),
            deleteCronJob: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<ErpItemMasterService>(ErpItemMasterService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
