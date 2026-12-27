import { Type } from 'class-transformer';
import { IsArray, IsIn, IsNumber, IsOptional, IsString, Min, ValidateNested } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUuidString, TrimToNull } from 'src/utils/decorators';

export const PRODUCTION_PLAN_ITEM_ACTION_VALUES = ['complete', 'cancel'] as const;
export type ProductionPlanItemAction = (typeof PRODUCTION_PLAN_ITEM_ACTION_VALUES)[number];

export class UpdateProductionPlanUnitItemDto {
  @IsUuidString()
  @ApiProperty()
  id: string;

  @IsIn(PRODUCTION_PLAN_ITEM_ACTION_VALUES)
  @IsOptional()
  @ApiPropertyOptional({ enum: PRODUCTION_PLAN_ITEM_ACTION_VALUES, nullable: true })
  action?: ProductionPlanItemAction | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  notes?: string | null;
}

export class UpdateProductionPlanMaterialItemDto {
  @IsUuidString()
  @ApiProperty()
  id: string;

  @IsIn(PRODUCTION_PLAN_ITEM_ACTION_VALUES)
  @IsOptional()
  @ApiPropertyOptional({ enum: PRODUCTION_PLAN_ITEM_ACTION_VALUES, nullable: true })
  action?: ProductionPlanItemAction | null;

  @IsNumber()
  @Min(0)
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  completedQuantity?: number | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  notes?: string | null;
}

export class UpdateProductionPlanItemsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateProductionPlanUnitItemDto)
  @ApiProperty({ type: [UpdateProductionPlanUnitItemDto] })
  items: UpdateProductionPlanUnitItemDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateProductionPlanMaterialItemDto)
  @ApiProperty({ type: [UpdateProductionPlanMaterialItemDto] })
  materialItems: UpdateProductionPlanMaterialItemDto[];
}
