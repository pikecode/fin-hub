"use client";
import { Alert, Button, DatePicker, Modal, Select, Space, Table, message } from "antd";
import { useEffect, useRef, useState } from "react";
import dayjs from "dayjs";
import type { BankTransaction, RevenueChannel } from "@fin-hub/shared-types";
import { apiClient } from "../lib/api";
import { formatMoney } from "@fin-hub/shared-utils";
interface Proposal { bank_transaction_id: string; revenue_record_ids: string[]; channel: string; amount: string; revenue_dates: string[]; bank_date: string; reason: string }
const supported = new Set(["抖音团购", "扫码收款", "美团团购", "美团点评买单", "一键买单（尾款）"]);
export function RevenueAutoMatch({ storeId, banks, channels, onConfirmed }: { storeId: string; banks: BankTransaction[]; channels: RevenueChannel[]; onConfirmed: () => Promise<void> }) {
  const [open, setOpen] = useState(false), [busy,setBusy] = useState(false);
  const [channel,setChannel] = useState<string>(), [dates,setDates] = useState<string[]>([]), [bankIds,setBankIds] = useState<string[]>([]);
  const [rows,setRows] = useState<Proposal[]>([]), [selected,setSelected] = useState<string[]>([]), [warning,setWarning] = useState("");
  const [snapshot,setSnapshot] = useState<Record<string, unknown>>();
  const key = useRef("");
  useEffect(() => { setOpen(false);setRows([]);setBankIds([]);setSnapshot(undefined); },[storeId]);
  function invalidate() { setRows([]);setSelected([]);setSnapshot(undefined);setWarning(""); }
  async function preview() {
    if (!channel || dates.length!==2 || !bankIds.length) { message.warning("请选择渠道、营业日期和已核对渠道身份的银行流水");return; }
    const body={store_id:storeId,channel,start_date:dates[0],end_date:dates[1],bank_transaction_ids:bankIds};
    setBusy(true);invalidate();
    try {
      const result=await apiClient.request<{ proposals:Proposal[]; ambiguous_bank_ids:string[] }>("/api/matches/revenue/auto-preview",{method:"POST",body:JSON.stringify(body)});
      setRows(result.proposals);setSelected(result.proposals.map(p=>p.bank_transaction_id));setSnapshot(body);
      key.current=`auto-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setWarning(result.ambiguous_bank_ids.length ? `${result.ambiguous_bank_ids.length}笔存在候选冲突，已留待人工；无规则匹配的流水不在方案中。` : "方案仅包含唯一且金额相等的组合；其他项目请人工处理。");
    } catch(e) { message.error(e instanceof Error?e.message:"生成失败"); } finally { setBusy(false); }
  }
  async function confirm() {
    if (!snapshot || !selected.length) return;
    setBusy(true);
    try {
      await apiClient.request("/api/matches/revenue/auto-confirm",{method:"POST",body:JSON.stringify({...snapshot,proposals:rows.filter(p=>selected.includes(p.bank_transaction_id)),request_key:key.current})});
      message.success("本批收入对账已确认");invalidate();setOpen(false);
      try { await onConfirmed(); } catch { message.warning("对账已成功，列表刷新失败，请手动刷新，勿重复创建"); }
    } catch(e) { message.error(e instanceof Error?e.message:"确认失败，请重新预览或重试"); } finally {setBusy(false);}
  }
  return <><Button onClick={()=>setOpen(true)}>一键规则匹配</Button><Modal title="收入规则匹配 · 预览与财务确认" open={open} width={1100} maskClosable={!busy} closable={!busy} onCancel={()=>!busy&&setOpen(false)} onOk={()=>void confirm()} okText="确认勾选方案" confirmLoading={busy} okButtonProps={{disabled:busy||!snapshot||!selected.length}}>
    <Alert type="info" showIcon message="请先按户名、账号和摘要核对所选流水属于该渠道；系统不会仅凭相同金额判断平台身份。金额须完全一致，日期差小于7天，冲突项目转人工处理。" />
    <Space wrap style={{marginTop:16,marginBottom:16}}>
      <Select placeholder="收入渠道" value={channel} disabled={busy} style={{width:190}} options={channels.filter(c=>c.status==="active"&&supported.has(c.name)).map(c=>({value:c.name,label:c.name}))} onChange={v=>{setChannel(v);invalidate();}} />
      <DatePicker.RangePicker disabled={busy} onChange={v=>{setDates(v?.[0]&&v?.[1]?[v[0].format("YYYY-MM-DD"),v[1].format("YYYY-MM-DD")]:[]);invalidate();}} />
      <Button disabled={busy} onClick={()=>void preview()}>生成预览</Button>
    </Space>
    <Select mode="multiple" showSearch optionFilterProp="label" placeholder="选择经财务核对渠道身份的银行流水（当前工作台已加载范围）" style={{width:"100%",marginBottom:16}} disabled={busy} value={bankIds} onChange={v=>{setBankIds(v);invalidate();}} options={banks.filter(b=>b.direction==="income"&&!b.is_archived&&!b.special_type&&!b.direct_posting_type&&Number(b.matched_amount||0)===0).map(b=>({value:b.id,label:`${dayjs(b.occurred_at).format("YYYY-MM-DD")} · ${b.counterparty_name||"无户名"} · ${formatMoney(b.amount)} · ${b.summary||""}`}))} />
    {warning?<Alert type="warning" showIcon message={warning}/>:null}
    <Table<Proposal> rowKey="bank_transaction_id" loading={busy} dataSource={rows} pagination={{pageSize:10}} rowSelection={{selectedRowKeys:selected,onChange:keys=>{setSelected(keys.map(String));key.current=`auto-${Date.now()}-${Math.random().toString(36).slice(2)}`;},getCheckboxProps:()=>({disabled:busy})}} columns={[{title:"营业日期",render:(_,p)=>p.revenue_dates.join("、")},{title:"到账日期",dataIndex:"bank_date"},{title:"户名/摘要",render:(_,p)=>{const bank=banks.find(b=>b.id===p.bank_transaction_id);return `${bank?.counterparty_name||"无户名"} · ${bank?.summary||"无摘要"}`;}},{title:"渠道",dataIndex:"channel"},{title:"金额",dataIndex:"amount",render:v=>formatMoney(v)},{title:"规则说明",dataIndex:"reason"}]} />
  </Modal></>;
}
