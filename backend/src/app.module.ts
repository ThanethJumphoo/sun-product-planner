import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { JwtAuthGuard } from './core/guards/jwt-auth.guard';
import { PermissionsGuard } from './core/guards/permissions.guard';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/iam/users/users.module';
import { RolesModule } from './modules/iam/roles/roles.module';
import { PermissionsModule } from './modules/iam/permissions/permissions.module';
import { ChickenYieldsModule } from './modules/master-data/chicken-yields/chicken-yields.module';
import { FlowNodeTypesModule } from './modules/simulator/flow-node-types/flow-node-types.module';
import { FlowBoardsModule } from './modules/simulator/flow-boards/flow-boards.module';
import { WeightDistributionModule } from './modules/simulator/weight-distribution/weight-distribution.module';
import { ChickenWeightsModule } from './modules/simulator/chicken-weights/chicken-weights.module';
import { PartRmSizesModule } from './modules/simulator/part-rm-sizes/part-rm-sizes.module';
import { OracleModule } from './modules/oracle/oracle.module';
import { ErpItemMasterModule } from './modules/master-data/erp-item-master/erp-item-master.module';
import { ErpSaleOrderModule } from './modules/master-data/erp-sale-order/erp-sale-order.module';
import { SystemSettingsModule } from './modules/system-settings/system-settings.module';
import { ScheduleModule } from '@nestjs/schedule';
import { ChickenReceivingModule } from './modules/master-data/chicken-receiving/chicken-receiving.module';
import { ProductSpecModule } from './modules/master-data/product-spec/product-spec.module';
import { DemandPlanningModule } from './modules/demand-planning/demand-planning.module';
import { ExternalSupplyModule } from './modules/external-supply/external-supply.module';
import { ManpowerModule } from './modules/manpower/manpower.module';
import { CacheModule } from '@nestjs/cache-manager';
import { MpsModule } from './modules/mps/mps.module';
import { DpsModule } from './modules/dps/dps.module';
import { DpsBatchModule } from './modules/dps-batch/dps-batch.module';
import { MachineSizingModule } from './modules/master-data/machine-sizing/machine-sizing.module';
import { MachineCapacityModule } from './modules/machine-capacity/machine-capacity.module';
import { TopbarModule } from './modules/topbar/topbar.module';

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 300,
      },
    ]),
    CacheModule.register({
      isGlobal: true,
      ttl: 60000, // 60 seconds memory cache
    }),
    ScheduleModule.forRoot(),
    OracleModule,
    SystemSettingsModule,
    AuthModule,
    UsersModule,
    RolesModule,
    PermissionsModule,
    ChickenYieldsModule,
    FlowNodeTypesModule,
    FlowBoardsModule,
    WeightDistributionModule,
    ChickenWeightsModule,
    PartRmSizesModule,
    ErpItemMasterModule,
    ErpSaleOrderModule,
    ChickenReceivingModule,
    ProductSpecModule,
    DemandPlanningModule,
    ExternalSupplyModule,
    ManpowerModule,
    MpsModule,
    DpsModule,
    DpsBatchModule,
    MachineSizingModule,
    MachineCapacityModule,
    TopbarModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
