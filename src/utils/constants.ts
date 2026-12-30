/** Statutory VAT percent applied to purchase subtotals. `VAT_RATE` is the decimal form. */
export const VAT_PERCENT = 14;
export const VAT_RATE = VAT_PERCENT / 100;

/** MPO may be updated only until createdAt plus this duration (1 day). */
export const MATERIAL_PURCHASE_ORDER_UPDATE_WINDOW_MS = 24 * 60 * 60 * 1000;

export const REQUEST_USER_KEY = 'user';
export const ALLOWED_PERMISSION_KEY = 'allowedPermission';

export const TOKEN_TYPE_VALUES = ['access', 'refresh'] as const;
export const REFRESH_TOKEN_COOKIE = 'refresh_token';

/** Seeded root departments — see data/_deprecated/departments.csv */
export const PRODUCTION_DEPARTMENT_ID = '3f2a91bc-4d8e-4a1f-b563-7c94e21a0b01';
export const PURCHASING_DEPARTMENT_ID = '02c39af1-7de4-48b3-6a0c-3bf3913485f0';

/** Seeded Egypt country — see data/_deprecated/locations/countries.csv */
export const EGYPT_COUNTRY_ID = 'f1dd27d6-ac02-5671-97b2-0679193340c4';

/** Note stamped on MPO / MPR / IVT rows created by reverse-entry (legacy receipt permits). Distinct from SEED_IMPORT_NOTE. */
export const LEGACY_RECEIPT_IMPORT_NOTE = 'تم إدخال هذه البيانات بأثر رجعي من فاتورة المورد وأذون الإضافة.';

// ==================== PERMISSIONS ====================

export const PERMISSION_VALUES = [
  'add_user',
  'read_users',
  'lookup_users',
  'print_users_list',
  'update_user',
  'delete_user',
  'add_role',
  'read_roles',
  'update_role',
  'delete_role',
  'add_department',
  'read_departments',
  'update_department',
  'read_production_department_managers',
  'update_production_department_managers',
  'add_supplier',
  'read_suppliers',
  'update_supplier',
  'print_suppliers_list',
  'print_supplier_quotation_request',
  'add_supplier_advance_payment_certificate',
  'read_supplier_advance_payment_certificates',
  'update_supplier_advance_payment_certificate',
  'delete_supplier_advance_payment_certificate',
  'add_customer',
  'read_customers',
  'update_customer',
  'merge_customers',
  'print_customers_list',
  'read_contracts',
  'add_legacy_contract',
  'update_legacy_contract',
  'update_legacy_contract_item',
  'cancel_contract',
  'generate_boq',
  'read_customer_receptions',
  'add_customer_reception',
  'update_customer_reception',
  'read_customer_returns',
  'add_customer_return',
  'update_customer_return',
  'read_production_plans',
  'add_production_plan_batch',
  'update_production_plan_current_action',
  'update_production_plan_delivery_date',
  'update_production_plan_notes',
  'update_production_plan_item_notes',
  'complete_production_plan_unit',
  'cancel_production_plan_unit',
  'complete_production_plan_material_item',
  'cancel_production_plan_material_item',
  'carry_over_production_plan_batch',
  'cancel_production_plan_batch',
  'read_product_units',
  'print_product_units_list',
  'add_material',
  'read_materials',
  'update_material',
  'delete_material',
  'read_deleted_materials',
  'restore_material',
  'merge_materials',
  'set_material_market_price',
  'set_material_type',
  'print_materials_list',
  'add_material_category',
  'update_material_category',
  'add_material_unit_conversion',
  'update_material_unit_conversion',
  'use_unit_conversion_tool',
  'add_manufactured_material_bom',
  'read_manufactured_material_boms',
  'update_manufactured_material_bom',
  'delete_manufactured_material_bom',
  'read_material_inventory_summary_report',
  'read_material_category_stats_report',
  'read_legacy_issue_permit_summary_report',
  'read_material_legacy_issue_permit_history_report',
  'read_material_current_quantities_report',
  'read_material_stock_card_report',
  'read_material_current_quantities_legacy_report',
  'read_material_stock_card_legacy_report',
  'read_material_purchasing_spending_summary_report',
  'read_material_purchasing_price_history_report',
  'read_material_purchasing_category_stats_report',
  'read_material_purchasing_subcategory_stats_report',
  'read_material_purchasing_supplier_stats_report',
  'read_material_purchasing_supplier_comparison_report',
  'read_material_purchasing_total_amount_mismatches_report',
  'read_material_purchasing_price_outliers_report',
  'read_material_purchasing_average_price_gaps_report',
  'read_material_purchasing_requisition_follow_up_report',
  'download_material_purchasing_requisition_follow_up_report',
  'read_material_purchasing_requisition_history_report',
  'read_accounting_supplier_invoices_report',
  'read_product_bom_follow_up_report',
  'read_sales_contracts_summary_report',
  'read_sales_item_sales_report',
  'read_sales_product_history_report',
  'read_sales_customer_report',
  'read_sales_contract_reception_report',
  'add_product',
  'read_products',
  'update_product',
  'print_products_list',
  'add_product_dimension',
  'update_product_dimension',
  'delete_product_dimension',
  'read_product_dimension_drawings',
  'add_product_dimension_drawing',
  'update_product_dimension_drawing',
  'delete_product_dimension_drawing',
  'add_product_category',
  'update_product_category',
  'read_product_pricing_factor',
  'set_product_pricing_factor',
  'add_product_bom',
  'read_product_boms',
  'update_product_bom',
  'set_product_bom_status',
  'read_inventory_transactions',
  'add_inventory_transaction',
  'read_material_purchase_orders',
  'add_material_purchase_order',
  'update_material_purchase_order',
  'correct_material_purchase_order_item',
  'add_material_purchase_receipt',
  'read_supplier_invoices',
  'add_supplier_invoice',
  'update_supplier_invoice',
  'add_material_purchase_requisition',
  'read_material_purchase_requisitions',
  'update_material_purchase_requisition',
  'approve_material_purchase_requisition_planning',
  'approve_material_purchase_requisition_inventory_control',
  'approve_material_purchase_requisition_manager',
  'add_request_for_quotation',
  'read_request_for_quotations',
  'update_request_for_quotation',
  'add_legacy_issue_permit',
  'read_legacy_issue_permits',
  'lookup_legacy_issue_permit_sst_header',
  'update_legacy_issue_permit',
  'cancel_legacy_issue_permit',
  'restore_legacy_issue_permit',
  'add_legacy_receipt_permit',
  'read_audit_logs',
  'show_analytics',
] as const;

