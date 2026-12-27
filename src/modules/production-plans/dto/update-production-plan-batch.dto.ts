import { IsDateString, IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { TrimToNull } from 'src/utils/decorators';

export class UpdateProductionPlanBatchDto {
  @IsDateString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  plannedDeliveryDate?: string | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  currentAction?: string | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  notes?: string | null;
}
