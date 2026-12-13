import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { ApiListQueries } from 'src/utils/decorators';
import { type QueryParams, type User } from 'src/utils/types';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { RequestUser } from 'src/modules/auth/decorators/request-user.decorator';
import { PERMISSIONS } from 'src/utils/constants';
import { LegacyIssuePermitsService } from './legacy-issue-permits.service';
import { CreateLegacyIssuePermitDto } from './dto/create-legacy-issue-permit.dto';
import { CreateLegacyIssuePermitItemDto } from './dto/create-legacy-issue-permit-item.dto';
import { UpdateLegacyIssuePermitDto } from './dto/update-legacy-issue-permit.dto';
import { UpdateLegacyIssuePermitItemDto } from './dto/update-legacy-issue-permit-item.dto';
import { ReorderLegacyIssuePermitItemsDto } from './dto/reorder-legacy-issue-permit-items.dto';
import { ListLegacyIssuePermitPrintFiltersQueryDto } from './dto/list-print-filters-query.dto';
import { LookupSstHeaderQueryDto } from './dto/lookup-sst-header-query.dto';
import { CancelLegacyIssuePermitDto } from './dto/cancel-legacy-issue-permit.dto';

@Controller('legacy-issue-permits')
export class LegacyIssuePermitsController {
  constructor(private readonly legacyIssuePermitsService: LegacyIssuePermitsService) {}

  @Post()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_LEGACY_ISSUE_PERMIT)
  @ApiBearerAuth()
  create(@Body() createDto: CreateLegacyIssuePermitDto, @RequestUser() user: User) {
    return this.legacyIssuePermitsService.create(createDto, user);
  }

  @Get()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_LEGACY_ISSUE_PERMITS)
  @ApiBearerAuth()
  @ApiListQueries()
  list(@Query() query: QueryParams) {
    return this.legacyIssuePermitsService.list(query);
  }

  @Get('items-with-notes')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_LEGACY_ISSUE_PERMITS)
  @ApiBearerAuth()
  listNotedItems(@Query() query: ListLegacyIssuePermitPrintFiltersQueryDto) {
    return this.legacyIssuePermitsService.listNotedItems(query);
  }

  @Get('with-empty-items')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_LEGACY_ISSUE_PERMITS)
  @ApiBearerAuth()
  listWithEmptyItems(@Query() query: ListLegacyIssuePermitPrintFiltersQueryDto) {
    return this.legacyIssuePermitsService.listWithEmptyItems(query);
  }

  @Get('sst-header')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.LOOKUP_LEGACY_ISSUE_PERMIT_SST_HEADER)
  @ApiBearerAuth()
  lookupSstHeader(@Query() query: LookupSstHeaderQueryDto) {
    return this.legacyIssuePermitsService.lookupSstHeader(query.issuePermitNumber);
  }

  @Get(':id/neighbors')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_LEGACY_ISSUE_PERMITS)
  @ApiBearerAuth()
  getNeighbors(@Param('id', ParseUUIDPipe) id: string, @Query() query: QueryParams) {
    return this.legacyIssuePermitsService.getNeighbors(id, query);
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_LEGACY_ISSUE_PERMITS)
  @ApiBearerAuth()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.legacyIssuePermitsService.get(id);
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_LEGACY_ISSUE_PERMIT)
  @ApiBearerAuth()
  updateHeader(@Param('id', ParseUUIDPipe) id: string, @Body() updateDto: UpdateLegacyIssuePermitDto) {
    return this.legacyIssuePermitsService.updateHeader(id, updateDto);
  }

  @Post(':id/cancel')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.CANCEL_LEGACY_ISSUE_PERMIT)
  @ApiBearerAuth()
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() cancelDto: CancelLegacyIssuePermitDto,
    @RequestUser() user: User,
  ) {
    return this.legacyIssuePermitsService.cancel(id, cancelDto, user);
  }

  @Post(':id/restore')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.RESTORE_LEGACY_ISSUE_PERMIT)
  @ApiBearerAuth()
  restore(@Param('id', ParseUUIDPipe) id: string) {
    return this.legacyIssuePermitsService.restore(id);
  }

  @Post(':id/items')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_LEGACY_ISSUE_PERMIT)
  @ApiBearerAuth()
  addItem(@Param('id', ParseUUIDPipe) id: string, @Body() createDto: CreateLegacyIssuePermitItemDto) {
    return this.legacyIssuePermitsService.addItem(id, createDto);
  }

  @Patch(':id/items-order')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_LEGACY_ISSUE_PERMIT)
  @ApiBearerAuth()
  reorderItems(@Param('id', ParseUUIDPipe) id: string, @Body() reorderDto: ReorderLegacyIssuePermitItemsDto) {
    return this.legacyIssuePermitsService.reorderItems(id, reorderDto);
  }

  @Patch(':id/items/:itemId')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_LEGACY_ISSUE_PERMIT)
  @ApiBearerAuth()
  updateItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() updateDto: UpdateLegacyIssuePermitItemDto,
  ) {
    return this.legacyIssuePermitsService.updateItem(id, itemId, updateDto);
  }

  @Delete(':id/items/:itemId')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_LEGACY_ISSUE_PERMIT)
  @ApiBearerAuth()
  deleteItem(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.legacyIssuePermitsService.deleteItem(id, itemId);
  }
}
