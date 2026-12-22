import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { RequestUser } from 'src/modules/auth/decorators/request-user.decorator';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { PERMISSIONS } from 'src/utils/constants';
import { ApiListQueries } from 'src/utils/decorators';
import { type QueryParams, type User } from 'src/utils/types';
import { CustomerReturnsService } from './customer-returns.service';
import { CreateCustomerReturnDto } from './dto/create-customer-return.dto';
import { UpdateCustomerReturnDto } from './dto/update-customer-return.dto';

@Controller('customer-returns')
export class CustomerReturnsController {
  constructor(private readonly customerReturnsService: CustomerReturnsService) {}

  @Get()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_CUSTOMER_RETURNS)
  @ApiBearerAuth()
  @ApiListQueries()
  list(@Query() query: QueryParams) {
    return this.customerReturnsService.list(query);
  }

  @Get('returnable/:contractId')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_CUSTOMER_RETURNS)
  @ApiBearerAuth()
  getReturnable(
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Query('excludeReturnId') excludeReturnId?: string,
  ) {
    return this.customerReturnsService.getReturnable(contractId, excludeReturnId ?? null);
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_CUSTOMER_RETURNS)
  @ApiBearerAuth()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.customerReturnsService.get(id);
  }

  @Post()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_CUSTOMER_RETURN)
  @ApiBearerAuth()
  create(@Body() createDto: CreateCustomerReturnDto, @RequestUser() user: User) {
    return this.customerReturnsService.create(createDto, user);
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_CUSTOMER_RETURN)
  @ApiBearerAuth()
  update(@Param('id', ParseUUIDPipe) id: string, @Body() updateDto: UpdateCustomerReturnDto) {
    return this.customerReturnsService.update(id, updateDto);
  }
}
