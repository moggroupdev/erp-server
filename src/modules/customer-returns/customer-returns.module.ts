import { Module } from '@nestjs/common';
import { DatabaseModule } from 'src/database/database.module';
import { MaterialUnitValidationService } from 'src/utils/services/material-unit-validation.service';
import { QueryBuilderService } from 'src/utils/services/query-builder.service';
import { CustomerReturnsController } from './customer-returns.controller';
import { CustomerReturnsService } from './customer-returns.service';

@Module({
  imports: [DatabaseModule],
  controllers: [CustomerReturnsController],
  providers: [CustomerReturnsService, QueryBuilderService, MaterialUnitValidationService],
})
export class CustomerReturnsModule {}
