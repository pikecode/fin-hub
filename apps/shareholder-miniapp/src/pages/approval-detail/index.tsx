import { Button, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { useEffect, useState } from "react";
import { formatMoney } from "@fin-hub/shared-utils";
import { api, MobileApproval } from "../../lib/api";
import { approvalStatus } from "../../lib/accruals";
import "./index.css";

export default function ApprovalDetail() {
  const { id = "" } = Taro.useRouter().params;
  const [data, setData] = useState<MobileApproval>(), [error, setError] = useState(""), [retry, setRetry] = useState(0);
  Taro.usePullDownRefresh(() => setRetry(n => n + 1));
  useEffect(() => {
    let live = true;
    setData(undefined); setError("");
    if (!id) { setError("缺少审批编号，请返回后重新打开"); Taro.stopPullDownRefresh(); return; }
    api.approval(id).then(result => { if (live) setData(result); })
      .catch(e => { if (live) setError(e instanceof Error ? e.message : "审批详情加载失败"); })
      .finally(() => { if (live) Taro.stopPullDownRefresh(); });
    return () => { live = false; };
  }, [id, retry]);
  const approval = data?.approval;
  return <View className="page detail-page approval-detail">
    <Text className="eyebrow">计提关联核验</Text><Text className="detail-page-title">审批单详情</Text>
    {error ? <View className="section error"><Text>{error}</Text><Button className="secondary-button" onClick={() => setRetry(n => n + 1)}>重新加载</Button></View> : !data || !approval ? <View className="section"><Text className="row-sub">正在读取审批…</Text></View> : <>
      <View className="section">
        <View className="report-line"><Text className="section-title">{approval.title || "审批信息"}</Text><Text className="status-badge">{approvalStatus(approval.approval_status)}</Text></View>
        <Text className="record-description">{approval.approval_no || approval.id}</Text>
        <Text className="row-sub">申请人：{approval.applicant_name || "未提供"}</Text>
        <View className="report-line"><Text>审批明细合计</Text><Text className="list-money">{formatMoney(approval.total_expense_amount)}</Text></View>
        {approval.mapped_total_amount != null ? <View className="report-line"><Text>模板配置汇总</Text><Text>{formatMoney(approval.mapped_total_amount)}</Text></View> : null}
        {approval.mapped_total_amount != null && Number(approval.mapped_total_amount) !== Number(approval.total_expense_amount) ? <Text className="error">配置汇总与已解析明细合计不同，请联系财务核对。</Text> : null}
      </View>
      <View className="section"><Text className="section-title">整张审批单费用明细</Text><Text className="section-description">此处显示原单完整明细；计提卡片只展示所关联的明细。</Text>
        {!data.expense_items.length ? <Text className="empty-inline">暂无已解析明细</Text> : data.expense_items.map(item => <View className="record-item" key={item.id}>
          <View className="report-line"><Text>{item.description}</Text><Text className="list-money">{formatMoney(item.amount)}</Text></View>
          <Text className="row-sub">{[item.category_l1, item.category_l2].filter(Boolean).join(" / ") || "未分类"} · {item.date}</Text>
          <Button className="text-button" onClick={() => Taro.navigateTo({ url: `/pages/receipts/index?type=expense_item&id=${encodeURIComponent(item.id)}` })}>查看凭证 ›</Button>
        </View>)}
      </View>
    </>}
  </View>;
}
