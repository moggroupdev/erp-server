import { IsNotEmpty, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/** Paper number (no -N suffix) used to find the latest SST permit header. */
export class LookupSstHeaderQueryDto {
  @IsString()
  @IsNotEmpty()
  @ApiProperty({ description: 'Paper number without an SST -N suffix.' })
  issuePermitNumber: string;
}
