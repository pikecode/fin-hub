import { Button, Picker, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { useEffect, useRef, useState } from "react";
import type { AccrualFollowup } from "@fin-hub/shared-types";
import { formatMoney } from "@fin-hub/shared-utils";
import { api } from "../../lib/api";
import { followupStates } from "../../lib/accruals";
import "./index.css";
const money = (value: string | null) => value == null ? "待复核" : formatMoney(value);

export default function AccrualReview({ storeId, period, initial }: { storeId: string; period: string; initial?: AccrualFollowup }) {
  const [data, setData] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [statusIndex, setStatus] = useState(0), [expanded, setExpanded] = useState<string[]>([]), [limit, setLimit] = useState(10);
  const generation = useRef(0);
  useEffect(() => {
    ++generation.current; setData(initial); setBusy(false); setError("");
    return () => { ++generation.current; };
  }, [storeId, period, initial]);
  async function refresh() {
    if (busy) return;
    const id = ++generation.current;
    setBusy(true); setError("");
    try { const result = await api.accrualFollowup(storeId, period); if (id === generation.current) setData(result); }
    catch (e) { if (id === generation.current) setError(e instanceof Error ? e.message : "核验信息加载失败"); }
    finally { if (id === generation.current) setBusy(false); }
  }
  const rows = data?.items.filter(row => !followupStates[statusIndex].value || row.status === followupStates[statusIndex].value) || [];
  return <View className="section report-card accrual-review">
    <View className="report-line">
      <Text className="section-title">上月计提关联核验</Text>
      <Button className="text-button" loading={busy} disabled={busy} onClick={() => void refresh()}>刷新</Button>
    </View>
    <Text className="section-description">{data?.period || "上月"}原计提 · 当前关联状态，与封账无关。仅供核验，不重复计入本月支出。</Text>
    {error ? <View className="review-error"><Text>{error}</Text><Text>当前显示的旧结果未更新，请重试。</Text></View> : null}
    {!data ? <Button className="secondary-button" loading={busy} disabled={busy} onClick={() => void refresh()}>读取核验信息</Button> : <>
      <View className="review-summary">{followupStates.slice(1).map(state => <View key={state.value} className={`review-summary-item ${state.value}`}>
        <Text>{data.items.filter(row => row.status === state.value).length}</Text><Text>{state.label}</Text>
      </View>)}</View>
      <Picker mode="selector" range={followupStates.map(state => state.label)} value={statusIndex} onChange={e => { setStatus(Number(e.detail.value)); setLimit(10); }}>
        <View className="review-filter"><Text>{followupStates[statusIndex].label}</Text><Text>共 {rows.length} 笔 · 筛选⌄</Text></View>
      </Picker>
      {!rows.length ? <Text className="empty-inline">{data.items.length ? "没有符合筛选的计提" : `${data.period}暂无原计提记录`}</Text> : null}
      {rows.slice(0, limit).map(row => <View className="review-item" key={row.original_id}>
        <View className="report-line"><Text className="review-title">{row.description}</Text><Text className={`review-state ${row.status}`}>{followupStates.find(s => s.value === row.status)?.label || "待复核"}</Text></View>
        <Text className="row-sub">{row.category_l1} / {row.category_l2}</Text>
        <View className="review-money-grid">
          <View><Text>当前有效计提</Text><Text>{money(row.effective_amount)}</Text></View>
          <View><Text>关联审批金额</Text><Text>{money(row.actual_amount)}</Text></View>
        </View>
        <View className="report-line review-difference"><Text>差额（计提－审批）</Text><Text className={row.difference !== null && Number(row.difference) !== 0 ? "review-warning" : ""}>{money(row.difference)}</Text></View>
        <Text className="row-sub">原计提 {money(row.original_amount)} · 补提 {money(row.supplement_amount)} · 冲销 {money(row.reversal_amount)}</Text>
        <Text className="review-note">含同组各月调整；同一审批明细只核验一次。</Text>
        {row.reasons.map(reason => <Text key={reason} className="review-warning review-reason">{reason}</Text>)}
        <Button className="list-more" onClick={() => setExpanded(current => current.includes(row.original_id) ? current.filter(id => id !== row.original_id) : [...current, row.original_id])}>{expanded.includes(row.original_id) ? "收起关联审批 ⌃" : `关联审批 ${row.approvals.length} 张 ⌄`}</Button>
        {expanded.includes(row.original_id) ? row.approvals.length ? row.approvals.map(approval => <View className="review-approval" key={approval.approval_id}>
          <Button className="review-approval-link" onClick={() => Taro.navigateTo({ url: `/pages/approval-detail/index?id=${encodeURIComponent(approval.approval_id)}` })}>{approval.approval_no || "查看审批单"} ›</Button>
          {approval.details.map(detail => <View className="report-line review-detail" key={detail.id}><Text>{detail.description}</Text><Text>{money(detail.amount)}</Text></View>)}
          <Text className="row-sub">关联明细合计 {money(approval.amount)}</Text>
        </View>) : <Text className="empty-inline">尚未关联审批单</Text> : null}
      </View>)}
      {rows.length > limit ? <Button className="list-more" onClick={() => setLimit(n => n + 10)}>查看更多计提（{limit}/{rows.length}）⌄</Button> : null}
    </>}
  </View>;
}
