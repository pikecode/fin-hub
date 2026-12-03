"use client";
import { useOfficeContentPreview } from "../../components/OfficeContentPreview";
import { approvalStatusMeta } from "../../lib/approvalStatus";

import { bankApprovalOverage } from "../../lib/reconciliationWarnings";
import { AccrualManagement } from "../../components/AccrualManagement";
import { AccrualCoverageFields } from "../../components/AccrualCoverageFields";
import { ApprovalChangeNoticePanel } from "../../components/ApprovalChangeNoticePanel";
import { PartialApprovalList } from "../../components/PartialApprovalList";

import { ApprovalAccountingFields, accountingPayload, type AccountingFormValues } from "../../components/ApprovalAccountingFields";

import {
  Alert,
  Checkbox,
  Button,
  Card,
  Col,
  Row,
  Cascader,
  DatePicker,
  Drawer,
  Empty,
  Form,
  Image,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Radio,
  Select,
  Space,
  Splitter,
  Spin,
  Statistic,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  Upload,
  message,
} from "antd";
import zhCN from "antd/locale/zh_CN";
import type { ColumnsType } from "antd/es/table";
import type { UploadFile } from "antd/es/upload/interface";
import { DeleteOutlined, EditOutlined, EyeOutlined, FileSearchOutlined, PaperClipOutlined, UploadOutlined } from "@ant-design/icons";
import dayjs, { type Dayjs } from "dayjs";
import "dayjs/locale/zh-cn";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalInstance,
  Attachment,
  ApprovalTemplate,
  BankTransaction,
  ExpenseCategory,
  ExpenseItem,
  KuailvPurchase,
  MajorExpenseVoucher,
  Ledger,
  ReconciliationExpenseCandidate,
  ReconciliationRecord,
  Store,
} from "@fin-hub/shared-types";
import { formatMoney } from "@fin-hub/shared-utils";
import { AppShell } from "../../components/AppShell";
import { StoreLedgerWorkspaceNav } from "../../components/StoreLedgerWorkspaceNav";
import { apiClient } from "../../lib/api";
import { getApprovalTemplates, getExpenseCategories, getLedgers, getStores } from "../../lib/referenceData";
import { useClientSearchParams } from "../../lib/searchParams";

dayjs.locale("zh-cn");

const REVENUE_FEE_CATEGORY_L1 = "手续费";

type ApprovalLike = ReconciliationExpenseCandidate | ReconciliationRecord;
type DingTalkField = Record<string, unknown>;
type DingTalkTableRow = Record<string, unknown>;

interface ReconciliationRecordFilters {
  amount?: string;
  approval_no?: string;
  occurred_range?: [Dayjs, Dayjs];
}

interface CandidateFilters {
  template_id?: string;
  approval_no?: string;
}

interface ConfirmValues extends AccountingFormValues {
  confirm_bank_overage?: boolean;
  paid_accounting?: boolean;
  accrual_enabled?: boolean;
  accrual_original_id?: string;
  accrual_amount?: string;
  accrual_remark?: string;
  accrual_confirm_category_difference?: boolean;
  amount?: string;
  accounting_month?: dayjs.Dayjs;
  bank_occurred?: boolean;
  reason?: string;
}

interface DetailCategoryDraft {
  category_path?: string[];
}

interface KuailvPurchaseValues {
  purchase_date?: dayjs.Dayjs;
  ledger_period?: dayjs.Dayjs;
  amount?: string;
  voucher_images?: UploadFile[];
  voucher_files?: UploadFile[];
  remark?: string;
}

interface MajorExpenseVoucherValues {
  expense_name?: string;
  ledger_period?: dayjs.Dayjs;
  display_amount?: string;
  attachments?: UploadFile[];
  remark?: string;
}

type VoucherRecord = {
  id: string;
  title: string;
  subtitle?: string;
};

interface ApprovalAttachmentState {
  loading: boolean;
  attachments: Attachment[];
  accessUrls: Record<string, string>;
}

type EditValues = ConfirmValues & {
  expense_item_id?: string;
};

function remainingAmount(transaction: BankTransaction) {
  return Number(transaction.amount) - Number(transaction.matched_amount || 0);
}

function formatDateTime(value?: string | null) {
  return value ? dayjs(value).format("YYYY-MM-DD HH:mm") : "-";
}

function defaultLedgerPeriod() {
  return dayjs().subtract(1, "month").format("YYYY-MM");
}

function approvalNoText(record: ApprovalLike) {
  return record.approval_instance?.approval_no || record.approval_instance?.dingtalk_instance_id || "-";
}

function approvalTotalAmount(candidate: ReconciliationExpenseCandidate) {
  return candidate.approval_instance?.total_expense_amount ?? candidate.expense_item.amount;
}

function approvalVoucherCount(candidate: ApprovalLike, detailAttachments: ApprovalAttachmentState | null) {
  if ("voucher_count" in candidate && typeof candidate.voucher_count === "number") {
    return candidate.voucher_count;
  }
  return detailAttachments?.attachments.length ?? 0;
}

function formatRecommendationScore(score: string) {
  const value = Number(score);
  if (!Number.isFinite(value)) return "-";
  return value === 100 ? "100%" : `${value.toFixed(1)}%`;
}

function approvalStatusLabel(status?: string | null) {
  const value = (status || "").toLowerCase();
  if (!value) return "-";
  if (["agree", "approved", "completed", "finish", "success"].includes(value)) return "已完成";
  if (["reject", "rejected", "refused", "deny"].includes(value)) return "已拒绝";
  if (["pending", "processing", "running", "submit"].includes(value)) return "处理中";
  return status || "-";
}

function isReconciliationRecord(record: ApprovalLike): record is ReconciliationRecord {
  return "bank_transaction" in record;
}

function parseApprovalPayload(instance?: ApprovalInstance | null) {
  if (!instance?.raw_payload) return null;
  try {
    const parsed = JSON.parse(instance.raw_payload);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseUrlValues(value: unknown): string[] {
  if (!value) return [];
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^https?:\/\//i.test(trimmed)) return [trimmed];
    try {
      return parseUrlValues(JSON.parse(trimmed));
    } catch {
      return [];
    }
  }
  if (Array.isArray(value)) return value.flatMap((item) => parseUrlValues(item));
  if (typeof value === "object") {
    const source = value as Record<string, unknown>;
    return parseUrlValues(source.url ?? source.downloadUrl ?? source.download_url);
  }
  return [];
}

function isImageUrl(value: string) {
  return /\.(apng|avif|gif|jpe?g|png|webp)(\?.*)?$/i.test(value);
}

function isImageAttachment(attachment: Attachment) {
  const contentType = attachment.content_type || "";
  if (contentType.startsWith("image/")) return true;
  return /\.(apng|avif|gif|jpe?g|png|webp)$/i.test(attachment.file_name);
}

function externalAttachmentUrl(attachment: Attachment) {
  const value = attachment.external_file_id;
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    const url = parsed?.url ?? parsed?.downloadUrl ?? parsed?.download_url;
    return typeof url === "string" && /^https?:\/\//i.test(url) ? url : null;
  } catch {
    return /^https?:\/\//i.test(value) ? value : null;
  }
}

function parseDingTalkTableValue(value: unknown): DingTalkTableRow[] {
  if (!value) return [];
  let source = value;
  if (typeof source === "string") {
    try {
      source = JSON.parse(source);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(source)) return [];
  return source
    .map((row) => {
      if (!row || typeof row !== "object") return null;
      const cells = (row as Record<string, unknown>).rowValue ?? (row as Record<string, unknown>).row_value;
      if (!Array.isArray(cells)) return null;
      const parsed: DingTalkTableRow = {};
      cells.forEach((cell) => {
        if (!cell || typeof cell !== "object") return;
        const item = cell as Record<string, unknown>;
        const label = item.label ?? item.name ?? item.title ?? item.key;
        if (label) parsed[String(label)] = item.value ?? item.ext_value ?? item.extValue ?? "";
      });
      return parsed;
    })
    .filter((row): row is DingTalkTableRow => Boolean(row));
}

function renderApprovalValue(value: unknown) {
  const urls = parseUrlValues(value);
  if (urls.length) {
    return (
      <Image.PreviewGroup>
        <Space size={8} wrap>
          {urls.map((url) =>
            isImageUrl(url) ? (
              <Image key={url} src={url} alt="凭证" width={56} height={72} style={{ objectFit: "cover", borderRadius: 4 }} />
            ) : (
              <Button key={url} size="small" href={url} target="_blank" rel="noreferrer">
                打开链接
              </Button>
            ),
          )}
        </Space>
      </Image.PreviewGroup>
    );
  }
  if (Array.isArray(value)) return value.join(", ");
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    if (source.fileName || source.fileId) return String(source.fileName || source.fileId);
    return JSON.stringify(value);
  }
  return value === null || value === undefined || value === "" || value === "null" ? "-" : String(value);
}

function displayFieldSummary(fields: Record<string, unknown>) {
  const entries = Object.entries(fields).filter(([, value]) => value !== null && value !== undefined && value !== "");
  if (!entries.length) return <Typography.Text type="secondary">未配置显示字段</Typography.Text>;
  const visibleEntries = entries.length <= 6 ? entries : entries.slice(0, 5);
  const hiddenEntries = entries.slice(visibleEntries.length);
  const hiddenContent = (
    <Space direction="vertical" size={2}>
      {hiddenEntries.map(([label, value]) => (
        <span key={label}>
          {label}: {Array.isArray(value) ? value.join(", ") : String(value)}
        </span>
      ))}
    </Space>
  );
  return (
    <Space size={[4, 4]} wrap>
      {visibleEntries.map(([label, value]) => (
        <Tag key={label}>
          {label}: {Array.isArray(value) ? value.join(", ") : String(value)}
        </Tag>
      ))}
      {hiddenEntries.length ? (
        <Tooltip title={hiddenContent} placement="topLeft">
          <Tag className="approval-candidate-card__more-fields">更多 {hiddenEntries.length} 项</Tag>
        </Tooltip>
      ) : null}
    </Space>
  );
}

function sortTemplates(templates: ApprovalTemplate[]) {
  return [...templates].sort((left, right) => {
    if (left.is_enabled !== right.is_enabled) return left.is_enabled ? -1 : 1;
    return right.created_at.localeCompare(left.created_at);
  });
}

