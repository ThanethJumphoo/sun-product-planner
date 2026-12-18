import { Test, TestingModule } from '@nestjs/testing';
import { FlowNodeTypesController } from './flow-node-types.controller';
import { FlowNodeTypesService } from './flow-node-types.service';

describe('FlowNodeTypesController', () => {
  let controller: FlowNodeTypesController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [FlowNodeTypesController],
      providers: [{ provide: FlowNodeTypesService, useValue: {} }],
    }).compile();

    controller = module.get<FlowNodeTypesController>(FlowNodeTypesController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
