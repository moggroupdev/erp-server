import { Module } from '@nestjs/common';
import { DatabaseModule } from 'src/database/database.module';
import { MaterialUnitValidationService } from 'src/utils/services/material-unit-validation.service';
import { ProductionPlansController } from './production-plans.controller';
import { ProductionPlansService } from './production-plans.service';

@Module({
  imports: [DatabaseModule],
  controllers: [ProductionPlansController],
  providers: [ProductionPlansService, MaterialUnitValidationService],
})
export class ProductionPlansModule {}
