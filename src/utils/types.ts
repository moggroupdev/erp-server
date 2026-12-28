import {
  INVENTORY_TRANSACTION_TYPE_VALUES,
  LINE_ITEM_TYPE_VALUES,
  LOGIN_STATUS_VALUES,
  MATERIAL_TYPE_VALUES,
  MATERIAL_UNIT_VALUES,
  MM_SOURCING_TYPE_VALUES,
  OFFER_STATUS_VALUES,
  PRODUCT_BOM_STATUS_VALUES,
  PRODUCT_SOURCE_TYPE_VALUES,
  SUPPLIER_CLASSIFICATION_VALUES,
  CUSTOMER_CLASSIFICATION_VALUES,
  TOKEN_TYPE_VALUES,
  SUPPLIER_QUOTATION_EMAIL_STATUS_VALUES,
  INQUIRY_STATUS_VALUES,
  PERMISSION_VALUES,
  PRODUCT_UNIT_STATE_VALUES,
  PRODUCTION_PLAN_BATCH_STATUS_FILTER_VALUES,
  WARRANTY_STATUS_VALUES,
  PRICE_OUTLIER_CAUSE_VALUES,
  AVERAGE_PRICE_GAP_CAUSE_VALUES,
  AVERAGE_PRICE_GAP_DIRECTION_VALUES,
  APPROVAL_DECISION_VALUES,
  PRODUCTION_SUB_DEPARTMENT_VALUES,
  LEGACY_ISSUE_PERMIT_TYPE_VALUES,
  LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPE_VALUES,
  GENDER_VALUES,
  MPO_DELIVERY_LOCATION_VALUES,
  MPO_DELIVERY_TIMING_VALUES,
  MPO_PAYMENT_EVENT_VALUES,
  MPO_PAYMENT_VALUE_KIND_VALUES,
} from './constants';
import { departments, users, roles, suppliers, customers } from 'src/database/schema';

export type Pagination = {
  page: number;
  limit: number;
  totalRecords: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
};

export type PaginatedData<T> = {
  results: number;
  pagination: Pagination;
  data: Partial<T>[];
};

export type QueryParams = Record<string, string | string[] | undefined>;

export type TokenType = (typeof TOKEN_TYPE_VALUES)[number];
export type JwtPayload = { id: string; type: TokenType };

// ==================== ENUMS ====================

export type Permission = (typeof PERMISSION_VALUES)[number];

export type ProductUnitState = (typeof PRODUCT_UNIT_STATE_VALUES)[number];

export type ProductionPlanBatchStatusFilter = (typeof PRODUCTION_PLAN_BATCH_STATUS_FILTER_VALUES)[number];
export type ProductionPlanBatchState = Exclude<ProductionPlanBatchStatusFilter, 'overdue' | 'all'>;

export type WarrantyStatus = (typeof WARRANTY_STATUS_VALUES)[number];

export type PriceOutlierCause = (typeof PRICE_OUTLIER_CAUSE_VALUES)[number];

export type AveragePriceGapCause = (typeof AVERAGE_PRICE_GAP_CAUSE_VALUES)[number];

export type AveragePriceGapDirection = (typeof AVERAGE_PRICE_GAP_DIRECTION_VALUES)[number];

export type ApprovalDecision = (typeof APPROVAL_DECISION_VALUES)[number];

export type LoginStatus = (typeof LOGIN_STATUS_VALUES)[number];

export type MaterialUnit = (typeof MATERIAL_UNIT_VALUES)[number];

export type MaterialType = (typeof MATERIAL_TYPE_VALUES)[number];
export type MmSourcingType = (typeof MM_SOURCING_TYPE_VALUES)[number];
export type ProductSourceType = (typeof PRODUCT_SOURCE_TYPE_VALUES)[number];
export type ProductBomStatus = (typeof PRODUCT_BOM_STATUS_VALUES)[number];
export type SupplierClassification = (typeof SUPPLIER_CLASSIFICATION_VALUES)[number];
export type CustomerClassification = (typeof CUSTOMER_CLASSIFICATION_VALUES)[number];

export type InquiryStatus = (typeof INQUIRY_STATUS_VALUES)[number];

export type OfferStatus = (typeof OFFER_STATUS_VALUES)[number];

export type SupplierQuotationEmailStatus = (typeof SUPPLIER_QUOTATION_EMAIL_STATUS_VALUES)[number];

export type InventoryTransactionType = (typeof INVENTORY_TRANSACTION_TYPE_VALUES)[number];

export type LineItemType = (typeof LINE_ITEM_TYPE_VALUES)[number];

export type ProductionSubDepartment = (typeof PRODUCTION_SUB_DEPARTMENT_VALUES)[number];

export type LegacyIssuePermitType = (typeof LEGACY_ISSUE_PERMIT_TYPE_VALUES)[number];

export type LegacyIssuePermitMaintenanceOrderType = (typeof LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPE_VALUES)[number];

export type Gender = (typeof GENDER_VALUES)[number];

export type MpoDeliveryLocation = (typeof MPO_DELIVERY_LOCATION_VALUES)[number];
export type MpoDeliveryTiming = (typeof MPO_DELIVERY_TIMING_VALUES)[number];
export type MpoPaymentEvent = (typeof MPO_PAYMENT_EVENT_VALUES)[number];
export type MpoPaymentValueKind = (typeof MPO_PAYMENT_VALUE_KIND_VALUES)[number];

// ==================== ENTITIES ====================

export type User = typeof users.$inferSelect;

export type Role = typeof roles.$inferSelect;

export type RoleWithPermissions = Role & { permissions: Permission[] };

export type UserWithRoleWithPermissions = User & { role: RoleWithPermissions | null };

export type Department = typeof departments.$inferSelect;

export type Supplier = typeof suppliers.$inferSelect;

export type Customer = typeof customers.$inferSelect;
