import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { PERMISSIONS } from 'src/utils/constants';
import { ProductionReportsService } from './production-reports.service';

@Controller('reports/production')
export class ProductionReportsController {
  constructor(private readonly service: ProductionReportsService) {}

  @Get('bom-follow-up')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_PRODUCT_BOM_FOLLOW_UP_REPORT)
  @ApiBearerAuth()
  getBomFollowUp(
    @Query('bomStatus') bomStatus?: string,
    @Query('mainCategoryId') mainCategoryId?: string,
    @Query('keyword') keyword?: string,
    @Query('isStandard') isStandard?: string,
    @Query('emptyOnly') emptyOnly?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.getBomFollowUp({
      bomStatus,
      mainCategoryId,
      keyword,
      isStandard,
      emptyOnly,
      page,
      limit,
    });
  }
}