export const PERMISSIONS = Object.fromEntries(
  PERMISSION_VALUES.map((permission) => [permission.toUpperCase(), permission]),
) as {
  [K in Uppercase<(typeof PERMISSION_VALUES)[number]>]: Lowercase<K>;
};

// ==================== PRODUCT_UNIT_STATES ====================
// Derived (not a DB enum): computed from product_units.cancelled_at / customer_received_at.

export const PRODUCT_UNIT_STATE_VALUES = ['active', 'received', 'cancelled'] as const;

export const PRODUCT_UNIT_STATES = Object.fromEntries(
  PRODUCT_UNIT_STATE_VALUES.map((state) => [state.toUpperCase(), state]),
) as {
  [K in Uppercase<(typeof PRODUCT_UNIT_STATE_VALUES)[number]>]: Lowercase<K>;
};

// ==================== PRODUCTION_PLAN_BATCH_STATUSES ====================
// Derived (not a DB enum): board filter computed from the batch and its rows. `overdue` is a subset of `open`.

export const PRODUCTION_PLAN_BATCH_STATUS_FILTER_VALUES = [
  'open',
  'overdue',
  'completed',
  'carried_over',
  'cancelled',
  'all',
] as const;

export const PRODUCTION_PLAN_BATCH_STATUS_FILTERS = Object.fromEntries(
  PRODUCTION_PLAN_BATCH_STATUS_FILTER_VALUES.map((status) => [status.toUpperCase(), status]),
) as {
  [K in Uppercase<(typeof PRODUCTION_PLAN_BATCH_STATUS_FILTER_VALUES)[number]>]: Lowercase<K>;
};

// ==================== WARRANTY_STATUSES ====================
// Derived (not a DB enum): computed from product_units.warranty_started_at.

export const WARRANTY_STATUS_VALUES = ['not_started', 'active', 'expired'] as const;

export const WARRANTY_STATUSES = Object.fromEntries(
  WARRANTY_STATUS_VALUES.map((status) => [status.toUpperCase(), status]),
) as {
  [K in Uppercase<(typeof WARRANTY_STATUS_VALUES)[number]>]: Lowercase<K>;
};

/** Warranty end = warranty_started_at plus this many years (API only, not stored). */
export const PRODUCT_WARRANTY_YEARS = 1;

