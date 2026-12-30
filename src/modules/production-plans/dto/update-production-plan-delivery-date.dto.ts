import { IsDateString, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateProductionPlanDeliveryDateDto {
  @IsDateString()
  @IsOptional()
  @ApiPropertyOptional({ nullable: true })
  plannedDeliveryDate: string | null;
}
