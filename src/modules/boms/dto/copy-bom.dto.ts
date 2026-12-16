import { ArrayMinSize, ArrayUnique, IsArray, IsIn, IsOptional, IsUUID } from 'class-validator';
import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { PRODUCTION_SUB_DEPARTMENT_VALUES } from 'src/utils/constants';

export class CopyBomDto {
  @IsUUID()
  @ApiProperty()
  sourceDimensionId: string;

  // When omitted, every source line is copied.
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(PRODUCTION_SUB_DEPARTMENT_VALUES, { each: true })
  @ApiPropertyOptional({ enum: PRODUCTION_SUB_DEPARTMENT_VALUES, isArray: true })
  productionSubDepartments?: (typeof PRODUCTION_SUB_DEPARTMENT_VALUES)[number][];
}