// ==================== PRICE_OUTLIER_CAUSES ====================
// Derived (not a DB enum): labels computed by the price-outliers report.

export const PRICE_OUTLIER_CAUSE_VALUES = ['decimal_typo', 'unit_mismatch', 'spike', 'missing_conversion'] as const;

export const PRICE_OUTLIER_CAUSES = Object.fromEntries(
  PRICE_OUTLIER_CAUSE_VALUES.map((cause) => [cause.toUpperCase(), cause]),
) as {
  [K in Uppercase<(typeof PRICE_OUTLIER_CAUSE_VALUES)[number]>]: Lowercase<K>;
};

// ==================== AVERAGE_PRICE_GAP_CAUSES ====================
// Derived (not a DB enum): labels computed by the average-price-gaps report.

export const AVERAGE_PRICE_GAP_CAUSE_VALUES = ['decimal_typo', 'unit_mismatch', 'drift'] as const;

export const AVERAGE_PRICE_GAP_CAUSES = Object.fromEntries(
  AVERAGE_PRICE_GAP_CAUSE_VALUES.map((cause) => [cause.toUpperCase(), cause]),
) as {
  [K in Uppercase<(typeof AVERAGE_PRICE_GAP_CAUSE_VALUES)[number]>]: Lowercase<K>;
};

export const AVERAGE_PRICE_GAP_DIRECTION_VALUES = ['above', 'below'] as const;

export const AVERAGE_PRICE_GAP_DIRECTIONS = Object.fromEntries(
  AVERAGE_PRICE_GAP_DIRECTION_VALUES.map((direction) => [direction.toUpperCase(), direction]),
) as {
  [K in Uppercase<(typeof AVERAGE_PRICE_GAP_DIRECTION_VALUES)[number]>]: Lowercase<K>;
};

// ==================== APPROVAL_DECISIONS ====================

export const APPROVAL_DECISION_VALUES = ['pending', 'approved', 'rejected'] as const;

export const APPROVAL_DECISIONS = Object.fromEntries(
  APPROVAL_DECISION_VALUES.map((decision) => [decision.toUpperCase(), decision]),
) as {
  [K in Uppercase<(typeof APPROVAL_DECISION_VALUES)[number]>]: Lowercase<K>;
};

// ==================== LOGIN_STATUSES ====================

export const LOGIN_STATUS_VALUES = ['success', 'failed'] as const;

export const LOGIN_STATUSES = Object.fromEntries(LOGIN_STATUS_VALUES.map((status) => [status.toUpperCase(), status])) as {
  [K in Uppercase<(typeof LOGIN_STATUS_VALUES)[number]>]: Lowercase<K>;
};

// ==================== MATERIAL_UNITS ====================

export const MATERIAL_UNIT_VALUES = [
  'count',
  'gram',
  'kg',
  'ton',
  'cm',
  'meter',
  'square_meter',
  'cubic_meter',
  'liter',
  'packet',
  'box',
  'roll',
] as const;

export const MATERIAL_UNITS = Object.fromEntries(
  MATERIAL_UNIT_VALUES.map((materialUnit) => [materialUnit.toUpperCase(), materialUnit]),
) as {
  [K in Uppercase<(typeof MATERIAL_UNIT_VALUES)[number]>]: Lowercase<K>;
};

// ==================== MATERIAL_TYPES ====================

export const MATERIAL_TYPE_VALUES = [
  'raw_materials',
  'manufactured_material',
  'spare_parts',
  'tools_and_equipment',
  'supplied_products',
] as const;

export const MATERIAL_TYPES = Object.fromEntries(
  MATERIAL_TYPE_VALUES.map((materialType) => [materialType.toUpperCase(), materialType]),
) as {
  [K in Uppercase<(typeof MATERIAL_TYPE_VALUES)[number]>]: Lowercase<K>;
};

// ==================== MM_SOURCING_TYPES ====================

export const MM_SOURCING_TYPE_VALUES = ['purchased', 'internally_manufactured', 'externally_manufactured'] as const;

export const MM_SOURCING_TYPES = Object.fromEntries(
  MM_SOURCING_TYPE_VALUES.map((sourcingType) => [sourcingType.toUpperCase(), sourcingType]),
) as {
  [K in Uppercase<(typeof MM_SOURCING_TYPE_VALUES)[number]>]: Lowercase<K>;
};

// ==================== PRODUCT_SOURCE_TYPES ====================

export const PRODUCT_SOURCE_TYPE_VALUES = ['manufactured', 'imported'] as const;

