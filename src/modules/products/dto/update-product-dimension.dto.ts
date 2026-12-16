import { IsBoolean, IsNumber, IsOptional, IsString, Min, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsLengthDepthXorDiameter, TrimToNull } from 'src/utils/decorators';

export class UpdateProductDimensionDto {
  @ValidateIf((o: UpdateProductDimensionDto) => o.diameter == null)
  @IsNumber()
  @Min(0)
  @ApiPropertyOptional()
  length: number | null;

  @ValidateIf((o: UpdateProductDimensionDto) => o.diameter == null)
  @IsNumber()
  @Min(0)
  @ApiPropertyOptional()
  depth: number | null;

  @ValidateIf((o: UpdateProductDimensionDto) => o.length == null && o.depth == null)
  @IsNumber()
  @Min(0)
  @ApiPropertyOptional()
  diameter: number | null;

  @IsNumber()
  @Min(0)
  @IsLengthDepthXorDiameter()
  @ApiProperty()
  height: number;

  @IsBoolean()
  @IsOptional()
  @ApiPropertyOptional()
  isStandard: boolean | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional()
  notes: string | null;
}
