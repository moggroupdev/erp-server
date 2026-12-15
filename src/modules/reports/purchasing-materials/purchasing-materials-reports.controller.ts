import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { PERMISSIONS } from 'src/utils/constants';
import { PurchasingMaterialsReportsService } from './purchasing-materials-reports.service';

@Controller('reports/purchasing-materials')
export class PurchasingMaterialsReportsController {
  constructor(private readonly service: PurchasingMaterialsReportsService) {}

  @Get('spending-summary')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_SPENDING_SUMMARY_REPORT)
  @ApiBearerAuth()
  getSpendingSummary(@Query('from') from?: string, @Query('to') to?: string, @Query('groupBy') groupBy?: string) {
    return this.service.getSpendingSummary({ from, to, groupBy });
  }

  @Get('price-history')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_PRICE_HISTORY_REPORT)
  @ApiBearerAuth()
  getPriceHistory(@Query('materialCode') materialCode: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.service.getPriceHistory({ materialCode, from, to });
  }

  @Get('category-stats')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_CATEGORY_STATS_REPORT)
  @ApiBearerAuth()
  getCategoryStats(
    @Query('mainCategoryId') mainCategoryId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.service.getCategoryStats({ mainCategoryId, from, to });
  }

  @Get('subcategory-stats')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_SUBCATEGORY_STATS_REPORT)
  @ApiBearerAuth()
  getSubCategoryStats(
    @Query('subCategoryId') subCategoryId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.service.getSubCategoryStats({ subCategoryId, from, to });
  }

  @Get('supplier-stats')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_SUPPLIER_STATS_REPORT)
  @ApiBearerAuth()
  getSupplierStats(
    @Query('supplierId') supplierId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('groupBy') groupBy?: string,
  ) {
    return this.service.getSupplierStats({ supplierId, from, to, groupBy });
  }

  @Get('supplier-comparison')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_SUPPLIER_COMPARISON_REPORT)
  @ApiBearerAuth()
  getSupplierComparison(
    @Query('supplierAId') supplierAId: string,
    @Query('supplierBId') supplierBId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.service.getSupplierComparison({ supplierAId, supplierBId, from, to });
  }

  @Get('total-amount-mismatches')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_TOTAL_AMOUNT_MISMATCHES_REPORT)
  @ApiBearerAuth()
  getTotalAmountMismatches(@Query('from') from?: string, @Query('to') to?: string) {
    return this.service.getTotalAmountMismatches({ from, to });
  }

  @Get('price-outliers')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_PRICE_OUTLIERS_REPORT)
  @ApiBearerAuth()
  getPriceOutliers(@Query('from') from?: string, @Query('to') to?: string, @Query('threshold') threshold?: string) {
    return this.service.getPriceOutliers({ from, to, threshold });
  }

  @Get('average-price-gaps')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_AVERAGE_PRICE_GAPS_REPORT)
  @ApiBearerAuth()
  getAveragePriceGaps(@Query('from') from?: string, @Query('to') to?: string, @Query('threshold') threshold?: string) {
    return this.service.getAveragePriceGaps({ from, to, threshold });
  }

  @Get('requisition-follow-up')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_REQUISITION_FOLLOW_UP_REPORT)
  @ApiBearerAuth()
  getRequisitionFollowUp(
    @Query('productionSubDepartment') productionSubDepartment?: string,
    @Query('forStock') forStock?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.service.getRequisitionFollowUp({
      productionSubDepartment,
      forStock: forStock === 'true' || forStock === '1',
      from,
      to,
    });
  }

  @Get('requisition-follow-up/excel')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.DOWNLOAD_MATERIAL_PURCHASING_REQUISITION_FOLLOW_UP_REPORT)
  @ApiBearerAuth()
  @Header('Cache-Control', 'no-store')
  downloadRequisitionFollowUpExcel(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('approvedOnly') approvedOnly?: string,
  ) {
    return this.service.downloadRequisitionFollowUpExcel({
      from,
      to,
      approvedOnly: approvedOnly === 'true' || approvedOnly === '1',
    });
  }

  @Get('requisition-history')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_MATERIAL_PURCHASING_REQUISITION_HISTORY_REPORT)
  @ApiBearerAuth()
  getRequisitionHistory(
    @Query('materialCode') materialCode: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.service.getRequisitionHistory({ materialCode, from, to });
  }
}
