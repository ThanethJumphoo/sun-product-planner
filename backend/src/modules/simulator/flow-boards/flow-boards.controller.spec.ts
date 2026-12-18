import { Test, TestingModule } from '@nestjs/testing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { FlowBoardsController } from './flow-boards.controller';
import { FlowBoardsService } from './flow-boards.service';

describe('FlowBoardsController', () => {
  let controller: FlowBoardsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [FlowBoardsController],
      providers: [
        { provide: FlowBoardsService, useValue: {} },
        { provide: CACHE_MANAGER, useValue: { get: jest.fn(), set: jest.fn() } },
      ],
    }).compile();

    controller = module.get<FlowBoardsController>(FlowBoardsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
