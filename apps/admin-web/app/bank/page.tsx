"use client";
import { collectBankExport, bankExportCsv } from "./export";
import { DuplicateDetails } from "./DuplicateDetails";
import type { ReactNode } from "react";
import { StoreLoans } from "../components/StoreLoans";

import { Alert, Button, Card, Checkbox, DatePicker, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Statistic, Table, Tabs, Tag, Upload, Typography, message } from "antd";
import zhCN from "antd/locale/zh_CN";
import type { ColumnsType } from "antd/es/table";
import type { UploadFile } from "antd/es/upload/interface";
import customParseFormat from "dayjs/plugin/customParseFormat";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Key } from "react";
import {
  PlusOutlined,
  ImportOutlined,
  UploadOutlined,
  DownloadOutlined,
  DeleteOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import type {
  BankImportPreviewRow,
  BankImportPreviewResult,
  BankImportRowError,
  BankTransactionCreate,
  BankTransactionDuplicateCheckResult,
  BankBalance,
  BankBalanceCorrection,
  BankBalanceCorrectionCreate,
  BankTransaction,
  BankTransactionSummary,
  Ledger,
  Store,
} from "@fin-hub/shared-types";
import { UnpaidPaymentSettlement } from "../components/UnpaidPaymentSettlement";
import { AppShell } from "../components/AppShell";
import { MoneyDisplay } from "../components/MoneyDisplay";
import { StatusBadge } from "../components/StatusBadge";
import { getBankTransactionViewColumns } from "../components/BankTransactionColumns";
import { StoreLedgerWorkspaceNav } from "../components/StoreLedgerWorkspaceNav";
import { EnterpriseTable } from "../components/EnterpriseTable";
import type { EnterpriseTableColumn } from "../components/EnterpriseTable";
import { apiClient } from "../lib/api";
import { getLedgers, getStores } from "../lib/referenceData";
import { useClientSearchParams } from "../lib/searchParams";

dayjs.extend(customParseFormat);
dayjs.locale("zh-cn");

interface BankFormValues extends Omit<BankTransactionCreate, "occurred_at" | "store_id"> {
  store_id?: string;
  occurred_at?: dayjs.Dayjs;
}

interface BankFilterValues {
  store_id?: string;
  direction?: "income" | "expense";
  special_type?: "normal" | NonNullable<BankTransactionCreate["special_type"]>;
  unmatched_only?: boolean;
  match_status?: "unmatched" | "matched";
  amount?: number;
  counterparty_name?: string;
  counterparty_account?: string;
  list_occurred_range?: [dayjs.Dayjs, dayjs.Dayjs];
}

interface BankBalanceCorrectionFormValues {
  correction_date?: dayjs.Dayjs;
  balance_amount?: string;
  remark?: string;
}

const bankSpecialTypeLabels: Record<Exclude<NonNullable<BankTransactionCreate["special_type"]>, "normal">, string> = {
  current_account: "往来款",
  shareholder_dividend: "股东分红",
  shareholder_capital: "股东注资",
  other_income_expense: "其他收支",
  counter_refund: "退款",
  loan_repayment: "借还款",
};

function bankSpecialTypeLabel(value?: string | null) {
  return value ? bankSpecialTypeLabels[value as keyof typeof bankSpecialTypeLabels] ?? value : "普通流水";
}

function isDuplicateConflict(error: unknown) {
  if (typeof error === "string") return error.includes("BANK_TRANSACTION_DUPLICATE");
  if (!error || typeof error !== "object") return false;
  const candidate = error as { status?: unknown; message?: unknown; payload?: unknown; detail?: unknown };
  const messageText = typeof candidate.message === "string" ? candidate.message : "";
  if (messageText.includes("BANK_TRANSACTION_DUPLICATE")) return true;
  if (candidate.detail === "BANK_TRANSACTION_DUPLICATE") return true;
  const payload = candidate.payload;
  if (payload && typeof payload === "object" && "detail" in payload) {
    return (payload as { detail?: unknown }).detail === "BANK_TRANSACTION_DUPLICATE";
  }
  return false;
}

type BankEntryField = "occurred_at" | "income_amount" | "expense_amount" | "counterparty_name" | "counterparty_account" | "summary";
type BankPaymentStatus = NonNullable<BankTransactionCreate["payment_status"]>;

interface BankEntryRow {
  key: string;
  occurred_at: string;
  income_amount: string;
  expense_amount: string;
  counterparty_name: string;
  counterparty_account: string;
  summary: string;
  payment_status: BankPaymentStatus;
}

const bankEntryHeaders: Record<BankEntryField, string> = {
  occurred_at: "发生日期",
  income_amount: "收入",
  expense_amount: "支出",
  counterparty_name: "对方户名",
  counterparty_account: "对方账号",
  summary: "备注",
};

const bankEntryFields: BankEntryField[] = [
  "occurred_at",
  "income_amount",
  "expense_amount",
  "counterparty_name",
  "counterparty_account",
  "summary",
];

const bankPaymentStatusOptions: Array<{ label: string; value: BankPaymentStatus }> = [
  { label: "已实付", value: "paid" },
  { label: "未实付", value: "unpaid" },
  { label: "未实收", value: "unreceived" },
];

const emptyBankTransactionSummary: BankTransactionSummary = {
  income_amount: "0",
  expense_amount: "0",
  net_amount: "0",
  income_count: 0,
  expense_count: 0,
  transaction_count: 0,
};

function createBankEntryRows(count: number): BankEntryRow[] {
  return Array.from({ length: count }, (_, index) => ({
    key: `bank-entry-${Date.now()}-${index}`,
    occurred_at: "",
    income_amount: "",
    expense_amount: "",
    counterparty_name: "",
    counterparty_account: "",
    summary: "",
    payment_status: "paid",
  }));
}

function ensureBankEntryRows(rows: BankEntryRow[], requiredCount: number) {
  if (rows.length >= requiredCount) return rows.map((row) => ({ ...row }));
  return [...rows.map((row) => ({ ...row })), ...createBankEntryRows(requiredCount - rows.length)];
}

function isBankEntryRowEmpty(row: BankEntryRow) {
  return (
    !row.occurred_at.trim() &&
    !row.income_amount.trim() &&
    !row.expense_amount.trim() &&
    !row.counterparty_name.trim() &&
    !row.counterparty_account.trim() &&
    !row.summary.trim()
  );
}

function getBankEntryValidationErrors(rows: BankEntryRow[], period?: string) {
  const errors: string[] = [];
  rows.forEach((row, index) => {
    if (isBankEntryRowEmpty(row)) return;
    const rowNumber = index + 1;
    const occurredAt = parseEntryOccurredAt(row.occurred_at);
    const incomeAmount = normalizePastedAmount(row.income_amount);
    const expenseAmount = normalizePastedAmount(row.expense_amount);
    const hasIncome = Boolean(incomeAmount);
    const hasExpense = Boolean(expenseAmount);
    if (!occurredAt) errors.push(`第 ${rowNumber} 行：发生日期格式无效`);
    if (period && occurredAt && occurredAt.format("YYYY-MM") !== period) errors.push(`第 ${rowNumber} 行：发生日期不属于账期 ${period}`);
    if (!normalizePastedCell(row.counterparty_name)) errors.push(`第 ${rowNumber} 行：请填写对方户名`);
    if (hasIncome && hasExpense) errors.push(`第 ${rowNumber} 行：收入和支出只能填写一个`);
    if (!hasIncome && !hasExpense) errors.push(`第 ${rowNumber} 行：请填写收入或支出金额`);
    for (const [label, value] of [["收入", incomeAmount], ["支出", expenseAmount]] as const) {
      if (value && (!Number.isFinite(Number(value)) || Number(value) <= 0)) errors.push(`第 ${rowNumber} 行：${label}金额必须大于 0`);
    }
  });
  return errors;
}

function bankDirectionCell(direction: "income" | "expense", target: "income" | "expense") {
  if (direction !== target) return <span className="bank-direction-placeholder">-</span>;
  return <StatusBadge status={direction === "income" ? "income" : "expense"} text={direction === "income" ? "收入" : "支出"} size="small" />;
}

function normalizeEntryOccurredAt(value: string) {
  const text = normalizePastedCell(value);
  if (!text) return "";
  const formats = [
    "YYYY-MM-DD HH:mm:ss",
    "YYYY-MM-DD HH:mm",
    "YYYY/MM/DD HH:mm:ss",
    "YYYY/MM/DD HH:mm",
    "YYYY-MM-DD",
    "YYYY/MM/DD",
    "YYYY年MM月DD日 HH:mm:ss",
    "YYYY年MM月DD日 HH:mm",
    "YYYY年MM月DD日",
  ];
  const parsed = dayjs(text, formats, true);
  if (parsed.isValid()) {
    return parsed.format("YYYY-MM-DD");
  }
  const fallback = dayjs(text);
  return fallback.isValid() ? fallback.format("YYYY-MM-DD") : text;
}

function parseEntryOccurredAt(value: string) {
  const text = normalizePastedCell(value);
  if (!text) return null;
  const formats = [
    "YYYY-MM-DD HH:mm:ss",
    "YYYY-MM-DD HH:mm",
    "YYYY/MM/DD HH:mm:ss",
    "YYYY/MM/DD HH:mm",
    "YYYY-MM-DD",
    "YYYY/MM/DD",
    "YYYY年MM月DD日 HH:mm:ss",
    "YYYY年MM月DD日 HH:mm",
    "YYYY年MM月DD日",
  ];
  const parsed = dayjs(text, formats, true);
  if (parsed.isValid()) return parsed;
  const fallback = dayjs(text);
  return fallback.isValid() ? fallback : null;
}

function toBankOccurredAt(value: dayjs.Dayjs) {
  return `${value.format("YYYY-MM-DD")}T00:00:00`;
}

function normalizeFullWidthText(value: string) {
  return value.replace(/[！-～]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, " ");
}

function normalizePastedCell(value?: string | null) {
  if (!value) return "";
  let text = normalizeFullWidthText(value).replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (text.length >= 3 && text.startsWith("=\"") && text.endsWith("\"")) {
    text = text.slice(2, -1).replace(/""/g, "\"").trim();
  }
  if (text.length >= 2 && text.startsWith("\"") && text.endsWith("\"")) {
    text = text.slice(1, -1).replace(/""/g, "\"").trim();
  }
  return text;
}

function normalizePastedAmount(value?: string | null) {
  const text = normalizePastedCell(value)
    .replace(/[￥¥,\s]/g, "")
    .replace(/[()（）]/g, (char) => (char === "(" || char === "（" ? "-" : ""))
    .replace(/[^\d.+-]/g, "");
  const normalized = text.replace(/(?!^)-/g, "").replace(/(?!^)\+/g, "");
  return normalized && normalized !== "-" && normalized !== "." ? normalized : "";
}

function parsePastedEntryRows(text: string) {
  const source = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!source.includes("\t") && !source.includes("\n") && !source.trim()) return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const delimiter = source.includes("\t") ? "\t" : ",";

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const nextChar = source[index + 1];
    if (char === "\"") {
      if (inQuotes && nextChar === "\"") {
        cell += "\"";
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && char === delimiter) {
      row.push(normalizePastedCell(cell));
      cell = "";
      continue;
    }
    if (!inQuotes && char === "\n") {
      row.push(normalizePastedCell(cell));
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += char;
  }

  row.push(normalizePastedCell(cell));
  rows.push(row);
  if (!rows.length) return [];
  const headerWords = Object.values(bankEntryHeaders).concat([
    "发生时间",
    "发生日期",
    "交易时间",
    "方向",
    "收支方向",
    "摘要",
    "类型",
    "备注",
    "对方户名",
    "对方账号",
    "户名",
    "账号",
  ]);
  const firstCells = rows[0].map((cell) => normalizePastedCell(cell));
  const hasHeader = firstCells.some((cell) => headerWords.includes(cell));
  return hasHeader ? rows.slice(1) : rows;
}

function applyPastedEntryRows(
  text: string,
  rows: BankEntryRow[],
  startRowIndex: number,
  startField: BankEntryField,
) {
  const parsedRows = parsePastedEntryRows(text);
  if (!parsedRows.length) return null;
  const updatedRows = ensureBankEntryRows(rows, startRowIndex + parsedRows.length);
  const startFieldIndex = bankEntryFields.indexOf(startField);
  parsedRows.forEach((cells, rowOffset) => {
    const rowIndex = startRowIndex + rowOffset;
    cells.forEach((cell, cellOffset) => {
      const field = bankEntryFields[startFieldIndex + cellOffset];
      if (!field) return;
      const value = normalizePastedCell(cell);
      if (field === "income_amount" || field === "expense_amount") {
        updatedRows[rowIndex][field] = normalizePastedAmount(value);
        return;
      }
      if (!value) return;
      if (field === "occurred_at") {
        updatedRows[rowIndex].occurred_at = normalizeEntryOccurredAt(value);
      } else if (field === "counterparty_name") {
        updatedRows[rowIndex].counterparty_name = value;
      } else if (field === "counterparty_account") {
        updatedRows[rowIndex].counterparty_account = value;
      } else if (field === "summary") {
        updatedRows[rowIndex].summary = value;
      }
    });
  });
  return updatedRows;
}

export default function BankPage() {
  const searchParams = useClientSearchParams();
  const queryStoreId = searchParams.get("store_id") ?? undefined;
  const queryLedgerPeriod = searchParams.get("ledger_period") ?? undefined;
  const queryTransactionId = searchParams.get("transaction_id") ?? undefined;
  const [focusedTransactionId, setFocusedTransactionId] = useState<string | undefined>(queryTransactionId);
  useEffect(() => { setFocusedTransactionId(queryTransactionId); }, [queryTransactionId]);
  const defaultOccurredRange = useMemo<[dayjs.Dayjs, dayjs.Dayjs]>(() => {
    const start = dayjs().startOf("month");
    return [start, start.endOf("month")];
  }, []);
  const initialFilters = useMemo<BankFilterValues>(
    () => ({
      store_id: queryStoreId,
    }),
    [queryStoreId],
  );

  const [stores, setStores] = useState<Store[]>([]);
  const [ledgers, setLedgers] = useState<Ledger[]>([]);
  const [listPage, setListPage] = useState(1);
  const [listPageSize, setListPageSize] = useState(20);
  const [listTotal, setListTotal] = useState(0);
  const [exporting, setExporting] = useState(false);
  const appliedFiltersRef = useRef<BankFilterValues>({});
  const [transactions, setTransactions] = useState<BankTransaction[]>([]);
  const [transactionSummary, setTransactionSummary] = useState<BankTransactionSummary>(emptyBankTransactionSummary);
  const [summaryRange, setSummaryRange] = useState<[dayjs.Dayjs, dayjs.Dayjs]>(defaultOccurredRange);
  const [entryRows, setEntryRows] = useState<BankEntryRow[]>(() => createBankEntryRows(10));
  const [entryValidationErrors, setEntryValidationErrors] = useState<string[]>([]);
  const [uploadFileList, setUploadFileList] = useState<UploadFile[]>([]);
  const [importPreview, setImportPreview] = useState<BankImportPreviewResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEntryModalOpen, setIsEntryModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isBalanceCorrectionModalOpen, setIsBalanceCorrectionModalOpen] = useState(false);
  const [isBalanceConfirmModalOpen, setIsBalanceConfirmModalOpen] = useState(false);
  const [isBalancePasswordModalOpen, setIsBalancePasswordModalOpen] = useState(false);
  const [isBalanceHistoryModalOpen, setIsBalanceHistoryModalOpen] = useState(false);
  const [bankBalance, setBankBalance] = useState<BankBalance | null>(null);
  const [balanceCorrections, setBalanceCorrections] = useState<BankBalanceCorrection[]>([]);
  const [pendingBalanceCorrection, setPendingBalanceCorrection] = useState<BankBalanceCorrectionFormValues | null>(null);
  const [balancePassword, setBalancePassword] = useState("");
  const [isBalanceSaving, setIsBalanceSaving] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<BankTransaction | null>(null);
  const [transactionError, setTransactionError] = useState<string | null>(null);
  const transactionSubmitRef = useRef(false);
  const [pendingSpecialTransaction, setPendingSpecialTransaction] = useState<{
    values: BankFormValues;
    duplicatesConfirmed: boolean;
  } | null>(null);
  const [pendingDuplicateConfirm, setPendingDuplicateConfirm] = useState<{
    content: ReactNode;
    okText: string;
    onConfirm: () => void;
  } | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [form] = Form.useForm<BankFormValues>();
  const [entryForm] = Form.useForm<{ store_id: string }>();
  const [importForm] = Form.useForm<{ store_id: string }>();
  const [filterForm] = Form.useForm<BankFilterValues>();
  const [balanceForm] = Form.useForm<BankBalanceCorrectionFormValues>();
  const loadRequestIdRef = useRef(0);

  const storesById = useMemo(() => new Map(stores.map((store) => [store.id, store])), [stores]);
  const ledgersByKey = useMemo(
    () => new Map(ledgers.map((ledger) => [`${ledger.store_id}|${ledger.period}`, ledger])),
    [ledgers],
  );
  const storeOptions = stores.map((store) => ({ label: store.name, value: store.id }));
  const currentStore = queryStoreId ? storesById.get(queryStoreId) : undefined;
  const currentStoreLedgerLabel = queryStoreId ? `${currentStore?.name ?? "当前门店"}` : "";
  const activeRangeText = useMemo(() => {
    const [start, end] = summaryRange;
    if (start && end) return `${start.format("YYYY年MM月DD日")} - ${end.format("YYYY年MM月DD日")}`;
    if (start) return `${start.format("YYYY年MM月DD日")}之后`;
    if (end) return `${end.format("YYYY年MM月DD日")}之前`;
    return "全部日期";
  }, [summaryRange]);
  const summaryIncome = Number(transactionSummary.income_amount || 0);
  const summaryExpense = Number(transactionSummary.expense_amount || 0);
  const summaryNet = Number(transactionSummary.net_amount || 0);

  const entryBatchTotals = useMemo(() => {
    return entryRows.reduce(
      (totals, row) => {
        const incomeAmount = Number(normalizePastedAmount(row.income_amount) || 0);
        const expenseAmount = Number(normalizePastedAmount(row.expense_amount) || 0);
        return {
          income: totals.income + (Number.isFinite(incomeAmount) ? incomeAmount : 0),
          expense: totals.expense + (Number.isFinite(expenseAmount) ? expenseAmount : 0),
        };
      },
      { income: 0, expense: 0 },
    );
  }, [entryRows]);

  function buildFilterParams(values?: BankFilterValues, options: { includePagination?: boolean } = {}) {
    const params = new URLSearchParams();
    if (options.includePagination ?? true) params.set("page_size", String(listPageSize));
    const storeId = values?.store_id || queryStoreId;
    if (storeId) params.set("store_id", storeId);
    if (focusedTransactionId) params.set("transaction_id", focusedTransactionId);
    if (values?.direction) params.set("direction", values.direction);
    if (values?.special_type) params.set("special_type", values.special_type);
    if (values?.unmatched_only) params.set("unmatched_only", "true");
    if (values?.match_status) params.set("match_status", values.match_status);
    if (values?.amount !== undefined && values.amount !== null) params.set("amount", String(values.amount));
    if (values?.counterparty_name?.trim()) params.set("counterparty_name", values.counterparty_name.trim());
    if (values?.counterparty_account?.trim()) params.set("counterparty_account", values.counterparty_account.trim());
    if (values?.list_occurred_range?.[0]) params.set("occurred_from", values.list_occurred_range[0].startOf("day").format("YYYY-MM-DD HH:mm:ss"));
    if (values?.list_occurred_range?.[1]) params.set("occurred_to", values.list_occurred_range[1].add(1, "day").startOf("day").format("YYYY-MM-DD HH:mm:ss"));
    return `?${params.toString()}`;
  }

  function buildSummaryParams(range = summaryRange) {
    const params = new URLSearchParams();
    if (queryStoreId) params.set("store_id", queryStoreId);
    if (range?.[0]) params.set("occurred_from", range[0].startOf("day").format("YYYY-MM-DD HH:mm:ss"));
    if (range?.[1]) params.set("occurred_to", range[1].add(1, "day").startOf("day").format("YYYY-MM-DD HH:mm:ss"));
    return `?${params.toString()}`;
  }

  async function loadData(filters?: BankFilterValues, page = 1, pageSize = listPageSize) {
    const requestId = ++loadRequestIdRef.current;
    setIsLoading(true);
    setErrorMessage(null);
    const effectiveFilters = filters ?? filterForm.getFieldsValue();
    const params = new URLSearchParams(buildFilterParams(effectiveFilters, { includePagination: false }).slice(1));
    params.set("page", String(page));
    params.set("page_size", String(pageSize));
    // Start alongside the list; retain the existing list-first state update and
    // error handling without leaving an early rejection unhandled.
    const balanceRequest = queryStoreId
      ? apiClient.bankBalance.get(queryStoreId).then(
          value => ({ value }), error => ({ error }),
        )
      : Promise.resolve({ value: null });
    try {
      const [storePage, ledgerPage, transactionPage] = await Promise.all([
        getStores(),
        getLedgers(),
        apiClient.bankTransactions.list(`?${params}`),
      ]);
      if (requestId === loadRequestIdRef.current) {
        setStores(storePage);
        setLedgers(ledgerPage);
        setTransactions(transactionPage.items);
        setListPage(page);
        setListPageSize(pageSize);
        setListTotal(transactionPage.total);
        appliedFiltersRef.current = effectiveFilters;
      }
      if (queryStoreId) {
        const result = await balanceRequest;
        if ("error" in result) throw result.error;
        if (requestId === loadRequestIdRef.current) setBankBalance(result.value);
      } else {
        setBankBalance(null);
      }
    } catch (error) {
      if (requestId === loadRequestIdRef.current) {
        setErrorMessage(error instanceof Error ? error.message : "加载失败");
      }
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setIsLoading(false);
      }
    }
  }

  async function exportTransactions() {
    if (exporting) return;
    setExporting(true);
    try {
      const filters = buildFilterParams(filterForm.getFieldsValue(), { includePagination: false });
      const rows = await collectBankExport(apiClient.bankTransactions.list, filters);
      if (!rows.length) { message.info("当前筛选条件下没有可导出的流水"); return; }
      const url = URL.createObjectURL(new Blob([bankExportCsv(rows, new Map(stores.map(store => [store.id, store.name])))], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `银行流水-${dayjs().format("YYYYMMDD-HHmmss")}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      message.success(`已导出${rows.length}条流水`);
    } catch (error) { message.error(error instanceof Error ? error.message : "导出失败，请重试"); }
    finally { setExporting(false); }
  }

  async function loadSummary(range = summaryRange) {
    try {
      setTransactionSummary(await apiClient.bankTransactions.summary(buildSummaryParams(range)));
    } catch (error) {
      message.error(error instanceof Error ? error.message : "加载统计失败");
    }
  }

  const [deletingCorrection, setDeletingCorrection] = useState<BankBalanceCorrection | null>(null);
  const [correctionDeleteReason, setCorrectionDeleteReason] = useState("");
  const [correctionDeletePassword, setCorrectionDeletePassword] = useState("");
  const [correctionDeleting, setCorrectionDeleting] = useState(false);

  async function loadBalanceHistory() {
    if (!queryStoreId) {
      message.warning("请先选择门店");
      return;
    }
    try {
      setBalanceCorrections(await apiClient.bankBalance.corrections(queryStoreId));
      setIsBalanceHistoryModalOpen(true);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "加载余额校正记录失败");
    }
  }

  function openBalanceCorrectionModal() {
    if (!queryStoreId) {
      message.warning("请先选择门店");
      return;
    }
    balanceForm.resetFields();
    balanceForm.setFieldValue("correction_date", dayjs());
    setIsBalanceCorrectionModalOpen(true);
  }

  function submitBalanceCorrection(values: BankBalanceCorrectionFormValues) {
    if (!queryStoreId || !values.correction_date || !values.balance_amount || !values.remark?.trim()) return;
    const amount = normalizePastedAmount(values.balance_amount);
    if (!amount || Number(amount) < 0) {
      message.warning("请输入有效的银行余额");
      return;
    }
    setPendingBalanceCorrection({ ...values, balance_amount: amount, remark: values.remark.trim() });
    setIsBalanceCorrectionModalOpen(false);
    setIsBalanceConfirmModalOpen(true);
  }

  function confirmBalanceCorrection() {
    setIsBalanceConfirmModalOpen(false);
    setBalancePassword("");
    setIsBalancePasswordModalOpen(true);
  }

  async function saveBalanceCorrection() {
    if (!queryStoreId || !pendingBalanceCorrection || !balancePassword.trim()) return;
    const payload: BankBalanceCorrectionCreate = {
      store_id: queryStoreId,
      correction_date: pendingBalanceCorrection.correction_date!.format("YYYY-MM-DD"),
      balance_amount: pendingBalanceCorrection.balance_amount!,
      remark: pendingBalanceCorrection.remark!,
      password: balancePassword,
    };
    setIsBalanceSaving(true);
    try {
      await apiClient.bankBalance.createCorrection(payload);
      message.success("银行余额校正已记录");
      setIsBalancePasswordModalOpen(false);
      setPendingBalanceCorrection(null);
      setBalancePassword("");
      await loadData(initialFilters);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "保存银行余额校正失败");
    } finally {
      setIsBalanceSaving(false);
    }
  }

  function resetFilters() {
    filterForm.resetFields();
    filterForm.setFieldsValue(initialFilters);
    void loadData(initialFilters);
  }

  useEffect(() => {
    filterForm.setFieldsValue(initialFilters);
    setSummaryRange(defaultOccurredRange);
    void loadData(initialFilters);
    void loadSummary(defaultOccurredRange);
  }, [defaultOccurredRange, filterForm, initialFilters, focusedTransactionId]);

  useEffect(() => {
    const refresh = () => { void loadData(); void loadSummary(); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [queryStoreId, queryLedgerPeriod, focusedTransactionId]);

  function openCreateModal() {
    setTransactionError(null);
    setEditingTransaction(null);
    form.resetFields();
    if (queryStoreId) {
      form.setFieldValue("store_id", queryStoreId);
    }
    form.setFieldsValue({
      direction: "expense",
      occurred_at: dayjs(),
      counterparty_name: "",
      counterparty_account: "",
      payment_status: "paid",
    });
    setIsModalOpen(true);
  }

  function openEditModal(transaction: BankTransaction) {
    setTransactionError(null);
    setEditingTransaction(transaction);
    form.setFieldsValue({
      store_id: transaction.store_id,
      occurred_at: dayjs(transaction.occurred_at),
      direction: transaction.direction,
      amount: transaction.amount,
      counterparty_name: transaction.counterparty_name ?? "",
      counterparty_account: transaction.counterparty_account ?? "",
      summary: transaction.summary ?? undefined,
      special_type: transaction.special_type ?? null,
      direct_posting_type: transaction.direct_posting_type ?? null,
      payment_status: transaction.payment_status ?? "paid",
    });
    setIsModalOpen(true);
  }

  async function submitTransaction(values: BankFormValues, specialConfirmed = false, duplicatesConfirmed = false) {
    if (transactionSubmitRef.current) return;
    setTransactionError(null);
    if (!values.occurred_at?.isValid()) {
      setTransactionError("请选择有效的发生日期");
      message.warning("请选择发生时间");
      return;
    }
    if (!values.counterparty_name?.trim()) {
      setTransactionError("请填写对方户名");
      message.warning("请填写对方户名");
      return;
    }
    const amount = normalizePastedAmount(values.amount);
    if (!amount) {
      setTransactionError("请填写有效金额");
      message.warning("请填写有效金额");
      return;
    }
    const formStoreId = values.store_id;
    const storeId = formStoreId || queryStoreId;
    const period = editingTransaction?.ledger_period || values.occurred_at.format("YYYY-MM");
    if (!storeId) {
      setTransactionError("请选择流水归属门店");
      message.warning("缺少门店，无法保存流水");
      return;
    }
    transactionSubmitRef.current = true;
    setIsLoading(true);
    try {
      const payload: BankTransactionCreate = {
        store_id: storeId,
        ledger_period: period,
        occurred_at: toBankOccurredAt(values.occurred_at),
        direction: values.direction || "expense",
        amount,
        counterparty_name: normalizePastedCell(values.counterparty_name) || null,
        counterparty_account: normalizePastedCell(values.counterparty_account) || null,
        summary: normalizePastedCell(values.summary) || null,
        special_type: values.special_type || null,
        direct_posting_type: values.direct_posting_type || null,
        payment_status: values.payment_status || "paid",
      };
      if (!editingTransaction && !duplicatesConfirmed) {
        const duplicateCheck = await apiClient.bankTransactions.checkDuplicates({ items: [payload] });
        if (duplicateCheck.duplicate_count > 0) {
          openDuplicateTransactionConfirm(
            duplicateDetails("已有疑似重复流水，请核对以下明细。", [payload], duplicateCheck),
            () => void submitTransaction(values, specialConfirmed, true),
          );
          return;
        }
      }
      if (values.special_type && !specialConfirmed) {
        setPendingSpecialTransaction({ values, duplicatesConfirmed });
        return;
      }
      if (editingTransaction) {
        const isMatched = Number(editingTransaction.matched_amount || 0) > 0;
        try {
          await apiClient.bankTransactions.update(
            editingTransaction.id,
            isMatched
              ? { payment_status: payload.payment_status }
              : { ...payload, allow_duplicates: duplicatesConfirmed },
          );
        } catch (error) {
          if (!duplicatesConfirmed && isDuplicateConflict(error)) {
            openDuplicateTransactionConfirm(
              "已有发生日期、对方户名和金额均相同的流水。仍要保存这笔流水吗？",
              () => void submitTransaction(values, specialConfirmed, true),
              "仍然保存",
            );
            return;
          }
          throw error;
        }
        message.success("更新成功");
      } else {
        try {
          await apiClient.bankTransactions.create({ ...payload, allow_duplicates: duplicatesConfirmed });
        } catch (error) {
          if (!duplicatesConfirmed && isDuplicateConflict(error)) {
            openDuplicateTransactionConfirm(
              duplicateDetails("已有疑似重复流水，请核对明细。", [payload], await apiClient.bankTransactions.checkDuplicates({ items: [payload] })),
              () => void submitTransaction(values, specialConfirmed, true),
            );
            return;
          }
          throw error;
        }
        message.success("创建成功");
      }
      setIsModalOpen(false);
      setEditingTransaction(null);
      await loadData(initialFilters);
      await loadSummary();
    } catch (error) {
      if (!duplicatesConfirmed && isDuplicateConflict(error)) {
        openDuplicateTransactionConfirm(
          "已有发生日期、对方户名和金额均相同的流水。仍要保存这笔流水吗？",
          () => void submitTransaction(values, specialConfirmed, true),
          "仍然保存",
        );
        return;
      }
      const errorText = error instanceof Error ? error.message : "操作失败";
      setTransactionError(errorText);
      message.error(errorText);
    } finally {
      transactionSubmitRef.current = false;
      setIsLoading(false);
    }
  }

  function duplicateDetails(message: string, items: BankTransactionCreate[], check: BankTransactionDuplicateCheckResult, rowNumbers = items.map((_, index) => index + 1)) {
    return <DuplicateDetails message={message} rowNumbers={rowNumbers} rows={check.duplicate_indices.map(index => ({ ...items[index], row_number: rowNumbers[index], detail: check.duplicate_details?.find(detail => detail.index === index) }))} />;
  }

  function openDuplicateTransactionConfirm(content: ReactNode, onConfirm: () => void, okText = "仍然导入") {
    setPendingDuplicateConfirm({ content, okText, onConfirm });
  }

  async function confirmPendingSpecialTransaction() {
    if (!pendingSpecialTransaction) return;
    const { values, duplicatesConfirmed } = pendingSpecialTransaction;
    setPendingSpecialTransaction(null);
    await submitTransaction(values, true, duplicatesConfirmed);
  }

  async function confirmTransactionSubmit() {
    try {
      const values = await form.validateFields();
      await submitTransaction(values);
    } catch (error) {
      if (error && typeof error === "object" && "errorFields" in error) {
        setTransactionError("请先完善流水信息");
        message.warning("请先完善流水信息");
        return;
      }
      message.error(error instanceof Error ? error.message : "操作失败");
    }
  }

  function openEntryModal() {
    entryForm.resetFields();
    setEntryRows(createBankEntryRows(10));
    setEntryValidationErrors([]);
    if (queryStoreId) {
      entryForm.setFieldValue("store_id", queryStoreId);
    }
    setIsEntryModalOpen(true);
  }

  function removeEntryRow(index: number) {
    setEntryRows((rows) => {
      const nextRows = rows.filter((_, rowIndex) => rowIndex !== index);
      return nextRows.length ? nextRows : createBankEntryRows(1);
    });
  }

  async function submitEntryBatch(values: { store_id?: string }, duplicatesConfirmed = false) {
    const formStoreId = values.store_id;
    const storeId = formStoreId || queryStoreId;
    if (!storeId) {
      message.warning("请先选择门店");
      return;
    }
    const nonEmptyRows = entryRows.filter((row) => !isBankEntryRowEmpty(row));
    if (!nonEmptyRows.length) {
      message.warning("请至少填写一行流水");
      return;
    }
    const validationErrors = getBankEntryValidationErrors(entryRows);
    setEntryValidationErrors(validationErrors);
    if (validationErrors.length) {
      message.error(validationErrors[0]);
      return;
    }
    setIsLoading(true);
    try {
      const batch: BankTransactionCreate[] = [];
      for (const row of nonEmptyRows) {
        const occurredAt = parseEntryOccurredAt(row.occurred_at);
        const counterpartyName = normalizePastedCell(row.counterparty_name);
        const incomeAmount = normalizePastedAmount(row.income_amount);
        const expenseAmount = normalizePastedAmount(row.expense_amount);
        const hasIncome = Boolean(incomeAmount);
        const hasExpense = Boolean(expenseAmount);
        if (!occurredAt) {
          throw new Error("批量录入中存在无效的发生时间");
        }
        if (!counterpartyName) {
          throw new Error("批量录入中存在未填写对方户名的行");
        }
        if (hasIncome && hasExpense) {
          throw new Error("批量录入中存在同时填写收入和支出的行");
        }
        if (!hasIncome && !hasExpense) {
          throw new Error("批量录入中存在未填写金额的行");
        }
        batch.push({
          store_id: storeId,
          ledger_period: occurredAt.format("YYYY-MM"),
          occurred_at: toBankOccurredAt(occurredAt),
          direction: hasIncome ? "income" : "expense",
          amount: hasIncome ? incomeAmount : expenseAmount,
          counterparty_name: counterpartyName,
          counterparty_account: normalizePastedCell(row.counterparty_account) || null,
          summary: normalizePastedCell(row.summary) || null,
          payment_status: row.payment_status || "paid",
        });
      }
      if (!duplicatesConfirmed) {
        const duplicateCheck = await apiClient.bankTransactions.checkDuplicates({ items: batch });
        if (duplicateCheck.duplicate_count > 0) {
          openDuplicateTransactionConfirm(
            duplicateDetails(`有 ${duplicateCheck.duplicate_count} 条疑似重复流水，请核对以下明细。`, batch, duplicateCheck, nonEmptyRows.map(row => entryRows.indexOf(row) + 1)),
            () => void submitEntryBatch(values, true),
          );
          return;
        }
      }
      let result;
      try {
        result = await apiClient.bankTransactions.createBatch({
          items: batch.map((item) => ({ ...item, allow_duplicates: duplicatesConfirmed })),
        });
      } catch (error) {
        if (!duplicatesConfirmed && isDuplicateConflict(error)) {
          openDuplicateTransactionConfirm(
            duplicateDetails("有疑似重复流水，请核对明细。", batch, await apiClient.bankTransactions.checkDuplicates({ items: batch }), nonEmptyRows.map(row => entryRows.indexOf(row) + 1)),
            () => void submitEntryBatch(values, true),
          );
          return;
        }
        throw error;
      }
      message.success(`成功录入 ${result.created_count} 条流水`);
      setIsEntryModalOpen(false);
      await loadData(initialFilters);
      await loadSummary();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "录入失败");
    } finally {
      setIsLoading(false);
    }
  }

  async function confirmEntryBatch() {
    try {
      const values = await entryForm.validateFields();
      await submitEntryBatch(values);
    } catch (error) {
      if (error && typeof error === "object" && "errorFields" in error) return;
      message.error(error instanceof Error ? error.message : "批量录入失败");
    }
  }

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      const parsedRows = parsePastedEntryRows(text);
      if (!parsedRows.length) {
        message.warning("剪贴板中没有有效数据");
        return;
      }
      const updatedRows = applyPastedEntryRows(text, entryRows, 0, "occurred_at");
      if (!updatedRows) return;
      setEntryRows(updatedRows);
      message.success(`已粘贴 ${parsedRows.length} 行数据`);
    } catch {
      message.error("无法读取剪贴板");
    }
  }

  function handleSingleAmountPaste(text: string, onAmount: (amount: string) => void) {
    if (text.includes("\t") || text.includes("\n")) return false;
    const amount = normalizePastedAmount(text);
    if (!amount || amount === text.trim()) return false;
    onAmount(amount);
    message.success("已清理金额格式");
    return true;
  }

  function openImportModal() {
    importForm.resetFields();
    if (queryStoreId) {
      importForm.setFieldValue("store_id", queryStoreId);
    }
    setUploadFileList([]);
    setImportPreview(null);
    setIsImportModalOpen(true);
  }

  async function previewImport() {
    if (!uploadFileList.length) {
      message.warning("请选择文件");
      return;
    }
    const formStoreId = importForm.getFieldValue("store_id");
    const storeId = formStoreId || queryStoreId;
    if (!storeId) {
      message.warning("请选择门店");
      return;
    }
    const file = uploadFileList[0].originFileObj;
    if (!file) return;
    setIsLoading(true);
    try {
      const payload = new FormData();
      payload.append("store_id", storeId);
      payload.append("file", file);
      const result = await apiClient.bankTransactions.previewImport(payload);
      setImportPreview(result);
      message.success("预览成功");
    } catch (error) {
      message.error(error instanceof Error ? error.message : "预览失败");
    } finally {
      setIsLoading(false);
    }
  }

  async function confirmImport(duplicatesConfirmed = false) {
    if (!importPreview) return;
    const formStoreId = importForm.getFieldValue("store_id");
    const storeId = formStoreId || queryStoreId;
    if (!storeId) {
      message.warning("请选择门店");
      return;
    }
    const file = uploadFileList[0]?.originFileObj;
    if (!file) {
      message.warning("请选择文件");
      return;
    }
    if (importPreview.duplicate_count > 0 && !duplicatesConfirmed) {
      try {
      const previewItems: BankTransactionCreate[] = importPreview.preview_rows.map(row => ({...row, store_id: storeId, ledger_period: row.occurred_at.slice(0, 7), direction: row.direction as "income" | "expense", payment_status: "paid"}));
      const check = await apiClient.bankTransactions.checkDuplicates({ items: previewItems });
      if (!check.duplicate_count) { message.info("重复状态已变化，请重新预览文件后再导入"); return; }
      openDuplicateTransactionConfirm(
        duplicateDetails("文件中的重复流水如下，行号对应导入文件。", previewItems, check, importPreview.preview_rows.map(row => row.row_number)),
        () => void confirmImport(true),
      );
      } catch (error) { message.error(error instanceof Error ? error.message : "重复检查失败，请重试"); }
      return;
    }
    setIsLoading(true);
    try {
      const payload = new FormData();
      payload.append("store_id", storeId);
      if (duplicatesConfirmed) payload.append("allow_duplicates", "true");
      payload.append("file", file);
      await apiClient.bankTransactions.importFile(payload);
      message.success(`成功导入 ${importPreview.valid_count} 条流水`);
      setIsImportModalOpen(false);
      setImportPreview(null);
      await loadData(initialFilters);
      await loadSummary();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "导入失败");
    } finally {
      setIsLoading(false);
    }
  }

  async function downloadImportTemplate() {
    try {
      const blob = await apiClient.bankTransactions.downloadImportTemplate();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "bank-import-template.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "下载模板失败");
    }
  }

  async function deleteTransaction(record: BankTransaction) {
    if (Number(record.matched_amount || 0) > 0 || record.special_type) {
      message.warning("这条银行流水已经做过匹配，不能删除");
      return;
    }
    setIsLoading(true);
    try {
      await apiClient.bankTransactions.delete(record.id);
      message.success(`已删除 ${dayjs(record.occurred_at).format("YYYY-MM-DD")} · ${record.amount} 元 · ${record.summary || record.counterparty_name || "无摘要"}`);
      await loadData();
      await loadSummary();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "删除失败");
    } finally {
      setIsLoading(false);
    }
  }

  async function handleBatchDelete(selectedKeys: Key[], selectedRows: BankTransaction[]) {
    const ids = selectedKeys.map(String);
    if (!ids.length) {
      message.warning("请先选择要删除的银行流水");
      return;
    }
    const matchedCount = selectedRows.filter((record) => Number(record.matched_amount || 0) > 0 || record.special_type).length;
    if (matchedCount > 0) {
      message.warning(`已匹配的 ${matchedCount} 条银行流水不能删除，请取消选择后重试`);
      return;
    }

    setIsLoading(true);
    try {
      const result = await apiClient.bankTransactions.deleteBatch(ids);
      message.success(`成功删除 ${result.deleted_count} 条流水`);
      await loadData();
      await loadSummary();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "批量删除失败");
    } finally {
      setIsLoading(false);
    }
  }

  const columns: EnterpriseTableColumn<BankTransaction>[] = [
    ...getBankTransactionViewColumns().filter((column) => column.key !== "ledger_period"),
    {
      key: "actions",
      title: "操作",
      width: 120,
      fixed: "right",
      render: (_, record) => {
        const ledger = ledgersByKey.get(`${record.store_id}|${record.ledger_period}`);
        const isClosed = ledger?.status === "closed";
        const isSettlementLocked = Boolean(record.payment_settlement_status);
        const isMatched = Number(record.matched_amount || 0) > 0;
        return (
          <Space size="small">
            <Button type="link" size="small" disabled={isClosed || isSettlementLocked} onClick={() => openEditModal(record)}>
              {isMatched ? "付款情况" : "编辑"}
            </Button>
            <Popconfirm
              title="删除银行流水？"
              description="删除前会检查这条流水是否已经做过匹配。"
              okText="删除"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => deleteTransaction(record)}
            >
              <Button type="link" size="small" danger disabled={isClosed || isMatched || isSettlementLocked}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  const entryColumns: ColumnsType<BankEntryRow> = [
    {
      title: "发生日期",
      dataIndex: "occurred_at",
      width: 140,
      render: (value, _, index) => (
        <DatePicker
          value={value ? dayjs(value) : null}
          size="small"
          style={{ width: "100%" }}
          format="YYYY-MM-DD"
          inputRender={(inputProps) => {
            const { size: _size, ...restInputProps } = inputProps;
            return (
              <Input
                {...restInputProps}
                onPaste={(event) => {
                  const text = event.clipboardData.getData("text");
                  if (!text.includes("\t") && !text.includes("\n")) return;
                  event.preventDefault();
                  const updated = applyPastedEntryRows(text, entryRows, index, "occurred_at");
                  if (!updated) return;
                  setEntryRows(updated);
                  message.success("已粘贴流水数据");
                }}
              />
            );
          }}
          onChange={(date) => {
            const updated = [...entryRows];
            updated[index].occurred_at = date ? date.format("YYYY-MM-DD") : "";
            setEntryRows(updated);
          }}
        />
      ),
    },
    {
      title: "收入",
      dataIndex: "income_amount",
      width: 110,
      align: "right",
      render: (value, _, index) => (
        <Input
          value={value}
          size="small"
          onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            if (handleSingleAmountPaste(text, (amount) => {
              const updated = [...entryRows];
              updated[index].income_amount = amount;
              updated[index].expense_amount = "";
              setEntryRows(updated);
            })) {
              event.preventDefault();
              return;
            }
            if (!text.includes("\t") && !text.includes("\n")) return;
            event.preventDefault();
            const updated = applyPastedEntryRows(text, entryRows, index, "income_amount");
            if (!updated) return;
            setEntryRows(updated);
            message.success("已粘贴流水数据");
          }}
          onChange={(e) => {
            const updated = [...entryRows];
            updated[index].income_amount = e.target.value;
            if (e.target.value.trim()) updated[index].expense_amount = "";
            setEntryRows(updated);
          }}
        />
      ),
    },
    {
      title: "支出",
      dataIndex: "expense_amount",
      width: 110,
      align: "right",
      render: (value, _, index) => (
        <Input
          value={value}
          size="small"
          onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            if (handleSingleAmountPaste(text, (amount) => {
              const updated = [...entryRows];
              updated[index].expense_amount = amount;
              updated[index].income_amount = "";
              setEntryRows(updated);
            })) {
              event.preventDefault();
              return;
            }
            if (!text.includes("\t") && !text.includes("\n")) return;
            event.preventDefault();
            const updated = applyPastedEntryRows(text, entryRows, index, "expense_amount");
            if (!updated) return;
            setEntryRows(updated);
            message.success("已粘贴流水数据");
          }}
          onChange={(e) => {
            const updated = [...entryRows];
            updated[index].expense_amount = e.target.value;
            if (e.target.value.trim()) updated[index].income_amount = "";
            setEntryRows(updated);
          }}
        />
      ),
    },
    {
      title: "对方户名",
      dataIndex: "counterparty_name",
      width: 180,
      render: (value, _, index) => (
        <Input
          value={value}
          size="small"
          placeholder="必填"
          onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            if (!text.includes("\t") && !text.includes("\n")) return;
            event.preventDefault();
            const updated = applyPastedEntryRows(text, entryRows, index, "counterparty_name");
            if (!updated) return;
            setEntryRows(updated);
            message.success("已粘贴流水数据");
          }}
          onChange={(e) => {
            const updated = [...entryRows];
            updated[index].counterparty_name = e.target.value;
            setEntryRows(updated);
          }}
        />
      ),
    },
    {
      title: "对方账号",
      dataIndex: "counterparty_account",
      width: 180,
      render: (value, _, index) => (
        <Input
          value={value}
          size="small"
          placeholder="选填"
          onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            if (!text.includes("\t") && !text.includes("\n")) return;
            event.preventDefault();
            const updated = applyPastedEntryRows(text, entryRows, index, "counterparty_account");
            if (!updated) return;
            setEntryRows(updated);
            message.success("已粘贴流水数据");
          }}
          onChange={(e) => {
            const updated = [...entryRows];
            updated[index].counterparty_account = e.target.value;
            setEntryRows(updated);
          }}
        />
      ),
    },
    {
      title: "备注",
      dataIndex: "summary",
      render: (value, _, index) => (
        <Input
          value={value}
          size="small"
          onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            if (!text.includes("\t") && !text.includes("\n")) return;
            event.preventDefault();
            const updated = applyPastedEntryRows(text, entryRows, index, "summary");
            if (!updated) return;
            setEntryRows(updated);
            message.success("已粘贴流水数据");
          }}
          onChange={(e) => {
            const updated = [...entryRows];
            updated[index].summary = e.target.value;
            setEntryRows(updated);
          }}
        />
      ),
    },
    {
      title: "付款情况",
      dataIndex: "payment_status",
      width: 110,
      render: (value, _, index) => (
        <Select
          value={value || "paid"}
          size="small"
          options={bankPaymentStatusOptions}
          onChange={(nextValue) => {
            const updated = [...entryRows];
            updated[index].payment_status = nextValue;
            setEntryRows(updated);
          }}
        />
      ),
    },
    {
      title: "操作",
      dataIndex: "key",
      width: 72,
      align: "center",
      render: (_, __, index) => (
        <Button
          type="link"
          danger
          size="small"
          onClick={() => removeEntryRow(index)}
          disabled={entryRows.length <= 1}
        >
          删除
        </Button>
      ),
    },
  ];

  const previewColumns: ColumnsType<BankImportPreviewRow> = [
    { title: "行号", dataIndex: "row_number", width: 70 },
    { title: "发生日期", dataIndex: "occurred_at", width: 120, render: (v) => v?.slice(0, 10) || "-" },
    { title: "重复检查", dataIndex: "duplicate", width: 100, render: (value) => value ? <Tag color="orange">疑似重复</Tag> : <Tag color="green">正常</Tag> },
    {
      title: "类型",
      children: [
        {
          title: "收入",
          dataIndex: "direction",
          width: 80,
          align: "center",
          render: (v) => (v === "income" ? <StatusBadge status="income" text="收入" size="small" /> : <span className="bank-direction-placeholder">-</span>),
        },
        {
          title: "支出",
          dataIndex: "direction",
          width: 80,
          align: "center",
          render: (v) => (v === "expense" ? <StatusBadge status="expense" text="支出" size="small" /> : <span className="bank-direction-placeholder">-</span>),
        },
      ],
    },
    { title: "金额", dataIndex: "amount", width: 120, align: "right", render: (v) => <MoneyDisplay value={v || 0} /> },
    { title: "备注", dataIndex: "summary", ellipsis: true },
    {
      title: "状态",
      dataIndex: "errors",
      width: 100,
      render: (errors: BankImportRowError[]) =>
        errors && errors.length > 0 ? <StatusBadge status="error" text="错误" /> : <StatusBadge status="success" text="有效" />,
    },
  ];

  return (
    <AppShell title={currentStore?.name ? `${currentStore.name} · 银行流水` : "银行流水"}>
      <Space direction="vertical" size={16} style={{ width: "100%", display: "flex" }} className="maintenance-page">
        {queryStoreId && (
          <StoreLedgerWorkspaceNav
            storeId={queryStoreId}
            storeName={currentStore?.name}
            period={queryLedgerPeriod}
            ledgerStatusLabel={
              queryLedgerPeriod
                ? ledgersByKey.get(`${queryStoreId}|${queryLedgerPeriod}`)?.status === "closed"
                  ? "已封账"
                  : "进行中"
                : undefined
            }
            activeKey="bank"
          />
        )}

        {errorMessage && <Alert type="error" message="加载失败" description={errorMessage} showIcon closable />}
        <StoreLoans storeId={queryStoreId} onChanged={async () => { await loadData(filterForm.getFieldsValue()); await loadSummary(); }} />
        <UnpaidPaymentSettlement storeId={queryStoreId ?? filterForm.getFieldValue("store_id")} onChanged={async () => { await loadData(filterForm.getFieldsValue()); await loadSummary(); }} />

        <Card
          title="银行流水列表"
          className="data-table-card maintenance-table-card"
          extra={
            <Space>
              <Button icon={<PlusOutlined />} type="primary" onClick={openCreateModal}>
                新增流水
              </Button>
              <Button icon={<UploadOutlined />} onClick={openEntryModal}>
                批量录入
              </Button>
              <Button icon={<ImportOutlined />} onClick={openImportModal}>
                导入文件
              </Button>
            </Space>
          }
          >
          <div className="bank-overview">
            <div className="bank-overview__metrics">
              <div className="bank-overview__range">
                <div className="bank-overview__range-copy">
                  <Typography.Text className="bank-overview__range-label">收支汇总日期范围（仅影响上方汇总）</Typography.Text>
                  <Typography.Text className="bank-overview__range-value">{activeRangeText}</Typography.Text>
                </div>
                <DatePicker.RangePicker
                  locale={zhCN.DatePicker}
                  allowClear={false}
                  value={summaryRange}
                  onChange={(dates) => {
                    if (!dates?.[0] || !dates?.[1]) return;
                    const nextRange: [dayjs.Dayjs, dayjs.Dayjs] = [dates[0], dates[1]];
                    setSummaryRange(nextRange);
                    void loadSummary(nextRange);
                  }}
                />
              </div>
              <div className="bank-overview__metric bank-overview__metric--income">
                <Statistic title="范围收入累计" value={summaryIncome} precision={2} prefix="¥" />
                <Typography.Text type="secondary">{transactionSummary.income_count} 笔收入流水</Typography.Text>
              </div>
              <div className="bank-overview__metric bank-overview__metric--expense">
                <Statistic title="范围支出累计" value={summaryExpense} precision={2} prefix="¥" />
                <Typography.Text type="secondary">{transactionSummary.expense_count} 笔支出流水</Typography.Text>
              </div>
              <div className="bank-overview__metric bank-overview__metric--net">
                <Statistic title="范围净流入" value={summaryNet} precision={2} prefix="¥" />
                <Typography.Text type="secondary">共 {transactionSummary.transaction_count} 笔流水</Typography.Text>
              </div>
            </div>
          </div>
          <div className="bank-balance-panel">
            <div className="bank-balance-panel__header">
              <div>
                <Typography.Text className="bank-balance-panel__title">银行余额管理</Typography.Text>
                <Typography.Text type="secondary" className="bank-balance-panel__description">
                  录入银行余额基准后，系统按之后发生的流水计算实时余额
                </Typography.Text>
              </div>
              <Space wrap>
                <Button type="primary" onClick={openBalanceCorrectionModal}>录入银行余额</Button>
                <Button onClick={() => void loadBalanceHistory()}>查看校正记录</Button>
              </Space>
            </div>
            <div className="bank-balance-panel__metrics">
              <div className="bank-overview__metric">
                <Statistic
                  title="银行余额录入基准"
                  value={bankBalance?.has_correction ? Number(bankBalance.base_balance_amount) : 0}
                  precision={2}
                  prefix="¥"
                  suffix={bankBalance?.has_correction ? undefined : "暂无基准"}
                />
                {bankBalance?.has_correction && <Typography.Text type="secondary">录入日期：{bankBalance.base_correction_date}</Typography.Text>}
              </div>
              <div className="bank-overview__metric bank-overview__metric--balance">
                <Statistic
                  title="录入日期之后计算余额"
                  value={bankBalance?.has_correction ? Number(bankBalance.balance_amount) : 0}
                  precision={2}
                  prefix="¥"
                  suffix={bankBalance?.has_correction ? undefined : "暂无基准"}
                />
                {bankBalance?.has_correction && (
                  <Typography.Text type="secondary">
                    后续收入 ¥{bankBalance.income_after_base} · 支出 ¥{bankBalance.expense_after_base}
                  </Typography.Text>
                )}
              </div>
            </div>
          </div>
          <Form
            form={filterForm}
            layout="inline"
            className="bank-filter-form"
            onFinish={(values) => void loadData(values)}
            style={{ marginBottom: 16 }}
          >
            <Form.Item name="list_occurred_range" label="流水发生日期">
              <DatePicker.RangePicker locale={zhCN.DatePicker} allowClear placeholder={["开始日期", "结束日期"]} />
            </Form.Item>
            <Form.Item name="direction">
              <Select
                allowClear
                placeholder="类型"
                style={{ width: 112 }}
                options={[
                  { label: "收入", value: "income" },
                  { label: "支出", value: "expense" },
                ]}
              />
            </Form.Item>
            <Form.Item name="special_type">
              <Select
                allowClear
                placeholder="流水属性"
                style={{ width: 128 }}
                options={[
                  { label: "普通流水", value: "normal" },
                  { label: "往来款", value: "current_account" },
                  { label: "股东分红", value: "shareholder_dividend" },
                  { label: "股东注资", value: "shareholder_capital" },
                  { label: "其他收支", value: "other_income_expense" },
                  { label: "退款", value: "counter_refund" },
                  { label: "借还款", value: "loan_repayment" },
                ]}
              />
            </Form.Item>
            <Form.Item name="match_status">
              <Select
                allowClear
                placeholder="匹配状态"
                style={{ width: 128 }}
                options={[
                  { label: "未匹配", value: "unmatched" },
                  { label: "已匹配", value: "matched" },
                ]}
              />
            </Form.Item>
            <Form.Item name="amount">
              <InputNumber min={0} precision={2} placeholder="金额" style={{ width: 140 }} />
            </Form.Item>
            <Form.Item name="counterparty_name">
              <Input allowClear placeholder="对方户名" style={{ width: 180 }} />
            </Form.Item>
            <Form.Item name="counterparty_account">
              <Input allowClear placeholder="对方账号" style={{ width: 180 }} />
            </Form.Item>
            <Form.Item>
              <Space size={8}>
                <Button type="primary" htmlType="submit" icon={<SearchOutlined />}>
                  查询
                </Button>
                <Button onClick={resetFilters}>重置</Button>
              </Space>
            </Form.Item>
          </Form>

          {focusedTransactionId ? <Alert type="info" style={{ marginBottom: 12 }} message="当前定位报表来源流水" action={<Button onClick={() => setFocusedTransactionId(undefined)}>清除定位</Button>} /> : null}
          <Space style={{ marginBottom: 12 }}>
            <Tag>按门店查询 · 不限制账期</Tag>
            <Button onClick={() => void loadData()}>刷新列表</Button>
            <Button icon={<DownloadOutlined />} loading={exporting} onClick={() => void exportTransactions()}>按筛选导出 CSV</Button>
          </Space>
          <EnterpriseTable
            rowKey="id"
            columns={columns}
            dataSource={transactions}
            loading={isLoading}
            rowSelection={{
              getCheckboxProps: (record) => ({
                disabled: Number(record.matched_amount || 0) > 0 || Boolean(record.special_type) || Boolean(record.payment_settlement_status),
                name: record.payment_settlement_status ? "实付核对占用，不能删除" : Number(record.matched_amount || 0) > 0 || record.special_type ? "已匹配，不能删除" : undefined,
              }),
            }}
            exportFileName="银行流水"
            pagination={{
              current: listPage,
              pageSize: listPageSize,
              total: listTotal,
              onChange: (page, pageSize) => void loadData(appliedFiltersRef.current, pageSize === listPageSize ? page : 1, pageSize),
              showSizeChanger: true,
              pageSizeOptions: [10, 20, 50, 100],
              showTotal: (total, range) => `${range[0]}-${range[1]} / 共 ${total} 条`,
            }}
            batchActions={[
              {
                key: "delete",
                label: "批量删除",
                danger: true,
                icon: <DeleteOutlined />,
                onExecute: handleBatchDelete,
              },
            ]}
          />
        </Card>
      </Space>

      <Modal
        title={editingTransaction ? "编辑流水" : "新增流水"}
        open={isModalOpen}
        width={720}
        onCancel={() => {
          setIsModalOpen(false);
          setEditingTransaction(null);
          setPendingSpecialTransaction(null);
          setPendingDuplicateConfirm(null);
        }}
        onOk={() => void confirmTransactionSubmit()}
        confirmLoading={isLoading}
      >
        <Form form={form} layout="vertical" onFinish={submitTransaction}>
          {transactionError && <Alert type="error" showIcon message={transactionError} style={{ marginBottom: 16 }} />}
          {queryStoreId ? (
            <Alert type="info" showIcon message={`流水归属门店：${currentStoreLedgerLabel}`} style={{ marginBottom: 16 }} />
          ) : (
            <Form.Item name="store_id" label="门店" rules={[{ required: true }]}>
              <Select disabled={Boolean(editingTransaction)} options={storeOptions} />
            </Form.Item>
          )}
          <Form.Item name="occurred_at" label="发生日期" rules={[{ required: true }]}>
            <DatePicker style={{ width: "100%" }} disabled={Boolean(editingTransaction && Number(editingTransaction.matched_amount || 0) > 0)} />
          </Form.Item>
          <Form.Item name="direction" label="类型" rules={[{ required: true }]}>
            <Select
              disabled={Boolean(editingTransaction && Number(editingTransaction.matched_amount || 0) > 0)}
              options={[
                { label: "收入", value: "income" },
                { label: "支出", value: "expense" },
              ]}
              />
          </Form.Item>
          <Form.Item name="payment_status" label="付款情况" rules={[{ required: true }]}>
            <Select options={bankPaymentStatusOptions} />
          </Form.Item>
          <Form.Item name="direct_posting_type" label="直接入账属性" extra="按发生日期所属月份入账，无需对账；修改或删除流水会同步调整报表。">
            <Select
              allowClear
              placeholder="不直接入账"
              disabled={Boolean(editingTransaction && Number(editingTransaction.matched_amount || 0) > 0)}
              options={[
                { value: "bank_interest", label: "银行结息（收入）" },
                { value: "other_income", label: "其他收入（收入，不参与匹配）" },
                { value: "bank_fee", label: "银行手续费（支出）" },
                { value: "bank_sms_fee", label: "银行短信费（支出）" },
                { value: "bank_other_expense", label: "银行其他支出" },
              ]}
              onChange={(value) => {
                if (value) form.setFieldsValue({ direction: ["bank_interest", "other_income"].includes(value) ? "income" : "expense", special_type: null });
              }}
            />
          </Form.Item>
          <Form.Item name="special_type" label="流水属性">
            <Form.Item noStyle shouldUpdate={(previous, current) => previous.special_type !== current.special_type}>
              {({ getFieldValue, setFieldsValue }) => {
                const specialType = getFieldValue("special_type");
                const disabled = Boolean(editingTransaction && Number(editingTransaction.matched_amount || 0) > 0);
                return (
                  <Space>
                    <Checkbox
                      checked={specialType === "current_account"}
                      disabled={disabled}
                      onChange={(event) => setFieldsValue({ special_type: event.target.checked ? "current_account" : null, direct_posting_type: null })}
                    >
                      往来款
                    </Checkbox>
                    <Checkbox
                      checked={specialType === "shareholder_dividend"}
                      disabled={disabled}
                      onChange={(event) => setFieldsValue({ special_type: event.target.checked ? "shareholder_dividend" : null, direct_posting_type: null })}
                    >
                      股东分红
                    </Checkbox>
                    <Checkbox
                      checked={specialType === "shareholder_capital"}
                      disabled={disabled}
                      onChange={(event) => setFieldsValue({ special_type: event.target.checked ? "shareholder_capital" : null, direct_posting_type: null })}
                    >
                      股东注资
                    </Checkbox>
                    <Checkbox
                      checked={specialType === "other_income_expense"}
                      disabled={disabled}
                      onChange={(event) => setFieldsValue({ special_type: event.target.checked ? "other_income_expense" : null, direct_posting_type: null })}
                    >
                      其他收支
                    </Checkbox>
                    <Checkbox
                      checked={specialType === "counter_refund"}
                      disabled={disabled}
                      onChange={(event) => setFieldsValue({ special_type: event.target.checked ? "counter_refund" : null, direct_posting_type: null })}
                    >
                      退款
                    </Checkbox>
                    <Checkbox
                      checked={specialType === "loan_repayment"}
                      disabled={disabled}
                      onChange={(event) => setFieldsValue({ special_type: event.target.checked ? "loan_repayment" : null, direct_posting_type: null })}
                    >
                      借还款
                    </Checkbox>
                  </Space>
                );
              }}
            </Form.Item>
          </Form.Item>
          <Form.Item name="counterparty_name" label="对方户名" rules={[{ required: true, message: "请填写对方户名" }]}>
            <Input disabled={Boolean(editingTransaction && Number(editingTransaction.matched_amount || 0) > 0)} />
          </Form.Item>
          <Form.Item name="counterparty_account" label="对方账号">
            <Input disabled={Boolean(editingTransaction && Number(editingTransaction.matched_amount || 0) > 0)} />
          </Form.Item>
          <Form.Item name="amount" label="金额" rules={[{ required: true }]}>
            <Input
              disabled={Boolean(editingTransaction && Number(editingTransaction.matched_amount || 0) > 0)}
              onPaste={(event) => {
                const text = event.clipboardData.getData("text");
                if (!handleSingleAmountPaste(text, (amount) => form.setFieldValue("amount", amount))) return;
                event.preventDefault();
              }}
            />
          </Form.Item>
          <Form.Item name="summary" label="备注">
            <Input disabled={Boolean(editingTransaction && Number(editingTransaction.matched_amount || 0) > 0)} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="发现重复流水"
        width={1100}
        open={Boolean(pendingDuplicateConfirm)}
        okText={pendingDuplicateConfirm?.okText ?? "仍然导入"}
        cancelText="取消"
        onCancel={() => setPendingDuplicateConfirm(null)}
        onOk={() => {
          const onConfirm = pendingDuplicateConfirm?.onConfirm;
          setPendingDuplicateConfirm(null);
          onConfirm?.();
        }}
      >
        <div>{pendingDuplicateConfirm?.content}</div>
      </Modal>

      <Modal
        title="录入银行余额"
        open={isBalanceCorrectionModalOpen}
        onCancel={() => setIsBalanceCorrectionModalOpen(false)}
        onOk={() => void balanceForm.submit()}
        okText="下一步"
        destroyOnClose
      >
        <Form form={balanceForm} layout="vertical" onFinish={submitBalanceCorrection}>
          <Form.Item label="校正日期" name="correction_date" rules={[{ required: true, message: "请选择校正日期" }]}>
            <DatePicker style={{ width: "100%" }} allowClear={false} />
          </Form.Item>
          <Form.Item
            label="银行余额"
            name="balance_amount"
            rules={[{ required: true, message: "请输入银行余额" }]}
            extra="校正日期当天的流水不参与计算，从次日开始累计收入和支出。"
          >
            <Input
              prefix="¥"
              onPaste={(event) => {
                const text = event.clipboardData.getData("text");
                if (!handleSingleAmountPaste(text, (amount) => balanceForm.setFieldValue("balance_amount", amount))) return;
                event.preventDefault();
              }}
            />
          </Form.Item>
          <Form.Item label="备注" name="remark" rules={[{ required: true, whitespace: true, message: "请填写备注" }]}>
            <Input.TextArea rows={4} maxLength={500} showCount placeholder="请说明本次余额校正原因" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="再次确认金额"
        open={isBalanceConfirmModalOpen}
        onCancel={() => {
          setIsBalanceConfirmModalOpen(false);
          setPendingBalanceCorrection(null);
        }}
        onOk={() => void confirmBalanceCorrection()}
        okText="确认金额"
      >
        <Typography.Paragraph>
          将以 <Typography.Text strong>{pendingBalanceCorrection?.correction_date?.format("YYYY-MM-DD")}</Typography.Text> 的银行余额 <Typography.Text strong>¥{pendingBalanceCorrection?.balance_amount}</Typography.Text> 作为新的计算基准。
        </Typography.Paragraph>
        <Typography.Text type="secondary">保存后会保留本次校正记录，历史记录不能删除。</Typography.Text>
      </Modal>

      <Modal
        title="输入密码保存"
        open={isBalancePasswordModalOpen}
        onCancel={() => {
          setIsBalancePasswordModalOpen(false);
          setPendingBalanceCorrection(null);
          setBalancePassword("");
        }}
        onOk={() => void saveBalanceCorrection()}
        okText="确认保存"
        confirmLoading={isBalanceSaving}
        okButtonProps={{ disabled: !balancePassword.trim() }}
      >
        <Input.Password
          autoFocus
          value={balancePassword}
          placeholder="请输入当前用户密码"
          onChange={(event) => setBalancePassword(event.target.value)}
          onPressEnter={() => void saveBalanceCorrection()}
        />
      </Modal>

      <Modal title="删除余额校正记录" open={!!deletingCorrection} confirmLoading={correctionDeleting} okButtonProps={{ danger: true }} onCancel={() => !correctionDeleting && setDeletingCorrection(null)} onOk={async () => {
        if (!deletingCorrection || correctionDeleting) return;
        if (!correctionDeleteReason.trim() || !correctionDeletePassword) { message.warning("请填写删除原因和密码"); return; }
        setCorrectionDeleting(true);
        try {
          await apiClient.request(`/api/bank-balance/corrections/${deletingCorrection.id}`, { method: "DELETE", body: JSON.stringify({ reason: correctionDeleteReason, password: correctionDeletePassword }) });
          setDeletingCorrection(null); setCorrectionDeletePassword("");
          await loadBalanceHistory(); await loadData(filterForm.getFieldsValue());
          message.success("校正记录已失效，余额已按有效基准重新计算");
        } catch (error) { message.error(error instanceof Error ? error.message : "删除失败"); }
        finally { setCorrectionDeleting(false); }
      }}>
        <Alert type="warning" showIcon message="删除最新校正后，将回退至上一条有效基准；没有有效记录时显示暂无基准。" />
        <Typography.Paragraph>{deletingCorrection?.correction_date} · {deletingCorrection?.balance_amount}</Typography.Paragraph>
        <Input.TextArea disabled={correctionDeleting} placeholder="删除原因" value={correctionDeleteReason} onChange={e => setCorrectionDeleteReason(e.target.value)} maxLength={500} />
        <Input.Password disabled={correctionDeleting} placeholder="当前账号密码" value={correctionDeletePassword} onChange={e => setCorrectionDeletePassword(e.target.value)} />
      </Modal>

      <Modal
        title="银行余额校正记录"
        open={isBalanceHistoryModalOpen}
        onCancel={() => setIsBalanceHistoryModalOpen(false)}
        footer={null}
        width={800}
      >
        <Table
          rowKey="id"
          size="small"
          pagination={{ pageSize: 10 }}
          dataSource={balanceCorrections}
          columns={[
            { title: "校正日期", dataIndex: "correction_date", width: 130 },
            { title: "操作", render: (_, row) => <Button danger size="small" onClick={() => { setDeletingCorrection(row); setCorrectionDeleteReason(""); setCorrectionDeletePassword(""); }}>删除</Button> },
            { title: "银行余额", dataIndex: "balance_amount", width: 150, render: (value: string) => <MoneyDisplay value={Number(value)} /> },
            { title: "备注", dataIndex: "remark", ellipsis: true },
            { title: "录入人", dataIndex: "created_by", width: 140 },
            { title: "录入时间", dataIndex: "created_at", width: 180, render: (value: string) => dayjs(value).format("YYYY-MM-DD HH:mm") },
          ]}
        />
      </Modal>

      <Modal
        title="确认流水属性"
        open={Boolean(pendingSpecialTransaction)}
        onCancel={() => setPendingSpecialTransaction(null)}
        onOk={() => void confirmPendingSpecialTransaction()}
        confirmLoading={isLoading}
        okText="确认保存"
        cancelText="取消"
      >
        <Typography.Paragraph>
          该笔流水将标记为{bankSpecialTypeLabel(pendingSpecialTransaction?.values.special_type)}，保存后不会进入审批单对账或收入对账。
        </Typography.Paragraph>
        <Typography.Text>是否继续保存？</Typography.Text>
      </Modal>

      <Modal
        title="批量录入流水"
        open={isEntryModalOpen}
        destroyOnClose
        maskClosable={false}
        keyboard={false}
        onCancel={() => {
          setIsEntryModalOpen(false);
          setEntryRows(createBankEntryRows(10));
          setEntryValidationErrors([]);
        }}
        onOk={() => void confirmEntryBatch()}
        confirmLoading={isLoading}
        width={900}
        okText="确认录入"
      >
        <Form form={entryForm} layout="vertical" onFinish={submitEntryBatch}>
          {queryStoreId ? (
            <Alert type="info" showIcon message={`流水归属门店：${currentStoreLedgerLabel}，按每行发生日期记录流水`} style={{ marginBottom: 16 }} />
          ) : (
            <Form.Item name="store_id" label="门店" rules={[{ required: true }]}>
              <Select options={storeOptions} placeholder="请选择门店" />
            </Form.Item>
          )}
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <Space wrap>
              <Button onClick={pasteFromClipboard}>读取剪贴板</Button>
              <Button onClick={() => setEntryRows(createBankEntryRows(10))}>清空</Button>
              <Button onClick={() => setEntryRows([...entryRows, ...createBankEntryRows(5)])}>增加 5 行</Button>
            </Space>
            <Table
              rowKey="key"
              size="small"
              pagination={false}
              dataSource={entryRows}
              columns={entryColumns}
              scroll={{ x: 1200, y: 480 }}
              summary={() => (
                <Table.Summary fixed>
                  <Table.Summary.Row>
                    <Table.Summary.Cell index={0}>
                      <Typography.Text strong>合计</Typography.Text>
                    </Table.Summary.Cell>
                    <Table.Summary.Cell index={1}>
                      <div style={{ textAlign: "right" }}>
                        <MoneyDisplay value={entryBatchTotals.income} />
                      </div>
                    </Table.Summary.Cell>
                    <Table.Summary.Cell index={2}>
                      <div style={{ textAlign: "right" }}>
                        <MoneyDisplay value={entryBatchTotals.expense} />
                      </div>
                    </Table.Summary.Cell>
                    <Table.Summary.Cell index={3} />
                    <Table.Summary.Cell index={4} />
                    <Table.Summary.Cell index={5} />
                    <Table.Summary.Cell index={6} />
                    <Table.Summary.Cell index={7} />
                  </Table.Summary.Row>
                </Table.Summary>
              )}
            />
            {entryValidationErrors.length > 0 && (
              <Alert
                type="error"
                showIcon
                message="请先修正以下流水"
                description={
                  <Space direction="vertical" size={2}>
                    {entryValidationErrors.map((error) => <Typography.Text key={error}>{error}</Typography.Text>)}
                  </Space>
                }
              />
            )}
            <Typography.Text type="secondary">可以从 Excel 复制整块数据后粘贴。格式：发生日期 | 收入 | 支出 | 对方户名 | 对方账号 | 备注 | 流水号（可选），导入模板同样保持这个顺序。</Typography.Text>
          </Space>
        </Form>
      </Modal>

      <Modal
        title="导入银行流水"
        open={isImportModalOpen}
        destroyOnClose
        onCancel={() => {
          setIsImportModalOpen(false);
          setImportPreview(null);
        }}
        footer={
          importPreview ? (
            <Space>
              <Button onClick={() => setIsImportModalOpen(false)}>取消</Button>
              <Button type="primary" loading={isLoading} onClick={() => void confirmImport()}>
                {importPreview.duplicate_count > 0
                  ? `确认导入 (${importPreview.valid_count + importPreview.duplicate_count} 条，含重复)`
                  : `确认导入 (${importPreview.valid_count} 条)`}
              </Button>
            </Space>
          ) : null
        }
        width={1000}
      >
        <Form form={importForm} layout="vertical">
          <Tabs
            items={[
              {
                key: "step1",
                label: "1. 选择门店和文件",
                children: (
                  <Space direction="vertical" style={{ width: "100%" }}>
                    {queryStoreId ? (
                      <Alert type="info" showIcon message={`流水归属门店：${currentStoreLedgerLabel}`} />
                    ) : (
                      <Form.Item name="store_id" label="门店" rules={[{ required: true }]}>
                        <Select options={storeOptions} />
                      </Form.Item>
                    )}
                      <Form.Item label="上传文件">
                        <Space>
                        <Upload
                          maxCount={1}
                          fileList={uploadFileList}
                          beforeUpload={() => false}
                          onChange={({ fileList }) => {
                            setUploadFileList(fileList.slice(-1));
                            setImportPreview(null);
                          }}
                        >
                          <Button icon={<UploadOutlined />}>选择文件</Button>
                        </Upload>
                        <Button type="primary" loading={isLoading} onClick={previewImport}>
                          预览
                        </Button>
                        <Button icon={<DownloadOutlined />} onClick={downloadImportTemplate}>
                          下载模板
                        </Button>
                      </Space>
                    </Form.Item>
                  </Space>
                ),
              },
            ]}
          />
        </Form>
        {importPreview && (
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <Alert
              type={importPreview.error_count > 0 || importPreview.duplicate_count > 0 ? "warning" : "success"}
              showIcon
              message={`有效 ${importPreview.valid_count} 条，重复 ${importPreview.duplicate_count} 条，错误 ${importPreview.error_count} 条`}
              description={importPreview.duplicate_count > 0 ? "确认导入时会再次提示；确认后将保留重复流水。" : "导入预览和批量录入使用同一套收入/支出字段。"}
            />
            <Table
              rowKey="row_number"
              size="small"
              columns={previewColumns}
              dataSource={importPreview.preview_rows}
              pagination={{ pageSize: 10 }}
              scroll={{ x: 900 }}
            />
          </Space>
        )}
      </Modal>
    </AppShell>
  );
}
