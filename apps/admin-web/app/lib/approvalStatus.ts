/** Presentation only: never use translated labels for accounting decisions. */
export function approvalStatusMeta(status?: string | null) {
  const raw = status?.trim() ?? "";
  const groups: [string[], string, string][] = [
    [["APPROVED", "AGREE"], "已通过", "green"],
    [["COMPLETED", "FINISH", "SUCCESS"], "已完成", "green"],
    [["TERMINATED", "WITHDRAWN", "撤销", "已撤销"], "已撤销", "gold"],
    [["CANCEL", "CANCELED", "CANCELLED"], "已取消", "default"],
    [["REJECT", "REJECTED", "REFUSE", "REFUSED", "DENY"], "已拒绝", "red"],
    [["RETURN", "RETURNED", "退回", "已退回"], "已退回", "orange"],
    [["RUNNING", "NEW", "PENDING", "PROCESSING", "SUBMIT"], "审批中", "blue"],
  ];
  const found = groups.find(([values]) => values.includes(raw.toUpperCase()));
  if (found) return { label: found[1], color: found[2] };
  if (!raw) return { label: "未提供", color: "default" };
  // Source unavailable notices and already localized values stay readable.
  return { label: /[\u4e00-\u9fff]/.test(raw) ? raw : `未知状态（${raw}）`, color: "default" };
}
