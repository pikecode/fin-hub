"use client";
import { Card, Space, Table, Typography } from "antd";
import type { ReactNode } from "react";
import { approvalFormFields, approvalTableRows } from "../lib/approvalForm";

export function ApprovalFormContent({ raw, renderValue }: { raw: unknown; renderValue?: (value: unknown) => ReactNode }) {
  const render = renderValue ?? ((value: unknown) => value == null || value === "" ? "—" : typeof value === "object" ? JSON.stringify(value) : String(value));
  const fields = approvalFormFields(raw).map((field, index) => ({
    id: `${field.id || field.name || "field"}-${index}`, label: String(field.name ?? field.label ?? field.id ?? "字段"),
    value: field.value ?? field.ext_value ?? field.extValue,
    rows: approvalTableRows(field.value ?? field.ext_value ?? field.extValue, (field.componentType ?? field.component_type) === "TableField"),
  }));
  return <Space direction="vertical" style={{ width: "100%" }} size="middle">
    <Card size="small" title="表单字段">
      {fields.length ? <Table rowKey="id" size="small" pagination={false} dataSource={fields.filter(f => !f.rows.length)}
        columns={[{ title: "字段", dataIndex: "label", width: 180 }, { title: "值", render: (_, f) => <div style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{render(f.value)}</div> }]} />
        : <Typography.Text type="secondary">未提供表单字段，可重试读取审批详情</Typography.Text>}
    </Card>
    {fields.filter(f => f.rows.length).map(field => <Card key={field.id} size="small" title={field.label}>
      <Table rowKey={(_, index) => `${field.id}-${index}`} size="small" pagination={false} dataSource={field.rows} scroll={{ x: "max-content" }}
        columns={Array.from(new Set(field.rows.flatMap(Object.keys))).map(key => ({ title: key, dataIndex: key, width: 180, render: value => render(value) }))} />
    </Card>)}
  </Space>;
}
