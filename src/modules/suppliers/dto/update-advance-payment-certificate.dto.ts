import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { CreateAdvancePaymentCertificateDto } from './create-advance-payment-certificate.dto';

export class UpdateAdvancePaymentCertificateDto extends PartialType(CreateAdvancePaymentCertificateDto) {
  /** When true and no new file is uploaded, clears the existing attachment. */
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  @IsOptional()
  @ApiPropertyOptional()
  removeFile?: boolean;
}