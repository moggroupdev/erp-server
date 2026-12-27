import { IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Trim } from 'src/utils/decorators';

export class ProductionPlanContractsQueryDto {
  @Trim()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional()
  keyword?: string;
}