export const PRODUCT_SOURCE_TYPES = Object.fromEntries(
  PRODUCT_SOURCE_TYPE_VALUES.map((sourceType) => [sourceType.toUpperCase(), sourceType]),
) as {
  [K in Uppercase<(typeof PRODUCT_SOURCE_TYPE_VALUES)[number]>]: Lowercase<K>;
};

// ==================== PRODUCT_DIMENSION_DRAWING_KINDS ====================

// Derived from the file extension (no DB column); `all` is the archive filter for every drawing.
export const PRODUCT_DIMENSION_DRAWING_KIND_VALUES = ['all', 'pdf', 'image', 'dxf', 'sldprt', 'sldasm', 'slddrw'] as const;

export type ProductDimensionDrawingKind = (typeof PRODUCT_DIMENSION_DRAWING_KIND_VALUES)[number];

export const PRODUCT_DIMENSION_DRAWING_KINDS = Object.fromEntries(
  PRODUCT_DIMENSION_DRAWING_KIND_VALUES.map((kind) => [kind.toUpperCase(), kind]),
) as {
  [K in Uppercase<ProductDimensionDrawingKind>]: Lowercase<K>;
};

// ==================== PRODUCT_BOM_STATUSES ====================

export const PRODUCT_BOM_STATUS_VALUES = ['draft', 'in_review', 'ready'] as const;

export const PRODUCT_BOM_STATUSES = Object.fromEntries(
  PRODUCT_BOM_STATUS_VALUES.map((status) => [status.toUpperCase(), status]),
) as {
  [K in Uppercase<(typeof PRODUCT_BOM_STATUS_VALUES)[number]>]: Lowercase<K>;
};

// ==================== CONTRACT_BOQ_SKIP_REASONS ====================
// Derived (not a DB enum): why a requested contract line contributes nothing to a generated BOQ.

export const CONTRACT_BOQ_SKIP_REASON_VALUES = ['empty_bom'] as const;

export type ContractBoqSkipReason = (typeof CONTRACT_BOQ_SKIP_REASON_VALUES)[number];

export const CONTRACT_BOQ_SKIP_REASONS = Object.fromEntries(
  CONTRACT_BOQ_SKIP_REASON_VALUES.map((reason) => [reason.toUpperCase(), reason]),
) as {
  [K in Uppercase<ContractBoqSkipReason>]: Lowercase<K>;
};

// ==================== INQUIRY_STATUSES ====================

export const INQUIRY_STATUS_VALUES = [
  'pending',
  'preview_scheduled',
  'preview_done',
  'offer_sent',
  'offer_accepted',
  'offer_rejected',
  'cancelled',
] as const;

export const INQUIRY_STATUSES = Object.fromEntries(
  INQUIRY_STATUS_VALUES.map((status) => [status.toUpperCase(), status]),
) as {
  [K in Uppercase<(typeof INQUIRY_STATUS_VALUES)[number]>]: Lowercase<K>;
};

// ==================== OFFER_STATUSES ====================

export const OFFER_STATUS_VALUES = ['draft', 'sent', 'accepted', 'rejected', 'cancelled'] as const;

export const OFFER_STATUSES = Object.fromEntries(OFFER_STATUS_VALUES.map((status) => [status.toUpperCase(), status])) as {
  [K in Uppercase<(typeof OFFER_STATUS_VALUES)[number]>]: Lowercase<K>;
};

// ==================== NEGOTIATION_PARTIES ====================

export const NEGOTIATION_PARTY_VALUES = ['customer', 'company'] as const;

export const NEGOTIATION_PARTIES = Object.fromEntries(
  NEGOTIATION_PARTY_VALUES.map((party) => [party.toUpperCase(), party]),
) as {
  [K in Uppercase<(typeof NEGOTIATION_PARTY_VALUES)[number]>]: Lowercase<K>;
};

// ==================== SUPPLIER_CLASSIFICATIONS ====================

export const SUPPLIER_CLASSIFICATION_VALUES = [
  'aluminum',
  'stainless_steel',
  'sheet_steel',
  'copper',
  'plastic',
  'glass',
  'insulation',
  'electrical',
  'refrigeration',
  'gas',
  'hardware',
  'coatings',
  'spare_parts',
  'imported_equipment',
  'services',
  'general',
] as const;

export const SUPPLIER_CLASSIFICATIONS = Object.fromEntries(
  SUPPLIER_CLASSIFICATION_VALUES.map((classification) => [classification.toUpperCase(), classification]),
) as {
  [K in Uppercase<(typeof SUPPLIER_CLASSIFICATION_VALUES)[number]>]: Lowercase<K>;
};

