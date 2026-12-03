export const followupStates = [
  { value: "", label: "全部状态" },
  { value: "unlinked", label: "未关联审批" },
  { value: "difference", label: "金额不一致" },
  { value: "matched", label: "已关联且金额一致" },
  { value: "needs_review", label: "待复核" },
];
export function approvalStatus(status?: string | null) {
  const raw = status?.trim() || "";
  const groups: [string[], string][] = [
    [["AGREE", "APPROVED"], "已通过"], [["COMPLETED", "FINISH", "SUCCESS"], "已完成"],
    [["RUNNING", "NEW", "PENDING", "PROCESSING", "SUBMIT"], "审批中"],
    [["TERMINATED", "WITHDRAWN"], "已撤销"], [["CANCEL", "CANCELED", "CANCELLED"], "已取消"],
    [["REJECT", "REJECTED", "REFUSE", "REFUSED", "DENY"], "已拒绝"], [["RETURN", "RETURNED"], "已退回"],
  ];
  return groups.find(([values]) => values.includes(raw.toUpperCase()))?.[1] || (/[\u4e00-\u9fff]/.test(raw) ? raw : "状态待核对");
}
