import { Button, Image, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { useEffect, useRef, useState } from "react";
import type { Attachment } from "@fin-hub/shared-types";
import { downloadAttachment, isImageAttachment } from "../lib/attachments";

let sequence = 0;
export function ReceiptAttachment({ attachment, onPreview }: { attachment: Attachment; onPreview: () => void }) {
  const [selector] = useState(() => `receipt-image-${++sequence}`);
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false), alive = useRef(true);
  const image = isImageAttachment(attachment);
  const owner = Taro.getCurrentInstance().page;
  async function load() {
    if (running.current) return;
    running.current = true; setBusy(true); setError("");
    try { const file = await downloadAttachment(attachment); if (alive.current) setPath(file); }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : "图片加载失败"); }
    finally { running.current = false; if (alive.current) setBusy(false); }
  }
  useEffect(() => {
    alive.current = true;
    if (!image) return () => { alive.current = false; };
    let observer: ReturnType<typeof Taro.createIntersectionObserver> | undefined;
    Taro.nextTick(() => {
      if (!alive.current) return;
      try {
        if (!owner) return;
        observer = Taro.createIntersectionObserver(owner);
        observer.relativeToViewport({ bottom: 200 }).observe(`#${selector}`, result => {
          if ((result.intersectionRatio ?? 0) > 0) { observer?.disconnect(); void load(); }
        });
      } catch { /* Manual load remains available when observation is unsupported. */ }
    });
    return () => { alive.current = false; observer?.disconnect(); };
  }, [attachment.id, image, selector]);
  if (!image) return <Button className="receipt-link" onClick={onPreview}><Text className="file-badge">文件</Text><Text>{attachment.file_name}</Text><Text>›</Text></Button>;
  return <View id={selector} className="receipt-link" style={{ display: "block", padding: "12px" }}>
    {path ? <Image src={path} mode="widthFix" style={{ width: "100%", maxHeight: "360px" }} onError={() => { setPath(""); setError("图片无法显示，请重试或查看原文件"); }} onClick={() => { void Taro.previewImage({ current: path, urls: [path] }).catch(() => Taro.showToast({ title: "图片预览失败，请重试", icon: "none" })); }} /> :
      <Button loading={busy} disabled={busy} onClick={() => void load()}>{busy ? "图片加载中" : error || "加载图片"}</Button>}
    <Text style={{ display: "block", fontSize: "12px", overflowWrap: "anywhere" }}>{attachment.file_name}</Text>
    {error ? <Button size="mini" onClick={onPreview}>查看原文件</Button> : null}
  </View>;
}
