"use client";
import { Alert, Button, Modal, Spin, Tabs, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import type { Attachment } from "@fin-hub/shared-types";
import { apiClient } from "../lib/api";
interface Content { kind: string; paragraphs?: string[]; sheets?: { name: string; rows: string[][] }[]; truncated: boolean }
export function useOfficeContentPreview(onOriginal: (attachment: Attachment) => Promise<void>) {
  const [attachment,setAttachment] = useState<Attachment>();
  const [data,setData] = useState<Content>(), [error,setError] = useState("");
  const generation = useRef(0);
  useEffect(()=>()=>{generation.current++;},[]);
  async function openOffice(attachment: Attachment) {
    if (!/\.(docx|xlsx)$/i.test(attachment.file_name || "")) return false;
    const id=++generation.current;setAttachment(attachment);setData(undefined);setError("");
    try {const result=await apiClient.request<Content>(`/api/attachments/${encodeURIComponent(attachment.id)}/preview`);if(id===generation.current)setData(result);}
    catch(e) {if(id===generation.current)setError(e instanceof Error?e.message:"预览失败，请查看原文件");}
    return true;
  }
  const officeModal=<Modal title={`附件内容预览 · ${attachment?.file_name||""}`} open={!!attachment} width={1100} onCancel={()=>{generation.current++;setAttachment(undefined);}} footer={<Button onClick={()=>attachment&&void onOriginal(attachment)}>查看或下载原文件</Button>}>
    <Alert type="info" showIcon message="仅内容预览，不提供编辑，不保证原始排版。Excel公式显示文件保存的计算结果，缺少缓存时可能为空；完整样式、图片和结果请查看原文件。"/>
    {error?<Alert type="warning" message={error} style={{marginTop:16}}/>:!data?<Spin style={{margin:24}}/>:<>
      {data.truncated?<Alert type="warning" message="文档超出预览范围，当前仅展示部分内容，请查看原文件。"/>:null}
      {data.kind==="document"?<div style={{maxHeight:"65vh",overflow:"auto",overflowWrap:"anywhere"}}>{data.paragraphs?.length?data.paragraphs.map((p,i)=><Typography.Paragraph key={i} style={{whiteSpace:"pre-wrap"}}>{p}</Typography.Paragraph>):<Typography.Paragraph>未提取到文本，请查看原文件中的图片或其他内容。</Typography.Paragraph>}</div>:<Tabs items={data.sheets?.map((sheet,i)=>({key:String(i),label:sheet.name,children:<div style={{maxHeight:"65vh",overflow:"auto"}}><table style={{borderCollapse:"collapse"}}><tbody>{sheet.rows.map((row,ri)=><tr key={ri}>{row.map((cell,ci)=><td key={ci} style={{border:"1px solid #ddd",padding:8,minWidth:90,maxWidth:400,overflowWrap:"anywhere",whiteSpace:"pre-wrap"}}>{cell}</td>)}</tr>)}</tbody></table></div>}))}/>}
    </>}
  </Modal>;
  return {openOffice,officeModal};
}
