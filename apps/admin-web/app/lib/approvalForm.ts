/** Normalize DingTalk API envelopes for display only; never infer accounting values. */
export type ApprovalFormField = Record<string, unknown> & {
  id?: string; name?: string; label?: string; componentType?: string; component_type?: string;
  value?: unknown; ext_value?: unknown; extValue?: unknown;
};

function decoded(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

export function approvalFormPayload(raw: unknown): Record<string, unknown> | null {
  const value = decoded(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const root = value as Record<string, unknown>;
  if (Array.isArray(root.form_component_values) || Array.isArray(root.formComponentValues)) return root;
  for (const key of ["process_instance", "processInstance", "result", "data"]) {
    const nested = root[key];
    if (nested && nested !== value) {
      const payload = approvalFormPayload(nested);
      if (payload && (Array.isArray(payload.form_component_values) || Array.isArray(payload.formComponentValues))) return payload;
    }
  }
  return root;
}

export function approvalFormFields(raw: unknown): ApprovalFormField[] {
  const payload = approvalFormPayload(raw);
  const fields = payload?.form_component_values ?? payload?.formComponentValues;
  return Array.isArray(fields) ? fields.filter((v): v is ApprovalFormField => Boolean(v && typeof v === "object" && !Array.isArray(v))) : [];
}

export function approvalTableRows(value: unknown, explicitTable = false): Record<string, unknown>[] {
  const rows = decoded(value);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(row => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const cells = decoded(row.rowValue ?? row.row_value ?? row.value);
    if (!Array.isArray(cells)) return explicitTable ? [row] : [];
    const result: Record<string, unknown> = {};
    for (const cell of cells) {
      if (!cell || typeof cell !== "object") continue;
      const label = cell.label ?? cell.name ?? cell.title ?? cell.key;
      if (label != null) result[String(label)] = cell.value ?? cell.ext_value ?? cell.extValue ?? "";
    }
    return Object.keys(result).length ? [result] : [];
  });
}
