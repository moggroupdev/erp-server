import { Type } from 'class-transformer';
import { IsArray, IsDateString, IsNumber, IsOptional, IsString, Min, ValidateNested } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUuidString, TrimToNull } from 'src/utils/decorators';

export class CarryOverMaterialProgressDto {
  @IsUuidString()
  @ApiProperty()
  id: string;

  @IsNumber()
  @Min(0)
  @ApiProperty()
  completedQuantity: number;
}

export class CarryOverProductionPlanBatchDto {
  @IsDateString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  plannedDeliveryDate: string | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  notes: string | null;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CarryOverMaterialProgressDto)
  @IsOptional()
  @ApiPropertyOptional({ type: [CarryOverMaterialProgressDto] })
  materialProgress?: CarryOverMaterialProgressDto[];
}
