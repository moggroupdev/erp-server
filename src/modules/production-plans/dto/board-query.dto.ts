import { IsIn, IsNotEmpty } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { PRODUCTION_SUB_DEPARTMENT_VALUES } from 'src/utils/constants';
import { type ProductionSubDepartment } from 'src/utils/types';

export class ProductionPlanBoardQueryDto {
  @IsIn(PRODUCTION_SUB_DEPARTMENT_VALUES)
  @IsNotEmpty()
  @ApiProperty({ enum: PRODUCTION_SUB_DEPARTMENT_VALUES })
  department: ProductionSubDepartment;
}
