import { Type } from 'class-transformer';
import { IsArray, IsDateString, IsNotEmpty, IsOptional, IsString, ValidateNested } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUuidString, TrimToNull } from 'src/utils/decorators';
import { CreateCustomerReturnMaterialItemDto } from './create-customer-return-material-item.dto';
import { CreateCustomerReturnProductItemDto } from './create-customer-return-product-item.dto';

export class CreateCustomerReturnDto {
  @IsUuidString()
  @IsNotEmpty()
  @ApiProperty()
  contractId: string;

  @IsDateString()
  @IsNotEmpty()
  @ApiProperty()
  returnedAt: string;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional()
  notes: string | null;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateCustomerReturnProductItemDto)
  @ApiProperty({ type: [CreateCustomerReturnProductItemDto] })
  items: CreateCustomerReturnProductItemDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateCustomerReturnMaterialItemDto)
  @ApiProperty({ type: [CreateCustomerReturnMaterialItemDto] })
  materialItems: CreateCustomerReturnMaterialItemDto[];
}
