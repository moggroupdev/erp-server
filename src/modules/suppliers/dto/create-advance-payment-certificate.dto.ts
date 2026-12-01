import { Transform } from 'class-transformer';
import { IsDateString, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TrimToNull } from 'src/utils/decorators';

function emptyToNull({ value }: { value: unknown }) {
  if (value === undefined || value === null || value === '') return null;
  return value;
}

export class CreateAdvancePaymentCertificateDto {
  @IsDateString()
  @IsNotEmpty()
  @ApiProperty({ example: '2026-01-01' })
  validFrom: string;

  @IsDateString()
  @IsNotEmpty()
  @ApiProperty({ example: '2026-12-31' })
  validTo: string;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional()
  requestNumber?: string | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional()
  officeReferenceNumber?: string | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional()
  issuedNumber?: string | null;

  @Transform(emptyToNull)
  @IsDateString()
  @IsOptional()
  @ApiPropertyOptional({ example: '2025-10-30' })
  noticeDate?: string | null;

  @TrimToNull()
  @IsString()
  @IsOptional()
  @ApiPropertyOptional()
  notes?: string | null;
}
