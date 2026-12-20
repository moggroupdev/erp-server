import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { PERMISSIONS } from 'src/utils/constants';
import { SalesReportsService } from './sales-reports.service';

@Controller('reports/sales')
export class SalesReportsController {
  constructor(private readonly service: SalesReportsService) {}

  @Get('contracts-summary')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SALES_CONTRACTS_SUMMARY_REPORT)
  @ApiBearerAuth()
  getContractsSummary(@Query('from') from?: string, @Query('to') to?: string, @Query('sort') sort?: string) {
    return this.service.getContractsSummary({ from, to, sort });
  }

  @Get('item-sales')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SALES_ITEM_SALES_REPORT)
  @ApiBearerAuth()
  getItemSales(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sort') sort?: string,
    @Query('mainCategoryId') mainCategoryId?: string,
    @Query('subCategoryId') subCategoryId?: string,
    @Query('scope') scope?: string,
  ) {
    return this.service.getItemSales({ from, to, sort, mainCategoryId, subCategoryId, scope });
  }

  @Get('product-history')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SALES_PRODUCT_HISTORY_REPORT)
  @ApiBearerAuth()
  getProductHistory(@Query('productCode') productCode: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.service.getProductHistory({ productCode, from, to });
  }

  @Get('customer-sales')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SALES_CUSTOMER_REPORT)
  @ApiBearerAuth()
  getCustomerSales(
    @Query('customerId') customerId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sort') sort?: string,
  ) {
    return this.service.getCustomerSales({ customerId, from, to, sort });
  }

  @Get('contract-receptions')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SALES_CONTRACT_RECEPTION_REPORT)
  @ApiBearerAuth()
  getContractReceptions(@Query('from') from?: string, @Query('to') to?: string) {
    return this.service.getContractReceptions({ from, to });
  }
}
