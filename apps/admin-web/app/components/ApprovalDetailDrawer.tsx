"use client";
import { Alert, Button, Card, Descriptions, Drawer, Image, Modal, Space, Tag, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import type { ApprovalInstance, Attachment } from "@fin-hub/shared-types";
import { formatMoney } from "@fin-hub/shared-utils";
import { apiClient } from "../lib/api";
import { approvalStatusMeta } from "../lib/approvalStatus";
import { ApprovalAmountCheck } from "./ApprovalAmountCheck";
import { ApprovalFormContent } from "./ApprovalFormContent";
import { useOfficeContentPreview } from "./OfficeContentPreview";

/** Shared, read-only approval view for accrual/report links. */
export function ApprovalDetailDrawer({ approvalId, onClose }: { approvalId: string | null; onClose: () => void }) {
  const [detail, setDetail] = useState<ApprovalInstance>();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [error, setError] = useState("");
  const [attachmentError, setAttachmentError] = useState("");
  const [loading, setLoading] = useState(false), [retry, setRetry] = useState(0);
  const [preview, setPreview] = useState<{ url: string; name: string; image: boolean }>();
  const generation = useRef(0);
  useEffect(() => {
    const id = ++generation.current;
    setDetail(undefined); setAttachments([]); setError(""); setAttachmentError(""); setPreview(undefined);
    if (!approvalId) { setLoading(false); return; }
    setLoading(true);
    void Promise.allSettled([
      apiClient.dingtalk.readApprovalInstance(approvalId),
      apiClient.attachments.list(`?resource_type=approval_instance&resource_id=${encodeURIComponent(approvalId)}&page_size=100`),
    ]).then(([body, files]) => {
      if (id !== generation.current) return;
      if (body.status === "fulfilled") setDetail(body.value);
      else setError(body.reason instanceof Error ? body.reason.message : "审批正文加载失败");
      if (files.status === "fulfilled") setAttachments(files.value.items);
      else setAttachmentError("附件加载失败，正文仍可查看，请重试");
    }).finally(() => { if (id === generation.current) setLoading(false); });
    return () => { generation.current++; };
  }, [approvalId, retry]);
  async function original(attachment: Attachment) {
    const id = generation.current;
    try {
      const access = await apiClient.attachments.accessUrl(attachment.id);
      if (id !== generation.current) return;
      if (!/^https?:\/\//i.test(new URL(access.url, window.location.origin).href)) throw new Error("附件地址无效");
      setPreview({ url: access.url, name: attachment.file_name, image: Boolean(attachment.content_type?.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/i.test(attachment.file_name)) });
    } catch (e) { if (id === generation.current) setAttachmentError(e instanceof Error ? e.message : "附件预览失败"); }
  }
  const { openOffice, officeModal } = useOfficeContentPreview(original);
  const status = approvalStatusMeta(detail?.approval_status);
  return <>
    <Drawer title="审批单详情" open={Boolean(approvalId)} onClose={onClose} width={1000} loading={loading}
      extra={<Button onClick={() => setRetry(n => n + 1)}>重新加载</Button>}>
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        {error ? <Alert type="error" showIcon message={error} /> : null}
        {detail ? <>
          <Card size="small" title={detail.title || detail.approval_no || "审批信息"} extra={<Tag color={status.color}>{status.label}</Tag>}>
            <Descriptions column={2} items={[
              { key: "number", label: "审批编号", children: detail.approval_no || detail.dingtalk_instance_id },
              { key: "applicant", label: "申请人", children: detail.applicant_name || "—" },
              { key: "amount", label: "审批明细合计", children: formatMoney(detail.total_expense_amount) },
              { key: "matched", label: "累计已匹配", children: formatMoney(detail.confirmed_match_amount) },
            ]} />
          </Card>
          <ApprovalAmountCheck approval={detail} />
          <ApprovalFormContent raw={detail.raw_payload} />
        </> : null}
        {attachmentError ? <Alert type="warning" showIcon message={attachmentError} /> : null}
        <Card title="凭证与附件" size="small"><Space direction="vertical" style={{ width: "100%" }}>
          {attachments.map(file => <Button key={file.id} type="link" style={{ height: "auto", whiteSpace: "normal", textAlign: "left" }} onClick={() => void openOffice(file).then(async handled => { if (!handled) await original(file); })}>{file.file_name || "查看凭证"}</Button>)}
          {!attachments.length && !attachmentError ? <Typography.Text type="secondary">暂无附件</Typography.Text> : null}
        </Space></Card>
      </Space>
    </Drawer>
    {officeModal}
    <Modal title={preview?.name} open={Boolean(preview)} footer={null} onCancel={() => setPreview(undefined)} width={1000} destroyOnHidden>
      {preview?.image ? <Image src={preview.url} alt={preview.name} style={{ maxHeight: "70vh" }} /> : preview ? <Button href={preview.url} target="_blank" rel="noopener noreferrer">查看或下载原文件</Button> : null}
    </Modal>
  </>;
}
