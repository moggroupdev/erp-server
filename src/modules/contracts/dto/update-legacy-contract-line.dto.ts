import { OmitType } from '@nestjs/swagger';
import { UpdateLegacyContractItemDto } from './update-legacy-contract-item.dto';

/** Body for `PATCH /contracts/legacy/:id/items/:itemId`. The path identifies the line. */
export class UpdateLegacyContractLineDto extends OmitType(UpdateLegacyContractItemDto, ['id'] as const) {}
