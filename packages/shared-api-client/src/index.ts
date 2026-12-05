import { apiErrorMessage } from "./errors";
import type { ApprovalAccountingPlan } from "@fin-hub/shared-types";
import type { DividendOpeningBalance, DividendOpeningUpdate } from "@fin-hub/shared-types";
import type { FinancialReportSupplement, FinancialReportAppendix, DividendFundingSetting } from "@fin-hub/shared-types";
import type {
  BankPaymentSettlementList, BankPaymentSettlementDetail, BankPaymentSettlementCandidate,
  ApiEnvelope,
  ApprovalInstance,
  ApprovalDiagnosisResult,
  ApprovalParsePreview,
  ApprovalReparseRequest,
  ApprovalReparseResult,
  ApprovalModifiedResyncRequest,
  ApprovalModifiedResyncResult,
  AttachmentAccessUrl,
  ApprovalTemplate,
  ApprovalTemplateCreate,
  ApprovalTemplateNode,
  ApprovalTemplateNodeCreate,
  ApprovalTemplateNodeUpdate,
  ApprovalTemplateUpdate,
  Attachment,
  AuditLog,
  AutoMatchResult,
  BankImportPreviewResult,
  BankImportResult,
  BankImportRollbackResult,
  BankTransaction,
  BankTransactionBusinessDetail,
  BankTransactionBatchCreateRequest,
  BankTransactionBatchCreateResult,
  BankTransactionDuplicateCheckResult,
  BankTransactionCreate,
  BankTransactionBatchDeleteResult,
  BankTransactionSummary,
  BankTransactionUpdate,
  BankBalance,
  BankBalanceCorrection,
  BankBalanceCorrectionCreate,
  CurrentUser,
  DatabaseBackupStatus,
  DingTalkAutoSyncRunResult,
  DingTalkAutoSyncSetting,
  DingTalkAutoSyncSettingUpdate,
  DingTalkConfig,
  DingTalkDepartment,
  DingTalkDepartmentPullResult,
  DingTalkDepartmentSyncPreview,
  DingTalkDepartmentSyncResult,
  DingTalkSyncReadiness,
  ExpenseBankMatch,
  ExpenseCategory,
  ExpenseCategoryCreate,
  ExpenseCategoryUpdate,
  ExpenseItem,
  ExpenseItemCreate,
  ExpenseItemUpdate,
  KuailvPurchase,
  KuailvPurchaseCreate,
  KuailvPurchaseUpdate,
  MajorExpenseVoucher,
  MajorExpenseVoucherCreate,
  FinancialAnalyticsReport,
  FinancialAnalyticsDetailReport,
  DividendWorkspace,
  DividendShareholder,
  Ledger,
  LedgerCloseCheck,
  LedgerCreate,
  LedgerPeriodOption,
  LedgerReportDetail,
  LedgerReportSummary,
  LedgerTrend,
  MatchCreate,
  Page,
  ReconciliationCandidateResult,
  ReconciliationRecord,
  ReconciliationRecordUpdate,
  ReportPeriodOption,
  RevenueChannel,
  RevenueChannelCreate,
  RevenueChannelUpdate,
  RevenueBankMatch,
  RevenueMatchBatchCreate,
  RevenueMatchCreate,
  RevenueRecord,
  RevenueRecordCreate,
  RevenueRecordUpdate,
  ResumeApprovalSyncRequest,
  RoleCreate,
  RolePermissionRead,
  RolePermissionUpdate,
  RoleRead,
  RoleUpdate,
  ShareholderAccessGrant,
  ShareholderAccessGrantCreate,
  ShareholderAccessGrantUpdate,
  Store,
  StoreGroup,
  StoreGroupCreate,
  StoreGroupUpdate,
  StoreComparisonReport,
  StoreCreate,
  StoreUpdate,
  StoreLedgerWorkspace,
  StoreReportSummary,
  StartApprovalSyncRequest,
  StartStoreApprovalSyncRequest,
  Supplier,
  SupplierCreate,
  SupplierUpdate,
  SyncJob,
  StoreApprovalSyncResult,
  SystemReadinessReport,
  TemplateFieldCandidate,
  TemplateFieldCandidateSampleRequest,
  TemplateFieldMapping,
  TemplateFieldMappingCreate,
  TemplateFieldMappingReorderRequest,
  TemplateSampleApprovalResult,
  UserAccount,
  UserAccountCreate,
  UserAccountUpdate,
} from "@fin-hub/shared-types";

