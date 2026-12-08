import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsNotEmpty, IsString, ValidateIf, ValidateNested } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LINE_ITEM_TYPE_VALUES, LINE_ITEM_TYPES, MATERIAL_UNIT_VALUES } from 'src/utils/constants';
import { IsUuidString } from 'src/utils/decorators';

export class ValidateLegacyContractItemDto {
  @IsIn(LINE_ITEM_TYPE_VALUES)
  @ApiProperty({ enum: LINE_ITEM_TYPE_VALUES, default: LINE_ITEM_TYPES.PRODUCT })
  itemType: (typeof LINE_ITEM_TYPE_VALUES)[number] = LINE_ITEM_TYPES.PRODUCT;

  @ValidateIf((item: ValidateLegacyContractItemDto) => item.itemType === LINE_ITEM_TYPES.PRODUCT)
  @IsUuidString()
  @IsNotEmpty()
  @ApiPropertyOptional()
  productDimensionId?: string;

  @ValidateIf((item: ValidateLegacyContractItemDto) => item.itemType === LINE_ITEM_TYPES.MATERIAL)
  @IsString()
  @IsNotEmpty()
  @ApiPropertyOptional()
  materialCode?: string;

  @ValidateIf((item: ValidateLegacyContractItemDto) => item.itemType === LINE_ITEM_TYPES.MATERIAL)
  @IsIn(MATERIAL_UNIT_VALUES)
  @ApiPropertyOptional({ enum: MATERIAL_UNIT_VALUES })
  unitOfMeasurementSelected?: (typeof MATERIAL_UNIT_VALUES)[number];
}

/** Step 2: line items (product dimensions / materials still active). */
export class ValidateLegacyContractItemsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ValidateLegacyContractItemDto)
  @ApiProperty({ type: [ValidateLegacyContractItemDto] })
  items: ValidateLegacyContractItemDto[];
}