// ==================== CUSTOMER_CLASSIFICATIONS ====================

export const CUSTOMER_CLASSIFICATION_VALUES = [
  'restaurant',
  'hotel',
  'tourist_village',
  'hospital',
  'residential',
  'cafe',
  'bakery',
  'factory',
  'shopping_mall',
  'sports_club',
  'banquet_hall',
  'supermarket',
  'corporate',
] as const;

export const CUSTOMER_CLASSIFICATIONS = Object.fromEntries(
  CUSTOMER_CLASSIFICATION_VALUES.map((classification) => [classification.toUpperCase(), classification]),
) as {
  [K in Uppercase<(typeof CUSTOMER_CLASSIFICATION_VALUES)[number]>]: Lowercase<K>;
};

// ==================== SUPPLIER_QUOTATION_EMAIL_STATUSES ====================

export const SUPPLIER_QUOTATION_EMAIL_STATUS_VALUES = ['draft', 'sent', 'failed'] as const;

export const SUPPLIER_QUOTATION_EMAIL_STATUSES = Object.fromEntries(
  SUPPLIER_QUOTATION_EMAIL_STATUS_VALUES.map((status) => [status.toUpperCase(), status]),
) as {
  [K in Uppercase<(typeof SUPPLIER_QUOTATION_EMAIL_STATUS_VALUES)[number]>]: Lowercase<K>;
};

// ==================== LINE_ITEM_TYPES ====================

export const LINE_ITEM_TYPE_VALUES = ['product', 'material'] as const;

export const LINE_ITEM_TYPES = Object.fromEntries(LINE_ITEM_TYPE_VALUES.map((type) => [type.toUpperCase(), type])) as {
  [K in Uppercase<(typeof LINE_ITEM_TYPE_VALUES)[number]>]: Lowercase<K>;
};

// ==================== INVENTORY_TRANSACTION_TYPES ====================

export const INVENTORY_TRANSACTION_TYPE_VALUES = ['receipt', 'issue', 'return'] as const;

export const INVENTORY_TRANSACTION_TYPES = Object.fromEntries(
  INVENTORY_TRANSACTION_TYPE_VALUES.map((type) => [type.toUpperCase(), type]),
) as {
  [K in Uppercase<(typeof INVENTORY_TRANSACTION_TYPE_VALUES)[number]>]: Lowercase<K>;
};

// ==================== PRODUCTION_SUB_DEPARTMENTS ====================

export const PRODUCTION_SUB_DEPARTMENT_VALUES = [
  'cutting',
  'punch',
  'bending',
  'refrigeration',
  'electricity',
  'gas',
  'injection',
  'sheet_metal_neutral',
  'sheet_metal_cold',
  'sheet_metal_hot',
  'kitchens',
  'paints',
  'blacksmithing',
  'turning',
  'finishing',
  'external_installations',
] as const;

export const PRODUCTION_SUB_DEPARTMENTS = Object.fromEntries(
  PRODUCTION_SUB_DEPARTMENT_VALUES.map((subDepartment) => [subDepartment.toUpperCase(), subDepartment]),
) as {
  [K in Uppercase<(typeof PRODUCTION_SUB_DEPARTMENT_VALUES)[number]>]: Lowercase<K>;
};

// ==================== LEGACY_ISSUE_PERMIT_TYPES ====================

export const LEGACY_ISSUE_PERMIT_TYPE_VALUES = [
  'contract_review',
  'maintenance_order',
  'production_department',
  'internal_use',
  'executive_personal',
] as const;

export const LEGACY_ISSUE_PERMIT_TYPES = Object.fromEntries(
  LEGACY_ISSUE_PERMIT_TYPE_VALUES.map((type) => [type.toUpperCase(), type]),
) as {
  [K in Uppercase<(typeof LEGACY_ISSUE_PERMIT_TYPE_VALUES)[number]>]: Lowercase<K>;
};

// ==================== LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPES ====================

export const LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPE_VALUES = [
  'in_warranty_maintenance',
  'out_of_warranty_maintenance',
  'service_contract',
  'sold_goods',
] as const;

export const LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPES = Object.fromEntries(
  LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPE_VALUES.map((type) => [type.toUpperCase(), type]),
) as {
  [K in Uppercase<(typeof LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPE_VALUES)[number]>]: Lowercase<K>;
};

