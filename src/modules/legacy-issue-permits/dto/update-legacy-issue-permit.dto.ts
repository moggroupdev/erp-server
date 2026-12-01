import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateLegacyIssuePermitDto } from './create-legacy-issue-permit.dto';

/** Header-only update. Cancel/restore use dedicated endpoints (not `isCancelled` here). */
export class UpdateLegacyIssuePermitDto extends PartialType(
  OmitType(CreateLegacyIssuePermitDto, ['items'] as const),
) {}