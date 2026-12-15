import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { RequestUser } from 'src/modules/auth/decorators/request-user.decorator';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { PERMISSIONS } from 'src/utils/constants';
import { ApiListQueries } from 'src/utils/decorators';
import { type QueryParams, type User } from 'src/utils/types';
import { CustomerReceptionsService } from './customer-receptions.service';
import { CreateCustomerReceptionDto } from './dto/create-customer-reception.dto';
import { UpdateCustomerReceptionDto } from './dto/update-customer-reception.dto';

@Controller('customer-receptions')
export class CustomerReceptionsController {
  constructor(private readonly customerReceptionsService: CustomerReceptionsService) {}

  @Get()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_CUSTOMER_RECEPTIONS)
  @ApiBearerAuth()
  @ApiListQueries()
  list(@Query() query: QueryParams) {
    return this.customerReceptionsService.list(query);
  }

  @Get('next-legacy-number')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_CUSTOMER_RECEPTION)
  @ApiBearerAuth()
  getNextLegacyNumber() {
    return this.customerReceptionsService.getNextLegacyNumber();
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_CUSTOMER_RECEPTIONS)
  @ApiBearerAuth()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.customerReceptionsService.get(id);
  }

  @Post()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_CUSTOMER_RECEPTION)
  @ApiBearerAuth()
  create(@Body() createDto: CreateCustomerReceptionDto, @RequestUser() user: User) {
    return this.customerReceptionsService.create(createDto, user);
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_CUSTOMER_RECEPTION)
  @ApiBearerAuth()
  update(@Param('id', ParseUUIDPipe) id: string, @Body() updateDto: UpdateCustomerReceptionDto) {
    return this.customerReceptionsService.update(id, updateDto);
  }
}
