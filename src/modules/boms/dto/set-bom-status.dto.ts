import { IsIn, IsNotEmpty } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { PRODUCT_BOM_STATUS_VALUES } from 'src/utils/constants';
import { type ProductBomStatus } from 'src/utils/types';

export class SetBomStatusDto {
  @IsIn(PRODUCT_BOM_STATUS_VALUES)
  @IsNotEmpty()
  @ApiProperty({ enum: PRODUCT_BOM_STATUS_VALUES })
  bomStatus: ProductBomStatus;
}
