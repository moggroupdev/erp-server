import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TrimToNull } from 'src/utils/decorators';
import { PRODUCTION_SUB_DEPARTMENT_VALUES } from 'src/utils/constants';
import { type ProductionSubDepartment } from 'src/utils/types';
import { CreateMaterialPurchaseRequisitionItemDto } from './create-material-purchase-requisition-item.dto';

export class CreateMaterialPurchaseRequisitionDto {
  @IsBoolean()
  @IsOptional()
  @ApiPropertyOptional({ default: false })
  forStock?: boolean;

  @ValidateIf((dto: CreateMaterialPurchaseRequisitionDto) => dto.forStock !== true)
  @IsIn(PRODUCTION_SUB_DEPARTMENT_VALUES)
  @ApiPropertyOptional({ enum: PRODUCTION_SUB_DEPARTMENT_VALUES })
  productionSubDepartment?: ProductionSubDepartment | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional()
  notes: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateMaterialPurchaseRequisitionItemDto)
  @ApiProperty({ type: [CreateMaterialPurchaseRequisitionItemDto] })
  items: CreateMaterialPurchaseRequisitionItemDto[];
}
