"use client";

import "./system-updates.css";
import { useEffect, useMemo, useState } from "react";
import { Alert, message as antdMessage, Button, Card, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Tag, Typography } from "antd";
import { AppShell } from "../components/AppShell";
import { apiClient } from "../lib/api";

type Category = "新增功能" | "功能优化" | "bug修改";
type EffortKind = "未记录" | "实际记录" | "预估" | "人工维护";
type RecordRow = { id: string; date: string; title: string; version: string; category: Category; scopes: string[]; content: string; release_status: string; effort_hours: string | null; effort_kind: EffortKind; source_label: string | null };
type Values = Omit<RecordRow, "id" | "source_label" | "effort_hours"> & { effort_hours?: number | null };
const categories: Category[] = ["新增功能", "功能优化", "bug修改"];
const kinds: EffortKind[] = ["未记录", "实际记录", "预估", "人工维护"];
const scopes = ["网页后台", "微信小程序", "服务端", "文档与运维"];
const colors = { 新增功能: "blue", 功能优化: "green", bug修改: "orange" };
const options = (items: string[]) => items.map(value => ({ value, label: value }));

export default function SystemUpdatesPage() {
  const [message, messageHolder] = antdMessage.useMessage();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<Category>();
  const [scope, setScope] = useState<string>();
  const [editing, setEditing] = useState<RecordRow | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<Values>();
  const kind = Form.useWatch("effort_kind", form);

  async function load() {
    setLoading(true); setError("");
    try { setRows(await apiClient.request<RecordRow[]>("/api/system-updates", { cache: "no-store" })); }
    catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }
  useEffect(() => {
    let active = true;
    apiClient.auth.me().then(user => { if (active) { setAllowed(user.role === "admin"); if (user.role === "admin") void load(); } }).catch(e => { if (active) { setAllowed(false); setError(e.message); } });
    return () => { active = false; };
  }, []);

  const filtered = useMemo(() => rows.filter(row => (!category || row.category === category) && (!scope || row.scopes.includes(scope)) && [row.title, row.content, row.version, row.source_label, row.release_status].join(" ").toLowerCase().includes(search.trim().toLowerCase())), [rows, search, category, scope]);
  const stats = useMemo(() => {
    const byCategory = Object.fromEntries(categories.map(c => [c, 0]));
    const byKind = Object.fromEntries(kinds.map(c => [c, 0]));
    let total = 0, missing = 0;
    for (const row of filtered) {
      if (row.effort_hours === null) { missing++; continue; }
      const hours = Math.round(Number(row.effort_hours) * 100);
      total += hours; byCategory[row.category] += hours; byKind[row.effort_kind] += hours;
    }
    return { total, missing, byCategory, byKind };
  }, [filtered]);

  function edit(row: RecordRow | null) {
    setEditing(row); form.resetFields();
    form.setFieldsValue(row ? { ...row, effort_hours: row.effort_hours === null ? null : Number(row.effort_hours) } : {
      date: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date()), title: "", version: "未发布", category: "功能优化", scopes: ["网页后台"], content: "", release_status: "开发中", effort_kind: "未记录", effort_hours: null,
    });
    setOpen(true);
  }
  async function save() {
    let values: Values;
    try { values = await form.validateFields(); } catch { return; }
    setSaving(true);
    try {
      await apiClient.request(`/api/system-updates${editing ? `/${editing.id}` : ""}`, { method: editing ? "PATCH" : "POST", body: JSON.stringify({ ...values, effort_hours: values.effort_kind === "未记录" ? null : values.effort_hours ?? null }) });
      setOpen(false); message.success("更新记录已保存"); await load();
    } catch (e) { message.error((e as Error).message); } finally { setSaving(false); }
  }
  async function remove(id: string) {
    try { await apiClient.request(`/api/system-updates/${id}`, { method: "DELETE" }); message.success("已删除"); await load(); }
    catch (e) { message.error((e as Error).message); }
  }
  return <AppShell title="系统更新记录" collapseOnSmallScreen>
    {messageHolder}
    {allowed === false ? <Alert type="error" message={error || "仅管理员可查看与维护系统更新记录"} /> : allowed === null ? <Card loading /> : <>
      {error && <Alert type="error" showIcon message={error} action={<Button onClick={load}>重试</Button>} />}
      <Space className="updates-filters" wrap style={{ marginBottom: 16 }}>
        <Input aria-label="搜索更新记录" allowClear placeholder="搜索标题、内容、版本或来源" value={search} onChange={e => setSearch(e.target.value)} style={{ width: 300 }} />
        <Select aria-label="更新类型" allowClear placeholder="全部类型" options={options(categories)} value={category} onChange={setCategory} style={{ width: 140 }} />
        <Select aria-label="涉及终端" allowClear placeholder="全部终端" options={options(scopes)} value={scope} onChange={setScope} style={{ width: 160 }} />
        <Button loading={loading} onClick={load}>刷新</Button><Button type="primary" onClick={() => edit(null)}>新增记录</Button>
      </Space>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>筛选结果 {filtered.length} 条 · 参考耗时合计 {stats.total / 100} 小时 · 耗时未记录 {stats.missing} 条
          {categories.map(c => <Tag key={c} color={colors[c]}>{c} {stats.byCategory[c] / 100} 小时</Tag>)}
          {kinds.filter(k => k !== "未记录").map(k => <Tag key={k}>{k} {stats.byKind[k] / 100} 小时</Tag>)}
        </Space>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>历史执行时间与预估按原文保留，专题汇总不重复填耗时。合计仅供核对，结算以人工确认为准。</Typography.Paragraph>
      </Card>
      <Table<RecordRow> rowKey="id" loading={loading} dataSource={filtered} pagination={{ defaultPageSize: 20, showSizeChanger: true, showTotal: total => `共 ${total} 条` }} scroll={{ x: 1100 }}
        expandable={{ expandedRowRender: row => <><div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{row.content}</div><Typography.Paragraph type="secondary">来源 {row.source_label || "管理员维护"}</Typography.Paragraph></> }}
        columns={[
          { title: "日期", dataIndex: "date", width: 115, sorter: (a, b) => a.date.localeCompare(b.date) },
          { title: "版本", dataIndex: "version", width: 190 },
          { title: "类型", dataIndex: "category", width: 110, render: (v: Category) => <Tag color={colors[v]}>{v}</Tag> },
          { title: "耗时（小时）", width: 140, render: (_, r) => r.effort_hours === null ? "未记录" : <>{r.effort_hours}<br /><Typography.Text type="secondary">{r.effort_kind}</Typography.Text></> },
          { title: "内容", dataIndex: "title", width: 330 },
          { title: "状态与终端", render: (_, r) => <>{r.release_status}<br />{r.scopes.map(s => <Tag key={s}>{s}</Tag>)}</> },
          { title: "操作", fixed: "right", width: 130, render: (_, r) => <Space><Button type="link" onClick={() => edit(r)}>编辑</Button><Popconfirm title="确认删除这条记录？" onConfirm={() => remove(r.id)}><Button type="link" danger>删除</Button></Popconfirm></Space> },
        ]} />
      <Modal title={editing ? "编辑更新记录" : "新增更新记录"} open={open} onCancel={() => !saving && setOpen(false)} onOk={save} confirmLoading={saving} width={740} destroyOnClose>
        <Form form={form} layout="vertical">
          <Form.Item name="date" label="日期" rules={[{ required: true }]}><Input type="date" /></Form.Item>
          <Form.Item name="title" label="标题" rules={[{ required: true, whitespace: true, max: 240 }]}><Input /></Form.Item>
          <Form.Item name="version" label="版本" rules={[{ required: true, whitespace: true, max: 200 }]}><Input /></Form.Item>
          <Form.Item name="category" label="更新类型" rules={[{ required: true }]}><Select options={options(categories)} /></Form.Item>
          <Form.Item name="scopes" label="涉及终端" rules={[{ required: true }]}><Select mode="multiple" options={options(scopes)} /></Form.Item>
          <Form.Item name="release_status" label="发布及验收状态" rules={[{ required: true, whitespace: true, max: 200 }]}><Input /></Form.Item>
          <Form.Item name="effort_kind" label="耗时性质"><Select options={options(kinds)} /></Form.Item>
          <Form.Item name="effort_hours" label="参考耗时（小时）" rules={[{ required: kind !== "未记录", message: "请填写参考小时" }]}><InputNumber disabled={kind === "未记录"} min={0} max={999999} precision={2} style={{ width: "100%" }} /></Form.Item>
          <Form.Item name="content" label="问题、改动与验证说明" rules={[{ required: true, whitespace: true, max: 100000 }]}><Input.TextArea rows={10} /></Form.Item>
        </Form>
      </Modal>
    </>}
  </AppShell>;
}
