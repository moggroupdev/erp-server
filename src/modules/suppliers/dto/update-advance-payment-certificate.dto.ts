import { PartialType } from '@nestjs/swagger';
import { CreateAdvancePaymentCertificateDto } from './create-advance-payment-certificate.dto';

export class UpdateAdvancePaymentCertificateDto extends PartialType(CreateAdvancePaymentCertificateDto) {}
