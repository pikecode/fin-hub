"use client";
import { Alert, Button, Card, Select, Space, Table, Tag, Typography } from "antd";
import { useState } from "react";
import type { AccrualFollowup } from "@fin-hub/shared-types";
import { formatMoney } from "@fin-hub/shared-utils";
import { approvalStatusMeta } from "../lib/approvalStatus";
import { ApprovalDetailDrawer } from "./ApprovalDetailDrawer";
import { accrualFollowupLabels } from "./financialReportPresentation";

export function AccrualFollowupPanel({ data, loading, error, onRefresh }: {
  data?: AccrualFollowup; loading: boolean; error: string | null; onRefresh: () => void;
}) {
  const [filter, setFilter] = useState<string>();
  const [approvalId, setApprovalId] = useState<string | null>(null);
  return <Card title={`上月计提关联核验${data ? ` · ${data.period}` : ""}`} extra={<Button loading={loading} onClick={onRefresh}>刷新关联状态</Button>}>
    <Typography.Paragraph type="secondary">核验上月新增的原计提是否已关联审批且金额一致。展示本次读取的最新关联状态，与封账无关；有效计提包含同组各月补提、冲销，此处仅核验，不重复计入本月支出。展开可看关联审批及费用明细。</Typography.Paragraph>
    {error ? <Alert type="error" showIcon message={error} description="关联核验结果未更新，请重试。" style={{ marginBottom: 12 }} /> : null}
    {data ? <>
      <Space wrap style={{ marginBottom: 16 }}>
        <Typography.Text>共 {data.items.length} 笔原计提</Typography.Text>
        {Object.entries(accrualFollowupLabels).map(([status, label]) => <Tag key={status} color={status === "matched" ? "green" : status === "unlinked" || status === "difference" ? "red" : "orange"}>{label} {data.items.filter(item => item.status === status).length}</Tag>)}
        <Select allowClear value={filter} onChange={setFilter} placeholder="全部核验状态" style={{ width: 190 }} options={Object.entries(accrualFollowupLabels).map(([value, label]) => ({ value, label }))} />
      </Space>
      <Table<AccrualFollowup["items"][number]> rowKey="original_id" size="small" loading={loading} scroll={{ x: 1550 }}
        dataSource={data.items.filter(item => !filter || item.status === filter)} pagination={{ pageSize: 10 }}
        locale={{ emptyText: data.items.length ? "没有符合筛选的计提" : `${data.period} 无原计提记录` }}
        columns={[
          { title: "计提内容 / 分类", width: 240, render: (_, item) => <>{item.description}<div><Typography.Text type="secondary">{item.category_l1} / {item.category_l2}</Typography.Text></div></> },
          { title: "原计提", dataIndex: "original_amount", render: formatMoney, align: "right" },
          { title: "累计补提 / 冲销", render: (_, item) => `${formatMoney(item.supplement_amount)} / ${formatMoney(item.reversal_amount)}`, align: "right" },
          { title: "当前有效计提", dataIndex: "effective_amount", render: formatMoney, align: "right" },
          { title: "关联审批金额", render: (_, item) => item.actual_amount == null ? "待复核" : formatMoney(item.actual_amount), align: "right" },
          { title: "差额（计提－审批）", render: (_, item) => <Typography.Text type={item.difference != null && Number(item.difference) !== 0 ? "danger" : undefined} strong>{item.difference == null ? "待复核" : formatMoney(item.difference)}</Typography.Text>, align: "right" },
          { title: "银行实付 / 付款差额", render: (_, item) => item.bank_paid_amount == null ? "—" : <>{formatMoney(item.bank_paid_amount)} / <Typography.Text type={Number(item.payment_difference || 0) !== 0 ? "danger" : undefined}>{formatMoney(item.payment_difference || "0")}</Typography.Text></>, align: "right" },
          { title: "核验状态与留痕", width: 300, fixed: "right", render: (_, item) => <><Tag color={item.status === "matched" ? "green" : item.status === "difference" ? "red" : "orange"}>{accrualFollowupLabels[item.status]}</Tag>{item.approval_amount_review ? <><Tag color={item.approval_amount_review.current ? "blue" : "default"}>{item.approval_amount_review.current ? "按审批金额已确认" : "历史确认已失效"}</Tag><div>{item.approval_amount_review.remark}</div><Typography.Text type="secondary">{item.approval_amount_review.actor} · {item.approval_amount_review.reviewed_at}</Typography.Text></> : null}{item.reasons.map(reason => <div key={reason}>{reason}</div>)}</> },
        ]}
        expandable={{ expandedRowRender: item => item.approvals.length ? <Space direction="vertical" style={{ width: "100%" }}>
          {item.approvals.map(approval => <Card size="small" key={approval.approval_id} style={{ maxWidth: 900 }}
            title={<Typography.Link onClick={() => setApprovalId(approval.approval_id)}>{approval.approval_no || approval.approval_id}</Typography.Link>}
            extra={<><Tag>{approvalStatusMeta(approval.approval_status).label}</Tag>关联明细合计 {formatMoney(approval.amount)}</>}>
            <Table rowKey="id" size="small" pagination={false} dataSource={approval.details} columns={[
              { title: "费用内容", dataIndex: "description" }, { title: "费用分类", render: (_, detail) => [detail.category_l1, detail.category_l2].filter(Boolean).join(" / ") || "未分类" },
              { title: "金额", dataIndex: "amount", render: formatMoney, align: "right" },
            ]} locale={{ emptyText: "关联明细不可用，请核对审批来源" }} />
          </Card>)}
        </Space> : <Typography.Text type="warning">尚未关联审批单</Typography.Text> }} />
    </> : !error ? <Typography.Text type="secondary">核验信息未加载，请刷新关联状态</Typography.Text> : null}
    {approvalId ? <ApprovalDetailDrawer key={approvalId} approvalId={approvalId} onClose={() => setApprovalId(null)} /> : null}
  </Card>;
}
