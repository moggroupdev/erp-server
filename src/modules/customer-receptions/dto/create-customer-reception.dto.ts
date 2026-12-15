import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUuidString, TrimToNull } from 'src/utils/decorators';
import { CreateCustomerReceptionMaterialItemDto } from './create-customer-reception-material-item.dto';
import { CreateCustomerReceptionProductItemDto } from './create-customer-reception-product-item.dto';

export class CreateCustomerReceptionDto {
  @IsUuidString()
  @IsNotEmpty()
  @ApiProperty()
  contractId: string;

  @IsInt()
  @IsPositive()
  @ApiProperty()
  legacyNumber: number;

  @IsDateString()
  @IsNotEmpty()
  @ApiProperty()
  receivedAt: string;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional()
  notes: string | null;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateCustomerReceptionProductItemDto)
  @ApiProperty({ type: [CreateCustomerReceptionProductItemDto] })
  items: CreateCustomerReceptionProductItemDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateCustomerReceptionMaterialItemDto)
  @ApiProperty({ type: [CreateCustomerReceptionMaterialItemDto] })
  materialItems: CreateCustomerReceptionMaterialItemDto[];
}
