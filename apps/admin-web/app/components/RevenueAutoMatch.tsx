"use client";
import { Alert, Button, DatePicker, Modal, Select, Space, Table, message } from "antd";
import { useEffect, useRef, useState } from "react";
import type { RevenueChannel } from "@fin-hub/shared-types";
import { apiClient } from "../lib/api";
import { formatMoney } from "@fin-hub/shared-utils";

interface Scope { store_id: string; channel: string; start_date: string; end_date: string }
interface Proposal {
  bank_transaction_id: string; revenue_record_ids: string[]; channel: string;
  amount: string; revenue_dates: string[]; bank_date: string; reason: string;
  revenue_total?: string;
  revenue_details?: { id: string; revenue_date: string; net_amount: string }[];
  counterparty_name: string | null; summary: string | null; channel_reason: string;
}
interface Preview {
  proposals: Proposal[]; ambiguous_bank_ids: string[]; scanned_bank_count: number;
  channel_bank_count: number; unidentified_bank_count: number; record_count: number; available_record_count: number;
  unrecommended_channel_bank_count?: number;
}
const supported = new Set(["抖音团购", "扫码收款", "美团团购", "美团点评买单", "一键买单（尾款）"]);

export function RevenueAutoMatch({ storeId, channels, onConfirmed }: { storeId: string; channels: RevenueChannel[]; onConfirmed: () => Promise<void> }) {
  const [open, setOpen] = useState(false), [confirming, setConfirming] = useState(false);
  const [previewing, setPreviewing] = useState(false), [refresh, setRefresh] = useState(0);
  const [channel, setChannel] = useState<string>(), [dates, setDates] = useState<string[]>([]);
  const [rows, setRows] = useState<Proposal[]>([]), [selected, setSelected] = useState<string[]>([]);
  const [warning, setWarning] = useState(""), [error, setError] = useState("");
  const [snapshot, setSnapshot] = useState<Scope>();
  const key = useRef(""), request = useRef(0);
  const [start, end] = dates;

  function invalidate() {
    request.current++; setRows([]); setSelected([]); setSnapshot(undefined); setWarning(""); setError("");
  }
  useEffect(() => { setOpen(false); setChannel(undefined); setDates([]); }, [storeId]);
  useEffect(() => {
    const id = ++request.current;
    setRows([]); setSelected([]); setSnapshot(undefined); setWarning(""); setError("");
    if (!open || !channel || !start || !end) { setPreviewing(false); return; }
    const scope = { store_id: storeId, channel, start_date: start, end_date: end };
    const controller = new AbortController();
    setPreviewing(true);
    const timer = setTimeout(async () => {
      try {
        const result = await apiClient.request<Preview>("/api/matches/revenue/auto-preview", {
          method: "POST", body: JSON.stringify(scope), signal: controller.signal,
        });
        if (id !== request.current) return;
        setRows(result.proposals); setSelected(result.proposals.map(p => p.bank_transaction_id));
        setSnapshot(scope); key.current = crypto.randomUUID();
        setWarning(result.record_count === 0 ? "当前门店在所选营业日期没有该渠道的营业收入记录，无法推荐；请选择实际有收入记录的渠道或日期。" :
          `该渠道营业收入 ${result.record_count} 条，可核对正数收入 ${result.available_record_count} 条。已检索 ${result.scanned_bank_count} 笔未匹配收入流水，渠道候选 ${result.channel_bank_count} 笔，推荐 ${result.proposals.length} 组，可先勾选确认。该渠道 ${result.ambiguous_bank_ids.length} 笔匹配冲突、${result.unrecommended_channel_bank_count ?? 0} 笔金额或日期未形成唯一方案，留待人工核对。另有 ${result.unidentified_bank_count} 笔未匹配流水无法识别渠道（全部渠道合计），不阻止已推荐方案确认。`);
      } catch (e) {
        if (id === request.current) setError(e instanceof Error ? e.message : "自动推荐失败，请重试");
      } finally { if (id === request.current) setPreviewing(false); }
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); if (request.current === id) request.current++; };
  }, [open, storeId, channel, start, end, refresh]);

  async function confirm() {
    if (!snapshot || !selected.length || previewing || confirming) return;
    setConfirming(true);
    try {
      await apiClient.request("/api/matches/revenue/auto-confirm", { method: "POST", body: JSON.stringify({
        ...snapshot, proposals: rows.filter(p => selected.includes(p.bank_transaction_id)), request_key: key.current,
      }) });
      message.success(`已批量确认 ${selected.length} 笔收入流水`); invalidate(); setOpen(false);
      try { await onConfirmed(); } catch { message.warning("对账已成功，列表刷新失败，请手动刷新，勿重复创建"); }
    } catch (e) { message.error(e instanceof Error ? e.message : "确认失败，请重新推荐或重试"); }
    finally { setConfirming(false); }
  }
  return <><Button onClick={() => setOpen(true)}>一键规则匹配</Button>
    <Modal title="收入一键匹配 · 自动推荐与批量确认" open={open} width={1400} maskClosable={!confirming} closable={!confirming}
      onCancel={() => !confirming && setOpen(false)} onOk={() => void confirm()} okText={`确认匹配 ${selected.length} 笔流水`}
      confirmLoading={confirming} okButtonProps={{ disabled: confirming || previewing || !snapshot || !selected.length }}>
      <Alert type="info" showIcon message="选择收入渠道和营业日期范围后，自动查找符合规则的未匹配银行流水，并推荐对应营业收入。建议默认全选，核对后一次确认。"
        description="美团及尾款支持连续最多15天收入合并；到账间隔按最后营业日计算且小于7天，金额须完全一致。共用账户跨渠道核对，有冲突不推荐。" />
      <Space wrap style={{ marginTop: 16, marginBottom: 16 }}>
        <Select placeholder="收入渠道" value={channel} disabled={confirming} style={{ width: 190 }}
          options={channels.filter(c => c.status === "active" && supported.has(c.name)).map(c => ({ value: c.name, label: c.name }))}
          onChange={v => { invalidate(); setChannel(v); setRefresh(n => n + 1); }} />
        <DatePicker.RangePicker disabled={confirming} placeholder={["营业开始日期", "营业结束日期"]}
          onChange={v => { invalidate(); setDates(v?.[0] && v?.[1] ? [v[0].format("YYYY-MM-DD"), v[1].format("YYYY-MM-DD")] : []); setRefresh(n => n + 1); }} />
        <Button disabled={confirming || previewing || !channel || !start || !end} onClick={() => { invalidate(); setRefresh(v => v + 1); }}>重新推荐</Button>
      </Space>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      {warning ? <Alert type={rows.length ? "info" : "warning"} showIcon message={warning} /> : null}
      {rows.length ? <div style={{ margin: "12px 0" }} aria-live="polite">
        已选 {selected.length} 笔流水 · 银行金额合计 {formatMoney((rows.filter(p => selected.includes(p.bank_transaction_id)).reduce((sum, p) => sum + Math.round(Number(p.amount) * 100), 0) / 100).toFixed(2))}
        {" · "}展开可核对逐日营业实收；跨月结算按实际营业日期展示。
      </div> : null}
      <Table<Proposal> rowKey="bank_transaction_id" loading={previewing} dataSource={rows} pagination={{ pageSize: 10 }}
        scroll={{ x: 1100 }}
        expandable={{ rowExpandable: p => Boolean(p.revenue_details?.length), expandedRowRender: p =>
          <Table rowKey="id" size="small" pagination={false} dataSource={p.revenue_details} tableLayout="fixed" style={{ maxWidth: 760 }}
            columns={[{ title: "营业日期", dataIndex: "revenue_date" }, { title: "收入渠道", render: () => p.channel },
              { title: "当日实收金额", dataIndex: "net_amount", align: "right", render: v => formatMoney(v) }]} /> }}
        locale={{ emptyText: !channel || !start || !end ? "请选择收入渠道和营业日期范围" : "暂无符合规则的唯一匹配建议，可核对渠道、日期范围或转人工处理" }}
        rowSelection={{ selectedRowKeys: selected, onChange: keys => { setSelected(keys.map(String)); key.current = crypto.randomUUID(); }, getCheckboxProps: () => ({ disabled: confirming || previewing }) }}
        columns={[{ title: "营业日期", render: (_, p) => p.revenue_dates.length > 2 ? `${p.revenue_dates[0]}～${p.revenue_dates[p.revenue_dates.length - 1]}（${p.revenue_dates.length}天）` : p.revenue_dates.join("、") }, { title: "到账日期", dataIndex: "bank_date" },
          { title: "银行流水户名 / 摘要", render: (_, p) => `${p.counterparty_name || "无户名"} · ${p.summary || "无摘要"}` },
          { title: "收入渠道", dataIndex: "channel" }, { title: "银行流水金额", dataIndex: "amount", align: "right", render: v => formatMoney(v) },
          { title: "营业实收合计", render: (_, p) => p.revenue_total == null ? "请重新推荐" : formatMoney(p.revenue_total), align: "right" },
          { title: "推荐依据", render: (_, p) => `${p.channel_reason}；${p.reason}` }]} />
    </Modal></>;
}
