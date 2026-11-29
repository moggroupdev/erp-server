import { IsUUID } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CopyBomDto {
  @IsUUID()
  @ApiProperty()
  sourceDimensionId: string;
}
