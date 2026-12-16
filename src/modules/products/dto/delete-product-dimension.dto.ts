import { IsNotEmpty, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class DeleteProductDimensionDto {
  @IsString()
  @IsNotEmpty()
  @ApiProperty({ description: 'Must match the product code exactly' })
  confirmationCode: string;
}
