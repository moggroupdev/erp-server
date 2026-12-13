import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsOptional, ValidateIf, ValidateNested } from 'class-validator';
import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { LINE_ITEM_TYPES } from 'src/utils/constants';
import { IsUuidString } from 'src/utils/decorators';
import { CreateLegacyContractItemDto } from './create-legacy-contract-item.dto';
import { UpdateLegacyContractUnitDto } from './update-legacy-contract-unit.dto';

export class UpdateLegacyContractItemDto extends OmitType(CreateLegacyContractItemDto, ['units'] as const) {
  @IsUuidString()
  @IsOptional()
  @ApiPropertyOptional()
  id?: string;

  @ValidateIf((item: UpdateLegacyContractItemDto) => item.itemType === LINE_ITEM_TYPES.PRODUCT)
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => UpdateLegacyContractUnitDto)
  @ApiPropertyOptional({ type: [UpdateLegacyContractUnitDto] })
  units?: UpdateLegacyContractUnitDto[];
}
