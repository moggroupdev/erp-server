import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LINE_ITEM_TYPE_VALUES, LINE_ITEM_TYPES, MATERIAL_UNIT_VALUES } from 'src/utils/constants';
import { IsUuidString, TrimToNull } from 'src/utils/decorators';
import { CreateLegacyContractUnitDto } from './create-legacy-contract-unit.dto';

export class CreateLegacyContractItemDto {
  @IsIn(LINE_ITEM_TYPE_VALUES)
  @ApiProperty({ enum: LINE_ITEM_TYPE_VALUES, default: LINE_ITEM_TYPES.PRODUCT })
  itemType: (typeof LINE_ITEM_TYPE_VALUES)[number] = LINE_ITEM_TYPES.PRODUCT;

  @ValidateIf((item: CreateLegacyContractItemDto) => item.itemType === LINE_ITEM_TYPES.PRODUCT)
  @IsUuidString()
  @IsNotEmpty()
  @ApiPropertyOptional()
  productDimensionId?: string;

  @ValidateIf((item: CreateLegacyContractItemDto) => item.itemType === LINE_ITEM_TYPES.MATERIAL)
  @IsString()
  @IsNotEmpty()
  @ApiPropertyOptional()
  materialCode?: string;

  @ValidateIf((item: CreateLegacyContractItemDto) => item.itemType === LINE_ITEM_TYPES.MATERIAL)
  @IsIn(MATERIAL_UNIT_VALUES)
  @ApiPropertyOptional({ enum: MATERIAL_UNIT_VALUES })
  unitOfMeasurementSelected?: (typeof MATERIAL_UNIT_VALUES)[number];

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  title: string | null;

  @IsNumber()
  @IsPositive()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  unitPrice: number | null;

  @IsNumber()
  @IsPositive()
  @ApiProperty({ description: 'Whole number for product lines; decimal allowed for material lines' })
  quantity: number;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  notes: string | null;

  @ValidateIf((item: CreateLegacyContractItemDto) => item.itemType === LINE_ITEM_TYPES.PRODUCT)
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateLegacyContractUnitDto)
  @ApiPropertyOptional({ type: [CreateLegacyContractUnitDto] })
  units?: CreateLegacyContractUnitDto[];
}