// ==================== MAINTENANCE_TYPES ====================

export const MAINTENANCE_TYPE_VALUES = ['in_warranty', 'out_of_warranty', 'service_contract'] as const;

export const MAINTENANCE_TYPES = Object.fromEntries(MAINTENANCE_TYPE_VALUES.map((type) => [type.toUpperCase(), type])) as {
  [K in Uppercase<(typeof MAINTENANCE_TYPE_VALUES)[number]>]: Lowercase<K>;
};

// ==================== MAINTENANCE_SERVICE_LOCATIONS ====================

export const MAINTENANCE_SERVICE_LOCATION_VALUES = ['on_site', 'in_factory'] as const;

export const MAINTENANCE_SERVICE_LOCATIONS = Object.fromEntries(
  MAINTENANCE_SERVICE_LOCATION_VALUES.map((location) => [location.toUpperCase(), location]),
) as {
  [K in Uppercase<(typeof MAINTENANCE_SERVICE_LOCATION_VALUES)[number]>]: Lowercase<K>;
};

// ==================== SERVICE_CONTRACT_INTERVALS ====================

export const SERVICE_CONTRACT_INTERVAL_VALUES = ['monthly', 'quarterly', 'semi_annual', 'annual'] as const;

export const SERVICE_CONTRACT_INTERVALS = Object.fromEntries(
  SERVICE_CONTRACT_INTERVAL_VALUES.map((interval) => [interval.toUpperCase(), interval]),
) as {
  [K in Uppercase<(typeof SERVICE_CONTRACT_INTERVAL_VALUES)[number]>]: Lowercase<K>;
};

// ==================== GENDERS ====================

export const GENDER_VALUES = ['male', 'female'] as const;

export const GENDERS = Object.fromEntries(GENDER_VALUES.map((gender) => [gender.toUpperCase(), gender])) as {
  [K in Uppercase<(typeof GENDER_VALUES)[number]>]: Lowercase<K>;
};

// ==================== AUDIT_ACTIONS ====================

export const AUDIT_ACTION_VALUES = ['insert', 'update', 'delete'] as const;

export const AUDIT_ACTIONS = Object.fromEntries(AUDIT_ACTION_VALUES.map((action) => [action.toUpperCase(), action])) as {
  [K in Uppercase<(typeof AUDIT_ACTION_VALUES)[number]>]: Lowercase<K>;
};

// ==================== MPO_DELIVERY_LOCATIONS ====================

export const MPO_DELIVERY_LOCATION_VALUES = ['our_10th_ramadan_factories', 'supplier_warehouses'] as const;

export const MPO_DELIVERY_LOCATIONS = Object.fromEntries(
  MPO_DELIVERY_LOCATION_VALUES.map((location) => [location.toUpperCase(), location]),
) as {
  [K in Uppercase<(typeof MPO_DELIVERY_LOCATION_VALUES)[number]>]: Lowercase<K>;
};

// ==================== MPO_DELIVERY_TIMINGS ====================

export const MPO_DELIVERY_TIMING_VALUES = ['immediate', 'within_days'] as const;

export const MPO_DELIVERY_TIMINGS = Object.fromEntries(
  MPO_DELIVERY_TIMING_VALUES.map((timing) => [timing.toUpperCase(), timing]),
) as {
  [K in Uppercase<(typeof MPO_DELIVERY_TIMING_VALUES)[number]>]: Lowercase<K>;
};

// ==================== MPO_PAYMENT_EVENTS ====================

export const MPO_PAYMENT_EVENT_VALUES = ['advance', 'on_receipt', 'after_receipt', 'after_invoice'] as const;

export const MPO_PAYMENT_EVENTS = Object.fromEntries(
  MPO_PAYMENT_EVENT_VALUES.map((event) => [event.toUpperCase(), event]),
) as {
  [K in Uppercase<(typeof MPO_PAYMENT_EVENT_VALUES)[number]>]: Lowercase<K>;
};

// ==================== MPO_PAYMENT_VALUE_KINDS ====================

export const MPO_PAYMENT_VALUE_KIND_VALUES = ['percentage', 'fixed_amount', 'remainder'] as const;

export const MPO_PAYMENT_VALUE_KINDS = Object.fromEntries(
  MPO_PAYMENT_VALUE_KIND_VALUES.map((kind) => [kind.toUpperCase(), kind]),
) as {
  [K in Uppercase<(typeof MPO_PAYMENT_VALUE_KIND_VALUES)[number]>]: Lowercase<K>;
};
