import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { LocaleMiddleware } from './utils/middlewares/locale.middleware';
import { LoggerMiddleware } from './utils/middlewares/logger.middleware';
import { AuditContextMiddleware } from './utils/middlewares/audit-context.middleware';
import { AuditContextInterceptor } from './utils/interceptors/audit-context.interceptor';
import { DatabaseModule } from './database/database.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { AuthModule } from './modules/auth/auth.module';
import { ProfileModule } from './modules/profile/profile.module';
import { DepartmentsModule } from './modules/departments/departments.module';
import { ProductionDepartmentManagersModule } from './modules/production-department-managers/production-department-managers.module';
import { LocationsModule } from './modules/locations/locations.module';
import { RolesModule } from './modules/roles/roles.module';
import { UsersModule } from './modules/users/users.module';
import { SuppliersModule } from './modules/suppliers/suppliers.module';
import { CustomersModule } from './modules/customers/customers.module';
import { ContractsModule } from './modules/contracts/contracts.module';
import { CustomerReceptionsModule } from './modules/customer-receptions/customer-receptions.module';
import { CustomerReturnsModule } from './modules/customer-returns/customer-returns.module';
import { ProductUnitsModule } from './modules/product-units/product-units.module';
import { ProductionPlansModule } from './modules/production-plans/production-plans.module';
import { CategoriesModule } from './modules/categories/categories.module';
import { MaterialsModule } from './modules/materials/materials.module';
import { MmBomsModule } from './modules/mm-boms/mm-boms.module';
import { ProductsModule } from './modules/products/products.module';
import { BomsModule } from './modules/boms/boms.module';
import { InventoryTransactionsModule } from './modules/inventory-transactions/inventory-transactions.module';
import { MaterialPurchaseOrdersModule } from './modules/material-purchase-orders/material-purchase-orders.module';
import { RequestForQuotationsModule } from './modules/request-for-quotations/request-for-quotations.module';
import { LegacyIssuePermitsModule } from './modules/legacy-issue-permits/legacy-issue-permits.module';
import { LegacyReceiptPermitsModule } from './modules/legacy-receipt-permits/legacy-receipt-permits.module';
import { ReportsModule } from './modules/reports/reports.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    AuditLogsModule,
    AuthModule,
    ProfileModule,
    DepartmentsModule,
    ProductionDepartmentManagersModule,
    LocationsModule,
    RolesModule,
    UsersModule,
    SuppliersModule,
    CustomersModule,
    ContractsModule,
    CustomerReceptionsModule,
    CustomerReturnsModule,
    ProductUnitsModule,
    ProductionPlansModule,
    CategoriesModule,
    MaterialsModule,
    MmBomsModule,
    ProductsModule,
    BomsModule,
    InventoryTransactionsModule,
    MaterialPurchaseOrdersModule,
    RequestForQuotationsModule,
    LegacyIssuePermitsModule,
    LegacyReceiptPermitsModule,
    ReportsModule,
    DashboardModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditContextInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LocaleMiddleware, AuditContextMiddleware, LoggerMiddleware).forRoutes('*');
  }
}