export interface DingTalkConfigUpdate {
  corp_id?: string;
  app_key?: string;
  app_secret?: string;
  admin_user_id?: string;
  drive_union_id?: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface ChangePasswordRequest {
  current_password: string;
  new_password: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly payload: unknown,
  ) {
    super(message);
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  fetcher?: typeof fetch;
}

export function createApiClient(options: ApiClientOptions) {
  const fetcher = options.fetcher ?? fetch;
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const getCache = new Map<string, { expiresAt: number; promise: Promise<unknown> }>();
  const GET_CACHE_TTL = 5_000;

  function clearGetCache() {
    getCache.clear();
  }

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const method = (init?.method || "GET").toUpperCase();
    const isGet = method === "GET";
    const useGetCache = isGet && init?.cache !== "no-store" && init?.cache !== "reload";
    const cacheKey = `${method}:${path}`;
    const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
    if (useGetCache) {
      const now = Date.now();
      const cached = getCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return cached.promise as Promise<T>;
      }
    }
    const promise = fetcher(`${baseUrl}${path}`, {
      ...init,
      credentials: "include",
      headers: {
        ...(isFormData ? {} : { "content-type": "application/json" }),
        ...(init?.headers ?? {}),
      },
    }).then(async (response) => {
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new ApiError(apiErrorMessage(payload, response.status), response.status, payload);
      }
      return (payload as ApiEnvelope<T>).data ?? payload;
    });
    if (useGetCache) {
      getCache.set(cacheKey, {
        expiresAt: Date.now() + GET_CACHE_TTL,
        promise,
      });
      promise.catch(() => {
        getCache.delete(cacheKey);
      });
      return promise;
    }
    if (isGet) return promise;
    try {
      const result = await promise;
      clearGetCache();
      return result;
    } catch (error) {
      clearGetCache();
      throw error;
    }
  }

  async function requestBlob(path: string, init?: RequestInit): Promise<Blob> {
    const response = await fetcher(`${baseUrl}${path}`, {
      ...init,
      credentials: "include",
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new ApiError(apiErrorMessage(payload, response.status), response.status, payload);
    }
    return response.blob();
  }

  return {
    request,
    auth: {
      login: (payload: LoginRequest) =>
        request<CurrentUser>("/api/auth/login", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
      changePassword: (payload: ChangePasswordRequest) =>
        request<{ ok: boolean }>("/api/auth/change-password", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      me: () => request<CurrentUser>("/api/auth/me"),
      myStores: () => request<Store[]>("/api/auth/me/stores"),
    },
    system: {
      databaseBackupStatus: () =>
        request<DatabaseBackupStatus>("/api/system/database-backup/status"),
      readiness: () => request<SystemReadinessReport>("/api/system/readiness"),
      downloadDatabaseBackup: () => requestBlob("/api/system/database-backup/download"),
    },
    stores: {
      list: (params = "") => request<Page<Store>>(`/api/stores${params}`),
      listGroups: () => request<StoreGroup[]>("/api/stores/groups"),
      createGroup: (payload: StoreGroupCreate) =>
        request<StoreGroup>("/api/stores/groups", { method: "POST", body: JSON.stringify(payload) }),
      updateGroup: (id: string, payload: StoreGroupUpdate) =>
        request<StoreGroup>(`/api/stores/groups/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
      deleteGroup: (id: string) =>
        request<{ ok: boolean }>(`/api/stores/groups/${id}`, { method: "DELETE" }),
      create: (payload: StoreCreate) =>
        request<Store>("/api/stores", { method: "POST", body: JSON.stringify(payload) }),
      update: (id: string, payload: StoreUpdate) =>
        request<Store>(`/api/stores/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
    },
    storeLedgers: {
      report: (storeId: string, params = "") =>
        request<StoreLedgerWorkspace>(`/api/store-ledgers/${storeId}/report${params}`),
      workspace: (storeId: string, params = "") =>
        request<StoreLedgerWorkspace>(`/api/store-ledgers/${storeId}/workspace${params}`),
    },
    ledgers: {
      list: (params = "") => request<Page<Ledger>>(`/api/ledgers${params}`),
      create: (payload: LedgerCreate) =>
        request<Ledger>("/api/ledgers", { method: "POST", body: JSON.stringify(payload) }),
      closeCheck: (id: string) => request<LedgerCloseCheck>(`/api/ledgers/${id}/close-check`),
      close: (id: string, operator = "system") =>
        request<Ledger>(`/api/ledgers/${id}/close`, {
          method: "POST",
          body: JSON.stringify({ operator }),
        }),
      reopen: (id: string, operator = "system") =>
        request<Ledger>(`/api/ledgers/${id}/reopen`, {
          method: "POST",
          body: JSON.stringify({ operator }),
        }),
    },
    auditLogs: {
      list: (params = "") => request<Page<AuditLog>>(`/api/audit-logs${params}`),
    },
    roles: {
      list: () => request<RoleRead[]>("/api/roles"),
      create: (payload: RoleCreate) =>
        request<RoleRead>("/api/roles", { method: "POST", body: JSON.stringify(payload) }),
      update: (key: string, payload: RoleUpdate) =>
        request<RoleRead>(`/api/roles/${key}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
      delete: (key: string) => request<{ ok: boolean }>(`/api/roles/${key}`, { method: "DELETE" }),
      listPermissions: () => request<RolePermissionRead[]>("/api/roles/permissions"),
      updatePermissions: (role: string, payload: RolePermissionUpdate) =>
        request<RolePermissionRead>(`/api/roles/${role}/permissions`, {
          method: "PUT",
          body: JSON.stringify(payload),
        }),
    },
    users: {
      list: (params = "") => request<Page<UserAccount>>(`/api/users${params}`),
      create: (payload: UserAccountCreate) =>
        request<UserAccount>("/api/users", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      update: (id: string, payload: UserAccountUpdate) =>
        request<UserAccount>(`/api/users/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
    },
    shareholderGrants: {
      list: (params = "") => request<Page<ShareholderAccessGrant>>(`/api/shareholder-grants${params}`),
      create: (payload: ShareholderAccessGrantCreate) =>
        request<ShareholderAccessGrant>("/api/shareholder-grants", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      update: (id: string, payload: ShareholderAccessGrantUpdate) =>
        request<ShareholderAccessGrant>(`/api/shareholder-grants/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
    },
    categories: {
      list: (params = "") => request<Page<ExpenseCategory>>(`/api/categories${params}`),
      create: (payload: ExpenseCategoryCreate) =>
        request<ExpenseCategory>("/api/categories", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      update: (id: string, payload: ExpenseCategoryUpdate) =>
        request<ExpenseCategory>(`/api/categories/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
    },
    suppliers: {
      list: (params = "") => request<Page<Supplier>>(`/api/suppliers${params}`),
      create: (payload: SupplierCreate) =>
        request<Supplier>("/api/suppliers", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      update: (id: string, payload: SupplierUpdate) =>
        request<Supplier>(`/api/suppliers/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
    },
    expenseItems: {
      list: (params = "") => request<Page<ExpenseItem>>(`/api/expense-items${params}`),
      create: (payload: ExpenseItemCreate) =>
        request<ExpenseItem>("/api/expense-items", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      update: (id: string, payload: ExpenseItemUpdate) =>
        request<ExpenseItem>(`/api/expense-items/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
      kuailvPurchases: {
        list: (params = "") => request<KuailvPurchase[]>(`/api/expense-items/kuailv-purchases${params}`),
        create: (payload: KuailvPurchaseCreate) =>
          request<KuailvPurchase>("/api/expense-items/kuailv-purchases", {
            method: "POST",
          body: JSON.stringify(payload),
        }),
        update: (id: string, payload: KuailvPurchaseUpdate) =>
          request<KuailvPurchase>(`/api/expense-items/kuailv-purchases/${id}`, {
            method: "PATCH",
            body: JSON.stringify(payload),
          }),
        delete: (id: string) =>
          request<{ ok: boolean }>(`/api/expense-items/kuailv-purchases/${id}`, {
            method: "DELETE",
          }),
      },
      majorExpenseVouchers: {
        update: (id: string, payload: Omit<MajorExpenseVoucherCreate, "store_id">) =>
          request<MajorExpenseVoucher>(`/api/expense-items/major-expense-vouchers/${id}`, {
            method: "PATCH",
            body: JSON.stringify(payload),
          }),
        delete: (id: string) =>
          request<{ ok: boolean }>(`/api/expense-items/major-expense-vouchers/${id}`, { method: "DELETE" }),
        list: (params = "") => request<MajorExpenseVoucher[]>(`/api/expense-items/major-expense-vouchers${params}`),
        create: (payload: MajorExpenseVoucherCreate) =>
          request<MajorExpenseVoucher>("/api/expense-items/major-expense-vouchers", {
            method: "POST",
            body: JSON.stringify(payload),
          }),
      },
    },
    revenueChannels: {
      list: (params = "") => request<Page<RevenueChannel>>(`/api/revenue-channels${params}`),
      create: (payload: RevenueChannelCreate) =>
        request<RevenueChannel>("/api/revenue-channels", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      update: (id: string, payload: RevenueChannelUpdate) =>
        request<RevenueChannel>(`/api/revenue-channels/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
      delete: (id: string) =>
        request<{ ok: boolean }>(`/api/revenue-channels/${id}`, {
          method: "DELETE",
        }),
    },
    revenueRecords: {
      list: (params = "") => request<Page<RevenueRecord>>(`/api/revenue-records${params}`),
      create: (payload: RevenueRecordCreate) =>
        request<RevenueRecord>("/api/revenue-records", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      update: (id: string, payload: RevenueRecordUpdate) =>
        request<RevenueRecord>(`/api/revenue-records/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
      delete: (id: string) =>
        request<RevenueRecord>(`/api/revenue-records/${id}`, {
          method: "DELETE",
        }),
    },
    attachments: {
      list: (params = "") => request<Page<Attachment>>(`/api/attachments${params}`),
      upload: (resourceType: string, resourceId: string, formData: FormData) =>
        request<Attachment>(
          `/api/attachments?resource_type=${encodeURIComponent(resourceType)}&resource_id=${encodeURIComponent(resourceId)}`,
          {
            method: "POST",
            body: formData,
          },
        ),
      download: (id: string) => requestBlob(`/api/attachments/${id}/download`),
      accessUrl: (id: string) => request<AttachmentAccessUrl>(`/api/attachments/${id}/access-url`),
      downloadDingtalk: (id: string) =>
        request<Attachment>(`/api/attachments/${id}/download-dingtalk`, {
          method: "POST",
        }),
    },
    bankPaymentSettlements: {
      list: (storeId: string, status = "pending", page = 1, pageSize = 12) =>
        request<BankPaymentSettlementList>(`/api/bank-payment-settlements?${new URLSearchParams({ store_id: storeId, status, page: String(page), page_size: String(pageSize) })}`),
      detail: (id: string) => request<BankPaymentSettlementDetail>(`/api/bank-payment-settlements/${id}`),
      candidates: (id: string, search = "") => request<BankPaymentSettlementCandidate[]>(`/api/bank-payment-settlements/${id}/candidates?${new URLSearchParams({counterparty_name: search})}`),
      add: (id: string, ids: string[]) => request<BankPaymentSettlementDetail>(`/api/bank-payment-settlements/${id}/links`, { method: "POST", body: JSON.stringify({ bank_transaction_ids: ids }) }),
      remove: (id: string, linkId: string) => request<BankPaymentSettlementDetail>(`/api/bank-payment-settlements/${id}/links/${linkId}`, { method: "DELETE" }),
      complete: (id: string, remark: string, confirmDifference: boolean) => request<BankPaymentSettlementDetail>(`/api/bank-payment-settlements/${id}/complete`, { method: "POST", body: JSON.stringify({ remark, confirm_difference: confirmDifference }) }),
    },
    bankTransactions: {
      list: (params = "") => request<Page<BankTransaction>>(`/api/bank-transactions${params}`),
      summary: (params = "") => request<BankTransactionSummary>(`/api/bank-transactions/summary${params}`),
      businessDetail: (id: string) =>
        request<BankTransactionBusinessDetail>(`/api/bank-transactions/${encodeURIComponent(id)}/business-detail`),
      create: (payload: BankTransactionCreate) =>
        request<BankTransaction>("/api/bank-transactions", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      createBatch: (payload: BankTransactionBatchCreateRequest) =>
        request<BankTransactionBatchCreateResult>("/api/bank-transactions/batch", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      checkDuplicates: (payload: BankTransactionBatchCreateRequest) =>
        request<BankTransactionDuplicateCheckResult>("/api/bank-transactions/duplicates/check", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      update: (id: string, payload: BankTransactionUpdate) =>
        request<BankTransaction>(`/api/bank-transactions/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
      delete: (id: string) =>
        request<BankTransaction>(`/api/bank-transactions/${id}`, {
          method: "DELETE",
        }),
      deleteBatch: (ids: string[]) =>
        request<BankTransactionBatchDeleteResult>("/api/bank-transactions/batch", {
          method: "DELETE",
          body: JSON.stringify({ ids }),
        }),
      importFile: (payload: FormData) =>
        request<BankImportResult>("/api/bank-transactions/import", {
          method: "POST",
          body: payload,
          headers: {},
        }),
      previewImport: (payload: FormData) =>
        request<BankImportPreviewResult>("/api/bank-transactions/import/preview", {
          method: "POST",
          body: payload,
          headers: {},
        }),
      downloadImportTemplate: () => requestBlob("/api/bank-transactions/import/template.csv"),
      rollbackImport: (jobId: string, operator = "admin") =>
        request<BankImportRollbackResult>(
          `/api/bank-transactions/imports/${jobId}/rollback?operator=${encodeURIComponent(operator)}`,
          { method: "POST" },
        ),
      importCsv: (payload: FormData) =>
        request<BankImportResult>("/api/bank-transactions/import-csv", {
          method: "POST",
          body: payload,
          headers: {},
        }),
    },
    bankBalance: {
      get: (storeId: string) => request<BankBalance>(`/api/bank-balance?store_id=${encodeURIComponent(storeId)}`),
      corrections: (storeId: string) => request<BankBalanceCorrection[]>(`/api/bank-balance/corrections?store_id=${encodeURIComponent(storeId)}`),
      createCorrection: (payload: BankBalanceCorrectionCreate) =>
        request<BankBalanceCorrection>("/api/bank-balance/corrections", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
    },
    matches: {
      finalize: (payload: MatchCreate & { paid_accounting?: boolean; detail_categories: { expense_item_id: string; category_l1?: string | null; category_l2?: string | null }[] }) =>
        request<ExpenseBankMatch>("/api/matches/finalize", { method: "POST", body: JSON.stringify(payload) }),
      approvalAccounting: (approvalId: string) => request<ApprovalAccountingPlan>(`/api/matches/approval-accounting/${encodeURIComponent(approvalId)}`),
      list: (params = "") => request<Page<ExpenseBankMatch>>(`/api/matches${params}`),
      create: (payload: MatchCreate) =>
        request<ExpenseBankMatch>("/api/matches", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      autoSuggest: (params = "") =>
        request<AutoMatchResult>(`/api/matches/auto-suggest${params}`, {
          method: "POST",
        }),
      reconciliationCandidates: (params = "") =>
        request<ReconciliationCandidateResult>(`/api/matches/reconciliation/candidates${params}`),
      reconciliationRecords: (params = "") =>
        request<Page<ReconciliationRecord>>(`/api/matches/reconciliation/records${params}`),
      updateReconciliationRecord: (id: string, payload: ReconciliationRecordUpdate) =>
        request<ExpenseBankMatch>(`/api/matches/reconciliation/records/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
      unmatchReconciliationRecord: (id: string) =>
        request<ExpenseBankMatch>(`/api/matches/reconciliation/records/${id}/unmatch`, {
          method: "POST",
        }),
      confirm: (id: string, operator = "admin", paidAccounting = false) =>
        request<ExpenseBankMatch>(`/api/matches/${id}/confirm?operator=${encodeURIComponent(operator)}${paidAccounting ? "&paid_accounting=true" : ""}`, {
          method: "POST",
        }),
      reject: (id: string) =>
        request<ExpenseBankMatch>(`/api/matches/${id}/reject`, {
          method: "POST",
        }),
      listRevenue: (params = "") => request<Page<RevenueBankMatch>>(`/api/matches/revenue${params}`),
      createRevenue: (payload: RevenueMatchCreate) =>
        request<RevenueBankMatch>("/api/matches/revenue", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      createRevenueBatch: (payload: RevenueMatchBatchCreate) =>
        request<RevenueBankMatch[]>("/api/matches/revenue/batch", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      confirmRevenue: (id: string, operator = "admin") =>
        request<RevenueBankMatch>(`/api/matches/revenue/${id}/confirm?operator=${encodeURIComponent(operator)}`, {
          method: "POST",
        }),
      rejectRevenue: (id: string) =>
        request<RevenueBankMatch>(`/api/matches/revenue/${id}/reject`, {
          method: "POST",
        }),
      unmatchRevenue: (id: string) =>
        request<RevenueBankMatch>(`/api/matches/revenue/${id}/unmatch`, {
          method: "POST",
        }),
    },
    dingtalk: {
      readConfig: () => request<DingTalkConfig>("/api/dingtalk/config"),
      updateConfig: (payload: DingTalkConfigUpdate) =>
        request<DingTalkConfig>("/api/dingtalk/config", {
          method: "PUT",
          body: JSON.stringify(payload),
        }),
      readAutoSyncSetting: () =>
        request<DingTalkAutoSyncSetting>("/api/dingtalk/auto-sync/settings"),
      updateAutoSyncSetting: (payload: DingTalkAutoSyncSettingUpdate) =>
        request<DingTalkAutoSyncSetting>("/api/dingtalk/auto-sync/settings", {
          method: "PUT",
          body: JSON.stringify(payload),
        }),
      runAutoSync: () =>
        request<DingTalkAutoSyncRunResult>("/api/dingtalk/auto-sync/run", {
          method: "POST",
        }),
      readSyncReadiness: () => request<DingTalkSyncReadiness>("/api/dingtalk/sync-readiness"),
      testConnection: () =>
        request<{ status: string; access_token_prefix: string }>("/api/dingtalk/connection-test", {
          method: "POST",
        }),
      pullDepartments: (params = "") =>
        request<DingTalkDepartmentPullResult>(`/api/dingtalk/departments/pull${params}`, { method: "POST" }),
      listDepartments: (params = "") => request<DingTalkDepartment[]>(`/api/dingtalk/departments${params}`),
      previewDepartmentSync: (params = "") =>
        request<DingTalkDepartmentSyncPreview>(`/api/dingtalk/departments/sync-preview${params}`),
      syncDepartments: (params = "") =>
        request<DingTalkDepartmentSyncResult>(`/api/dingtalk/departments/sync${params}`, { method: "POST" }),
      listTemplates: (params = "") => request<Page<ApprovalTemplate>>(`/api/dingtalk/templates${params}`),
      createTemplate: (payload: ApprovalTemplateCreate) =>
        request<ApprovalTemplate>("/api/dingtalk/templates", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      updateTemplate: (templateId: string, payload: ApprovalTemplateUpdate) =>
        request<ApprovalTemplate>(`/api/dingtalk/templates/${templateId}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
      syncTemplates: () =>
        request<{ pulled: number; created: number; updated: number }>("/api/dingtalk/templates/sync", {
          method: "POST",
        }),
      listMappings: (templateId: string) =>
        request<TemplateFieldMapping[]>(`/api/dingtalk/templates/${templateId}/mappings`),
      listTemplateNodes: (templateId: string) =>
        request<ApprovalTemplateNode[]>(`/api/dingtalk/templates/${templateId}/nodes`),
      upsertTemplateNode: (templateId: string, payload: ApprovalTemplateNodeCreate) =>
        request<ApprovalTemplateNode>(`/api/dingtalk/templates/${templateId}/nodes`, {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      updateTemplateNode: (templateId: string, nodeId: string, payload: ApprovalTemplateNodeUpdate) =>
        request<ApprovalTemplateNode>(`/api/dingtalk/templates/${templateId}/nodes/${nodeId}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
      deleteTemplateNode: (templateId: string, nodeId: string) =>
        request<{ ok: boolean }>(`/api/dingtalk/templates/${templateId}/nodes/${nodeId}`, {
          method: "DELETE",
        }),
      listFieldCandidates: (templateId: string) =>
        request<TemplateFieldCandidate[]>(`/api/dingtalk/templates/${templateId}/field-candidates`),
      pullTemplateSampleApproval: (templateId: string) =>
        request<TemplateSampleApprovalResult>(`/api/dingtalk/templates/${templateId}/sample-approval`, {
          method: "POST",
        }),
      useApprovalInstanceAsFieldCandidateSample: (templateId: string, payload: TemplateFieldCandidateSampleRequest) =>
        request<TemplateSampleApprovalResult>(`/api/dingtalk/templates/${templateId}/field-candidate-sample`, {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      upsertMapping: (templateId: string, payload: TemplateFieldMappingCreate) =>
        request<TemplateFieldMapping>(`/api/dingtalk/templates/${templateId}/mappings`, {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      updateMapping: (templateId: string, mappingId: string, payload: TemplateFieldMappingCreate) =>
        request<TemplateFieldMapping>(`/api/dingtalk/templates/${templateId}/mappings/${mappingId}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        }),
      reorderMappings: (templateId: string, payload: TemplateFieldMappingReorderRequest) =>
        request<TemplateFieldMapping[]>(`/api/dingtalk/templates/${templateId}/mappings/reorder`, {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      deleteMapping: (templateId: string, mappingId: string) =>
        request<{ ok: boolean }>(`/api/dingtalk/templates/${templateId}/mappings/${mappingId}`, {
          method: "DELETE",
        }),
      previewTemplateParse: (templateId: string, params = "") =>
        request<ApprovalParsePreview>(`/api/dingtalk/templates/${templateId}/parse-preview${params}`),
      reparseTemplate: (templateId: string, payload: ApprovalReparseRequest) =>
        request<ApprovalReparseResult>(`/api/dingtalk/templates/${templateId}/reparse`, {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      diagnoseApprovalsByNumber: (approvalNos: string[]) =>
        request<ApprovalDiagnosisResult>("/api/dingtalk/approvals/diagnose", {
          method: "POST",
          body: JSON.stringify(approvalNos),
        }),
      reparseApprovalsByNumber: (approvalNos: string[]) =>
        request<ApprovalReparseResult>("/api/dingtalk/approvals/reparse", {
          method: "POST",
          body: JSON.stringify(approvalNos),
        }),
      resyncApprovalsByModifiedTime: (payload: ApprovalModifiedResyncRequest) =>
        request<ApprovalModifiedResyncResult>("/api/dingtalk/approval-resync-by-modified", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      startApprovalSync: (payload: StartApprovalSyncRequest) =>
        request<SyncJob>("/api/dingtalk/approval-sync", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      startStoreApprovalSync: (payload: StartStoreApprovalSyncRequest) =>
        request<StoreApprovalSyncResult>("/api/dingtalk/store-approval-sync", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      resumeApprovalSync: (jobId: string, payload: ResumeApprovalSyncRequest) =>
        request<SyncJob>(`/api/dingtalk/sync-jobs/${jobId}/resume`, {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      cancelSyncJob: (jobId: string) =>
        request<SyncJob>(`/api/dingtalk/sync-jobs/${jobId}/cancel`, {
          method: "POST",
        }),
      listSyncJobs: (params = "") => request<Page<SyncJob>>(`/api/dingtalk/sync-jobs${params}`),
      readSyncJobParseErrors: (jobId: string) => request<{
        items: { approval_id: string; approval_no: string; template_name: string; source_store: string | null; reason: string; suggestion: string; raw_error: string }[];
        historical_snapshot: boolean;
      }>(`/api/dingtalk/sync-jobs/${encodeURIComponent(jobId)}/parse-errors`),
      updateApprovalStore: (id: string, payload: { store_id: string | null; reason: string }) =>
        request<ApprovalInstance>(`/api/dingtalk/approval-instances/${encodeURIComponent(id)}/store`, {
          method: "PATCH", body: JSON.stringify(payload),
        }),
      readApprovalInstance: (id: string) => request<ApprovalInstance>(`/api/dingtalk/approval-instances/${encodeURIComponent(id)}`),
      listApprovalInstances: (params = "") =>
        request<Page<ApprovalInstance>>(`/api/dingtalk/approval-instances${params}`),
      unmarkApprovalInstanceMatched: (approvalId: string) =>
        request<ApprovalInstance>(`/api/dingtalk/approval-instances/${encodeURIComponent(approvalId)}/unmark-matched`, {
          method: "POST",
        }),
      markApprovalInstanceMatched: (approvalId: string) =>
        request<ApprovalInstance>(`/api/dingtalk/approval-instances/${encodeURIComponent(approvalId)}/mark-matched`, {
          method: "POST",
        }),
    },
    reports: {
      financialSupplement: (storeId: string, period: string) => request<FinancialReportSupplement>(`/api/reports/financial-supplement?store_id=${encodeURIComponent(storeId)}&period=${encodeURIComponent(period)}`),
      updateReportBankBalance: (storeId: string, period: string, amount: string | null, expected: string | null, reason: string, date?: string | null, expectedDate?: string | null) => request<FinancialReportSupplement>(`/api/reports/financial-bank-balance?store_id=${encodeURIComponent(storeId)}&period=${encodeURIComponent(period)}`, { method: "PATCH", body: JSON.stringify({ amount, expected, reason, date, expected_date: expectedDate }) }),
      updateFinancialTarget: (storeId: string, period: string, revenueTarget: string | null) => request<FinancialReportSupplement>(`/api/reports/financial-target?store_id=${encodeURIComponent(storeId)}&period=${encodeURIComponent(period)}`, { method: "PATCH", body: JSON.stringify({ revenue_target: revenueTarget }) }),
      financialAppendix: (storeId: string, period: string) => request<FinancialReportAppendix>(`/api/reports/financial-appendix?store_id=${encodeURIComponent(storeId)}&period=${encodeURIComponent(period)}`),
      analytics: (params = "") => request<FinancialAnalyticsReport>(`/api/reports/analytics${params}`),
      analyticsDetails: (params = "") =>
        request<FinancialAnalyticsDetailReport>(`/api/reports/analytics/details${params}`),
      storeSummaries: () => request<StoreReportSummary[]>("/api/reports/store-summaries"),
      reportPeriods: () => request<ReportPeriodOption[]>("/api/reports/periods"),
      ledgerPeriods: (storeId: string) =>
        request<LedgerPeriodOption[]>(`/api/reports/ledger-periods?store_id=${encodeURIComponent(storeId)}`),
      ledgerTrends: (params = "") => request<LedgerTrend[]>(`/api/reports/ledger-trends${params}`),
      storeComparison: (params = "") => request<StoreComparisonReport>(`/api/reports/store-comparison${params}`),
      ledgerSummary: (storeId: string, period: string) =>
        request<LedgerReportSummary>(
          `/api/reports/ledger-summary?store_id=${encodeURIComponent(storeId)}&period=${encodeURIComponent(period)}`,
        ),
      ledgerDetail: (storeId: string, period: string) =>
        request<LedgerReportDetail>(
          `/api/reports/ledger-detail?store_id=${encodeURIComponent(storeId)}&period=${encodeURIComponent(period)}`,
        ),
      exportLedgerDetailCsv: (storeId: string, period: string) =>
        requestBlob(
          `/api/reports/ledger-detail.csv?store_id=${encodeURIComponent(storeId)}&period=${encodeURIComponent(period)}`,
        ),
      exportLedgerDetailXlsx: (storeId: string, period: string) =>
        requestBlob(
          `/api/reports/ledger-detail.xlsx?store_id=${encodeURIComponent(storeId)}&period=${encodeURIComponent(period)}`,
        ),
    },
    dividends: {
      openingBalance: (storeId: string) => request<DividendOpeningBalance>(`/api/dividends/opening/${encodeURIComponent(storeId)}`),
      saveOpeningBalance: (storeId: string, payload: DividendOpeningUpdate) => request<DividendOpeningBalance>(`/api/dividends/opening/${encodeURIComponent(storeId)}`, { method: "PUT", body: JSON.stringify(payload) }),
      openingHistory: (storeId: string) => request<AuditLog[]>(`/api/dividends/opening/${encodeURIComponent(storeId)}/history`),
      fundingSettings: (storeId: string) => request<DividendFundingSetting>(`/api/dividends/stores/${encodeURIComponent(storeId)}/funding-settings`),
      updateFundingSettings: (storeId: string, payload: { preopening_investment: string; preopening_expense_override: string | null }) => request<DividendFundingSetting>(`/api/dividends/stores/${encodeURIComponent(storeId)}/funding-settings`, { method: "PATCH", body: JSON.stringify(payload) }),
      workspace: (storeId: string, period: string) =>
        request<DividendWorkspace>(`/api/dividends/workspace?store_id=${encodeURIComponent(storeId)}&period=${encodeURIComponent(period)}`),
      createShareholder: (payload: Omit<DividendShareholder, "id" | "status" | "created_at" | "updated_at">) =>
        request<DividendShareholder>("/api/dividends/shareholders", { method: "POST", body: JSON.stringify(payload) }),
      updateShareholder: (id: string, payload: Partial<Pick<DividendShareholder, "name" | "holding_ratio" | "status" | "remark">>) =>
        request<DividendShareholder>(`/api/dividends/shareholders/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
      updateMonth: (storeId: string, period: string, payload: { preopening_coverage?: string; preopening_coverage_remark?: string; manual_net_profit?: string; manual_remaining_undistributed?: string; reference_ratio?: string; distribution?: Array<{ shareholder_id: string; amount: string; remark?: string }>; capital?: Array<{ shareholder_id: string; amount: string; remark?: string }>; no_distribution?: boolean; no_capital?: boolean }) =>
        request<DividendWorkspace>(`/api/dividends/months/${encodeURIComponent(storeId)}/${encodeURIComponent(period)}`, { method: "PUT", body: JSON.stringify(payload) }),
      lockMonth: (storeId: string, period: string) =>
        request<DividendWorkspace>(`/api/dividends/months/${encodeURIComponent(storeId)}/${encodeURIComponent(period)}/lock`, { method: "POST" }),
      unlockMonth: (storeId: string, period: string, reason: string) =>
        request<DividendWorkspace>(`/api/dividends/months/${encodeURIComponent(storeId)}/${encodeURIComponent(period)}/unlock?reason=${encodeURIComponent(reason)}`, { method: "POST" }),
    },
  };
}
