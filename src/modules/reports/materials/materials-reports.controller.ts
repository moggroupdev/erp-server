import { Controller, Get, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { PERMISSIONS } from 'src/utils/constants';
import { MaterialsReportsService } from './materials-reports.service';

@Controller('reports/materials')
export class MaterialsReportsController {
  constructor(private readonly materialsReportsService: MaterialsReportsService) {}

  @Get('inventory-summary')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_INVENTORY_SUMMARY_REPORT)
  @ApiBearerAuth()
  getInventorySummary() {
    return this.materialsReportsService.getInventorySummary();
  }

  @Get('category-stats')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_CATEGORY_STATS_REPORT)
  @ApiBearerAuth()
  getCategoryStats(@Query('mainCategoryId', ParseUUIDPipe) mainCategoryId: string) {
    return this.materialsReportsService.getCategoryStats(mainCategoryId);
  }

  @Get('current-quantities')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_CURRENT_QUANTITIES_REPORT)
  @ApiBearerAuth()
  getCurrentQuantities() {
    return this.materialsReportsService.getCurrentQuantities();
  }

  @Get('stock-card')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_STOCK_CARD_REPORT)
  @ApiBearerAuth()
  getStockCard(@Query('materialCode') materialCode: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.materialsReportsService.getStockCard({ materialCode, from, to });
  }

  @Get('current-quantities-legacy')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_CURRENT_QUANTITIES_LEGACY_REPORT)
  @ApiBearerAuth()
  getCurrentQuantitiesLegacy() {
    return this.materialsReportsService.getCurrentQuantitiesLegacy();
  }

  @Get('stock-card-legacy')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_STOCK_CARD_LEGACY_REPORT)
  @ApiBearerAuth()
  getStockCardLegacy(@Query('materialCode') materialCode: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.materialsReportsService.getStockCardLegacy({ materialCode, from, to });
  }

  @Get('legacy-issue-permit-summary')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_LEGACY_ISSUE_PERMIT_SUMMARY_REPORT)
  @ApiBearerAuth()
  getLegacyIssuePermitSummary(@Query('from') from?: string, @Query('to') to?: string) {
    return this.materialsReportsService.getLegacyIssuePermitSummary({ from, to });
  }

  @Get('issue-permit-history')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_LEGACY_ISSUE_PERMIT_HISTORY_REPORT)
  @ApiBearerAuth()
  getIssuePermitHistory(
    @Query('materialCode') materialCode: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.materialsReportsService.getIssuePermitHistory({ materialCode, from, to });
  }
}
