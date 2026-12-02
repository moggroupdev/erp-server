import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { ApiListQueries } from 'src/utils/decorators';
import { type QueryParams } from 'src/utils/types';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { PERMISSIONS } from 'src/utils/constants';
import { AuditLogsService } from './audit-logs.service';

@Controller('audit-logs')
export class AuditLogsController {
  constructor(private readonly auditLogsService: AuditLogsService) {}

  @Get()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_AUDIT_LOGS)
  @ApiBearerAuth()
  @ApiListQueries()
  list(@Query() query: QueryParams) {
    return this.auditLogsService.list(query);
  }

  @Get('materials/:code/timeline')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_AUDIT_LOGS)
  @ApiBearerAuth()
  materialTimeline(
    @Param('code') code: string,
    @Query() query: { page?: string; limit?: string },
  ) {
    return this.auditLogsService.materialTimeline(code, query);
  }

  @Get('operation-names')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_AUDIT_LOGS)
  @ApiBearerAuth()
  listOperationNames(@Query('keyword') keyword?: string) {
    return this.auditLogsService.listOperationNames(keyword);
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_AUDIT_LOGS)
  @ApiBearerAuth()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.auditLogsService.get(id);
  }
}
