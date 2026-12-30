import { ArrayMinSize, ArrayUnique, IsArray } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsUuidString } from 'src/utils/decorators';

export class ProductionPlanUnitItemIdsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsUuidString({ each: true })
  @ApiProperty({ type: [String] })
  itemIds: string[];
}
