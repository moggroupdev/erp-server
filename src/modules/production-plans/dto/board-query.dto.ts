import { IsDateString, IsIn, IsNotEmpty, IsOptional } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PRODUCTION_PLAN_BATCH_STATUS_FILTER_VALUES, PRODUCTION_SUB_DEPARTMENT_VALUES } from 'src/utils/constants';
import { type ProductionPlanBatchStatusFilter, type ProductionSubDepartment } from 'src/utils/types';

export class ProductionPlanBoardQueryDto {
  @IsIn(PRODUCTION_SUB_DEPARTMENT_VALUES)
  @IsNotEmpty()
  @ApiProperty({ enum: PRODUCTION_SUB_DEPARTMENT_VALUES })
  department: ProductionSubDepartment;

  @IsIn(PRODUCTION_PLAN_BATCH_STATUS_FILTER_VALUES)
  @IsOptional()
  @ApiPropertyOptional({ enum: PRODUCTION_PLAN_BATCH_STATUS_FILTER_VALUES, default: 'open' })
  status?: ProductionPlanBatchStatusFilter;

  @IsDateString()
  @IsOptional()
  @ApiPropertyOptional({ description: 'Inclusive start instant of the planned delivery date range.' })
  from?: string;

  @IsDateString()
  @IsOptional()
  @ApiPropertyOptional({ description: 'Inclusive end instant of the planned delivery date range.' })
  to?: string;
}
