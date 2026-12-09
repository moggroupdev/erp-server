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
}
