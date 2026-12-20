import { IsBoolean, IsNotEmpty, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Trim } from 'src/utils/decorators';

export class CancelContractDto {
  @Trim()
  @IsString()
  @IsNotEmpty()
  @ApiProperty()
  cancellationReason: string;

  @IsBoolean()
  @ApiProperty()
  cancelUnitsAndPlans: boolean;
}
