import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUuidString, TrimToNull } from 'src/utils/decorators';
import { MATERIAL_UNIT_VALUES, PRODUCTION_SUB_DEPARTMENT_VALUES } from 'src/utils/constants';
import { type MaterialUnit, type ProductionSubDepartment } from 'src/utils/types';

export class CreateProductionPlanMaterialItemDto {
  @IsUuidString()
  @IsNotEmpty()
  @ApiProperty()
  contractItemId: string;

  @IsNumber()
  @IsPositive()
  @ApiProperty()
  quantity: number;

  @IsIn(MATERIAL_UNIT_VALUES)
  @IsNotEmpty()
  @ApiProperty({ enum: MATERIAL_UNIT_VALUES })
  unitOfMeasurementSelected: MaterialUnit;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  notes: string | null;
}

export class CreateProductionPlanBatchDto {
  @IsIn(PRODUCTION_SUB_DEPARTMENT_VALUES)
  @IsNotEmpty()
  @ApiProperty({ enum: PRODUCTION_SUB_DEPARTMENT_VALUES })
  department: ProductionSubDepartment;

  @IsUuidString()
  @IsNotEmpty()
  @ApiProperty()
  contractId: string;

  @IsDateString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  plannedDeliveryDate: string | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  currentAction: string | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  notes: string | null;

  @IsArray()
  @ArrayUnique()
  @IsUuidString({ each: true })
  @ApiProperty({ type: [String] })
  unitIds: string[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateProductionPlanMaterialItemDto)
  @ApiProperty({ type: [CreateProductionPlanMaterialItemDto] })
  materialItems: CreateProductionPlanMaterialItemDto[];
}
