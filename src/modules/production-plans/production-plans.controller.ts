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
import { ProductionPlanItemIdsDto } from './dto/production-plan-item-ids.dto';
import { UpdateProductionPlanCurrentActionDto } from './dto/update-production-plan-current-action.dto';
import { UpdateProductionPlanDeliveryDateDto } from './dto/update-production-plan-delivery-date.dto';
import { UpdateProductionPlanMaterialQuantityDto } from './dto/update-production-plan-material-quantity.dto';
import { UpdateProductionPlanNotesDto } from './dto/update-production-plan-notes.dto';
import { ProductionPlansService } from './production-plans.service';

@Controller('production-plans')
export class ProductionPlansController {
  constructor(private readonly productionPlansService: ProductionPlansService) {}

  @Get('board')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_PRODUCTION_PLANS)
  @ApiBearerAuth()
  getBoard(@Query() query: ProductionPlanBoardQueryDto) {
    return this.productionPlansService.getBoard(query);
  }

  @Get('eligible')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_PRODUCTION_PLAN_BATCH)
  @ApiBearerAuth()
  getEligible(@Query() query: ProductionPlanEligibleQueryDto) {
    return this.productionPlansService.getEligible(query.department, query.contractId);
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

  @Patch('batches/:id/current-action')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_PRODUCTION_PLAN_CURRENT_ACTION)
  @ApiBearerAuth()
  updateCurrentAction(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductionPlanCurrentActionDto) {
    return this.productionPlansService.updateCurrentAction(id, dto);
  }

  @Patch('batches/:id/delivery-date')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_PRODUCTION_PLAN_DELIVERY_DATE)
  @ApiBearerAuth()
  updateDeliveryDate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductionPlanDeliveryDateDto) {
    return this.productionPlansService.updateDeliveryDate(id, dto);
  }

  @Patch('batches/:id/notes')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_PRODUCTION_PLAN_NOTES)
  @ApiBearerAuth()
  updateNotes(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductionPlanNotesDto) {
    return this.productionPlansService.updateNotes(id, dto);
  }

  @Post('batches/:id/units/complete')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.COMPLETE_PRODUCTION_PLAN_UNIT)
  @ApiBearerAuth()
  completeUnits(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductionPlanItemIdsDto, @RequestUser() user: User) {
    return this.productionPlansService.completeUnits(id, dto, user);
  }

  @Post('batches/:id/units/cancel')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.CANCEL_PRODUCTION_PLAN_UNIT)
  @ApiBearerAuth()
  cancelUnits(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductionPlanItemIdsDto, @RequestUser() user: User) {
    return this.productionPlansService.cancelUnits(id, dto, user);
  }

  @Patch('batches/:id/units/:itemId/notes')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_PRODUCTION_PLAN_ITEM_NOTES)
  @ApiBearerAuth()
  updateUnitItemNotes(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdateProductionPlanNotesDto,
  ) {
    return this.productionPlansService.updateUnitItemNotes(id, itemId, dto);
  }

  @Patch('batches/:id/materials/:itemId/completed-quantity')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.COMPLETE_PRODUCTION_PLAN_MATERIAL_ITEM)
  @ApiBearerAuth()
  setMaterialCompletedQuantity(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdateProductionPlanMaterialQuantityDto,
  ) {
    return this.productionPlansService.setMaterialCompletedQuantity(id, itemId, dto);
  }

  @Patch('batches/:id/materials/:itemId/cancelled-quantity')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.CANCEL_PRODUCTION_PLAN_MATERIAL_ITEM)
  @ApiBearerAuth()
  setMaterialCancelledQuantity(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdateProductionPlanMaterialQuantityDto,
  ) {
    return this.productionPlansService.setMaterialCancelledQuantity(id, itemId, dto);
  }

  @Patch('batches/:id/materials/:itemId/notes')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_PRODUCTION_PLAN_ITEM_NOTES)
  @ApiBearerAuth()
  updateMaterialItemNotes(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdateProductionPlanNotesDto,
  ) {
    return this.productionPlansService.updateMaterialItemNotes(id, itemId, dto);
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
  cancelBatch(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelProductionPlanBatchDto, @RequestUser() user: User) {
    return this.productionPlansService.cancelBatch(id, dto, user);
  }
}
