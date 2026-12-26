"use client";

import "./system-updates.css";
import { useEffect, useMemo, useState } from "react";
import { Alert, message as antdMessage, Button, Card, Form, Input, InputNumber, Modal, Col, Row, ConfigProvider, Tooltip, Popconfirm, Select, Space, Table, Tag, Typography } from "antd";
import { EditOutlined, DeleteOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, InfoCircleOutlined } from "@ant-design/icons";
import { AppShell } from "../components/AppShell";
import { apiClient } from "../lib/api";

type Category = "新增功能" | "功能优化" | "bug修改";
type EffortKind = "未记录" | "实际记录" | "预估" | "人工维护";
type RecordRow = { id: string; date: string; title: string; version: string; category: Category; scopes: string[]; content: string; release_status: string; effort_hours: string | null; effort_kind: EffortKind; source_label: string | null };
type Values = Omit<RecordRow, "id" | "source_label" | "effort_hours"> & { effort_hours?: number | null };
const categories: Category[] = ["新增功能", "功能优化", "bug修改"];
const kinds: EffortKind[] = ["未记录", "实际记录", "预估", "人工维护"];
const kindLabel = (value: EffortKind) => value === "人工维护" ? "综合核算" : value;
const scopes = ["网页后台", "微信小程序", "服务端", "文档与运维"];
const colors = { 新增功能: "blue", 功能优化: "green", bug修改: "orange" };
const updatesTheme = { token: { colorPrimary: "#147d64", colorInfo: "#147d64", colorText: "#26333c", colorTextSecondary: "#667085", colorTextTertiary: "#66717c", colorBorder: "#e1e6eb", colorBorderSecondary: "#edf0ee", colorError: "#b42318", borderRadius: 4, fontSize: 13, controlHeight: 34, fontFamily: 'Arial, "PingFang SC", "Microsoft YaHei", sans-serif' }, components: {
  Table: { cellPaddingBlockSM: 10, cellPaddingInlineSM: 12, cellFontSizeSM: 13, headerBg: "#f9fafb", headerColor: "#26333c", borderColor: "#edf0ee", rowHoverBg: "#fafafa" },
  Button: { fontWeight: 400, borderRadius: 4 }, Input: { borderRadius: 4 }, Select: { borderRadius: 4 }, Form: { labelFontSize: 13 },
} };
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
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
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
  const actions = <ConfigProvider theme={updatesTheme} button={{ autoInsertSpace: false }}><Space size={8}>
    <Button aria-label="刷新" icon={<ReloadOutlined />} loading={loading} onClick={load}>刷新</Button>
    {allowed && <Button aria-label="新增记录" type="primary" icon={<PlusOutlined />} onClick={() => edit(null)}>新增记录</Button>}
  </Space></ConfigProvider>;

  return <AppShell title="系统更新记录" collapseOnSmallScreen action={allowed ? actions : undefined}>
    <ConfigProvider theme={updatesTheme} button={{ autoInsertSpace: false }}>
    {messageHolder}
    {allowed === false ? <Alert type="error" message={error || "仅管理员可查看与维护系统更新记录"} /> : allowed === null ? <Card loading /> : <section className="updates-page">
      {error && <Alert type="error" showIcon message={error} action={<Button onClick={load}>重试</Button>} />}
      <div className="updates-filters">
        <Input className="updates-search" aria-label="搜索更新记录" allowClear prefix={<SearchOutlined />} placeholder="搜索功能名称、内容或版本" value={search} onChange={e => setSearch(e.target.value)} />
        <Select aria-label="更新类型" allowClear placeholder="全部类型" options={options(categories)} value={category} onChange={setCategory} />
        <Select aria-label="涉及终端" allowClear placeholder="全部终端" options={options(scopes)} value={scope} onChange={setScope} />
      </div>
      <div className="updates-stats" data-testid="updates-stats">
        <Space size={16} wrap>
          <span>筛选结果 <strong>{filtered.length}</strong> 条</span>
          <span>综合工时合计 <strong className="updates-total-hours">{stats.total / 100}</strong> 小时</span>
          <Tooltip title={`实际记录 ${stats.byKind["实际记录"] / 100} 小时，预估 ${stats.byKind["预估"] / 100} 小时，综合核算 ${stats.byKind["人工维护"] / 100} 小时，未记录 ${stats.missing} 条。综合核算包含需求分析、设计与逻辑梳理、执行和人工验证，按已完成范围回顾核算，非逐项计时实测。重复汇总不叠加，结算以人工确认为准。`}>
            <Button type="text" size="small" icon={<InfoCircleOutlined />} aria-label="查看耗时统计口径" />
          </Tooltip>
        </Space>
        <Space size={12} wrap>{categories.map(c => <Tag key={c} color={colors[c]}>{c} {stats.byCategory[c] / 100} 小时</Tag>)}</Space>
      </div>
      <Table<RecordRow> rowKey="id" size="small" loading={loading} dataSource={filtered} pagination={{ defaultPageSize: 10, showSizeChanger: true, showTotal: total => `共 ${total} 条` }} scroll={{ x: 1080 }}
        columns={[
          { title: "日期", dataIndex: "date", width: 115, render: (value: string) => <strong>{value}</strong> },
          { title: "版本", dataIndex: "version", width: 165, render: (value: string) => <Tooltip title={value} trigger={["hover", "focus"]}><Typography.Text tabIndex={0} className="updates-version" type="secondary">{value}</Typography.Text></Tooltip> },
          { title: "类型", dataIndex: "category", width: 96, render: (v: Category) => <Tag color={colors[v]}>{v}</Tag> },
          { title: "工时（小时）", width: 120, render: (_, r) => r.effort_hours === null ? <Typography.Text type="secondary">—</Typography.Text> : <Tooltip title={kindLabel(r.effort_kind)}>{r.effort_hours} 小时</Tooltip> },
          { title: "内容", width: 460, render: (_, r) => <div>
            <div className="updates-content-heading"><strong>{r.title}</strong><Button type="link" size="small" className="updates-expand" aria-expanded={Boolean(expandedIds[r.id])} onClick={() => setExpandedIds(ids => ({ ...ids, [r.id]: !ids[r.id] }))}>{expandedIds[r.id] ? "收起" : "查看更多"}</Button></div>
            {expandedIds[r.id] && <div className="updates-content-detail">
              <Typography.Paragraph className="updates-record-content" type="secondary">{r.content}</Typography.Paragraph>
              <Space wrap size={[4, 4]}>{r.scopes.map(s => <Tag key={s}>{s}</Tag>)}<Typography.Text type="secondary">{r.release_status}</Typography.Text></Space>
              <div className="updates-source"><Typography.Text type="secondary">来源 {r.source_label || "管理员维护"} · 工时口径 {kindLabel(r.effort_kind)}</Typography.Text></div>
            </div>}
          </div> },
          { title: "操作", fixed: "right", width: 124, render: (_, r) => <Space size={4}><Button aria-label="编辑" type="link" size="small" icon={<EditOutlined />} onClick={() => edit(r)}>编辑</Button><Popconfirm title="确认删除这条更新记录？" onConfirm={() => remove(r.id)}><Button aria-label="删除" type="link" size="small" danger icon={<DeleteOutlined />}>删除</Button></Popconfirm></Space> },
        ]} />
      <Modal title={editing ? "编辑更新记录" : "新增更新记录"} open={open} onCancel={() => !saving && setOpen(false)} onOk={save} okText="保存" confirmLoading={saving} width={640} destroyOnClose>
        <Form form={form} layout="vertical" className="updates-form">
          <Row gutter={12}>
            <Col xs={24} sm={12}><Form.Item name="date" label="日期" rules={[{ required: true }]}><Input type="date" /></Form.Item></Col>
            <Col xs={24} sm={12}><Form.Item name="category" label="更新类型" rules={[{ required: true }]}><Select options={options(categories)} /></Form.Item></Col>
            <Col xs={24} sm={12}><Form.Item name="version" label="版本" rules={[{ required: true, whitespace: true, max: 200 }]}><Input /></Form.Item></Col>
            <Col xs={24} sm={12}><Form.Item name="scopes" label="涉及终端" rules={[{ required: true }]}><Select mode="multiple" options={options(scopes)} /></Form.Item></Col>
          </Row>
          <Form.Item name="title" label="标题" rules={[{ required: true, whitespace: true, max: 240 }]}><Input /></Form.Item>
          <Form.Item name="content" label="问题、改动与验证说明" rules={[{ required: true, whitespace: true, max: 100000 }]}><Input.TextArea rows={5} /></Form.Item>
          <Form.Item name="release_status" label="发布及验收状态" rules={[{ required: true, whitespace: true, max: 200 }]}><Input /></Form.Item>
          <Row gutter={12}>
            <Col xs={24} sm={12}><Form.Item name="effort_kind" label="工时口径"><Select options={kinds.map(value => ({ value, label: kindLabel(value) }))} /></Form.Item></Col>
            <Col xs={24} sm={12}><Form.Item name="effort_hours" label="综合工时（小时）" rules={[{ required: kind !== "未记录", message: "请填写工时" }]}><InputNumber disabled={kind === "未记录"} min={0} max={999999} precision={2} style={{ width: "100%" }} /></Form.Item></Col>
          </Row>
        </Form>
      </Modal>
    </section>}
    </ConfigProvider>
  </AppShell>;
}
