import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { RequestUser } from 'src/modules/auth/decorators/request-user.decorator';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { PERMISSIONS } from 'src/utils/constants';
import { type User } from 'src/utils/types';
import { CancelProductionPlanBatchDto } from './dto/cancel-production-plan-batch.dto';
import { CarryOverProductionPlanBatchDto } from './dto/carry-over-production-plan-batch.dto';
import { CreateProductionPlanBatchDto } from './dto/create-production-plan-batch.dto';
import { ProductionPlanBoardQueryDto } from './dto/board-query.dto';
import { ProductionPlanContractsQueryDto } from './dto/contracts-query.dto';
import { ProductionPlanEligibleQueryDto } from './dto/eligible-query.dto';
import { UpdateProductionPlanBatchDto } from './dto/update-production-plan-batch.dto';
import { UpdateProductionPlanItemsDto } from './dto/update-production-plan-items.dto';
import { ProductionPlansService } from './production-plans.service';

@Controller('production-plans')
export class ProductionPlansController {
  constructor(private readonly productionPlansService: ProductionPlansService) {}

  @Get('board')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_PRODUCTION_PLANS)
  @ApiBearerAuth()
  getBoard(@Query() query: ProductionPlanBoardQueryDto, @RequestUser() user: User) {
    return this.productionPlansService.getBoard(query.department, user);
  }

  @Get('eligible')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_PRODUCTION_PLAN_BATCH)
  @ApiBearerAuth()
  getEligible(@Query() query: ProductionPlanEligibleQueryDto, @RequestUser() user: User) {
    return this.productionPlansService.getEligible(query.department, query.contractId, user);
  }

  @Get('contracts')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_PRODUCTION_PLAN_BATCH)
  @ApiBearerAuth()
  lookupContracts(@Query() query: ProductionPlanContractsQueryDto) {
    return this.productionPlansService.lookupContracts(query.keyword);
  }

  @Get('batches/:id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_PRODUCTION_PLANS)
  @ApiBearerAuth()
  getBatch(@Param('id', ParseUUIDPipe) id: string) {
    return this.productionPlansService.getBatch(id);
  }

  @Post('batches')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_PRODUCTION_PLAN_BATCH)
  @ApiBearerAuth()
  createBatch(@Body() dto: CreateProductionPlanBatchDto, @RequestUser() user: User) {
    return this.productionPlansService.createBatch(dto, user);
  }

  @Patch('batches/:id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_PRODUCTION_PLAN_BATCH)
  @ApiBearerAuth()
  updateBatch(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductionPlanBatchDto) {
    return this.productionPlansService.updateBatch(id, dto);
  }

  @Patch('batches/:id/items')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_PRODUCTION_PLAN_ITEMS)
  @ApiBearerAuth()
  updateItems(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductionPlanItemsDto) {
    return this.productionPlansService.updateItems(id, dto);
  }

  @Post('batches/:id/carry-over')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.CARRY_OVER_PRODUCTION_PLAN_BATCH)
  @ApiBearerAuth()
  carryOver(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CarryOverProductionPlanBatchDto,
    @RequestUser() user: User,
  ) {
    return this.productionPlansService.carryOver(id, dto, user);
  }

  @Post('batches/:id/cancel')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.CANCEL_PRODUCTION_PLAN_BATCH)
  @ApiBearerAuth()
  cancelBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelProductionPlanBatchDto,
    @RequestUser() user: User,
  ) {
    return this.productionPlansService.cancelBatch(id, dto, user);
  }

  @Patch('units/:productUnitId/clear-production-finished')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.CLEAR_PRODUCT_UNIT_PRODUCTION_FINISHED_AT)
  @ApiBearerAuth()
  clearProductionFinished(@Param('productUnitId', ParseUUIDPipe) productUnitId: string) {
    return this.productionPlansService.clearProductionFinished(productUnitId);
  }
}
