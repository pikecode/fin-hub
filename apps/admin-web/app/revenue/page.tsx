"use client";

import { Button, Card, Checkbox, Form, Input, Modal, Select, Space, Statistic, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import customParseFormat from "dayjs/plugin/customParseFormat";
import dayjs from "dayjs";
import { EditOutlined, PlusOutlined } from "@ant-design/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Ledger, Page, RevenueBankMatch, RevenueChannel, RevenueChannelCreate, RevenueRecord, Store } from "@fin-hub/shared-types";
import { AppShell } from "../components/AppShell";
import { confirmLeaveIfNeeded, setConfirmLeaveMessage } from "../components/navigationGuard";
import { MoneyDisplay } from "../components/MoneyDisplay";
import { StoreLedgerWorkspaceNav } from "../components/StoreLedgerWorkspaceNav";
import { apiClient } from "../lib/api";
import { getLedgers, getStores } from "../lib/referenceData";
import { useClientSearchParams } from "../lib/searchParams";

dayjs.extend(customParseFormat);

interface RevenueFilterValues {
  store_id?: string;
  ledger_period?: string;
  channel?: string;
}

interface RevenueChannelFormValues extends RevenueChannelCreate {
  store_ids: string[];
}

type RevenueEntryField = "revenue_date" | "gross_amount" | "net_amount" | "remark";

interface RevenueEntryRow {
  key: string;
  id?: string;
  revenue_date: string;
  gross_amount: string;
  net_amount: string;
  remark: string;
  matchStatus: "unmatched" | "pending" | "matched";
}

const revenueEntryFields: RevenueEntryField[] = ["revenue_date", "gross_amount", "net_amount", "remark"];
const revenueEntryHeaders: Record<RevenueEntryField, string> = {
  revenue_date: "日期",
  gross_amount: "经营收入",
  net_amount: "实收金额",
  remark: "备注",
};

function createRevenueEntryRows(period: string, filledWithZero = false): RevenueEntryRow[] {
  const month = dayjs(`${period}-01`);
  const days = month.isValid() ? month.daysInMonth() : dayjs().daysInMonth();
  const base = month.isValid() ? month : dayjs().startOf("month");
  return Array.from({ length: days }, (_, index): RevenueEntryRow => ({
    key: `revenue-entry-${base.format("YYYY-MM")}-${index + 1}`,
    revenue_date: base.date(index + 1).format("YYYY-MM-DD"),
    gross_amount: filledWithZero ? "0" : "",
    net_amount: filledWithZero ? "0" : "",
    remark: "",
    matchStatus: "unmatched",
  }));
}

function isRevenueEntryRowEmpty(row: RevenueEntryRow) {
  return !row.gross_amount.trim() && !row.net_amount.trim();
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

function parseRevenueEntryRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const source = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  // A column copied from a spreadsheet can contain thousands separators but no tabs.
  // Only treat commas as CSV separators when the rows are not single amounts.
  const headerWords = Object.values(revenueEntryHeaders).concat(["收入日期", "收入", "金额", "营业额", "流水", "手续费"]);
  const lines = source.split("\n").map(normalizePastedCell).filter(Boolean);
  const amountLines = lines.filter((line, index) => index !== 0 || !headerWords.includes(line));
  const isAmountColumn = amountLines.length > 0 && amountLines.every((line) =>
    /^[￥¥]?\s*[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(line)
      || /^\([￥¥]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\)$/.test(line),
  );
  const delimiter = source.includes("\t") ? "\t" : isAmountColumn ? null : ",";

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
      if (row.some((item) => item.trim())) rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += char;
  }

  row.push(normalizePastedCell(cell));
  if (row.some((item) => item.trim())) rows.push(row);
  if (!rows.length) return [];
  const firstCells = rows[0].map((cell) => normalizePastedCell(cell));
  const hasHeader = firstCells.some((cell) => headerWords.includes(cell));
  return hasHeader ? rows.slice(1) : rows;
}

function parseEntryDate(value: string) {
  const text = normalizePastedCell(value);
  if (!text) return null;
  const formats = ["YYYY-MM-DD", "YYYY/MM/DD", "YYYY年MM月DD日", "YYYY-MM-DD HH:mm:ss", "YYYY/MM/DD HH:mm:ss"];
  const parsed = dayjs(text, formats, true);
  if (parsed.isValid()) return parsed;
  const fallback = dayjs(text);
  return fallback.isValid() ? fallback : null;
}

function revenueMatchStatusText(status: RevenueEntryRow["matchStatus"]) {
  if (status === "matched") return "已匹配";
  if (status === "pending") return "匹配中";
  return "未匹配";
}

function revenueMatchStatusColor(status: RevenueEntryRow["matchStatus"]) {
  if (status === "matched") return "success";
  if (status === "pending") return "processing";
  return "default";
}

function isActiveRevenueMatch(match: RevenueBankMatch) {
  return match.status !== "rejected";
}

function isRevenueRecordMatched(record: RevenueRecord, matches: RevenueBankMatch[]) {
  return matches.some(
    (match) =>
      isActiveRevenueMatch(match) &&
      (match.revenue_record_ids?.includes(record.id) ||
        (!match.revenue_record_ids?.length &&
          match.channel === record.channel &&
          match.revenue_start_date <= record.revenue_date &&
          match.revenue_end_date >= record.revenue_date)),
  );
}

function defaultLedgerPeriod() {
  return dayjs().subtract(1, "month").format("YYYY-MM");
}

export default function RevenuePage() {
  const searchParams = useClientSearchParams();
  const queryStoreId = searchParams.get("store_id") ?? undefined;
  const queryLedgerPeriod = searchParams.get("ledger_period") ?? undefined;
  const queryChannel = searchParams.get("channel") ?? undefined;
  const [stores, setStores] = useState<Store[]>([]);
  const [ledgers, setLedgers] = useState<Ledger[]>([]);
  const [channels, setChannels] = useState<RevenueChannel[]>([]);
  const [records, setRecords] = useState<RevenueRecord[]>([]);
  const [revenueMatches, setRevenueMatches] = useState<RevenueBankMatch[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedChannel, setSelectedChannel] = useState<string | undefined>(queryChannel);
  const [isEditing, setIsEditing] = useState(false);
  const [isChannelModalOpen, setIsChannelModalOpen] = useState(false);
  const [batchEditRows, setBatchEditRows] = useState<RevenueEntryRow[]>([]);
  const [isBatchEditDirty, setIsBatchEditDirty] = useState(false);
  const [focusedEntryCell, setFocusedEntryCell] = useState<{ rowIndex: number; field: RevenueEntryField }>({ rowIndex: 0, field: "gross_amount" });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [filterForm] = Form.useForm<RevenueFilterValues>();
  const [channelForm] = Form.useForm<RevenueChannelFormValues>();
  const watchedLedgerPeriod = Form.useWatch("ledger_period", filterForm);
  const loadRequestIdRef = useRef(0);
  const entryChannelRef = useRef<string | null>(null);

  const storesById = useMemo(() => new Map(stores.map((store) => [store.id, store])), [stores]);
  const ledgersByKey = useMemo(
    () => new Map(ledgers.map((ledger) => [`${ledger.store_id}|${ledger.period}`, ledger])),
    [ledgers],
  );
  const fallbackLedgerPeriod = useMemo(() => defaultLedgerPeriod(), []);
  const activeLedgerPeriod = queryLedgerPeriod ?? watchedLedgerPeriod ?? fallbackLedgerPeriod;
  const activeLedger = queryStoreId ? ledgersByKey.get(`${queryStoreId}|${activeLedgerPeriod}`) : undefined;
  const ledgerPeriodOptions = useMemo(() => {
    const periods = new Set(ledgers.map((ledger) => ledger.period));
    if (activeLedgerPeriod) periods.add(activeLedgerPeriod);
    return Array.from(periods)
      .sort()
      .reverse()
      .map((period) => ({ label: period, value: period }));
  }, [activeLedgerPeriod, ledgers]);
  const currentStore = queryStoreId ? storesById.get(queryStoreId) : undefined;
  const channelSummaries = useMemo(() => {
    type Summary = {
      key: string;
      channel: RevenueChannel | null;
      name: string;
      grossAmount: number;
      netAmount: number;
      feeAmount: number;
      recordCount: number;
      dayCount: number;
    };

    const summaryMap = new Map<string, Summary>();
    function ensureSummary(name: string) {
      let summary = summaryMap.get(name);
      if (!summary) {
        summary = {
          key: name,
          channel: null,
          name,
          grossAmount: 0,
          netAmount: 0,
          feeAmount: 0,
          recordCount: 0,
          dayCount: 0,
        };
        summaryMap.set(name, summary);
      }
      return summary;
    }

    channels.forEach((channel) => {
      ensureSummary(channel.name).channel = channel;
    });
    records.forEach((record) => {
      const summary = ensureSummary(record.channel);
      summary.grossAmount += Number(record.gross_amount || 0);
      summary.netAmount += Number(record.net_amount || 0);
      summary.feeAmount += Number(record.fee_amount || 0);
      summary.recordCount += 1;
      summary.dayCount += 1;
    });

    const dayCountMap = new Map<string, Set<string>>();
    records.forEach((record) => {
      const days = dayCountMap.get(record.channel) ?? new Set<string>();
      days.add(record.revenue_date);
      dayCountMap.set(record.channel, days);
    });

    return Array.from(summaryMap.values())
      .map((summary) => ({
        ...summary,
        dayCount: dayCountMap.get(summary.name)?.size ?? summary.dayCount,
      }))
      .sort((left, right) => {
        const leftSort = left.channel?.sort_order ?? Number.MAX_SAFE_INTEGER;
        const rightSort = right.channel?.sort_order ?? Number.MAX_SAFE_INTEGER;
        return leftSort - rightSort || left.name.localeCompare(right.name);
      });
  }, [channels, records]);
  const recordChannelNames = useMemo(() => new Set(records.map((record) => record.channel)), [records]);
  const monthlyTotals = useMemo(() => batchEditRows.reduce((total, row) => {
    if (isRevenueEntryRowEmpty(row)) return total;
    const gross = Number(row.gross_amount || 0);
    const net = Number(row.net_amount || row.gross_amount || 0);
    if (!Number.isFinite(gross) || !Number.isFinite(net)) return total;
    return {
      grossCents: total.grossCents + Math.round(gross * 100),
      netCents: total.netCents + Math.round(net * 100),
      feeCents: total.feeCents + Math.round(Number(calculateFee(gross, net)) * 100),
    };
  }, { grossCents: 0, netCents: 0, feeCents: 0 }), [batchEditRows]);

  const batchEditColumns = useMemo(() => buildEntryColumns(batchEditRows, setBatchEditRows, isEditing), [batchEditRows, focusedEntryCell, isEditing]);
  const hasUnsavedBatchEdit = isEditing && isBatchEditDirty;

  function confirmUnsavedBatchEdit() {
    return !hasUnsavedBatchEdit || confirmLeaveIfNeeded();
  }

  async function loadChannels(storeId?: string) {
    const page = await apiClient.revenueChannels.list(
      `?page_size=500${storeId ? `&store_id=${encodeURIComponent(storeId)}` : ""}`,
    );
    setChannels(page.items);
  }

  function calculateFee(grossAmount?: string | number | null, netAmount?: string | number | null) {
    const gross = Number(grossAmount ?? 0);
    const net = Number(netAmount ?? 0);
    if (!Number.isFinite(gross) || !Number.isFinite(net)) return "0.00";
    return Math.max(gross - net, 0).toFixed(2);
  }

  function calculateFeeRate(grossAmount?: string | number | null, feeAmount?: string | number | null) {
    const gross = Number(grossAmount ?? 0);
    const fee = Number(feeAmount ?? 0);
    if (!Number.isFinite(gross) || gross <= 0 || !Number.isFinite(fee)) return "0.00%";
    return `${((fee / gross) * 100).toFixed(2)}%`;
  }

  function buildFilterParams(values?: RevenueFilterValues) {
    const params = new URLSearchParams({ page_size: "500" });
    const storeId = values?.store_id ?? queryStoreId;
    const ledgerPeriod = values?.ledger_period ?? queryLedgerPeriod ?? fallbackLedgerPeriod;
    if (storeId) params.set("store_id", storeId);
    if (ledgerPeriod) params.set("ledger_period", ledgerPeriod);
    return `?${params.toString()}`;
  }

  function getActiveFilters(): RevenueFilterValues {
    const formValues = filterForm.getFieldsValue();
    return {
      store_id: queryStoreId ?? formValues.store_id,
      ledger_period: queryLedgerPeriod ?? formValues.ledger_period ?? fallbackLedgerPeriod,
    };
  }

  function buildRowsFromRecords(
    baseRows: RevenueEntryRow[],
    channelRecords: RevenueRecord[],
    channelMatches: RevenueBankMatch[],
  ) {
    const recordByDate = new Map(channelRecords.map((record) => [record.revenue_date, record]));
    const matchStatusByRecordId = new Map<string, RevenueEntryRow["matchStatus"]>();
    channelRecords.forEach((record) => {
      const recordMatches = channelMatches.filter((match) =>
        isActiveRevenueMatch(match) &&
        (match.revenue_record_ids?.includes(record.id) ||
          (!match.revenue_record_ids?.length &&
            match.channel === record.channel &&
            match.revenue_start_date <= record.revenue_date &&
            match.revenue_end_date >= record.revenue_date)),
      );
      if (recordMatches.some((match) => match.status === "confirmed")) {
        matchStatusByRecordId.set(record.id, "matched");
      } else if (recordMatches.length) {
        matchStatusByRecordId.set(record.id, "pending");
      }
    });
    return baseRows.map((row) => {
      const record = recordByDate.get(row.revenue_date);
      return record
        ? {
            key: record.id,
            id: record.id,
            revenue_date: record.revenue_date,
            gross_amount: String(record.gross_amount),
            net_amount: String(record.net_amount),
            remark: record.remark ?? "",
            matchStatus: matchStatusByRecordId.get(record.id) ?? (isRevenueRecordMatched(record, channelMatches) ? "matched" : "unmatched"),
          } satisfies RevenueEntryRow
        : row;
    });
  }

  useEffect(() => {
    void (async () => {
      const [storesRes, ledgersRes, channelsRes] = await Promise.all([
        getStores(),
        getLedgers(),
        apiClient.revenueChannels.list(`?page_size=500${queryStoreId ? `&store_id=${encodeURIComponent(queryStoreId)}` : ""}`),
      ]);
      setStores(storesRes);
      setLedgers(ledgersRes);
      setChannels(channelsRes.items);
    })();
  }, []);

  useEffect(() => {
    void loadChannels(queryStoreId);
  }, [queryStoreId]);

  useEffect(() => {
    setSelectedChannel(queryChannel);
  }, [queryChannel]);

  useEffect(() => {
    if (entryChannelRef.current === selectedChannel) return;
    setIsEditing(false);
  }, [selectedChannel]);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isEditing || !isBatchEditDirty) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isEditing, isBatchEditDirty]);

  useEffect(() => {
    setConfirmLeaveMessage(hasUnsavedBatchEdit ? "营业收入有未保存修改，确定离开吗？" : null);
    return () => setConfirmLeaveMessage(null);
  }, [hasUnsavedBatchEdit]);

  useEffect(() => {
    if (!channels.length) {
      setSelectedChannel(undefined);
      return;
    }
    if (selectedChannel && (channels.some((channel) => channel.name === selectedChannel) || recordChannelNames.has(selectedChannel))) return;
    const defaultChannel = channels.find((channel) => channel.status === "active") ?? channels[0];
    setSelectedChannel(defaultChannel?.name);
  }, [channels, recordChannelNames, selectedChannel]);

  useEffect(() => {
    if (!selectedChannel) return;
    void loadRecords(getActiveFilters(), selectedChannel);
  }, [selectedChannel, queryStoreId, queryLedgerPeriod]);

  async function loadRecords(filters: RevenueFilterValues, channel?: string) {
    const requestId = ++loadRequestIdRef.current;
    setIsLoading(true);
    setErrorMessage(null);
    const period = filters.ledger_period ?? queryLedgerPeriod ?? fallbackLedgerPeriod;
    filterForm.setFieldsValue({
      store_id: filters.store_id,
      ledger_period: period,
    });
    async function loadComplete<T>(read: (query: string) => Promise<Page<T>>, query: string) {
      const params = new URLSearchParams(query.replace(/^\?/, ""));
      const items: T[] = [];
      for (let page = 1; ; page++) {
        params.set("page", String(page));
        const result = await read(`?${params}`);
        items.push(...result.items);
        if (items.length >= result.total) return { ...result, items };
        if (!result.items.length) throw new Error("收入数据分页不完整，请刷新重试");
        if (requestId !== loadRequestIdRef.current) return { ...result, items };
      }
    }
    try {
      const [recordsRes, revenueMatchesRes] = await Promise.all([
        loadComplete<RevenueRecord>(query => apiClient.revenueRecords.list(query), buildFilterParams(filters)),
        loadComplete<RevenueBankMatch>(query => apiClient.matches.listRevenue(query),
          (() => {
            const params = new URLSearchParams({ page_size: "500" });
            const storeId = filters.store_id ?? queryStoreId;
            if (storeId) params.set("store_id", storeId);
            params.set("revenue_start", dayjs(`${period}-01`).startOf("month").format("YYYY-MM-DD"));
            params.set("revenue_end", dayjs(`${period}-01`).endOf("month").format("YYYY-MM-DD"));
            return `?${params.toString()}`;
          })(),
        ),
      ]);
      if (requestId === loadRequestIdRef.current) {
        setRecords(recordsRes.items);
        setRevenueMatches(revenueMatchesRes.items);
        if (channel) {
          const channelRecords = recordsRes.items.filter((record) => record.channel === channel);
          setBatchEditRows(buildRowsFromRecords(createRevenueEntryRows(period, false), channelRecords, revenueMatchesRes.items));
          setIsBatchEditDirty(false);
          setIsEditing(entryChannelRef.current === channel);
          if (entryChannelRef.current === channel) entryChannelRef.current = null;
        } else {
          setBatchEditRows([]);
          setIsBatchEditDirty(false);
        }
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

  async function submitBatchEdit() {
    const filterValues = filterForm.getFieldsValue();
    const storeId = queryStoreId ?? filterValues.store_id;
    const period = queryLedgerPeriod ?? filterValues.ledger_period ?? fallbackLedgerPeriod;
    const channel = selectedChannel;
    if (!storeId || !period || !channel) {
      message.warning("请填写门店、账期和收入渠道");
      return;
    }
    const nonEmptyRows = batchEditRows.filter((row) => !isRevenueEntryRowEmpty(row));
    setIsLoading(true);
    try {
      let updatedCount = 0;
      let createdCount = 0;
      let deletedCount = 0;
      const failedRows: string[] = [];
      const channelRecords = records.filter((record) => record.channel === channel);
      const existingRecordsByDate = new Map(channelRecords.map((record) => [record.revenue_date, record]));

      for (const row of nonEmptyRows) {
        const existingRecord = existingRecordsByDate.get(row.revenue_date);
        const grossAmount = normalizePastedAmount(row.gross_amount);
        const netAmount = normalizePastedAmount(row.net_amount) || grossAmount;
        if (!grossAmount && !netAmount) continue;
        const payload = {
          store_id: storeId,
          ledger_period: period,
          revenue_date: row.revenue_date,
          channel,
          gross_amount: grossAmount || "0",
          net_amount: netAmount || "0",
          fee_amount: calculateFee(grossAmount, netAmount || grossAmount),
          remark: normalizePastedCell(row.remark) || null,
        };
        try {
          if (existingRecord) {
            await apiClient.revenueRecords.update(existingRecord.id, payload);
            updatedCount += 1;
          } else {
            await apiClient.revenueRecords.create(payload);
            createdCount += 1;
          }
        } catch (error) {
          failedRows.push(`${row.revenue_date}：${error instanceof Error ? error.message : "保存失败"}`);
        }
      }
      for (const record of channelRecords) {
        const row = batchEditRows.find((item) => item.revenue_date === record.revenue_date);
        if (!row || !isRevenueEntryRowEmpty(row)) continue;
        try {
          await apiClient.revenueRecords.delete(record.id);
          deletedCount += 1;
        } catch (error) {
          failedRows.push(`${record.revenue_date}：${error instanceof Error ? error.message : "删除失败"}`);
        }
      }
      if (updatedCount || createdCount || deletedCount) {
        message.success(`批量编辑完成，更新 ${updatedCount} 条，新增 ${createdCount} 条，删除 ${deletedCount} 条`);
      }
      if (failedRows.length) {
        setErrorMessage(`部分收入未保存：${failedRows.slice(0, 5).join("；")}`);
        await loadRecords(getActiveFilters(), selectedChannel);
        setIsBatchEditDirty(false);
        return;
      }
      await loadRecords(getActiveFilters(), selectedChannel);
      setIsBatchEditDirty(false);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "批量编辑失败");
    } finally {
      setIsLoading(false);
    }
  }

  function openChannelModal() {
    channelForm.resetFields();
    channelForm.setFieldsValue({
      scope_mode: queryStoreId ? "selected_stores" : "all_stores",
      store_ids: queryStoreId ? [queryStoreId] : [],
      requires_bank_match: true,
    });
    setIsChannelModalOpen(true);
  }

  async function submitChannel(values: RevenueChannelFormValues) {
    const name = values.name.trim();
    if (!name) return;

    setIsLoading(true);
    try {
      const sortOrder = Math.max(0, ...channels.map((channel) => channel.sort_order)) + 10;
      const created = await apiClient.revenueChannels.create({
        name,
        sort_order: sortOrder,
        requires_bank_match: values.requires_bank_match ?? true,
        scope_mode: values.scope_mode ?? (queryStoreId ? "selected_stores" : "all_stores"),
        store_ids:
          values.scope_mode === "selected_stores"
            ? values.store_ids?.length
              ? values.store_ids
              : queryStoreId
                ? [queryStoreId]
                : []
            : [],
      });
      setChannels((currentChannels) =>
        [...currentChannels, created].sort(
          (left, right) => left.sort_order - right.sort_order || left.name.localeCompare(right.name),
        ),
      );
      setSelectedChannel(created.name);
      setIsChannelModalOpen(false);
      channelForm.resetFields();
      message.success("渠道已添加");
    } catch (error) {
      message.error(error instanceof Error ? error.message : "添加渠道失败");
    } finally {
      setIsLoading(false);
    }
  }

  function resetBatchEditRows() {
    const period = queryLedgerPeriod ?? filterForm.getFieldValue("ledger_period") ?? fallbackLedgerPeriod;
    const channelRecords = records.filter((record) => record.channel === selectedChannel);
    setBatchEditRows(buildRowsFromRecords(createRevenueEntryRows(period, false), channelRecords, revenueMatches));
    setIsBatchEditDirty(false);
  }

  function clearBatchEditRows() {
    const period = queryLedgerPeriod ?? filterForm.getFieldValue("ledger_period") ?? fallbackLedgerPeriod;
    setBatchEditRows(createRevenueEntryRows(period, false));
    setIsBatchEditDirty(true);
    setIsEditing(true);
  }

  function startChannelEntry(channelName: string) {
    if (channelName !== selectedChannel && !confirmUnsavedBatchEdit()) return;
    entryChannelRef.current = channelName;
    setSelectedChannel(channelName);
    if (selectedChannel === channelName) {
      entryChannelRef.current = null;
      setIsEditing(true);
    }
  }

  function buildEntryColumns(
    rows: RevenueEntryRow[],
    setRows: (rows: RevenueEntryRow[]) => void,
    editing: boolean,
  ): ColumnsType<RevenueEntryRow> {
    const editableColumns: ColumnsType<RevenueEntryRow> = revenueEntryFields.map((field) => ({
      title: revenueEntryHeaders[field],
      dataIndex: field,
      width: field === "revenue_date" ? 104 : field === "remark" ? 160 : 110,
      render: (value: string, record, index: number) => {
        if (!editing) {
          if (field === "revenue_date") return <Typography.Text>{value}</Typography.Text>;
          if (field === "remark") return <Typography.Text type={value ? undefined : "secondary"}>{value || "-"}</Typography.Text>;
          return <MoneyDisplay value={Number(value || 0)} />;
        }
        return (
          <Input
            value={value}
            size="small"
            variant="borderless"
            onPaste={(event) => {
              const text = event.clipboardData.getData("text");
              if (!text.includes("\t") && !text.includes("\n")) {
                if (field !== "gross_amount" && field !== "net_amount") return;
                const amount = normalizePastedAmount(text);
                if (!amount || amount === text.trim()) return;
                event.preventDefault();
                const updated = [...rows];
                updated[index] = { ...updated[index], [field]: amount };
                setRows(updated);
                setIsBatchEditDirty(true);
                message.success("已清理金额格式");
                return;
              }
              if (!text.includes("\t") && !text.includes("\n")) return;
              event.preventDefault();
              const parsedRows = parseRevenueEntryRows(text);
              if (!parsedRows.length) return;
              const updatedRows = [...rows];
              const startFieldIndex = revenueEntryFields.indexOf(field);
              parsedRows.forEach((cells, rowOffset) => {
                const rowIndex = index + rowOffset;
                if (rowIndex >= updatedRows.length) return;
                cells.forEach((cell, cellOffset) => {
                  const targetField = revenueEntryFields[startFieldIndex + cellOffset];
                  if (!targetField) return;
                  const valueText = normalizePastedCell(cell);
                  if (!valueText) return;
                  const nextValue =
                    targetField === "revenue_date"
                      ? parseEntryDate(valueText)?.format("YYYY-MM-DD") ?? valueText
                      : targetField === "gross_amount" || targetField === "net_amount"
                        ? normalizePastedAmount(valueText)
                        : valueText;
                  if (!nextValue) return;
                  updatedRows[rowIndex] = {
                    ...updatedRows[rowIndex],
                    [targetField]: nextValue,
                  };
                });
              });
              setRows(updatedRows);
              setIsBatchEditDirty(true);
              message.success("已粘贴收入数据");
            }}
            onChange={(event) => {
              const updated = [...rows];
              updated[index][field] =
                field === "gross_amount" || field === "net_amount"
                  ? normalizePastedAmount(event.target.value)
                  : event.target.value;
              setRows(updated);
              setIsBatchEditDirty(true);
            }}
            onFocus={() => setFocusedEntryCell({ rowIndex: index, field })}
            style={{
              border: focusedEntryCell.rowIndex === index && focusedEntryCell.field === field ? "1px solid var(--primary-500)" : undefined,
              height: 28,
              paddingInline: 8,
            }}
          />
        );
      },
    }));

    return [
      ...editableColumns.slice(0, 3),
      {
        title: "匹配状态",
        key: "match_status",
        width: 92,
        render: (_, record) => <Tag color={revenueMatchStatusColor(record.matchStatus)}>{revenueMatchStatusText(record.matchStatus)}</Tag>,
      },
      {
        title: "手续费",
        key: "fee_amount",
        width: 96,
        align: "right",
        render: (_, record) =>
          isRevenueEntryRowEmpty(record) ? (
            <Typography.Text type="secondary">-</Typography.Text>
          ) : (
            <MoneyDisplay value={Number(calculateFee(record.gross_amount, record.net_amount || record.gross_amount))} />
          ),
      },
      {
        title: "费率",
        key: "fee_rate",
        width: 78,
        align: "right",
        render: (_, record) =>
          isRevenueEntryRowEmpty(record)
            ? <Typography.Text type="secondary">-</Typography.Text>
            : calculateFeeRate(record.gross_amount, calculateFee(record.gross_amount, record.net_amount || record.gross_amount)),
      },
      editableColumns[3],
    ];
  }

  return (
    <AppShell title={currentStore?.name ? `${currentStore.name} · 营业收入` : "营业收入"} kicker={`账期：${activeLedgerPeriod}`}>
      <Space direction="vertical" size={16} style={{ width: "100%", display: "flex" }} className="maintenance-page">
        {queryStoreId && (
          <StoreLedgerWorkspaceNav
            storeId={queryStoreId}
            storeName={currentStore?.name}
            period={activeLedgerPeriod}
            periodOptions={ledgerPeriodOptions}
            statusLabel={currentStore?.status === "active" ? "启用门店" : currentStore ? "停用门店" : undefined}
            ledgerStatusLabel={activeLedger?.status === "closed" ? "已封账" : activeLedger ? "进行中" : undefined}
            activeKey="revenue"
          />
        )}

        {errorMessage && (
          <Typography.Text type="danger">
            加载失败：{errorMessage}
          </Typography.Text>
        )}

        <div className="revenue-channel-section">
          <div className="revenue-channel-section__header">
            <Typography.Title level={5} style={{ margin: 0 }}>收入渠道</Typography.Title>
            <Button icon={<PlusOutlined />} onClick={openChannelModal}>
              添加渠道
            </Button>
          </div>
          <div className="revenue-channel-grid">
            {channelSummaries.map((summary) => {
              const channel = summary.channel;
              const isInactive = channel?.status === "inactive";
              const isSelected = selectedChannel === summary.name;
              return (
                <Card
                  key={summary.key}
                  size="small"
                  className={`revenue-channel-card${isInactive ? " revenue-channel-card--inactive" : ""}${isSelected ? " revenue-channel-card--selected" : ""}`}
                  hoverable
                  onClick={() => {
                    if (!confirmUnsavedBatchEdit()) return;
                    setSelectedChannel(summary.name);
                  }}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={`查看${summary.name}收入明细`}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      if (!confirmUnsavedBatchEdit()) return;
                      setSelectedChannel(summary.name);
                    }
                  }}
                  style={{ cursor: "pointer" }}
                >
                  <div className="revenue-channel-card__header">
                    <div className="revenue-channel-card__title-wrap">
                      <Typography.Text className="revenue-channel-card__title">{summary.name}</Typography.Text>
                    </div>
                    <Button
                      size="small"
                      className={`revenue-channel-card__entry-button${isSelected && isEditing ? " revenue-channel-card__entry-button--active" : ""}`}
                      disabled={isInactive || summary.name === "银行结息"}
                      onClick={(event) => {
                        event.stopPropagation();
                        startChannelEntry(summary.name);
                      }}
                    >
                      录入
                    </Button>
                  </div>
                  <div className="revenue-channel-card__amount">
                    <Typography.Text type="secondary" className="revenue-channel-card__metric-label">经营收入</Typography.Text>
                    <MoneyDisplay value={summary.grossAmount} size="large" />
                  </div>
                  <div className="revenue-channel-card__net">
                    <Typography.Text type="secondary">实收金额</Typography.Text>
                    <MoneyDisplay value={summary.netAmount} />
                  </div>
                  <div className="revenue-channel-card__fee-metrics">
                    <Statistic title="手续费" value={summary.feeAmount} precision={2} prefix="¥" />
                    <Statistic
                      title="手续费率"
                      value={summary.grossAmount > 0 ? (summary.feeAmount / summary.grossAmount) * 100 : 0}
                      precision={2}
                      suffix="%"
                    />
                  </div>
                </Card>
              );
            })}
          </div>
        </div>

        <Card
          title={selectedChannel ? `${selectedChannel} 收入明细` : "营业收入列表"}
          className="data-table-card maintenance-table-card"
          extra={
            selectedChannel ? (
              <Space>
                <Button
                  type={isEditing ? "default" : "primary"}
                  icon={isEditing ? undefined : <EditOutlined />}
                  disabled={selectedChannel === "银行结息"}
                  title={selectedChannel === "银行结息" ? "银行结息请在银行流水中修改" : undefined}
                  className={isEditing ? undefined : "revenue-detail-edit-button"}
                  onClick={() => {
                    if (isEditing) {
                      if (!confirmUnsavedBatchEdit()) return;
                      setIsEditing(false);
                      resetBatchEditRows();
                      return;
                    }
                    setIsEditing(true);
                    setIsBatchEditDirty(false);
                  }}
                >
                  {isEditing ? "取消" : "编辑"}
                </Button>
                {isEditing && (
                  <Button onClick={clearBatchEditRows}>
                    清空重录
                  </Button>
                )}
                {isEditing && (
                  <Button type="primary" onClick={() => void submitBatchEdit()} loading={isLoading}>
                    保存
                  </Button>
                )}
              </Space>
            ) : null
          }
        >
          {queryStoreId ? null : (
            <Form
              form={filterForm}
              layout="inline"
              onFinish={(values) => {
                if (!confirmUnsavedBatchEdit()) return;
                void loadRecords(values, selectedChannel);
              }}
              className="table-filter-form"
            >
              <Form.Item name="store_id" label="门店">
                <Select allowClear className="filter-select" options={stores.map((store) => ({ label: store.name, value: store.id }))} />
              </Form.Item>
              <Form.Item name="ledger_period" label="账期">
                <Select allowClear className="filter-select" options={ledgerPeriodOptions} />
              </Form.Item>
              <Form.Item>
                <Button type="primary" htmlType="submit" loading={isLoading}>筛选</Button>
              </Form.Item>
            </Form>
          )}
          <Table<RevenueEntryRow>
            rowKey="key"
            columns={batchEditColumns}
            dataSource={batchEditRows}
            loading={isLoading}
            size="small"
            pagination={false}
            scroll={{ x: 980 }}
            className="revenue-entry-table"
            summary={() => selectedChannel ? (
              <Table.Summary fixed="top">
                <Table.Summary.Row className="revenue-monthly-summary">
                  <Table.Summary.Cell index={0}>
                    <Typography.Text strong>月统计</Typography.Text>
                    <div className="revenue-monthly-summary__period">{activeLedgerPeriod}</div>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={1}><MoneyDisplay value={monthlyTotals.grossCents / 100} /></Table.Summary.Cell>
                  <Table.Summary.Cell index={2}><MoneyDisplay value={monthlyTotals.netCents / 100} /></Table.Summary.Cell>
                  <Table.Summary.Cell index={3}>{isEditing ? <Tag color="processing">编辑预览</Tag> : "—"}</Table.Summary.Cell>
                  <Table.Summary.Cell index={4} align="right"><MoneyDisplay value={monthlyTotals.feeCents / 100} /></Table.Summary.Cell>
                  <Table.Summary.Cell index={5} align="right">
                    {calculateFeeRate(monthlyTotals.grossCents, monthlyTotals.feeCents)}
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={6} />
                </Table.Summary.Row>
              </Table.Summary>
            ) : undefined}
            sticky
          />
        </Card>
      </Space>

      <Modal
        title="添加收入渠道"
        open={isChannelModalOpen}
        onCancel={() => {
          setIsChannelModalOpen(false);
          channelForm.resetFields();
        }}
        onOk={() => channelForm.submit()}
        confirmLoading={isLoading}
        destroyOnHidden
      >
        <Form form={channelForm} layout="vertical" onFinish={submitChannel}>
          <Form.Item
            name="name"
            label="渠道名称"
            rules={[
              { required: true, whitespace: true, message: "请输入渠道名称" },
              { max: 80, message: "渠道名称不能超过 80 个字符" },
            ]}
          >
            <Input autoFocus maxLength={80} placeholder="例如：外卖平台、直营网店" />
          </Form.Item>
          <Form.Item name="scope_mode" label="适用范围" initialValue={queryStoreId ? "selected_stores" : "all_stores"}>
            <Select
              options={[
                { label: "全部门店", value: "all_stores" },
                { label: "指定门店", value: "selected_stores" },
              ]}
              onChange={(value) => {
                if (value === "all_stores") {
                  channelForm.setFieldValue("store_ids", []);
                } else if (queryStoreId) {
                  channelForm.setFieldValue("store_ids", [queryStoreId]);
                }
              }}
            />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, next) => prev.scope_mode !== next.scope_mode}>
            {({ getFieldValue }) =>
              getFieldValue("scope_mode") === "selected_stores" ? (
                <Form.Item name="store_ids" label="适用门店" rules={[{ required: true, message: "请选择适用门店" }]}>
                  <Select
                    mode="multiple"
                    options={stores.map((store) => ({ label: store.name, value: store.id }))}
                  />
                </Form.Item>
              ) : null
            }
          </Form.Item>
          <Form.Item
            name="requires_bank_match"
            label="需匹配银行流水"
            valuePropName="checked"
            initialValue={true}
          >
            <Checkbox>需要匹配</Checkbox>
          </Form.Item>
        </Form>
      </Modal>
    </AppShell>
  );
}
