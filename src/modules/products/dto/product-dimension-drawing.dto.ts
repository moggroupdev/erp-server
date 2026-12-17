import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { PRODUCT_DIMENSION_DRAWING_TITLE_MAX_LENGTH } from 'src/utils/helpers/product-dimension-drawing-file';

export class CreateProductDimensionDrawingDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(PRODUCT_DIMENSION_DRAWING_TITLE_MAX_LENGTH)
  @ApiProperty({ example: 'Shop drawing' })
  title: string;
}

export class UpdateProductDimensionDrawingDto extends CreateProductDimensionDrawingDto {}
