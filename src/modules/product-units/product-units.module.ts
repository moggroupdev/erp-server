import { Module } from '@nestjs/common';
import { DatabaseModule } from 'src/database/database.module';
import { QueryBuilderService } from 'src/utils/services/query-builder.service';
import { ProductUnitsController } from './product-units.controller';
import { ProductUnitsService } from './product-units.service';

@Module({
  imports: [DatabaseModule],
  controllers: [ProductUnitsController],
  providers: [ProductUnitsService, QueryBuilderService],
})
export class ProductUnitsModule {}
