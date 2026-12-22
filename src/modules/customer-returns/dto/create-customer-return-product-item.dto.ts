import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUuidString, TrimToNull } from 'src/utils/decorators';

export class CreateCustomerReturnProductItemDto {
  @IsUuidString()
  @IsNotEmpty()
  @ApiProperty()
  customerReceptionItemId: string;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional()
  notes: string | null;
}
