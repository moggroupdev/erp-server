import { Module } from '@nestjs/common';
import { DatabaseModule } from 'src/database/database.module';
import { MaterialUnitValidationService } from 'src/utils/services/material-unit-validation.service';
import { QueryBuilderService } from 'src/utils/services/query-builder.service';
import { CustomerReceptionsController } from './customer-receptions.controller';
import { CustomerReceptionsService } from './customer-receptions.service';

@Module({
  imports: [DatabaseModule],
  controllers: [CustomerReceptionsController],
  providers: [CustomerReceptionsService, QueryBuilderService, MaterialUnitValidationService],
})
export class CustomerReceptionsModule {}