export default function FinanceReconciliationPage() {
  const {openOffice,officeModal} = useOfficeContentPreview(a => openStoredAttachment(a, true));
  const searchParams = useClientSearchParams();
  const initialStoreId = searchParams.get("store_id") ?? undefined;
  const initialLedgerPeriod = searchParams.get("ledger_period") ?? undefined;
  const initialApprovalNo = searchParams.get("approval_no") ?? undefined;
  const [stores, setStores] = useState<Store[]>([]);
  const [ledgers, setLedgers] = useState<Ledger[]>([]);
  const [templates, setTemplates] = useState<ApprovalTemplate[]>([]);
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [transactions, setTransactions] = useState<BankTransaction[]>([]);
  const [candidates, setCandidates] = useState<ReconciliationExpenseCandidate[]>([]);
  const [records, setRecords] = useState<ReconciliationRecord[]>([]);
  const [recordTotal, setRecordTotal] = useState(0);
  const [recordPage, setRecordPage] = useState(1);
  const [isRecordLoading, setIsRecordLoading] = useState(false);
  const [recordSearchForm] = Form.useForm<ReconciliationRecordFilters>();
  const recordRequestRef = useRef(0);
  const recordQueryRef = useRef<{ page: number; filters: ReconciliationRecordFilters }>({ page: 1, filters: {} });
  const [kuailvPurchases, setKuailvPurchases] = useState<KuailvPurchase[]>([]);
  const [editingMajorExpenseVoucher, setEditingMajorExpenseVoucher] = useState<MajorExpenseVoucher | null>(null);
  const [majorExpenseVouchers, setMajorExpenseVouchers] = useState<MajorExpenseVoucher[]>([]);
  const [voucherRecord, setVoucherRecord] = useState<VoucherRecord | null>(null);
  const [editingKuailvPurchase, setEditingKuailvPurchase] = useState<KuailvPurchase | null>(null);
  const [selectedStoreId, setSelectedStoreId] = useState<string>();
  const [activeTabKey, setActiveTabKey] = useState("workbench");
  const [transactionPage, setTransactionPage] = useState(1);
  const [transactionPageSize, setTransactionPageSize] = useState(30);
  const [candidatePage, setCandidatePage] = useState(1);
  const [candidatePageSize, setCandidatePageSize] = useState(20);
  const [selectedTransaction, setSelectedTransaction] = useState<BankTransaction | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>();
  const [isApprovalSearchActive, setIsApprovalSearchActive] = useState(Boolean(initialApprovalNo?.trim()));
  const [detailRecord, setDetailRecord] = useState<ApprovalLike | null>(null);
  const [detailExpenseItems, setDetailExpenseItems] = useState<ExpenseItem[]>([]);
  const [confirmExpenseItems, setConfirmExpenseItems] = useState<ExpenseItem[]>([]);
  const [editExpenseItems, setEditExpenseItems] = useState<ExpenseItem[]>([]);
  const [approvalExpenseItemsById, setApprovalExpenseItemsById] = useState<Record<string, ExpenseItem[]>>({});
  const [approvalAttachmentsByExpenseItemId, setApprovalAttachmentsByExpenseItemId] = useState<Record<string, ApprovalAttachmentState>>({});
  const [attachmentPreviewUrls, setAttachmentPreviewUrls] = useState<Record<string, string>>({});
  const [confirmDetailLoadError, setConfirmDetailLoadError] = useState<string | null>(null);
  const [categoryValidationMessage, setCategoryValidationMessage] = useState<string | null>(null);
  const [confirmDetailCategoryDrafts, setConfirmDetailCategoryDrafts] = useState<Record<string, DetailCategoryDraft>>({});
  const [editingDetailCategoryDrafts, setEditingDetailCategoryDrafts] = useState<Record<string, DetailCategoryDraft>>({});
  const [selectedConfirmExpenseItemIds, setSelectedConfirmExpenseItemIds] = useState<string[]>([]);
  const [selectedEditExpenseItemIds, setSelectedEditExpenseItemIds] = useState<string[]>([]);
  const [loadingApprovalDetailIds, setLoadingApprovalDetailIds] = useState<Set<string>>(new Set());
  const [isExpenseItemsLoading, setIsExpenseItemsLoading] = useState(false);
  const [editingRecord, setEditingRecord] = useState<ReconciliationRecord | null>(null);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isCandidateLoading, setIsCandidateLoading] = useState(false);
  const [isKuailvLoading, setIsKuailvLoading] = useState(false);
  const [isMajorExpenseVoucherLoading, setIsMajorExpenseVoucherLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [filterForm] = Form.useForm<CandidateFilters>();
  const accountingRequestVersion = useRef(0);
  const [confirmPlan, setConfirmPlan] = useState<{total:string; configured:boolean; paidEnabled?:boolean; paidSupported?:boolean}>({total:'0',configured:false});
  const [editPlan, setEditPlan] = useState<{total:string; configured:boolean}>({total:'0',configured:false});
  const [editAccountingLoadError, setEditAccountingLoadError] = useState(false);
  const [accountingError, setAccountingError] = useState<string | null>(null);
  const [confirmForm] = Form.useForm<ConfirmValues>();
  const confirmPaidAccounting = Form.useWatch("paid_accounting", confirmForm);
  const confirmMultiAccounting = Form.useWatch("multi_accounting", confirmForm);
  const [editForm] = Form.useForm<EditValues>();
  const [kuailvForm] = Form.useForm<KuailvPurchaseValues>();
  const [majorExpenseVoucherForm] = Form.useForm<MajorExpenseVoucherValues>();
  const [majorExpenseVoucherEditForm] = Form.useForm<MajorExpenseVoucherValues>();
  // 预加载缓存：transactionId -> candidates
  const [candidatesCache, setCandidatesCache] = useState<Map<string, ReconciliationExpenseCandidate[]>>(new Map());
  const [preloadingTransactionIds, setPreloadingTransactionIds] = useState<Set<string>>(new Set());

  const storesById = useMemo(() => new Map(stores.map((store) => [store.id, store])), [stores]);
  const currentStore = selectedStoreId ? storesById.get(selectedStoreId) : undefined;
  const ledgersByKey = useMemo(
    () => new Map(ledgers.map((ledger) => [`${ledger.store_id}|${ledger.period}`, ledger])),
    [ledgers],
  );
  const activeCategories = useMemo(() => categories.filter((category) => category.status === "active"), [categories]);
  const categoriesById = useMemo(() => new Map(activeCategories.map((category) => [category.id, category])), [activeCategories]);
  const categoryOptions = useMemo(
    () =>
      activeCategories
        .filter((category) => !category.parent_id && category.name !== REVENUE_FEE_CATEGORY_L1)
        .sort((left, right) => left.sort_order - right.sort_order)
        .map((parent) => ({
          label: parent.name,
          value: parent.name,
          children: activeCategories
            .filter((category) => category.parent_id === parent.id)
            .sort((left, right) => left.sort_order - right.sort_order)
            .map((child) => ({ label: child.name, value: child.name })),
        })),
    [activeCategories],
  );
  const selectedCandidate = useMemo(
    () => candidates.find((candidate) => candidate.expense_item.id === selectedCandidateId),
    [candidates, selectedCandidateId],
  );
  const visibleTransactions = useMemo(
    () => transactions.slice((transactionPage - 1) * transactionPageSize, transactionPage * transactionPageSize),
    [transactions, transactionPage, transactionPageSize],
  );
  const visibleCandidates = useMemo(
    () => candidates.slice((candidatePage - 1) * candidatePageSize, candidatePage * candidatePageSize),
    [candidates, candidatePage, candidatePageSize],
  );
  const bankRemaining = selectedTransaction ? remainingAmount(selectedTransaction) : 0;
  const defaultMatchAmount = selectedCandidate ? Math.min(bankRemaining, Number(selectedCandidate.remaining_amount || 0)) : bankRemaining;
  const overageWarning = selectedTransaction && selectedCandidate ? bankApprovalOverage(
    Number(selectedTransaction.amount), bankRemaining, Number(approvalTotalAmount(selectedCandidate)), Number(selectedCandidate.remaining_amount || 0),
  ) : null;
  useEffect(() => { confirmForm.setFieldValue("confirm_bank_overage", false); },
    [confirmForm, selectedTransaction?.id, selectedCandidate?.expense_item.id, selectedTransaction?.amount, bankRemaining, selectedCandidate?.remaining_amount, selectedCandidate?.approval_instance?.total_expense_amount, selectedCandidate?.expense_item.amount]);
  useEffect(() => {
    if (confirmMultiAccounting && !confirmPlan.paidEnabled && confirmPaidAccounting) {
      confirmForm.setFieldsValue({ paid_accounting: false, amount: defaultMatchAmount.toFixed(2) });
    }
  }, [confirmMultiAccounting, confirmPlan.paidEnabled, confirmPaidAccounting, confirmForm, defaultMatchAmount]);
  const fallbackLedgerPeriod = useMemo(() => defaultLedgerPeriod(), []);
  const selectedLedgerPeriod = initialLedgerPeriod ?? fallbackLedgerPeriod;
  const selectedLedger = selectedStoreId ? ledgersByKey.get(`${selectedStoreId}|${selectedLedgerPeriod}`) : undefined;
  const ledgerPeriodOptions = useMemo(() => {
    const periods = new Set(ledgers.map((ledger) => ledger.period));
    if (selectedLedgerPeriod) periods.add(selectedLedgerPeriod);
    return Array.from(periods)
      .sort()
      .reverse()
      .map((period) => ({ label: period, value: period }));
  }, [ledgers, selectedLedgerPeriod]);
  const moduleParam = searchParams.get("module");
  const activeModuleKey = moduleParam === "kuailv"
    ? "kuailvPurchase"
    : moduleParam === "major-expense-vouchers"
      ? "majorExpenseVouchers"
      : "matching";
  const isKuailvPurchaseModule = activeModuleKey === "kuailvPurchase";
  const isMajorExpenseVoucherModule = activeModuleKey === "majorExpenseVouchers";
  const pageTitle = isKuailvPurchaseModule
    ? "快驴采购录入"
    : isMajorExpenseVoucherModule
      ? "主要支出凭证录入"
      : "审批单对账";
  const kuailvTotalAmount = useMemo(
    () => kuailvPurchases.reduce((total, item) => total + Number(item.amount || 0), 0),
    [kuailvPurchases],
  );
  const majorExpenseVoucherTotalAmount = useMemo(
    () => majorExpenseVouchers.reduce((total, item) => total + Number(item.display_amount || 0), 0),
    [majorExpenseVouchers],
  );
  const detailPayload = useMemo(() => parseApprovalPayload(detailRecord?.approval_instance), [detailRecord]);
  const detailFields = useMemo<DingTalkField[]>(() => {
    const fields = detailPayload?.form_component_values ?? detailPayload?.formComponentValues;
    return Array.isArray(fields) ? fields.filter((field) => field && typeof field === "object") : [];
  }, [detailPayload]);
  const detailTables = detailFields
    .map((field) => ({
      name: String(field.name ?? field.label ?? "表格"),
      rows: parseDingTalkTableValue(field.value ?? field.ext_value ?? field.extValue),
    }))
    .filter((table) => table.rows.length);
  const detailNormalFields = detailFields.filter((field) => !parseDingTalkTableValue(field.value ?? field.ext_value ?? field.extValue).length);
  const sortedDetailExpenseItems = useMemo(
    () =>
      [...detailExpenseItems].sort((left, right) => {
        const leftLine = left.approval_line_no ?? Number.MAX_SAFE_INTEGER;
        const rightLine = right.approval_line_no ?? Number.MAX_SAFE_INTEGER;
        if (leftLine !== rightLine) return leftLine - rightLine;
        return left.created_at.localeCompare(right.created_at);
      }),
    [detailExpenseItems],
  );
  const sortedConfirmExpenseItems = useMemo(
    () =>
      [...confirmExpenseItems].sort((left, right) => {
        const leftLine = left.approval_line_no ?? Number.MAX_SAFE_INTEGER;
        const rightLine = right.approval_line_no ?? Number.MAX_SAFE_INTEGER;
        if (leftLine !== rightLine) return leftLine - rightLine;
        return left.created_at.localeCompare(right.created_at);
      }),
    [confirmExpenseItems],
  );
  const sortedEditExpenseItems = useMemo(
    () =>
      [...editExpenseItems].sort((left, right) => {
        const leftLine = left.approval_line_no ?? Number.MAX_SAFE_INTEGER;
        const rightLine = right.approval_line_no ?? Number.MAX_SAFE_INTEGER;
        if (leftLine !== rightLine) return leftLine - rightLine;
        return left.created_at.localeCompare(right.created_at);
      }),
    [editExpenseItems],
  );
  const detailMatchedExpenseId = detailRecord && isReconciliationRecord(detailRecord) ? detailRecord.expense_item.id : undefined;

  function categoryPathForName(categoryName?: string | null) {
    if (!categoryName) return undefined;
    const category = activeCategories.find((item) => item.name === categoryName);
    if (!category) return undefined;
    const parentName = category.parent_id ? categoriesById.get(category.parent_id)?.name : undefined;
    return parentName ? [parentName, category.name] : [category.name];
  }

  function expenseCategoryWasSaved(item: ExpenseItem) {
    if (!item.user_edited_fields_json) return false;
    try {
      const fields = JSON.parse(item.user_edited_fields_json);
      return Array.isArray(fields) && fields.some((field) => field === "category_l1" || field === "category_l2");
    } catch {
      return false;
    }
  }

  function categoryPathForExpenseItem(item: ExpenseItem) {
    if (!expenseCategoryWasSaved(item)) return undefined;
    const byChildName = categoryPathForName(item.category_l2);
    if (byChildName?.length) return byChildName;
    const parentCategory = activeCategories.find(
      (category) => !category.parent_id && category.name === item.category_l1,
    );
    return parentCategory ? [parentCategory.name] : undefined;
  }

  function shouldBulkApplyCategory(
    selectedIds: string[],
    currentId: string,
    existingPath?: string[] | null,
  ) {
    if (!selectedIds.includes(currentId) || selectedIds.length <= 1) return false;
    return !existingPath?.length;
  }

  function confirmCategoryPathForExpenseItem(item: ExpenseItem) {
    return confirmDetailCategoryDrafts[item.id]?.category_path ?? categoryPathForExpenseItem(item);
  }

  function confirmCategoryMissing(item: ExpenseItem) {
    return !confirmCategoryPathForExpenseItem(item)?.length;
  }

  function categoryPayloadFromPath(categoryPath?: string[]) {
    return {
      category_l1: categoryPath?.[0] || null,
      category_l2: categoryPath && categoryPath.length > 1 ? categoryPath.at(-1) || null : null,
    };
  }

  async function loadBaseData() {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const [stores, ledgers] = await Promise.all([getStores(), getLedgers()]);
      setStores(stores);
      setLedgers(ledgers);
      if (!selectedStoreId) {
        const defaultStoreId = initialStoreId && stores.some((store) => store.id === initialStoreId)
          ? initialStoreId
          : stores[0]?.id;
        if (defaultStoreId) setSelectedStoreId(defaultStoreId);
      }
      setIsLoading(false);

      const [templateResult, categoryResult] = await Promise.allSettled([
        getApprovalTemplates(),
        getExpenseCategories(),
      ]);
      const errors: string[] = [];
      if (templateResult.status === "fulfilled") {
        setTemplates(sortTemplates(templateResult.value));
      } else {
        setTemplates([]);
        errors.push("审批模版");
      }
      if (categoryResult.status === "fulfilled") {
        setCategories(categoryResult.value);
      } else {
        setCategories([]);
        errors.push("费用分类");
      }
      if (errors.length) {
        setErrorMessage(`部分基础数据加载失败：${errors.join("、")}。请检查当前用户权限。`);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "无法加载门店数据");
    } finally {
      setIsLoading(false);
    }
  }

  async function loadReconciliationRecords(storeId: string, page = recordQueryRef.current.page, filters = recordQueryRef.current.filters) {
    const requestId = ++recordRequestRef.current;
    recordQueryRef.current = { page, filters };
    setIsRecordLoading(true);
    setRecords([]);
    try {
      const params = new URLSearchParams({ store_id: storeId, page: String(page), page_size: "12" });
      if (filters.amount?.trim()) params.set("amount", filters.amount.trim());
      if (filters.approval_no?.trim()) params.set("approval_no", filters.approval_no.trim());
      if (filters.occurred_range?.[0]) params.set("occurred_start", filters.occurred_range[0].format("YYYY-MM-DD"));
      if (filters.occurred_range?.[1]) params.set("occurred_end", filters.occurred_range[1].format("YYYY-MM-DD"));
      const result = await apiClient.matches.reconciliationRecords(`?${params.toString()}`);
      if (requestId !== recordRequestRef.current) return;
      const lastPage = Math.max(1, Math.ceil(result.total / 12));
      if (page > lastPage) {
        await loadReconciliationRecords(storeId, lastPage, filters);
        return;
      }
      setRecords(result.items);
      setRecordTotal(result.total);
      setRecordPage(result.page);
    } catch (error) {
      if (requestId === recordRequestRef.current) {
        setRecordTotal(0);
        message.error(error instanceof Error ? error.message : "已对账记录查询失败");
      }
    } finally {
      if (requestId === recordRequestRef.current) setIsRecordLoading(false);
    }
  }

  async function loadStoreWorkspace(storeId: string, transaction?: BankTransaction | null) {
    setIsLoading(true);
    setErrorMessage(null);
    // 清空预加载缓存
    setCandidatesCache(new Map());
    setPreloadingTransactionIds(new Set());
    try {
      const bankParams = new URLSearchParams({ store_id: storeId, direction: "expense", exclude_special: "true", page_size: "200" });
      const [bankPage] = await Promise.all([
        apiClient.bankTransactions.list(`?${bankParams.toString()}`),
        loadReconciliationRecords(storeId),
      ]);
      // A bank transaction can only be matched to one approval. Once matched,
      // it belongs in the reconciliation records tab rather than this queue.
      setTransactions(bankPage.items.filter((item) => Number(item.matched_amount || 0) <= 0));
      setApprovalExpenseItemsById({});
      setTransactionPage(1);
      const nextTransaction = transaction && remainingAmount(transaction) > 0 ? transaction : null;
      setSelectedTransaction(nextTransaction);
      setCandidates([]);
      setCandidatePage(1);
      setSelectedCandidateId(undefined);
      if (nextTransaction) {
        await loadCandidates(nextTransaction, storeId, initialApprovalNo ? filterForm.getFieldsValue() : {});
      } else {
        setCandidates([]);
        setIsApprovalSearchActive(Boolean(initialApprovalNo?.trim()));
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "无法加载门店对账数据");
    } finally {
      setIsLoading(false);
    }
  }

  async function loadCandidates(transaction: BankTransaction | null, storeId: string, filters?: CandidateFilters) {
    const approvalSearch = filters ? filters.approval_no?.trim() : initialApprovalNo?.trim();
    const hasCandidateFilters = Boolean(approvalSearch || filters?.template_id);

    // 如果有缓存，直接使用
    if (transaction && !hasCandidateFilters && candidatesCache.has(transaction.id)) {
      const cached = candidatesCache.get(transaction.id);
      if (cached) {
        setCandidates(cached);
        setCandidatePage(1);
        setSelectedCandidateId(undefined);
        setIsApprovalSearchActive(false);
        setIsCandidateLoading(false);
        return;
      }
    }

    setIsCandidateLoading(true);
    setErrorMessage(null);
    const params = new URLSearchParams({
      store_id: storeId,
      approval_only: "true",
      compact: "true",
      page_size: "100",
    });
    if (transaction) params.set("bank_transaction_id", transaction.id);
    if (filters?.template_id) params.set("template_id", filters.template_id);
    if (approvalSearch) params.set("approval_no", approvalSearch);
    try {
      const result = await apiClient.matches.reconciliationCandidates(`?${params.toString()}`);
      setCandidates(result.candidates);
      setCandidatePage(1);
      setSelectedCandidateId(undefined);
      setIsApprovalSearchActive(Boolean(approvalSearch));

      // 缓存结果
      if (transaction && !approvalSearch && !filters?.template_id) {
        setCandidatesCache(prev => new Map(prev).set(transaction.id, result.candidates));
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "无法加载审批单候选");
    } finally {
      setIsCandidateLoading(false);
    }
  }

  async function loadKuailvPurchases(storeId: string) {
    setIsKuailvLoading(true);
    try {
      const params = new URLSearchParams({ store_id: storeId, ledger_period: selectedLedgerPeriod });
      const items = await apiClient.expenseItems.kuailvPurchases.list(`?${params.toString()}`);
      setKuailvPurchases(items);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "无法加载快驴采购记录");
    } finally {
      setIsKuailvLoading(false);
    }
  }

  async function loadMajorExpenseVouchers(storeId: string) {
    setIsMajorExpenseVoucherLoading(true);
    try {
      const params = new URLSearchParams({ store_id: storeId, ledger_period: selectedLedgerPeriod });
      const items = await apiClient.expenseItems.majorExpenseVouchers.list(`?${params.toString()}`);
      setMajorExpenseVouchers(items);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "无法加载主要支出凭证记录");
    } finally {
      setIsMajorExpenseVoucherLoading(false);
    }
  }

  async function submitKuailvPurchase(values: KuailvPurchaseValues) {
    if (!selectedStoreId) {
      message.warning("请先选择门店");
      return;
    }
    if (!values.purchase_date || !values.amount) {
      message.warning("请填写采购日期和采购金额");
      return;
    }
    if (!values.ledger_period) {
      message.warning("请选择入账月份");
      return;
    }
    const ledgerPeriod = values.ledger_period.format("YYYY-MM");
    setIsKuailvLoading(true);
    try {
      const payload = {
        ledger_period: ledgerPeriod,
        purchase_date: values.purchase_date.format("YYYY-MM-DD"),
        amount: values.amount,
        remark: values.remark || null,
      };
      const purchase = editingKuailvPurchase
        ? await apiClient.expenseItems.kuailvPurchases.update(editingKuailvPurchase.id, payload)
        : await apiClient.expenseItems.kuailvPurchases.create({ store_id: selectedStoreId, ...payload });
      const files = [...(values.voucher_images ?? []), ...(values.voucher_files ?? [])]
        .flatMap((item) => (item.originFileObj ? [item.originFileObj] : []));
      await Promise.all(
        files.map((file) => {
          const payload = new FormData();
          payload.append("file", file);
          return apiClient.attachments.upload("expense_item", purchase.id, payload);
        }),
      );
      message.success(editingKuailvPurchase ? "快驴采购已更新" : "快驴采购已录入");
      kuailvForm.resetFields();
      setEditingKuailvPurchase(null);
      await loadKuailvPurchases(selectedStoreId);
      await loadStoreWorkspace(selectedStoreId);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "快驴采购录入失败");
    } finally {
      setIsKuailvLoading(false);
    }
  }

  async function submitMajorExpenseVoucher(values: MajorExpenseVoucherValues, editingRecord: MajorExpenseVoucher | null = null) {
    if (!selectedStoreId) {
      message.warning("请先选择门店");
      return;
    }
    if (!values.expense_name?.trim()) {
      message.warning("请输入费用名称");
      return;
    }
    if (!values.ledger_period) {
      message.warning("请选择所属账期月份");
      return;
    }
    const files = (values.attachments ?? []).flatMap((item) => (item.originFileObj ? [item.originFileObj] : []));
    setIsMajorExpenseVoucherLoading(true);
    try {
      const payload = {
        ledger_period: values.ledger_period.format("YYYY-MM"),
        expense_name: values.expense_name.trim(),
        display_amount: values.display_amount || "0",
        remark: values.remark || null,
      };
      const voucher = editingRecord
        ? await apiClient.expenseItems.majorExpenseVouchers.update(editingRecord.id, payload)
        : await apiClient.expenseItems.majorExpenseVouchers.create({ store_id: selectedStoreId, ...payload });
      if (editingRecord) setEditingMajorExpenseVoucher(voucher);
      await Promise.all(
        files.map((file) => {
          const payload = new FormData();
          payload.append("file", file);
          return apiClient.attachments.upload("expense_item", voucher.id, payload);
        }),
      );
      message.success(editingRecord ? "主要支出凭证已更新" : "主要支出凭证已录入");
      if (editingRecord) cancelMajorExpenseVoucherEdit();
      setApprovalAttachmentsByExpenseItemId((current) => { const next = { ...current }; delete next[voucher.id]; return next; });
      if (!editingRecord) {
        majorExpenseVoucherForm.resetFields();
        majorExpenseVoucherForm.setFieldsValue({ ledger_period: dayjs(`${selectedLedgerPeriod}-01`) });
      }
      await loadMajorExpenseVouchers(selectedStoreId);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "主要支出凭证录入失败");
    } finally {
      setIsMajorExpenseVoucherLoading(false);
    }
  }

  function cancelMajorExpenseVoucherEdit() {
    setEditingMajorExpenseVoucher(null);
    majorExpenseVoucherEditForm.resetFields();
  }

  function openEditMajorExpenseVoucher(record: MajorExpenseVoucher) {
    setEditingMajorExpenseVoucher(record);
    majorExpenseVoucherEditForm.setFieldsValue({
      expense_name: record.expense_name,
      ledger_period: dayjs(`${record.ledger_period}-01`),
      display_amount: record.display_amount,
      remark: record.remark ?? undefined,
      attachments: [],
    });

  }

  async function deleteMajorExpenseVoucher(record: MajorExpenseVoucher) {
    setIsMajorExpenseVoucherLoading(true);
    try {
      await apiClient.expenseItems.majorExpenseVouchers.delete(record.id);
      if (editingMajorExpenseVoucher?.id === record.id) cancelMajorExpenseVoucherEdit();
      if (voucherRecord?.id === record.id) setVoucherRecord(null);
      message.success("主要支出凭证已删除");
      await loadMajorExpenseVouchers(selectedStoreId!);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "主要支出凭证删除失败");
    } finally {
      setIsMajorExpenseVoucherLoading(false);
    }
  }

  useEffect(() => {
    cancelMajorExpenseVoucherEdit();
  }, [selectedStoreId, selectedLedgerPeriod]);

  function openEditKuailvPurchase(record: KuailvPurchase) {
    setEditingKuailvPurchase(record);
    kuailvForm.setFieldsValue({
      purchase_date: record.purchase_date ? dayjs(record.purchase_date) : undefined,
      ledger_period: dayjs(`${record.ledger_period}-01`),
      amount: record.amount,
      remark: record.remark ?? undefined,
      voucher_images: [],
      voucher_files: [],
    });
  }

  async function deleteKuailvPurchase(record: KuailvPurchase) {
    setIsKuailvLoading(true);
    try {
      await apiClient.expenseItems.kuailvPurchases.delete(record.id);
      message.success("快驴采购已删除");
      await loadKuailvPurchases(selectedStoreId!);
      await loadStoreWorkspace(selectedStoreId!);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "快驴采购删除失败");
    } finally {
      setIsKuailvLoading(false);
    }
  }

  useEffect(() => {
    void loadBaseData();
  }, []);

  useEffect(() => {
    if (selectedStoreId) void loadStoreWorkspace(selectedStoreId);
    const refresh = () => { if (selectedStoreId) void loadStoreWorkspace(selectedStoreId); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [selectedStoreId, selectedLedgerPeriod]);

  useEffect(() => {
    if (initialStoreId) setSelectedStoreId(initialStoreId);
  }, [initialStoreId]);

  useEffect(() => {
    if (initialApprovalNo) {
      filterForm.setFieldsValue({ approval_no: initialApprovalNo });
    }
  }, [filterForm, initialApprovalNo]);

  useEffect(() => {
    if (!editingKuailvPurchase) {
      kuailvForm.setFieldsValue({
        purchase_date: dayjs(`${selectedLedgerPeriod}-01`),
        ledger_period: dayjs(`${selectedLedgerPeriod}-01`),
      });
    }
    majorExpenseVoucherForm.setFieldsValue({ ledger_period: dayjs(`${selectedLedgerPeriod}-01`) });
  }, [editingKuailvPurchase, kuailvForm, majorExpenseVoucherForm, selectedLedgerPeriod]);

  useEffect(() => {
    recordQueryRef.current = { page: 1, filters: {} };
    recordSearchForm.resetFields();
    setRecordTotal(0);
    setRecordPage(1);
    if (selectedStoreId) {
      void loadStoreWorkspace(selectedStoreId);
      void loadKuailvPurchases(selectedStoreId);
      void loadMajorExpenseVouchers(selectedStoreId);
    }
  }, [selectedStoreId, selectedLedgerPeriod]);

  useEffect(() => {
    let ignore = false;
    const approvalId = detailRecord?.approval_instance?.id;
    if (!approvalId) {
      setDetailExpenseItems([]);
      return;
    }
    async function loadDetailExpenseItems(currentApprovalId: string) {
      try {
        const [page, approval] = await Promise.all([
          fetchApprovalExpenseItems(currentApprovalId),
          apiClient.dingtalk.readApprovalInstance(currentApprovalId),
        ]);
        if (!ignore) {
          setDetailExpenseItems(page.items);
          setDetailRecord((record) => record?.approval_instance?.id === currentApprovalId ? { ...record, approval_instance: approval } : record);
        }
      } catch (error) {
        if (!ignore) {
          setDetailExpenseItems([]);
          message.error(error instanceof Error ? error.message : "无法加载审批费用明细");
        }
      }
    }
    void loadDetailExpenseItems(approvalId);
    return () => {
      ignore = true;
    };
  }, [detailRecord?.approval_instance?.id]);

  async function selectTransaction(transaction: BankTransaction) {
    if (!selectedStoreId) return;
    setSelectedTransaction(transaction);
    setCandidatePage(1);
    await loadCandidates(transaction, selectedStoreId, filterForm.getFieldsValue());

    // 🚀 预加载下两笔流水的候选匹配
    preloadNextTransactions(transaction);
  }

  // 预加载函数：加载指定流水之后的两笔待匹配流水
  function preloadNextTransactions(currentTransaction: BankTransaction) {
    if (!selectedStoreId) return;

    // 找到当前流水的索引
    const currentIndex = transactions.findIndex(t => t.id === currentTransaction.id);
    if (currentIndex === -1) return;

    // 获取后续的两笔待匹配流水（剩余金额 > 0）
    const nextTransactions = transactions
      .slice(currentIndex + 1)
      .filter(t => remainingAmount(t) > 0)
      .slice(0, 2);

    // 异步预加载
    nextTransactions.forEach(async (transaction) => {
      // 跳过已缓存或正在加载的
      if (candidatesCache.has(transaction.id) || preloadingTransactionIds.has(transaction.id)) {
        return;
      }

      // 标记为正在预加载
      setPreloadingTransactionIds(prev => new Set(prev).add(transaction.id));

      try {
        const params = new URLSearchParams({
          store_id: selectedStoreId,
          approval_only: "true",
          compact: "true",
          page_size: "100",
          bank_transaction_id: transaction.id,
        });

        const result = await apiClient.matches.reconciliationCandidates(`?${params.toString()}`);

        // 缓存结果
        setCandidatesCache(prev => new Map(prev).set(transaction.id, result.candidates));
      } catch (error) {
        // 静默失败，不影响用户操作
        console.warn(`预加载流水 ${transaction.id} 的候选匹配失败:`, error);
      } finally {
        // 移除预加载标记
        setPreloadingTransactionIds(prev => {
          const next = new Set(prev);
          next.delete(transaction.id);
          return next;
        });
      }
    });
  }

  async function fetchApprovalExpenseItems(approvalId: string) {
    const params = new URLSearchParams({ approval_instance_id: approvalId, page_size: "500" });
    return apiClient.expenseItems.list(`?${params.toString()}`);
  }

  async function fetchExpenseAttachments(expenseItemId: string) {
    const params = new URLSearchParams({ resource_type: "expense_item", resource_id: expenseItemId, page_size: "100" });
    return apiClient.attachments.list(`?${params.toString()}`);
  }

  async function loadApprovalExpenseItemsForTable(approvalId: string) {
    if (approvalExpenseItemsById[approvalId] || loadingApprovalDetailIds.has(approvalId)) return;
    setLoadingApprovalDetailIds((current) => new Set(current).add(approvalId));
    try {
      const page = await fetchApprovalExpenseItems(approvalId);
      setApprovalExpenseItemsById((current) => ({ ...current, [approvalId]: page.items }));
    } catch (error) {
      message.error(error instanceof Error ? error.message : "无法加载审批费用明细");
    } finally {
      setLoadingApprovalDetailIds((current) => {
        const next = new Set(current);
        next.delete(approvalId);
        return next;
      });
    }
  }

  async function loadExpenseAttachments(expenseItemId: string) {
    if (approvalAttachmentsByExpenseItemId[expenseItemId]?.attachments) return;
    setApprovalAttachmentsByExpenseItemId((current) => ({
      ...current,
      [expenseItemId]: { loading: true, attachments: current[expenseItemId]?.attachments ?? [], accessUrls: current[expenseItemId]?.accessUrls ?? {} },
    }));
    try {
      const page = await fetchExpenseAttachments(expenseItemId);
      const accessUrls = Object.fromEntries(
        await Promise.all(
          page.items.map(async (attachment) => {
            const sourceUrl = externalAttachmentUrl(attachment);
            if (sourceUrl) return [attachment.id, sourceUrl] as const;
            try {
              const data = await apiClient.attachments.accessUrl(attachment.id);
              return [attachment.id, data.url] as const;
            } catch {
              return [attachment.id, ""] as const;
            }
          }),
        ),
      );
      setApprovalAttachmentsByExpenseItemId((current) => ({
        ...current,
        [expenseItemId]: { loading: false, attachments: page.items, accessUrls },
      }));
    } catch (error) {
      setApprovalAttachmentsByExpenseItemId((current) => ({
        ...current,
        [expenseItemId]: { loading: false, attachments: [], accessUrls: {} },
      }));
      message.error(error instanceof Error ? error.message : "无法加载报销凭证");
    }
  }

  function openVoucherModal(record: VoucherRecord) {
    setVoucherRecord(record);
    void loadExpenseAttachments(record.id);
  }

  function openKuailvVoucherModal(record: KuailvPurchase) {
    openVoucherModal({
      id: record.id,
      title: "快驴采购凭证",
      subtitle: `${record.purchase_date ? dayjs(record.purchase_date).format("YYYY-MM-DD") : "-"} · ${formatMoney(record.amount)}`,
    });
  }

  function openMajorExpenseVoucherModal(record: MajorExpenseVoucher) {
    openVoucherModal({
      id: record.id,
      title: "主要支出凭证",
      subtitle: `${record.expense_name} · ${record.ledger_period} · ${formatMoney(record.display_amount)}`,
    });
  }

  async function openStoredAttachment(attachment: Attachment, skipPreview = false) {
    if (!skipPreview && /\.(docx|xlsx)$/i.test(attachment.file_name || "")) { await openOffice(attachment); return; }
    try {
      const blob = await apiClient.attachments.download(attachment.id);
      const url = window.URL.createObjectURL(blob);
      const canOpenInBrowser = (blob.type || attachment.content_type || "").startsWith("image/") || (blob.type || attachment.content_type) === "application/pdf";
      if (canOpenInBrowser) {
        window.open(url, "_blank", "noopener,noreferrer");
        window.setTimeout(() => window.URL.revokeObjectURL(url), 60_000);
        return;
      }
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment.file_name || "凭证文件";
      link.click();
      window.URL.revokeObjectURL(url);
    } catch {
      message.error("凭证打开失败");
    }
  }

  async function loadAttachmentPreview(attachment: Attachment) {
    if (!isImageAttachment(attachment) || attachmentPreviewUrls[attachment.id]) return;
    try {
      const blob = await apiClient.attachments.download(attachment.id);
      if (!(blob.type || attachment.content_type || "").startsWith("image/")) return;
      const url = window.URL.createObjectURL(blob);
      setAttachmentPreviewUrls((current) => ({ ...current, [attachment.id]: url }));
    } catch {
      // The file can still be opened through the existing download action.
    }
  }

  async function preloadExpenseAttachments(expenseItems: Array<Pick<ExpenseItem, "id">>) {
    const pendingIds = expenseItems
      .map((item) => item.id)
      .filter((expenseItemId) => !approvalAttachmentsByExpenseItemId[expenseItemId]?.attachments && !approvalAttachmentsByExpenseItemId[expenseItemId]?.loading);
    if (!pendingIds.length) return;
    await Promise.allSettled(pendingIds.map((expenseItemId) => loadExpenseAttachments(expenseItemId)));
  }

  async function updateExpenseCategory(expenseItem: ExpenseItem, categoryPath?: string[]) {
    setIsSaving(true);
    try {
      const updated = await apiClient.expenseItems.update(expenseItem.id, {
        ...categoryPayloadFromPath(categoryPath),
      });
      setDetailExpenseItems((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      setConfirmExpenseItems((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      setEditExpenseItems((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      setApprovalExpenseItemsById((itemsByApproval) =>
        Object.fromEntries(
          Object.entries(itemsByApproval).map(([approvalId, items]) => [
            approvalId,
            items.map((item) => (item.id === updated.id ? updated : item)),
          ]),
        ),
      );
      setCandidates((items) =>
        items.map((candidate) =>
          candidate.expense_item.id === updated.id ? { ...candidate, expense_item: updated } : candidate,
        ),
      );
      setRecords((items) =>
        items.map((record) =>
          record.expense_item.id === updated.id ? { ...record, expense_item: updated } : record,
        ),
      );
      setDetailRecord((record) => {
        if (!record || record.expense_item.id !== updated.id) return record;
        return { ...record, expense_item: updated };
      });
      message.success("费用分类已更新");
    } catch (error) {
      message.error(error instanceof Error ? error.message : "更新费用分类失败");
    } finally {
      setIsSaving(false);
    }
  }

  async function openConfirm() {
    if (!selectedTransaction || !selectedCandidate) {
      message.warning("请先选择银行流水和审批单");
      return;
    }
    if (bankRemaining <= 0) { message.warning("该流水已无剩余可匹配金额，请刷新列表核对"); return; }
    const accountingRequest = ++accountingRequestVersion.current;
    setIsExpenseItemsLoading(false);
    setAccountingError(null);
    setConfirmPlan({total: String(approvalTotalAmount(selectedCandidate)),configured:false});
    confirmForm.resetFields();
    confirmForm.setFieldsValue({
      multi_accounting: false, accounting_version: 0,
      amount: defaultMatchAmount.toFixed(2),
      accounting_month: undefined, // 去掉默认值，用户必须手动选择
      bank_occurred: true,
    });
    setConfirmDetailLoadError(null);
    setConfirmExpenseItems([selectedCandidate.expense_item]);
    setSelectedConfirmExpenseItemIds([selectedCandidate.expense_item.id]);
    setIsConfirmOpen(true);
    const approvalId = selectedCandidate.approval_instance?.id;
    if (!approvalId) return;
    setIsExpenseItemsLoading(true);
    try {
      const [page, plan] = await Promise.all([fetchApprovalExpenseItems(approvalId), apiClient.matches.approvalAccounting(approvalId)]);
      if (accountingRequest !== accountingRequestVersion.current) return;
      setConfirmExpenseItems(page.items);
      setConfirmPlan({ total: plan.approval_total, configured: plan.configured, paidEnabled: plan.paid_accounting === true, paidSupported: typeof plan.paid_accounting === "boolean" });
      confirmForm.setFieldsValue({ paid_accounting: plan.paid_accounting === true,
        amount: plan.paid_accounting ? bankRemaining.toFixed(2) : defaultMatchAmount.toFixed(2) });
      confirmForm.setFieldsValue({ multi_accounting: plan.allocations.length > 1, accounting_version: plan.version,
        accounting_allocations: plan.allocations.map((row) => ({ month: dayjs(row.period+'-01'), amount: row.amount })),
        ...(plan.allocations[0] ? {accounting_month:dayjs(plan.allocations[0].period+'-01')} : plan.paid_accounting_period ? {accounting_month:dayjs(plan.paid_accounting_period+'-01')} : {}),
      });
    } catch (error) {
      if (accountingRequest !== accountingRequestVersion.current) return;
      setConfirmExpenseItems([]);
      setConfirmDetailLoadError("审批费用明细加载失败，请关闭弹窗后重试，暂时无法确认匹配。");
      message.error(error instanceof Error ? error.message : "无法加载审批费用明细");
    } finally {
      if (accountingRequest === accountingRequestVersion.current) setIsExpenseItemsLoading(false);
    }
  }

  function validateConfirmCategories() {
    if (!selectedCandidate || isExpenseItemsLoading || confirmDetailLoadError) return false;
    const selectedItem = selectedCandidate.expense_item;
    const items = [...new Map([selectedItem, ...confirmExpenseItems].map((item) => [item.id, item])).values()];
    const parentOnlyItems = items.filter((item) => confirmCategoryPathForExpenseItem(item)?.length === 1);
    if (parentOnlyItems.length) {
      setCategoryValidationMessage(`以下费用明细仅选择了一级分类：${parentOnlyItems.map((item) => item.description || "费用明细").join("、")}。一级分类不能用于确认匹配，请在这些明细的分类选择框中选择二级分类后再确认。`);
      return false;
    }
    if (!confirmCategoryPathForExpenseItem(selectedItem)?.length) {
      setCategoryValidationMessage("当前匹配的费用明细尚未选择费用分类，请选择二级分类后再确认匹配。");
      return false;
    }
    return true;
  }

  async function submitConfirm(values: ConfirmValues) {
    if (!selectedTransaction || !selectedCandidate || !selectedStoreId) return;
    if (values.paid_accounting && (!confirmPlan.paidSupported || values.multi_accounting)) { setAccountingError("以实付金额入账仅支持单一审批入账月份，请核对账期设置"); return; }
    if (!values.paid_accounting && Number(selectedCandidate.remaining_amount || 0) <= 0) { setAccountingError("该审批单已匹配满；如确认存在真实追加支付，请勾选以实付金额入账，否则请核对是否选错流水"); return; }
    if (overageWarning && values.confirm_bank_overage !== true && values.paid_accounting !== true) { setAccountingError("银行流水金额超额，请先检查是否有流水匹配错误，并勾选核对确认"); return; }
    const requestedAmount = Number(values.amount || defaultMatchAmount.toFixed(2));
    if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) { setAccountingError("匹配金额必须大于0，请检查审批单剩余金额"); return; }
    if (!values.paid_accounting && requestedAmount > Number(selectedCandidate.remaining_amount)) { setAccountingError("匹配金额不能超过审批单剩余可匹配金额"); return; }
    if (requestedAmount > bankRemaining) { setAccountingError("匹配金额不能超过银行流水剩余可匹配金额"); return; }
    const accountingPeriod = values.multi_accounting ? values.accounting_allocations?.[0]?.month?.format("YYYY-MM") : values.accounting_month?.format("YYYY-MM");
    if (!accountingPeriod) { setAccountingError("请选择入账月份"); return; }
    setAccountingError(null);
    if (!validateConfirmCategories()) return;
    setIsSaving(true);
    try {
      const selectedExpenseItem = selectedCandidate.expense_item;
      const categoryPath = confirmCategoryPathForExpenseItem(selectedExpenseItem);
      const categoryPayload = categoryPayloadFromPath(categoryPath);
      const match = await apiClient.matches.create({
        accrual_coverage: values.accrual_enabled ? { original_id: values.accrual_original_id!, amount: values.accrual_amount!, remark: values.accrual_remark!, confirm_category_difference: !!values.accrual_confirm_category_difference } : undefined,
        bank_transaction_id: selectedTransaction.id,
        expense_item_id: selectedExpenseItem.id,
        amount: values.amount || defaultMatchAmount.toFixed(2),
        accounting_period: accountingPeriod,
        ...accountingPayload(values, confirmPlan.total, confirmPlan.configured),
        bank_occurred: values.bank_occurred ?? true,
        ...categoryPayload,
        confidence: selectedCandidate.score,
        reason: values.reason || selectedCandidate.reason,
      });
      for (const [expenseItemId, draft] of Object.entries(confirmDetailCategoryDrafts)) {
        if (!draft.category_path?.length) continue;
        const expenseItem = confirmExpenseItems.find((item) => item.id === expenseItemId);
        if (!expenseItem) continue;
        await apiClient.expenseItems.update(expenseItem.id, categoryPayloadFromPath(draft.category_path));
      }
      await apiClient.matches.confirm(match.id, "admin", values.paid_accounting === true);
      message.success("匹配已确认");
      setIsConfirmOpen(false);
      setConfirmExpenseItems([]);
      setConfirmDetailCategoryDrafts({});
      setSelectedConfirmExpenseItemIds([]);
      confirmForm.resetFields();
      await loadStoreWorkspace(selectedStoreId);
    } catch (error) {
      setAccountingError(error instanceof Error ? error.message : "确认匹配失败");
      setErrorMessage(error instanceof Error ? error.message : "确认匹配失败");
    } finally {
      setIsSaving(false);
    }
  }

  function openEdit(record: ReconciliationRecord) {
    const accountingRequest = ++accountingRequestVersion.current;
    setIsExpenseItemsLoading(false);
    setAccountingError(null);
    setEditAccountingLoadError(false);
    setEditPlan({total:record.approval_instance?.total_expense_amount || record.expense_item.amount,configured:Boolean(record.match.accounting_allocations?.length)});
    setEditingRecord(record);
    editForm.resetFields();
    setEditExpenseItems([record.expense_item]);
    setSelectedEditExpenseItemIds([record.expense_item.id]);
    editForm.setFieldsValue({
      multi_accounting: (record.match.accounting_allocations?.length || 0) > 1,
      accounting_version: record.match.accounting_version ?? 0,
      accounting_allocations: record.match.accounting_allocations?.map((row) => ({month:dayjs(row.period+'-01'),amount:row.amount})),
      expense_item_id: record.expense_item.id,
      amount: record.match.amount,
      accounting_month: dayjs(record.match.accounting_period || record.bank_transaction.ledger_period || record.bank_transaction.occurred_at.slice(0, 7)),
      bank_occurred: record.match.bank_occurred,
      reason: record.match.reason || undefined,
    });
    const approvalId = record.approval_instance?.id;
    if (!approvalId) return;
    setIsExpenseItemsLoading(true);
    Promise.all([fetchApprovalExpenseItems(approvalId), apiClient.matches.approvalAccounting(approvalId)])
      .then(([page,plan]) => {
        if (accountingRequest !== accountingRequestVersion.current) return;
        setEditExpenseItems(page.items); setEditPlan({total:plan.approval_total,configured:plan.configured});
        editForm.setFieldsValue({ multi_accounting:plan.allocations.length>1, accounting_version:plan.version,
          accounting_allocations:plan.allocations.map((row) => ({month:dayjs(row.period+'-01'),amount:row.amount})),
          ...(plan.allocations[0] ? {accounting_month:dayjs(plan.allocations[0].period+'-01')} : {}), });
      })
      .catch((error) => { if (accountingRequest !== accountingRequestVersion.current) return; setEditAccountingLoadError(true); setAccountingError(error instanceof Error ? error.message : "无法加载审批费用明细，请关闭后重试"); })
      .finally(() => { if (accountingRequest === accountingRequestVersion.current) setIsExpenseItemsLoading(false); });
  }

  async function submitEdit(values: EditValues) {
    if (!editingRecord || !selectedStoreId || isExpenseItemsLoading || editAccountingLoadError) return;
    if (Object.values(editingDetailCategoryDrafts).some((draft) => draft.category_path?.length === 1)) {
      message.warning("费用明细存在仅选择一级分类的项目，请补充二级分类后再保存");
      return;
    }
    setIsSaving(true);
    try {
      await apiClient.matches.updateReconciliationRecord(editingRecord.match.id, {
        expense_item_id: values.expense_item_id || editingRecord.expense_item.id,
        amount: values.amount || editingRecord.match.amount,
        accounting_period: (values.multi_accounting ? values.accounting_allocations?.[0]?.month?.format("YYYY-MM") : values.accounting_month?.format("YYYY-MM")) || editingRecord.match.accounting_period,
        ...accountingPayload(values, editPlan.total, editPlan.configured),
        bank_occurred: values.bank_occurred ?? true,
        reason: values.reason || null,
      });
      const updatedExpenseItems = editExpenseItems.filter((item) => item.id === (values.expense_item_id || editingRecord.expense_item.id) || editingRecord.approval_instance?.id === item.approval_instance_id);
      for (const item of updatedExpenseItems) {
        const draft = editingDetailCategoryDrafts[item.id];
        if (!draft?.category_path?.length) continue;
        await apiClient.expenseItems.update(item.id, categoryPayloadFromPath(draft.category_path));
      }
      message.success("对账记录已更新");
      setEditingRecord(null);
      setEditingDetailCategoryDrafts({});
      setSelectedEditExpenseItemIds([]);
      editForm.resetFields();
      await loadStoreWorkspace(selectedStoreId);
    } catch (error) {
      setAccountingError(error instanceof Error ? error.message : "更新失败");
      setErrorMessage(error instanceof Error ? error.message : "更新失败");
    } finally {
      setIsSaving(false);
    }
  }

  async function unmatch(record: ReconciliationRecord) {
    if (!selectedStoreId) return;
    setIsSaving(true);
    try {
      await apiClient.matches.unmatchReconciliationRecord(record.match.id);
      message.success("匹配关系已解除");
      await loadStoreWorkspace(selectedStoreId);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "解除匹配失败");
    } finally {
      setIsSaving(false);
    }
  }

  const recordColumns: ColumnsType<ReconciliationRecord> = [
    { title: "入账月", dataIndex: ["match", "accounting_period"], width: 170, fixed: "left", render: (value, record) => record.match.accounting_allocations?.length ? <Space direction="vertical" size={0}>{record.match.accounting_allocations.map((row) => <Typography.Text key={row.period}>{row.period} · {formatMoney(row.amount)}</Typography.Text>)}</Space> : value || "-" },
    { title: "匹配金额", dataIndex: ["match", "amount"], width: 110, align: "right", fixed: "left", render: (value: string) => formatMoney(value) },
    {
      title: "银行流水",
      width: 300,
      render: (_, record) => record.settled_bank_transactions?.length ? (
        <Space direction="vertical" size={4}>
          <Tag color="green">实付已核对 · {record.settled_bank_transactions.length} 笔</Tag>
          {record.settled_bank_transactions.map((bank) => <Typography.Text key={bank.id}>{dayjs(bank.occurred_at).format("YYYY-MM-DD")} · {bank.counterparty_name || "—"} · {formatMoney(bank.amount)}</Typography.Text>)}
          <Typography.Text type="secondary">原未实付登记 {formatMoney(record.bank_transaction.amount)}</Typography.Text>
        </Space>
      ) : (
        <Space direction="vertical" size={2} style={{ width: "100%" }}>
          <Space size={6} wrap>
            <Typography.Text strong>{dayjs(record.bank_transaction.occurred_at).format("YYYY-MM-DD")}</Typography.Text>
            <Tag color={record.match.bank_occurred ? "green" : undefined}>
              {record.match.bank_occurred ? "已发生" : "未发生"}
            </Tag>
            <Typography.Text type="danger">{formatMoney(record.bank_transaction.amount)}</Typography.Text>
          </Space>
          <Typography.Text ellipsis>{record.bank_transaction.summary || record.bank_transaction.counterparty_name || "无摘要"}</Typography.Text>
          {record.bank_transaction.bank_serial_no ? (
            <Typography.Text type="secondary" ellipsis>
              流水号 {record.bank_transaction.bank_serial_no}
            </Typography.Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: "审批记录",
      width: 390,
      render: (_, record) => (
        <Space direction="vertical" size={4} style={{ width: "100%" }}>
          <Space size={6} wrap>
            <Typography.Link copyable={{ text: approvalNoText(record) }} onClick={() => setDetailRecord(record)}>
              {approvalNoText(record)}
            </Typography.Link>
            <Tag color="blue">{record.template_name || "手工支出"}</Tag>
            <Tag>{record.approval_instance ? approvalStatusMeta(record.approval_instance.approval_status).label : record.match.status}</Tag>
            {record.approval_instance && Number(record.approval_instance.confirmed_match_amount) > 0 ? <Tag color={Number(record.approval_instance.confirmed_match_amount) < Number(record.approval_instance.total_expense_amount) ? "orange" : "green"}>{Number(record.approval_instance.confirmed_match_amount) < Number(record.approval_instance.total_expense_amount) ? "审批未匹配满" : "审批已匹配完全"}</Tag> : null}
            {record.approval_change_pending ? <Tag color="red">审批已变更 · 待核对报表</Tag> : null}
            {Number(record.match.accrual_covered_amount || 0) > 0 ? <Tag color="purple">审批已计提覆盖 {formatMoney(record.match.accrual_covered_amount!)}（审批级）</Tag> : null}
          </Space>
          <Typography.Text ellipsis>{record.expense_item.description}</Typography.Text>
          <Space size={[10, 4]} wrap>
            <Typography.Text type="secondary">{record.approval_instance?.applicant_name || "申请人 -"}</Typography.Text>
            <Typography.Text type="secondary">{record.approval_instance?.department_name || "部门 -"}</Typography.Text>
            <Typography.Text type="secondary">单据 {formatMoney(record.expense_item.amount)}</Typography.Text>
          </Space>
          <div className="approval-candidate-card__fields">{displayFieldSummary(record.display_fields)}</div>
        </Space>
      ),
    },
    {
      title: "操作",
      width: 170,
      fixed: "right",
      className: "table-action-column",
      render: (_, record) => (
        <Space size={4}>
          <Button size="small" onClick={() => setDetailRecord(record)}>明细</Button>
          <Button size="small" disabled={Boolean(record.settled_bank_transactions?.length)} onClick={() => openEdit(record)}>编辑</Button>
          <Popconfirm title="解除匹配关系？" okText="解除" cancelText="取消" onConfirm={() => unmatch(record)}>
            <Button size="small" danger>解除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  function renderReconciliationSubtable(record: ReconciliationRecord) {
    const approvalId = record.approval_instance?.id;
    if (!approvalId) {
      return <Typography.Text type="secondary">这条记录没有可展开的审批明细</Typography.Text>;
    }
    const items = approvalExpenseItemsById[approvalId];
    if (!items) {
      return loadingApprovalDetailIds.has(approvalId)
        ? <Spin size="small" />
        : <Typography.Text type="secondary">展开明细加载失败，请重新展开</Typography.Text>;
    }
    return (
      <div className="reconciliation-record-expanded">
        <Typography.Text type="secondary">审批费用明细</Typography.Text>
        <Table
          size="small"
          rowKey="id"
          pagination={false}
          dataSource={items}
          columns={[
            {
              title: "费用内容",
              dataIndex: "description",
              width: 320,
              render: (value, item) => (
                <Space direction="vertical" size={2}>
                  <Typography.Text>{value || "-"}</Typography.Text>
                  <Typography.Text type="secondary">
                    {item.approval_line_source_type === "table" ? "表格明细" : "审批主单"}
                  </Typography.Text>
                </Space>
              ),
            },
            {
              title: "业务日期",
              dataIndex: "expense_date",
              width: 120,
              render: (value) => value ? dayjs(value).format("YYYY-MM-DD") : "-",
            },
            {
              title: "金额",
              dataIndex: "amount",
              width: 120,
              align: "right",
              render: (value) => formatMoney(value),
            },
            {
              title: "费用分类",
              width: 220,
              render: (_, item) => categoryPathForExpenseItem(item)?.join(" / ") || "待分类",
            },
          ]}
          rowClassName={(item) => (item.id === record.expense_item.id ? "selected-table-row" : "")}
          scroll={{ x: 780 }}
        />
      </div>
    );
  }

  function renderExpenseVoucherCell(expenseItem: ExpenseItem) {
    const attachmentState = approvalAttachmentsByExpenseItemId[expenseItem.id];
    const attachments = attachmentState?.attachments ?? [];
    const loading = attachmentState?.loading ?? false;
    return (
      <div className="dingtalk-attachment-cell">
        {loading ? (
          <Typography.Text type="secondary">加载中...</Typography.Text>
        ) : attachments.length ? (
          <Image.PreviewGroup>
            <Space size={8} wrap>
              {attachments.map((attachment) => {
                const sourceUrl = externalAttachmentUrl(attachment) || attachmentState?.accessUrls[attachment.id];
                if (sourceUrl && isImageAttachment(attachment)) {
                  return (
                    <Image
                      key={attachment.id}
                      src={sourceUrl}
                      alt={attachment.file_name || "报销凭证"}
                      width={56}
                      height={72}
                      style={{ objectFit: "cover", borderRadius: 4 }}
                    />
                  );
                }
                return sourceUrl ? (
                  <Button key={attachment.id} size="small" href={sourceUrl} target="_blank" rel="noreferrer">
                    {attachment.file_name || "报销凭证"}
                  </Button>
                ) : (
                  <Button key={attachment.id} size="small" onClick={() => void openStoredAttachment(attachment)}>
                    {attachment.file_name || "报销凭证"}
                  </Button>
                );
              })}
            </Space>
          </Image.PreviewGroup>
        ) : (
          <Typography.Text type="secondary">暂无凭证</Typography.Text>
        )}
      </div>
    );
  }

  const majorExpenseVoucherColumns: ColumnsType<MajorExpenseVoucher> = [
    {
      title: "费用名称",
      dataIndex: "expense_name",
      minWidth: 220,
      ellipsis: true,
    },
    {
      title: "所属账期月份",
      dataIndex: "ledger_period",
      width: 130,
    },
    {
      title: "总金额",
      dataIndex: "display_amount",
      width: 150,
      align: "right",
      render: (value) => formatMoney(value),
    },
    {
      title: "附件",
      dataIndex: "attachment_count",
      width: 180,
      render: (value, record) => {
        const attachmentState = approvalAttachmentsByExpenseItemId[record.id];
        const attachments = attachmentState?.attachments ?? [];
        const imageAttachments = attachments.filter(isImageAttachment);
        const fileAttachments = attachments.filter((attachment) => !isImageAttachment(attachment));
        const count = attachmentState?.attachments?.length ?? Number(value || 0);
        if (!count) return <Tag>未上传</Tag>;
        return (
          <Space size={6} wrap className="kuailv-purchase-voucher-cell">
            {imageAttachments.length ? (
              <Image.PreviewGroup>
                <Space size={4}>
                  {imageAttachments.slice(0, 3).map((attachment) => {
                    const sourceUrl = externalAttachmentUrl(attachment) || attachmentState?.accessUrls[attachment.id] || attachmentPreviewUrls[attachment.id];
                    return sourceUrl ? (
                      <Image
                        key={attachment.id}
                        src={sourceUrl}
                        alt={attachment.file_name || "附件"}
                        width={42}
                        height={42}
                        preview={{ mask: <EyeOutlined /> }}
                        style={{ objectFit: "cover", borderRadius: 4 }}
                      />
                    ) : null;
                  })}
                </Space>
              </Image.PreviewGroup>
            ) : null}
            {fileAttachments.length ? <Tag color="blue" icon={<PaperClipOutlined />}>{fileAttachments.length} 个文件</Tag> : null}
            <Button
              type="link"
              size="small"
              icon={<EyeOutlined />}
              loading={attachmentState?.loading}
              onClick={() => openMajorExpenseVoucherModal(record)}
            >
              查看
            </Button>
          </Space>
        );
      },
    },
    {
      title: "备注",
      dataIndex: "remark",
      ellipsis: true,
      render: (value) => value || "-",
    },
    {
      title: "录入时间",
      dataIndex: "created_at",
      width: 170,
      render: (value) => formatDateTime(value),
    },
    {
      title: "操作",
      width: 155,
      render: (_, record) => (
        <Space size={4}>
          <Button type="link" size="small" icon={<EditOutlined />} disabled={isMajorExpenseVoucherLoading} onClick={() => openEditMajorExpenseVoucher(record)}>编辑</Button>
          <Popconfirm title="删除这条主要支出凭证？" description="记录和关联附件将从列表移除，删除后不可恢复。" okText="删除" cancelText="取消" onConfirm={() => deleteMajorExpenseVoucher(record)} disabled={isMajorExpenseVoucherLoading}>
            <Button type="link" size="small" danger icon={<DeleteOutlined />} disabled={isMajorExpenseVoucherLoading}>删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const kuailvPurchaseColumns: ColumnsType<KuailvPurchase> = [
    {
      title: "采购日期",
      dataIndex: "purchase_date",
      width: 140,
      render: (value) => (value ? dayjs(value).format("YYYY-MM-DD") : "-"),
    },
    {
      title: "采购金额",
      dataIndex: "amount",
      width: 140,
      align: "right",
      render: (value) => formatMoney(value),
    },
    {
      title: "入账月份",
      dataIndex: "ledger_period",
      width: 110,
    },
    {
      title: "凭证",
      dataIndex: "attachment_count",
      width: 180,
      render: (value, record) => {
        const attachmentState = approvalAttachmentsByExpenseItemId[record.id];
        const attachments = attachmentState?.attachments ?? [];
        const imageAttachments = attachments.filter(isImageAttachment);
        const fileAttachments = attachments.filter((attachment) => !isImageAttachment(attachment));
        const count = attachmentState?.attachments?.length ?? Number(value || 0);
        if (!count) return <Tag>未上传</Tag>;
        return (
          <Space size={6} wrap className="kuailv-purchase-voucher-cell">
            {imageAttachments.length ? (
              <Image.PreviewGroup>
                <Space size={4}>
                  {imageAttachments.slice(0, 3).map((attachment) => {
                    const sourceUrl = externalAttachmentUrl(attachment) || attachmentState?.accessUrls[attachment.id] || attachmentPreviewUrls[attachment.id];
                    return sourceUrl ? (
                      <div key={attachment.id}>
                        <Image
                          src={sourceUrl}
                          alt={attachment.file_name || "采购凭证"}
                          width={42}
                          height={42}
                          preview={{ mask: <EyeOutlined /> }}
                          style={{ objectFit: "cover", borderRadius: 4 }}
                        />
                      </div>
                    ) : null;
                  })}
                </Space>
              </Image.PreviewGroup>
            ) : null}
            {fileAttachments.length ? <Tag color="blue" icon={<PaperClipOutlined />}>{fileAttachments.length} 个文件</Tag> : null}
            <Button
              type="link"
              size="small"
              icon={<EyeOutlined />}
              loading={attachmentState?.loading}
              onClick={() => openKuailvVoucherModal(record)}
            >
              查看
            </Button>
          </Space>
        );
      },
    },
    {
      title: "备注",
      dataIndex: "remark",
      ellipsis: true,
      render: (value) => value || "-",
    },
    {
      title: "录入时间",
      dataIndex: "created_at",
      width: 170,
      render: (value) => formatDateTime(value),
    },
    {
      title: "操作",
      width: 150,
      render: (_, record) => (
        <Space size={4}>
          <Button
            type={editingKuailvPurchase?.id === record.id ? "primary" : "default"}
            size="small"
            icon={<EditOutlined />}
            onClick={() => openEditKuailvPurchase(record)}
          >
            {editingKuailvPurchase?.id === record.id ? "编辑中" : "编辑记录"}
          </Button>
          <Popconfirm title="确定删除这条采购记录？" okText="删除" cancelText="取消" onConfirm={() => void deleteKuailvPurchase(record)}>
            <Button type="link" danger size="small" icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  useEffect(() => {
    if (!isConfirmOpen) return;
    void preloadExpenseAttachments(sortedConfirmExpenseItems);
  }, [isConfirmOpen, sortedConfirmExpenseItems]);

  useEffect(() => {
    if (isKuailvPurchaseModule && kuailvPurchases.length) void preloadExpenseAttachments(kuailvPurchases);
    if (isMajorExpenseVoucherModule && majorExpenseVouchers.length) void preloadExpenseAttachments(majorExpenseVouchers);
  }, [isKuailvPurchaseModule, isMajorExpenseVoucherModule, kuailvPurchases, majorExpenseVouchers]);

  useEffect(() => {
    const attachmentIds = new Set([
      ...kuailvPurchases.map((purchase) => purchase.id),
      ...majorExpenseVouchers.map((voucher) => voucher.id),
    ]);
    if (voucherRecord) attachmentIds.add(voucherRecord.id);
    const images = Array.from(attachmentIds)
      .flatMap((expenseItemId) => approvalAttachmentsByExpenseItemId[expenseItemId]?.attachments ?? [])
      .filter(isImageAttachment);
    if (images.length) void Promise.all(images.map(loadAttachmentPreview));
  }, [kuailvPurchases, majorExpenseVouchers, voucherRecord, approvalAttachmentsByExpenseItemId]);

  useEffect(() => {
    if (!editingRecord) return;
    void preloadExpenseAttachments(sortedEditExpenseItems);
  }, [editingRecord, sortedEditExpenseItems]);

  return (
    <AppShell title={currentStore?.name ? `${currentStore.name} · ${pageTitle}` : pageTitle} kicker={`账期：${selectedLedgerPeriod}`}>
      {officeModal}
      {initialStoreId ? (
        <StoreLedgerWorkspaceNav
          storeId={selectedStoreId ?? initialStoreId}
          storeName={currentStore?.name}
          period={selectedLedgerPeriod}
          periodOptions={ledgerPeriodOptions}
          statusLabel={currentStore?.status === "active" ? "启用门店" : currentStore ? "停用门店" : undefined}
          ledgerStatusLabel={selectedLedger?.status === "closed" ? "已封账" : selectedLedger ? "进行中" : undefined}
          activeKey={activeModuleKey}
        />
      ) : null}
      {errorMessage ? <Alert className="dashboard-alert" type="warning" showIcon message={errorMessage} closable onClose={() => setErrorMessage(null)} /> : null}
      {selectedStoreId ? <ApprovalChangeNoticePanel storeId={selectedStoreId} onReviewed={() => loadReconciliationRecords(selectedStoreId)} /> : null}

      {!initialStoreId ? (
        <Card className="reconciliation-summary-card">
          <div className="reconciliation-summary-card__main">
            <div className="reconciliation-summary-card__store">
              <Typography.Text className="reconciliation-summary-card__label">当前门店</Typography.Text>
              <Select
                showSearch
                optionFilterProp="label"
                className="reconciliation-summary-card__select"
                value={selectedStoreId}
                onChange={setSelectedStoreId}
                options={stores.map((store) => ({ label: store.name, value: store.id }))}
              />
            </div>
            <div className="reconciliation-summary-card__metrics">
              <Statistic title="银行流水" value={transactions.length} />
              <Statistic title="候选审批单" value={candidates.length} />
              <Statistic title="已对账" value={recordTotal} />
            </div>
          </div>
          <Space className="reconciliation-summary-card__actions">
            <Button onClick={() => selectedStoreId && loadStoreWorkspace(selectedStoreId)}>刷新</Button>
          </Space>
        </Card>
      ) : null}

      {isKuailvPurchaseModule ? (
              <Space direction="vertical" size={12} style={{ width: "100%", display: "flex" }}>
                <Card size="small" className="reconciliation-summary-card">
                  <div className="reconciliation-summary-card__main">
                    <div className="reconciliation-summary-card__store">
                      <Typography.Text className="reconciliation-summary-card__label">归属账期</Typography.Text>
                      <Typography.Title level={4} style={{ margin: 0 }}>{selectedLedgerPeriod}</Typography.Title>
                    </div>
                    <div className="reconciliation-summary-card__metrics">
                      <Statistic title="当月累计采购金额" value={kuailvTotalAmount} precision={2} prefix="¥" />
                      <Statistic title="采购记录" value={kuailvPurchases.length} />
                    </div>
                  </div>
                </Card>

                {!editingKuailvPurchase ? (
                  <Card size="small" title="录入快驴采购" className="data-table-card kuailv-purchase-form-card">
                  <Form
                    form={kuailvForm}
                    layout="inline"
                    onFinish={(values) => void submitKuailvPurchase(values)}
                    initialValues={{
                      purchase_date: dayjs(`${selectedLedgerPeriod}-01`),
                      ledger_period: dayjs(`${selectedLedgerPeriod}-01`),
                    }}
                  >
                    <Form.Item
                      label="采购日期"
                      name="purchase_date"
                      rules={[{ required: true, message: "请选择采购日期" }]}
                    >
                      <DatePicker allowClear={false} />
                    </Form.Item>
                    <Form.Item
                      label="入账月份"
                      name="ledger_period"
                      rules={[{ required: true, message: "请选择入账月份" }]}
                    >
                      <DatePicker picker="month" allowClear={false} />
                    </Form.Item>
                    <Form.Item
                      label="采购金额"
                      name="amount"
                      rules={[{ required: true, message: "请输入采购金额" }]}
                    >
                      <Input placeholder="0.00" style={{ width: 140 }} />
                    </Form.Item>
                    <Form.Item
                      label="图片凭证"
                      name="voucher_images"
                      valuePropName="fileList"
                      getValueFromEvent={(event) => event?.fileList}
                      extra="支持 JPG、PNG、WEBP 等图片，单个文件不超过 500KB"
                    >
                      <Upload
                        accept="image/*"
                        listType="picture"
                        beforeUpload={(file) => {
                          if (file.size > 500 * 1024) {
                            message.error(`${file.name} 超过 500KB 限制`);
                            return Upload.LIST_IGNORE;
                          }
                          return false;
                        }}
                        multiple
                      >
                        <Button icon={<UploadOutlined />}>选择图片</Button>
                      </Upload>
                    </Form.Item>
                    <Form.Item
                      label="文件凭证"
                      name="voucher_files"
                      valuePropName="fileList"
                      getValueFromEvent={(event) => event?.fileList}
                      extra="支持 PDF、Office、表格、文本、压缩包等文件，单个文件不超过 500KB"
                    >
                      <Upload
                        accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip,.rar"
                        beforeUpload={(file) => {
                          if (file.size > 500 * 1024) {
                            message.error(`${file.name} 超过 500KB 限制`);
                            return Upload.LIST_IGNORE;
                          }
                          return false;
                        }}
                        multiple
                      >
                        <Button icon={<UploadOutlined />}>选择文件</Button>
                      </Upload>
                    </Form.Item>
                    <Form.Item label="备注" name="remark">
                      <Input placeholder="可选" style={{ width: 220 }} />
                    </Form.Item>
                    <Button type="primary" htmlType="submit" loading={isKuailvLoading} disabled={!selectedStoreId}>
                      保存
                    </Button>
                  </Form>
                  </Card>
                ) : null}

                <Modal
                  title="编辑快驴采购"
                  open={Boolean(editingKuailvPurchase)}
                  destroyOnHidden
                  onCancel={() => {
                    setEditingKuailvPurchase(null);
                    kuailvForm.resetFields();
                  }}
                  onOk={() => kuailvForm.submit()}
                  okText="保存修改"
                  cancelText="取消"
                  confirmLoading={isKuailvLoading}
                  width={720}
                >
                  <Form form={kuailvForm} layout="vertical" onFinish={(values) => void submitKuailvPurchase(values)}>
                    <Space size={16} style={{ display: "flex" }}>
                      <Form.Item
                        label="采购日期"
                        name="purchase_date"
                        rules={[{ required: true, message: "请选择采购日期" }]}
                        style={{ flex: 1 }}
                      >
                        <DatePicker allowClear={false} style={{ width: "100%" }} />
                      </Form.Item>
                      <Form.Item
                        label="入账月份"
                        name="ledger_period"
                        rules={[{ required: true, message: "请选择入账月份" }]}
                        style={{ flex: 1 }}
                      >
                        <DatePicker picker="month" allowClear={false} style={{ width: "100%" }} />
                      </Form.Item>
                    </Space>
                    <Form.Item label="采购金额" name="amount" rules={[{ required: true, message: "请输入采购金额" }] }>
                      <Input placeholder="0.00" />
                    </Form.Item>
                    <Form.Item
                      label="图片凭证"
                      name="voucher_images"
                      valuePropName="fileList"
                      getValueFromEvent={(event) => event?.fileList}
                      extra="支持 JPG、PNG、WEBP 等图片，单个文件不超过 500KB"
                    >
                      <Upload
                        accept="image/*"
                        listType="picture"
                        beforeUpload={(file) => {
                          if (file.size > 500 * 1024) {
                            message.error(`${file.name} 超过 500KB 限制`);
                            return Upload.LIST_IGNORE;
                          }
                          return false;
                        }}
                        multiple
                      >
                        <Button icon={<UploadOutlined />}>选择图片</Button>
                      </Upload>
                    </Form.Item>
                    <Form.Item
                      label="文件凭证"
                      name="voucher_files"
                      valuePropName="fileList"
                      getValueFromEvent={(event) => event?.fileList}
                      extra="支持 PDF、Office、表格、文本、压缩包等文件，单个文件不超过 500KB"
                    >
                      <Upload
                        accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip,.rar"
                        beforeUpload={(file) => {
                          if (file.size > 500 * 1024) {
                            message.error(`${file.name} 超过 500KB 限制`);
                            return Upload.LIST_IGNORE;
                          }
                          return false;
                        }}
                        multiple
                      >
                        <Button icon={<UploadOutlined />}>选择文件</Button>
                      </Upload>
                    </Form.Item>
                    <Form.Item label="备注" name="remark">
                      <Input.TextArea rows={3} placeholder="可选" />
                    </Form.Item>
                  </Form>
                </Modal>

                <Card
                  size="small"
                  title="快驴采购记录"
                  extra={<Typography.Text type="secondary">点击右侧“编辑记录”修改</Typography.Text>}
                  className="data-table-card kuailv-purchase-list-card"
                >
                  <Table
                    rowKey="id"
                    size="small"
                    loading={isKuailvLoading}
                    columns={kuailvPurchaseColumns}
                    dataSource={kuailvPurchases}
                    rowClassName={(record) => (record.id === editingKuailvPurchase?.id ? "kuailv-purchase-row-editing" : "")}
                    pagination={false}
                  />
                </Card>
              </Space>
      ) : isMajorExpenseVoucherModule ? (
              <Space direction="vertical" size={12} style={{ width: "100%", display: "flex" }}>
                <Card size="small" className="reconciliation-summary-card">
                  <div className="reconciliation-summary-card__main">
                    <div className="reconciliation-summary-card__store">
                      <Typography.Text className="reconciliation-summary-card__label">所属账期</Typography.Text>
                      <Typography.Title level={4} style={{ margin: 0 }}>{selectedLedgerPeriod}</Typography.Title>
                    </div>
                    <div className="reconciliation-summary-card__metrics">
                      <Statistic title="总金额（仅展示，不计入报表）" value={majorExpenseVoucherTotalAmount} precision={2} prefix="¥" />
                      <Statistic title="凭证记录" value={majorExpenseVouchers.length} />
                    </div>
                  </div>
                </Card>

                <Card id="major-expense-voucher-form" size="small" title="录入主要支出凭证" className="data-table-card kuailv-purchase-form-card">
                  <Alert
                    type="info"
                    showIcon
                    style={{ marginBottom: 12 }}
                    message="总金额仅用于凭证台账展示，系统保存为 0 元费用，不计入财务报表和门店总览支出。"
                  />
                  <Form
                    form={majorExpenseVoucherForm}
                    layout="inline"
                    onFinish={(values) => void submitMajorExpenseVoucher(values)}
                    initialValues={{ ledger_period: dayjs(`${selectedLedgerPeriod}-01`) }}
                  >
                    <Form.Item label="费用名称" name="expense_name" rules={[{ required: true, message: "请输入费用名称" }]}>
                      <Input placeholder="例如：房租合同、工资凭证" style={{ width: 220 }} />
                    </Form.Item>
                    <Form.Item
                      label="所属账期月份"
                      name="ledger_period"
                      rules={[{ required: true, message: "请选择所属账期月份" }]}
                    >
                      <DatePicker picker="month" allowClear={false} locale={zhCN.DatePicker} />
                    </Form.Item>
                    <Form.Item label="总金额" name="display_amount" rules={[{ required: true, message: "请输入总金额" }]}>
                      <Input placeholder="0.00" style={{ width: 140 }} />
                    </Form.Item>
                    <Form.Item
                      label="附件"
                      name="attachments"
                      valuePropName="fileList"
                      getValueFromEvent={(event) => event?.fileList}
                      extra="可选，支持图片、PDF、Office、表格、文本、压缩包等文件"
                    >
                      <Upload beforeUpload={() => false} multiple>
                        <Button icon={<UploadOutlined />}>选择附件</Button>
                      </Upload>
                    </Form.Item>
                    <Form.Item label="备注" name="remark">
                      <Input placeholder="可选" style={{ width: 220 }} />
                    </Form.Item>
                    <Button type="primary" htmlType="submit" loading={isMajorExpenseVoucherLoading} disabled={!selectedStoreId}>
                      保存
                    </Button>
                  </Form>
                </Card>

                <Card
                  size="small"
                  title="主要支出凭证记录"
                  extra={<Typography.Text type="secondary">总金额仅展示，不进入报表统计</Typography.Text>}
                  className="data-table-card kuailv-purchase-list-card"
                >
                  <Table
                    rowKey="id"
                    size="small"
                    loading={isMajorExpenseVoucherLoading}
                    columns={majorExpenseVoucherColumns}
                    dataSource={majorExpenseVouchers}
                    pagination={false}
                  />
                </Card>
              </Space>
      ) : (
      <Tabs
        className="reconciliation-tabs"
        activeKey={activeTabKey}
        onChange={setActiveTabKey}
        items={[
          {
            key: "workbench",
            label: `银行流水对账 (${transactions.length})`,
            children: activeTabKey === "workbench" ? (
              <Splitter className="reconciliation-workbench">
                <Splitter.Panel defaultSize="34%" min="300px">
                  <Card
                    title={<Space>银行流水<Tag>当前门店 · 不限制账期</Tag></Space>}
                    className="data-table-card bank-transaction-panel"
                    extra={<Typography.Text type="secondary">共 {transactions.length} 条</Typography.Text>}
	                  >
	                    {transactions.length ? (
	                      <div className="bank-transaction-list">
	                        {visibleTransactions.map((transaction) => {
	                          const isSelected = transaction.id === selectedTransaction?.id;
                          const isFullyMatched = Number(transaction.matched_amount || 0) > 0;
                          return (
                            <button
                              key={transaction.id}
                              type="button"
                              className={`bank-transaction-card${isSelected ? " is-selected" : ""}${isFullyMatched ? " is-disabled" : ""}`}
                              disabled={isFullyMatched}
                              onClick={() => {
                                if (!isFullyMatched) void selectTransaction(transaction);
                              }}
                            >
                              <span className="bank-transaction-card__main">
	                                <span className="bank-transaction-card__meta">
	                                  <Typography.Text strong>{dayjs(transaction.occurred_at).format("YYYY-MM-DD")}</Typography.Text>
	                                  <Tag color="orange">支出</Tag>
	                                  {isFullyMatched ? <Tag color="green">已匹配</Tag> : <Tag>待匹配</Tag>}
	                                </span>
                                {transaction.counterparty_name && (
                                  <Typography.Text className="bank-transaction-card__counterparty" style={{ fontSize: 13, color: '#1890ff', marginTop: 4 }}>
                                    对方户名：{transaction.counterparty_name}
                                  </Typography.Text>
                                )}
	                                <Typography.Text className="bank-transaction-card__summary" ellipsis title={transaction.summary || "无摘要"}>
	                                  {transaction.summary ? `摘要：${transaction.summary}` : "无摘要"}
	                                </Typography.Text>
                                {transaction.bank_serial_no ? (
                                  <span className="bank-transaction-card__serial">流水号 {transaction.bank_serial_no}</span>
                                ) : null}
                              </span>
                              <span className="bank-transaction-card__amounts">
                                <Typography.Text className="bank-transaction-card__amount">{formatMoney(transaction.amount)}</Typography.Text>
                              </span>
	                            </button>
	                          );
	                        })}
	                        {transactions.length > transactionPageSize ? (
	                          <Pagination
	                            className="reconciliation-list-pagination"
	                            size="small"
	                            current={transactionPage}
	                            pageSize={transactionPageSize}
	                            total={transactions.length}
	                            showSizeChanger
	                            pageSizeOptions={[20, 30, 50, 100]}
	                            showTotal={(total, range) => `${range[0]}-${range[1]} / ${total} 条`}
	                            onChange={(page, pageSize) => {
	                              setTransactionPage(page);
	                              setTransactionPageSize(pageSize);
	                            }}
	                          />
	                        ) : null}
	                      </div>
                    ) : (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={selectedStoreId ? "当前门店暂无银行流水" : "请先选择门店"} />
                    )}
                  </Card>
                </Splitter.Panel>
                <Splitter.Panel min="460px">
                  <Card
                    title={selectedTransaction ? `审批单候选：${formatMoney(selectedTransaction.amount)}` : "审批单候选"}
                    extra={
                      <Space>
                        <Form form={filterForm} layout="inline" initialValues={{ approval_no: initialApprovalNo }} onFinish={(values) => selectedStoreId && loadCandidates(selectedTransaction, selectedStoreId, values)}>
                          <Form.Item name="template_id">
                            <Select
                              allowClear
                              placeholder="模板"
                              style={{ width: 180 }}
                              options={templates
                                .filter((template) => template.is_enabled)
                                .map((template) => ({ label: template.name, value: template.id }))}
                            />
                          </Form.Item>
                          <Form.Item name="approval_no">
                            <Input allowClear placeholder="审批编号" style={{ width: 160 }} />
                          </Form.Item>
                          <Button htmlType="submit">筛选</Button>
                          <Button
                            onClick={() => {
                              filterForm.setFieldsValue({ approval_no: undefined, template_id: undefined });
                              if (selectedStoreId) void loadCandidates(selectedTransaction, selectedStoreId, {});
                            }}
                          >
                            重置
                          </Button>
                        </Form>
                        <Button type="primary" disabled={!selectedCandidate || !selectedTransaction} onClick={openConfirm}>确认匹配</Button>
                      </Space>
                    }
                    className="data-table-card approval-candidate-panel"
                  >
                    {isApprovalSearchActive ? (
                      <Alert
                        className="dashboard-alert"
                        type="info"
                        showIcon
                        message="当前为审批编号检索结果"
                        description="已匹配审批单也会展示，供核对历史记录；若确有追加实付，请核对超额原因并在确认时勾选“以实付金额入账”。"
                      />
                    ) : null}
	                    <Spin spinning={isCandidateLoading}>
	                      {candidates.length ? (
	                        <div className="approval-candidate-list">
                          {visibleCandidates.map((candidate) => {
                            const isSelected = candidate.expense_item.id === selectedCandidateId;
                            const storeName = storesById.get(candidate.expense_item.store_id)?.name || candidate.approval_instance?.department_name || "-";
                            return (
                              <div
                                key={candidate.expense_item.id}
                                role="button"
                                tabIndex={0}
                                className={`approval-candidate-card${isSelected ? " is-selected" : ""}`}
                                onClick={() => setSelectedCandidateId(candidate.expense_item.id)}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter" || event.key === " ") setSelectedCandidateId(candidate.expense_item.id);
                                }}
                              >
                                <Tooltip title={candidate.reason}>
                                  <div className="approval-candidate-card__score">
                                    <span>{formatRecommendationScore(candidate.score)}</span>
                                    <Typography.Text type="secondary">推荐度</Typography.Text>
                                  </div>
                                </Tooltip>
                                <div className="approval-candidate-card__main">
                                  <Space size={6} wrap>
                                    <Typography.Text strong copyable={{ text: approvalNoText(candidate) }}>
                                      {approvalNoText(candidate)}
                                    </Typography.Text>
                                    <Tag color="blue">{candidate.template_name || "手工支出"}</Tag>
                                    {(() => {
                                      const categoryPath = categoryPathForExpenseItem(candidate.expense_item);
                                      return categoryPath?.length ? (
                                        <Tag>{categoryPath.join(" / ")}</Tag>
                                      ) : (
                                        <Tag color="orange">待分类</Tag>
                                      );
                                    })()}
                                  </Space>
                                  <Typography.Text className="approval-candidate-card__title" ellipsis>
                                    {candidate.expense_item.description}
                                  </Typography.Text>
                                  <Space size={[12, 4]} wrap className="approval-candidate-card__meta">
                                    <span>部门/门店：{storeName}</span>
                                    <span>业务日期：{candidate.expense_item.expense_date ? dayjs(candidate.expense_item.expense_date).format("YYYY-MM-DD") : "-"}</span>
                                  </Space>
                                  <div className="approval-candidate-card__fields">{displayFieldSummary(candidate.display_fields)}</div>
                                </div>
                                <div className="approval-candidate-card__aside">
                                  <Typography.Text className="approval-candidate-card__amount">{formatMoney(approvalTotalAmount(candidate))}</Typography.Text>
                                  <Typography.Text type="secondary">审批单总额</Typography.Text>
                                  {Number(candidate.approval_instance?.confirmed_match_amount || 0) > 0 ? <Typography.Text type="warning">已匹配 {formatMoney(candidate.approval_instance!.confirmed_match_amount)} · 剩余 {formatMoney(candidate.remaining_amount)}</Typography.Text> : null}
                                  <Button
                                    size="small"
                                    type="primary"
                                    ghost
                                    icon={<FileSearchOutlined />}
                                    className="approval-candidate-card__detail-button"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setDetailRecord(candidate);
                                    }}
                                  >
                                    查看明细
                                  </Button>
                                </div>
	                              </div>
	                            );
	                          })}
	                          {candidates.length > candidatePageSize ? (
	                            <Pagination
	                              className="reconciliation-list-pagination"
	                              size="small"
	                              current={candidatePage}
	                              pageSize={candidatePageSize}
	                              total={candidates.length}
	                              showSizeChanger
	                              pageSizeOptions={[10, 20, 50, 100]}
	                              showTotal={(total, range) => `${range[0]}-${range[1]} / ${total} 条`}
	                              onChange={(page, pageSize) => {
	                                setCandidatePage(page);
	                                setCandidatePageSize(pageSize);
	                              }}
	                            />
	                          ) : null}
	                        </div>
                      ) : (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={selectedStoreId ? "当前门店暂无候选审批单" : "请先选择门店"} />
                      )}
                    </Spin>
                  </Card>
                </Splitter.Panel>
	              </Splitter>
	            ) : null,
	          },
	          {
	            key: "records",
            label: `已对账记录 (${recordTotal})`,
            children: activeTabKey === "records" ? (
              <Card title="已对账记录" className="data-table-card reconciliation-record-card">
                <Form form={recordSearchForm} layout="inline" className="table-filter-form" onFinish={(values) => selectedStoreId && void loadReconciliationRecords(selectedStoreId, 1, values)}>
                  <Form.Item label="匹配金额" name="amount" rules={[{ validator: (_, value) => !value?.trim() || /^\d+(\.\d{1,2})?$/.test(value.trim()) ? Promise.resolve() : Promise.reject(new Error("请输入非负金额，最多两位小数")) }]}>
                    <Input allowClear prefix="¥" placeholder="精确金额" style={{ width: 150 }} />
                  </Form.Item>
                  <Form.Item label="审批单号" name="approval_no"><Input allowClear placeholder="支持部分单号" style={{ width: 210 }} /></Form.Item>
                  <Form.Item label="流水日期" name="occurred_range"><DatePicker.RangePicker locale={zhCN.DatePicker} format="YYYY-MM-DD" /></Form.Item>
                  <Form.Item><Space><Button type="primary" htmlType="submit" loading={isRecordLoading}>查询</Button><Button disabled={isRecordLoading} onClick={() => { recordSearchForm.resetFields(); if (selectedStoreId) void loadReconciliationRecords(selectedStoreId, 1, {}); }}>重置</Button></Space></Form.Item>
                </Form>
                <Table
                  rowKey={(record) => record.match.id}
                  size="small"
                  loading={isRecordLoading}
                  columns={recordColumns}
                  dataSource={records}
                  expandable={{
                    expandedRowRender: renderReconciliationSubtable,
                    onExpand: (expanded, record) => {
                      if (expanded && record.approval_instance?.id) {
                        void loadApprovalExpenseItemsForTable(record.approval_instance.id);
                      }
                    },
                  }}
                  pagination={{ current: recordPage, pageSize: 12, total: recordTotal, showSizeChanger: false, showTotal: (total) => `共 ${total} 条`, onChange: (page) => selectedStoreId && void loadReconciliationRecords(selectedStoreId, page) }}
                  scroll={{ x: 1290, y: "calc(100vh - 430px)" }}
                  sticky
                />
              </Card>
            ) : null,
          },
          { key: "accruals", label: "计提与调整", children: activeTabKey === "accruals" && selectedStoreId ? <AccrualManagement storeId={selectedStoreId} period={selectedLedgerPeriod} onChanged={() => loadStoreWorkspace(selectedStoreId)} /> : null },
          { key: "partial-approvals", label: "未匹配满审批单", children: activeTabKey === "partial-approvals" && selectedStoreId ? <PartialApprovalList key={selectedStoreId} storeId={selectedStoreId} onContinue={approvalNo => {
            filterForm.setFieldsValue({ approval_no: approvalNo, template_id: undefined });
            setActiveTabKey("workbench");
            void loadCandidates(selectedTransaction, selectedStoreId, { approval_no: approvalNo });
          }} /> : null },
        ]}
      />
      )}

      <Modal
        title={
          <Space direction="vertical" size={2}>
            <Typography.Text strong>{voucherRecord?.title || "凭证"}</Typography.Text>
            {voucherRecord?.subtitle ? (
              <Typography.Text type="secondary" className="reconciliation-confirm-modal__subtitle">
                {voucherRecord.subtitle}
              </Typography.Text>
            ) : null}
          </Space>
        }
        open={Boolean(voucherRecord)}
        destroyOnHidden
        footer={null}
        onCancel={() => setVoucherRecord(null)}
        width={720}
      >
        {(() => {
          const attachmentState = voucherRecord ? approvalAttachmentsByExpenseItemId[voucherRecord.id] : undefined;
          const attachments = attachmentState?.attachments ?? [];
          if (attachmentState?.loading) return <Spin />;
          if (!attachments.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无凭证" />;
          return (
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={attachments}
              columns={[
                {
                  title: "文件",
                  render: (_, attachment) => {
                    const sourceUrl = externalAttachmentUrl(attachment) || attachmentState?.accessUrls[attachment.id] || attachmentPreviewUrls[attachment.id];
                    return (
                      <Space size={10}>
                        {sourceUrl && isImageAttachment(attachment) ? (
                          <Image
                            src={sourceUrl}
                            alt={attachment.file_name || "凭证"}
                            width={88}
                            height={112}
                            preview
                            style={{ objectFit: "cover", borderRadius: 6, border: "1px solid #d9e2ec" }}
                          />
                        ) : (
                          <PaperClipOutlined />
                        )}
                        {!isImageAttachment(attachment) ? (
                          <Space direction="vertical" size={0}>
                            <Typography.Text>{attachment.file_name || "凭证文件"}</Typography.Text>
                            {attachment.content_type ? <Typography.Text type="secondary">{attachment.content_type}</Typography.Text> : null}
                          </Space>
                        ) : null}
                      </Space>
                    );
                  },
                },
                {
                  title: "操作",
                  width: 120,
                  render: (_, attachment) => {
                    const sourceUrl = externalAttachmentUrl(attachment) || attachmentState?.accessUrls[attachment.id];
                    return sourceUrl ? (
                      <Button type="link" size="small" href={sourceUrl} target="_blank" rel="noreferrer">
                        打开
                      </Button>
                    ) : (
                      <Button type="link" size="small" onClick={() => void openStoredAttachment(attachment)}>
                        打开/下载
                      </Button>
                    );
                  },
                },
              ]}
            />
          );
        })()}
      </Modal>

      <Modal
        title={
          <Space direction="vertical" size={2}>
            <Typography.Text strong>匹配并分类</Typography.Text>
            <Typography.Text type="secondary" className="reconciliation-confirm-modal__subtitle">
              确认入账月份、匹配金额和费用分类
            </Typography.Text>
          </Space>
        }
        className="reconciliation-confirm-modal"
        open={isConfirmOpen}
        destroyOnHidden
        closable={!isSaving} maskClosable={!isSaving} keyboard={!isSaving}
        onCancel={() => { if (!isSaving) { accountingRequestVersion.current++; setIsExpenseItemsLoading(false); setIsConfirmOpen(false); } }}
        onOk={() => { if (validateConfirmCategories()) confirmForm.submit(); }}
        okText="确认匹配"
        confirmLoading={isSaving}
        okButtonProps={{ disabled: isExpenseItemsLoading || Boolean(confirmDetailLoadError) }}
        width={980}
      >
        {accountingError ? <Alert type="error" showIcon message={accountingError} style={{marginBottom:12}} /> : null}
        {confirmDetailLoadError ? <Alert type="error" showIcon message={confirmDetailLoadError} /> : null}
        {overageWarning ? <Alert type="warning" showIcon style={{marginBottom:12}}
          message={`银行流水金额已超额 ${formatMoney(String(overageWarning.excess))}，请检查是否有流水匹配错误`}
          description={<><div>{overageWarning.kind === "remaining" ? "流水剩余金额" : "银行流水总额"}：{formatMoney(String(overageWarning.bank))}；{overageWarning.kind === "remaining" ? "审批单剩余可匹配金额" : "审批单总额"}：{formatMoney(String(overageWarning.approval))}。</div><div>请核对是否选错审批单、重复匹配或包含其他费用。确认无误后，可选择以实付金额入账，或仅按审批剩余额度部分匹配；解除其他流水不会自动补足本笔已确认金额。</div></>} /> : null}
        <Form form={confirmForm} layout="vertical" onFinish={submitConfirm}>
          {confirmPlan.paidSupported && selectedCandidate?.approval_instance?.id ? <Form.Item name="paid_accounting" valuePropName="checked"
            extra="仅支持单一入账月份。勾选后整张审批单按累计已确认、已实付的匹配金额入账，多明细按原金额比例分摊。入账月份仍以审批为准，计提覆盖部分不重复计费。">
            <Checkbox disabled={isSaving || isExpenseItemsLoading || confirmPlan.paidEnabled || confirmMultiAccounting === true} onChange={(event) => {
              confirmForm.setFieldValue("amount", (event.target.checked ? bankRemaining : defaultMatchAmount).toFixed(2));
            }}>以实付金额入账{confirmPlan.paidEnabled ? "（该审批单已启用）" : ""}</Checkbox>
          </Form.Item> : null}
          {overageWarning && !confirmPaidAccounting ? <Form.Item name="confirm_bank_overage" valuePropName="checked" rules={[{ validator: (_, value) => value === true ? Promise.resolve() : Promise.reject(new Error("请先检查是否有流水匹配错误，并确认仅按本次填写金额匹配")) }]}>
            <Checkbox>我已核对超额原因，确认流水及审批单无误，仅按本次填写金额匹配</Checkbox>
          </Form.Item> : null}
          <div className="reconciliation-confirm-summary">
            <div className="reconciliation-confirm-summary__item">
              <Typography.Text type="secondary">银行流水</Typography.Text>
              <Typography.Text strong>{selectedTransaction?.summary || "-"}</Typography.Text>
              <Typography.Text className="reconciliation-confirm-summary__amount">
                {selectedTransaction ? formatMoney(selectedTransaction.amount) : "-"}
              </Typography.Text>
              <Typography.Text className="reconciliation-confirm-summary__date">
                发生日期：{selectedTransaction ? dayjs(selectedTransaction.occurred_at).format("YYYY-MM-DD") : "-"}
              </Typography.Text>
            </div>
            <div className="reconciliation-confirm-summary__item">
              <Typography.Text type="secondary">当前审批单</Typography.Text>
              <Typography.Text strong>{selectedCandidate ? approvalNoText(selectedCandidate) : "-"}</Typography.Text>
              <Typography.Text className="reconciliation-confirm-summary__amount">
                {selectedCandidate ? formatMoney(approvalTotalAmount(selectedCandidate)) : "-"}
              </Typography.Text>
              <Typography.Text>
                申请日期：{selectedCandidate?.approval_instance?.submit_at ? dayjs(selectedCandidate.approval_instance.submit_at).format("YYYY-MM-DD") : "-"}
              </Typography.Text>
              <Typography.Text className="reconciliation-confirm-summary__date">
                完成日期：{selectedCandidate?.approval_instance?.approved_at ? dayjs(selectedCandidate.approval_instance.approved_at).format("YYYY-MM-DD") : "-"}
              </Typography.Text>
            </div>
          </div>
          <div className="reconciliation-confirm-detail-panel">
            <div className="reconciliation-confirm-detail-panel__header">
              <Typography.Text strong>审批费用明细</Typography.Text>
              <Typography.Text type="secondary">选择明细后批量设置分类</Typography.Text>
            </div>
            <Spin spinning={isExpenseItemsLoading}>
              <Table
                size="small"
                rowKey="id"
                pagination={false}
                dataSource={sortedConfirmExpenseItems}
                scroll={{ x: 860, y: 260 }}
                rowClassName={(record) => (record.id === selectedCandidateId ? "ant-table-row-selected" : "")}
                rowSelection={{
                  selectedRowKeys: selectedConfirmExpenseItemIds,
                  onChange: (keys) => setSelectedConfirmExpenseItemIds(keys as string[]),
                }}
                columns={[
                  {
                    title: "费用内容",
                    dataIndex: "description",
                    width: 260,
                    render: (value, record) => (
                      <Space direction="vertical" size={2} style={{ width: "100%" }}>
                        <Typography.Text ellipsis>{value || "-"}</Typography.Text>
                        <Typography.Text type="secondary">
                          {record.expense_date ? dayjs(record.expense_date).format("YYYY-MM-DD") : "-"}
                        </Typography.Text>
                      </Space>
                    ),
                  },
                  {
                    title: "金额",
                    dataIndex: "amount",
                    width: 110,
                    align: "right",
                    render: (value) => <Typography.Text className="reconciliation-confirm-detail-amount">{formatMoney(value)}</Typography.Text>,
                  },
                  {
                    title: "分类",
                    width: 260,
                    render: (_, record) => (
                      <Cascader
                        value={confirmCategoryPathForExpenseItem(record)}
                        options={categoryOptions}
                        placeholder="选择分类"
                        size="large"
                        popupClassName="reconciliation-confirm-category-popup"
                        status={(confirmCategoryPathForExpenseItem(record)?.length ?? 0) < 2 ? "error" : undefined}
                        showSearch
                        changeOnSelect={false}
                        disabled={isSaving}
                        style={{ width: "100%" }}
                        onChange={(value) => {
                          const path = value.map(String);
                          setConfirmDetailCategoryDrafts((current) => {
                            const next = { ...current };
                            const existingPath = current[record.id]?.category_path ?? categoryPathForExpenseItem(record);
                            const targetIds = shouldBulkApplyCategory(
                              selectedConfirmExpenseItemIds,
                              record.id,
                              existingPath,
                            )
                              ? selectedConfirmExpenseItemIds
                              : [record.id];
                            targetIds.forEach((id) => {
                              next[id] = { category_path: path };
                            });
                            return next;
                          });
                        }}
                      />
                    ),
                  },
                  {
                    title: "报销凭证",
                    width: 180,
                    render: (_, record) => renderExpenseVoucherCell(record),
                  },
                ]}
              />
            </Spin>
          </div>
          <div className="reconciliation-confirm-fields">
            <ApprovalAccountingFields approvalTotal={confirmPlan.total} configured={confirmPlan.configured} allowMultiple={Boolean(selectedCandidate?.approval_instance?.id) && !confirmPaidAccounting} disabled={isSaving || isExpenseItemsLoading} />
            {selectedStoreId && selectedCandidate?.approval_instance?.id ? <AccrualCoverageFields storeId={selectedStoreId} /> : null}
            <Form.Item name="amount" label="匹配金额" rules={[{ required: true, message: "请输入匹配金额" }]}>
              <Input disabled />
            </Form.Item>
            <Form.Item name="bank_occurred" label="银行流水是否已发生" valuePropName="checked">
              <Switch checkedChildren="已发生" unCheckedChildren="未发生" />
            </Form.Item>
          </div>
          <Form.Item name="reason" label="备注" className="reconciliation-confirm-modal__remark">
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="编辑对账记录"
        closable={!isSaving} maskClosable={!isSaving} keyboard={!isSaving}
        okButtonProps={{ disabled: isExpenseItemsLoading || editAccountingLoadError }}
        open={Boolean(editingRecord)}
        destroyOnHidden
        onCancel={() => {
          if (isSaving) return;
          accountingRequestVersion.current++;
          setIsExpenseItemsLoading(false);
          setEditingRecord(null);
          setEditExpenseItems([]);
        }}
        onOk={() => editForm.submit()}
        confirmLoading={isSaving}
        width={900}
      >
        {accountingError ? <Alert type="error" showIcon message={accountingError} style={{marginBottom:12}} /> : null}
        <Form form={editForm} layout="vertical" onFinish={submitEdit}>
          {editingRecord?.approval_instance ? (
            <Card size="small" title="审批费用明细" style={{ marginBottom: 16 }}>
              <Spin spinning={isExpenseItemsLoading}>
                <Table
                  size="small"
                  rowKey="id"
                  pagination={false}
                  dataSource={sortedEditExpenseItems}
                  scroll={{ x: 860, y: 260 }}
                  rowClassName={(record) => (record.id === editForm.getFieldValue("expense_item_id") ? "ant-table-row-selected" : "")}
                  rowSelection={{
                    selectedRowKeys: selectedEditExpenseItemIds,
                    onChange: (keys) => setSelectedEditExpenseItemIds(keys as string[]),
                  }}
                  columns={[
                    {
                      title: "费用内容",
                      dataIndex: "description",
                      width: 260,
                      render: (value, record) => (
                        <Space direction="vertical" size={2} style={{ width: "100%" }}>
                          <Typography.Text ellipsis>{value || "-"}</Typography.Text>
                          <Typography.Text type="secondary">
                            {record.expense_date ? dayjs(record.expense_date).format("YYYY-MM-DD") : "-"}
                          </Typography.Text>
                        </Space>
                      ),
                    },
                    {
                      title: "金额",
                      dataIndex: "amount",
                      width: 110,
                      align: "right",
                      render: (value) => formatMoney(value),
                    },
                    {
                      title: "分类",
                      width: 240,
                      render: (_, record) => (
                        <Cascader
                          value={editingDetailCategoryDrafts[record.id]?.category_path ?? categoryPathForExpenseItem(record)}
                          options={categoryOptions}
                          placeholder="选择分类"
                          showSearch
                          changeOnSelect={false}
                          disabled={isSaving}
                          style={{ width: "100%" }}
                          onChange={(value) => {
                            const path = value.map(String);
                            setEditingDetailCategoryDrafts((current) => {
                              const next = { ...current };
                              const existingPath = current[record.id]?.category_path ?? categoryPathForExpenseItem(record);
                              const targetIds = shouldBulkApplyCategory(
                                selectedEditExpenseItemIds,
                                record.id,
                                existingPath,
                              )
                                ? selectedEditExpenseItemIds
                                : [record.id];
                              targetIds.forEach((id) => {
                                next[id] = { category_path: path };
                              });
                              return next;
                            });
                          }}
                        />
                      ),
                    },
                    {
                      title: "报销凭证",
                      width: 180,
                      render: (_, record) => renderExpenseVoucherCell(record),
                    },
                  ]}
                  onRow={(record) => ({
                    onClick: () => {
                      editForm.setFieldsValue({
                        expense_item_id: record.id,
                      });
                    },
                  })}
                />
              </Spin>
            </Card>
          ) : null}
          <Form.Item name="amount" label="匹配金额" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <ApprovalAccountingFields approvalTotal={editPlan.total} configured={editPlan.configured} allowMultiple={Boolean(editingRecord?.approval_instance?.id)} disabled={isSaving || isExpenseItemsLoading} />
          <Form.Item name="bank_occurred" label="银行流水是否已发生" valuePropName="checked">
            <Switch checkedChildren="已发生" unCheckedChildren="未发生" />
          </Form.Item>
          <Form.Item name="reason" label="备注">
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer title="对账明细" open={Boolean(detailRecord)} destroyOnHidden onClose={() => setDetailRecord(null)} width="min(980px, 92vw)">
        {detailRecord && isReconciliationRecord(detailRecord) ? (
          <Card size="small" title="银行流水" style={{ marginBottom: 16 }}>
            <Table
              size="small"
              pagination={false}
              showHeader={false}
              rowKey="label"
              dataSource={[
                { label: "流水日期", value: formatDateTime(detailRecord.bank_transaction.occurred_at) },
                { label: "流水金额", value: formatMoney(detailRecord.bank_transaction.amount) },
                { label: "匹配金额", value: formatMoney(detailRecord.match.amount) },
                { label: "流水状态", value: detailRecord.match.bank_occurred ? "已发生" : "未发生" },
                { label: "流水号", value: detailRecord.bank_transaction.bank_serial_no || "-" },
                { label: "摘要", value: detailRecord.bank_transaction.summary || "-" },
                { label: "对方户名", value: detailRecord.bank_transaction.counterparty_name || "-" },
                { label: "对方账号", value: detailRecord.bank_transaction.counterparty_account || "-" },
              ]}
              columns={[
                { dataIndex: "label", width: 120 },
                { dataIndex: "value", render: renderApprovalValue },
              ]}
            />
          </Card>
        ) : null}
        {detailRecord?.approval_instance ? (
          <Space direction="vertical" size={16} style={{ width: "100%" }}>
            <Card size="small" title="审批信息">
              <Table
                size="small"
                pagination={false}
                showHeader={false}
                rowKey="label"
                dataSource={[
                  { label: "审批编号", value: approvalNoText(detailRecord) },
                  { label: "当前费用明细", value: detailRecord.expense_item.description },
                  { label: "模板", value: detailRecord.template_name || "手工支出" },
                  { label: "审批单总金额（明细合计）", value: formatMoney(detailRecord.approval_instance.total_expense_amount) },
                  { label: "当前明细金额", value: formatMoney(detailRecord.expense_item.amount) },
                  { label: "审批单累计已匹配", value: formatMoney(detailRecord.approval_instance.confirmed_match_amount) },
                  { label: "状态", value: approvalStatusLabel(detailRecord.approval_instance.approval_status) },
                  { label: "提交时间", value: formatDateTime(detailRecord.approval_instance.submit_at) },
                  { label: "完成时间", value: formatDateTime(detailRecord.approval_instance.approved_at) },
                ]}
                columns={[
                  { dataIndex: "label", width: 120 },
                  { dataIndex: "value", render: renderApprovalValue },
                ]}
              />
            </Card>
            <Card size="small" title="表单字段">
              <Table
                size="small"
                pagination={false}
                rowKey={(record) => String(record.id ?? record.name ?? record.label)}
                dataSource={detailNormalFields}
                columns={[
                  { title: "字段", width: 180, render: (_, record) => String(record.name ?? record.label ?? record.id ?? "-") },
                  { title: "值", render: (_, record) => renderApprovalValue(record.value ?? record.ext_value ?? record.extValue) },
                ]}
              />
            </Card>
            {detailTables.map((table) => {
              const keys = Array.from(new Set(table.rows.flatMap((row) => Object.keys(row))));
              return (
                <Card size="small" title={`${table.name}明细`} key={table.name}>
                  <Table
                    size="small"
                    rowKey={(_, index) => `${table.name}-${index}`}
                    pagination={false}
                    dataSource={table.rows}
                    scroll={{ x: Math.max(keys.length * 160, 760) }}
                    columns={keys.map((key) => ({ title: key, dataIndex: key, width: 180, render: renderApprovalValue }))}
                  />
                </Card>
              );
            })}
          </Space>
        ) : (
          <Alert type="info" showIcon message="这条记录没有关联钉钉审批详情" />
        )}
      </Drawer>
      <Modal
        title="无法确认匹配"
        open={Boolean(categoryValidationMessage)}
        onCancel={() => setCategoryValidationMessage(null)}
        footer={<Button type="primary" onClick={() => setCategoryValidationMessage(null)}>返回选择分类</Button>}
        zIndex={1100}
      >
        <Alert type="warning" showIcon message="请选择二级费用分类" description={categoryValidationMessage} />
      </Modal>
      <Modal
        title="编辑主要支出凭证"
        open={Boolean(editingMajorExpenseVoucher)}
        width={720}
        forceRender
        maskClosable={false}
        closable={!isMajorExpenseVoucherLoading}
        keyboard={!isMajorExpenseVoucherLoading}
        onCancel={() => { if (!isMajorExpenseVoucherLoading) cancelMajorExpenseVoucherEdit(); }}
        footer={[
          <Button key="cancel" disabled={isMajorExpenseVoucherLoading} onClick={cancelMajorExpenseVoucherEdit}>取消</Button>,
          <Button key="save" type="primary" loading={isMajorExpenseVoucherLoading} onClick={() => majorExpenseVoucherEditForm.submit()}>保存修改</Button>,
        ]}
      >
        <Form form={majorExpenseVoucherEditForm} layout="vertical" onFinish={(values) => void submitMajorExpenseVoucher(values, editingMajorExpenseVoucher)} style={{ marginTop: 20 }}>
          <Form.Item label="费用名称" name="expense_name" rules={[{ required: true, whitespace: true, message: "请输入费用名称" }]}>
            <Input placeholder="例如：房租合同、工资凭证" maxLength={120} />
          </Form.Item>
          <Row gutter={20}>
            <Col xs={24} sm={12}>
              <Form.Item label="所属账期月份" name="ledger_period" rules={[{ required: true, message: "请选择所属账期月份" }]}>
                <DatePicker picker="month" allowClear={false} locale={zhCN.DatePicker} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item label="总金额（仅展示，不计入报表）" name="display_amount" rules={[{ required: true, message: "请输入总金额" }]}>
                <Input prefix="¥" placeholder="0.00" />
              </Form.Item>
            </Col>
          </Row>
          {editingMajorExpenseVoucher && editingMajorExpenseVoucher.attachment_count > 0 ? (
            <div style={{ marginBottom: 20, padding: "10px 14px", background: "#f5f7fa", borderRadius: 8 }}>
              <Space style={{ width: "100%", justifyContent: "space-between" }}>
                <Typography.Text type="secondary">原有附件 · {editingMajorExpenseVoucher.attachment_count} 份</Typography.Text>
                <Button type="link" onClick={() => openMajorExpenseVoucherModal(editingMajorExpenseVoucher)}>查看附件</Button>
              </Space>
            </div>
          ) : null}
          <Form.Item label="追加附件" name="attachments" valuePropName="fileList" getValueFromEvent={(event) => event?.fileList} extra="附件可选，保存后保留原有附件">
            <Upload beforeUpload={() => false} multiple><Button icon={<UploadOutlined />}>选择附件</Button></Upload>
          </Form.Item>
          <Form.Item label="备注" name="remark"><Input.TextArea rows={3} placeholder="可选" /></Form.Item>
        </Form>
      </Modal>
    </AppShell>
  );
}
