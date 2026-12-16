import {
  Controller,
  Get,
  Post,
  Body,
  Put,
  Patch,
  Delete,
  HttpCode,
  Param,
  ParseUUIDPipe,
  UseGuards,
  Query,
  Header,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { ApiListQueries } from 'src/utils/decorators';
import { type QueryParams, type User } from 'src/utils/types';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { RequestUser } from 'src/modules/auth/decorators/request-user.decorator';
import { PERMISSIONS } from 'src/utils/constants';
import { ProductsService } from './products.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { CreateProductDimensionDto } from './dto/create-product-dimension.dto';
import { UpdateProductDimensionDto } from './dto/update-product-dimension.dto';
import { DeleteProductDimensionDto } from './dto/delete-product-dimension.dto';
import { SetProductProductionRoutesDto } from './dto/set-product-production-routes.dto';
import { SetProductPricingFactorDto } from './dto/set-product-pricing-factor.dto';
import { ProductsRenderer } from './products.renderer';
import { ExportProductsExcelQueryDto } from './dto/export-products-excel-query.dto';

@Controller('products')
export class ProductsController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly productsRenderer: ProductsRenderer,
  ) {}

  @Post()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_PRODUCT)
  @ApiBearerAuth()
  create(@Body() createProductDto: CreateProductDto, @RequestUser() user: User) {
    return this.productsService.create(createProductDto, user);
  }

  @Get()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_PRODUCTS)
  @ApiBearerAuth()
  @ApiListQueries()
  list(@Query() query: QueryParams, @RequestUser() user: User) {
    return this.productsService.list(query, user);
  }

  // Not protected endpoint
  @Get('catalog')
  @Header('Content-Type', 'text/html; charset=utf-8')
  catalog(): Promise<string> {
    return this.productsRenderer.renderCatatlog();
  }

  @Get('excel')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.PRINT_PRODUCTS_LIST)
  @ApiBearerAuth()
  @Header('Cache-Control', 'no-store')
  excel(@Query() query: ExportProductsExcelQueryDto) {
    return this.productsService.exportCatalogExcel(query);
  }

  @Get(':code')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_PRODUCTS)
  @ApiBearerAuth()
  get(@Param('code') code: string, @RequestUser() user: User) {
    return this.productsService.get(code, user);
  }

  @Put(':code')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_PRODUCT)
  @ApiBearerAuth()
  update(@Param('code') code: string, @Body() updateProductDto: UpdateProductDto, @RequestUser() user: User) {
    return this.productsService.update(code, updateProductDto, user);
  }

  @Patch(':code/pricing-factor')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.SET_PRODUCT_PRICING_FACTOR)
  @ApiBearerAuth()
  setPricingFactor(@Param('code') code: string, @Body() dto: SetProductPricingFactorDto) {
    return this.productsService.setPricingFactor(code, dto);
  }

  // ========================= Dimensions =========================

  @Post(':code/dimensions')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_PRODUCT_DIMENSION)
  @ApiBearerAuth()
  addDimension(
    @Param('code') code: string,
    @Body() createProductDimensionDto: CreateProductDimensionDto,
    @RequestUser() user: User,
  ) {
    return this.productsService.addDimension(code, createProductDimensionDto, user);
  }

  @Get(':code/dimensions')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_PRODUCTS)
  @ApiBearerAuth()
  listDimensions(@Param('code') code: string) {
    return this.productsService.listDimensions(code);
  }

  @Put(':code/dimensions/:dimensionId')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_PRODUCT_DIMENSION)
  @ApiBearerAuth()
  updateDimension(
    @Param('code') code: string,
    @Param('dimensionId', ParseUUIDPipe) dimensionId: string,
    @Body() updateProductDimensionDto: UpdateProductDimensionDto,
  ) {
    return this.productsService.updateDimension(code, dimensionId, updateProductDimensionDto);
  }

  @Get(':code/dimensions/:dimensionId/delete-impact')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.DELETE_PRODUCT_DIMENSION)
  @ApiBearerAuth()
  getDimensionDeleteImpact(@Param('code') code: string, @Param('dimensionId', ParseUUIDPipe) dimensionId: string) {
    return this.productsService.getDimensionDeleteImpact(code, dimensionId);
  }

  @Delete(':code/dimensions/:dimensionId')
  @HttpCode(204)
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.DELETE_PRODUCT_DIMENSION)
  @ApiBearerAuth()
  deleteDimension(
    @Param('code') code: string,
    @Param('dimensionId', ParseUUIDPipe) dimensionId: string,
    @Body() deleteProductDimensionDto: DeleteProductDimensionDto,
  ) {
    return this.productsService.deleteDimension(code, dimensionId, deleteProductDimensionDto);
  }

  // ========================= Production Routes =========================

  @Put(':code/production-routes')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_PRODUCT)
  @ApiBearerAuth()
  setProductionRoutes(@Param('code') code: string, @Body() setProductProductionRoutesDto: SetProductProductionRoutesDto) {
    return this.productsService.setProductionRoutes(code, setProductProductionRoutesDto);
  }

  @Get(':code/production-routes')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_PRODUCTS)
  @ApiBearerAuth()
  listProductionRoutes(@Param('code') code: string) {
    return this.productsService.listProductionRoutes(code);
  }
}
