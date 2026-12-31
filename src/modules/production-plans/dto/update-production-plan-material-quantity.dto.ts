import { Type } from 'class-transformer';
import { IsNumber, Min } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class UpdateProductionPlanMaterialQuantityDto {
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @ApiProperty()
  quantity: number;
}
