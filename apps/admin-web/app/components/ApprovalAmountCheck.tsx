"use client";
import { Alert, Typography } from "antd";
import { formatMoney } from "@fin-hub/shared-utils";
import type { ApprovalInstance } from "@fin-hub/shared-types";

export function ApprovalAmountCheck({ approval }: { approval: ApprovalInstance }) {
  const mapped = approval.mapped_total_amount;
  if (mapped == null) return null;
  const differs = Number(mapped) !== Number(approval.total_expense_amount);
  return <div style={{ marginBottom: 12 }}>
    <Typography.Text>模板配置汇总金额：{formatMoney(mapped)} · 已解析费用明细合计：{formatMoney(approval.total_expense_amount)}</Typography.Text>
    {differs ? <Alert type="warning" showIcon style={{ marginTop: 8 }} message="配置汇总金额与已解析明细合计不一致"
      description="请核对模板金额映射、明细及审批修改记录。此处仅作提醒，不自动改写费用、匹配金额或报表。" /> : null}
  </div>;
}
