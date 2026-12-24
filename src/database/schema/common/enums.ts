import { pgEnum } from 'drizzle-orm/pg-core';
import {
  INQUIRY_STATUS_VALUES,
  LOGIN_STATUS_VALUES,
  MAINTENANCE_SERVICE_LOCATION_VALUES,
  MAINTENANCE_TYPE_VALUES,
  MATERIAL_TYPE_VALUES,
  MATERIAL_UNIT_VALUES,
  MM_SOURCING_TYPE_VALUES,
  NEGOTIATION_PARTY_VALUES,
  OFFER_STATUS_VALUES,
  PERMISSION_VALUES,
  PRODUCT_BOM_STATUS_VALUES,
  PRODUCT_SOURCE_TYPE_VALUES,
  SERVICE_CONTRACT_INTERVAL_VALUES,
  SUPPLIER_CLASSIFICATION_VALUES,
  CUSTOMER_CLASSIFICATION_VALUES,
  SUPPLIER_QUOTATION_EMAIL_STATUS_VALUES,
  INVENTORY_TRANSACTION_TYPE_VALUES,
  LINE_ITEM_TYPE_VALUES,
  PRODUCTION_SUB_DEPARTMENT_VALUES,
  PRODUCTION_PLAN_MANUFACTURING_STATUS_VALUES,
  LEGACY_ISSUE_PERMIT_TYPE_VALUES,
  LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPE_VALUES,
  APPROVAL_DECISION_VALUES,
  GENDER_VALUES,
  AUDIT_ACTION_VALUES,
  MPO_DELIVERY_LOCATION_VALUES,
  MPO_DELIVERY_TIMING_VALUES,
  MPO_PAYMENT_EVENT_VALUES,
  MPO_PAYMENT_VALUE_KIND_VALUES,
} from 'src/utils/constants';

export const permissionEnum = pgEnum('permission', PERMISSION_VALUES);

export const approvalDecisionEnum = pgEnum('approval_decision', APPROVAL_DECISION_VALUES);

export const loginStatusEnum = pgEnum('login_status', LOGIN_STATUS_VALUES);

export const materialUnitEnum = pgEnum('material_unit', MATERIAL_UNIT_VALUES);

export const materialTypeEnum = pgEnum('material_type', MATERIAL_TYPE_VALUES);

export const mmSourcingTypeEnum = pgEnum('mm_sourcing_type', MM_SOURCING_TYPE_VALUES);

export const productSourceTypeEnum = pgEnum('product_source_type', PRODUCT_SOURCE_TYPE_VALUES);

export const productBomStatusEnum = pgEnum('product_bom_status', PRODUCT_BOM_STATUS_VALUES);

export const inquiryStatusEnum = pgEnum('inquiry_status', INQUIRY_STATUS_VALUES);

export const offerStatusEnum = pgEnum('offer_status', OFFER_STATUS_VALUES);

export const negotiationPartyEnum = pgEnum('negotiation_party', NEGOTIATION_PARTY_VALUES);

export const supplierClassificationEnum = pgEnum('supplier_classification', SUPPLIER_CLASSIFICATION_VALUES);

export const customerClassificationEnum = pgEnum('customer_classification', CUSTOMER_CLASSIFICATION_VALUES);

export const supplierQuotationEmailStatusEnum = pgEnum(
  'supplier_quotation_email_status',
  SUPPLIER_QUOTATION_EMAIL_STATUS_VALUES,
);

export const inventoryTransactionTypeEnum = pgEnum('inventory_transaction_type', INVENTORY_TRANSACTION_TYPE_VALUES);

export const lineItemTypeEnum = pgEnum('line_item_type', LINE_ITEM_TYPE_VALUES);

export const productionSubDepartmentEnum = pgEnum('production_sub_department', PRODUCTION_SUB_DEPARTMENT_VALUES);

export const productionPlanManufacturingStatusEnum = pgEnum(
  'production_plan_manufacturing_status',
  PRODUCTION_PLAN_MANUFACTURING_STATUS_VALUES,
);

export const maintenanceTypeEnum = pgEnum('maintenance_type', MAINTENANCE_TYPE_VALUES);

export const maintenanceServiceLocationEnum = pgEnum('maintenance_service_location', MAINTENANCE_SERVICE_LOCATION_VALUES);

export const serviceContractIntervalEnum = pgEnum('service_contract_interval', SERVICE_CONTRACT_INTERVAL_VALUES);

export const legacyIssuePermitTypeEnum = pgEnum('legacy_issue_permit_type', LEGACY_ISSUE_PERMIT_TYPE_VALUES);

export const legacyIssuePermitMaintenanceOrderTypeEnum = pgEnum(
  'legacy_issue_permit_maintenance_order_type',
  LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPE_VALUES,
);

export const genderEnum = pgEnum('gender', GENDER_VALUES);

export const auditActionEnum = pgEnum('audit_action', AUDIT_ACTION_VALUES);

export const mpoDeliveryLocationEnum = pgEnum('mpo_delivery_location', MPO_DELIVERY_LOCATION_VALUES);

export const mpoDeliveryTimingEnum = pgEnum('mpo_delivery_timing', MPO_DELIVERY_TIMING_VALUES);

export const mpoPaymentEventEnum = pgEnum('mpo_payment_event', MPO_PAYMENT_EVENT_VALUES);

export const mpoPaymentValueKindEnum = pgEnum('mpo_payment_value_kind', MPO_PAYMENT_VALUE_KIND_VALUES);
