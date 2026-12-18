import { Module, Global } from '@nestjs/common';
import { OracleService } from './oracle.service';
import { OracleController } from './oracle.controller';

@Global()
@Module({
  controllers: [OracleController],
  providers: [OracleService],
  exports: [OracleService],
})
export class OracleModule {}
