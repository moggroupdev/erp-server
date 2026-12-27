import { IsIn, IsNotEmpty } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsUuidString } from 'src/utils/decorators';
import { PRODUCTION_SUB_DEPARTMENT_VALUES } from 'src/utils/constants';
import { type ProductionSubDepartment } from 'src/utils/types';

export class ProductionPlanEligibleQueryDto {
  @IsIn(PRODUCTION_SUB_DEPARTMENT_VALUES)
  @IsNotEmpty()
  @ApiProperty({ enum: PRODUCTION_SUB_DEPARTMENT_VALUES })
  department: ProductionSubDepartment;

  @IsUuidString()
  @IsNotEmpty()
  @ApiProperty()
  contractId: string;
}
