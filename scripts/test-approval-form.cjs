// Run with: node scripts/test-approval-form.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const ts = require(path.join(root, "apps/admin-web/node_modules/typescript"));
const exportsObject = {};
new Function("exports", ts.transpileModule(fs.readFileSync(path.join(root,
  "apps/admin-web/app/lib/approvalForm.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText)(exportsObject);
const { approvalFormPayload, approvalFormFields, approvalTableRows } = exportsObject;
const fields = [{ name: "汇总金额", value: "7097" }, { name: "明细", componentType: "TableField", value: JSON.stringify([
  { rowValue: [{ label: "内容", value: "菌子" }, { label: "金额", value: "634" }] },
  { row_value: [{ name: "内容", value: "鸡肉" }, { name: "金额", value: "6463" }] },
]) }];
for (const body of [{ form_component_values: fields }, { formComponentValues: fields }]) {
  for (const payload of [body, { result: { process_instance: body } }, { data: { processInstance: body } }]) {
    assert.deepEqual(approvalFormFields(JSON.stringify(payload)), fields);
    assert.equal(approvalFormPayload(payload).form_component_values ?? approvalFormPayload(payload).formComponentValues, fields);
  }
}
assert.deepEqual(approvalTableRows(fields[1].value), [{ 内容: "菌子", 金额: "634" }, { 内容: "鸡肉", 金额: "6463" }]);
assert.deepEqual(approvalTableRows([{ rowValue: JSON.stringify([{ label: "金额", value: 0 }]) }]), [{ 金额: 0 }]);
const files = [{ name: "凭证.png", url: "https://example.com/receipt.png" }];
assert.deepEqual(approvalTableRows(files), [], "attachments must remain regular fields");
assert.deepEqual(approvalTableRows([{ 内容: "鸡肉", 金额: "6463" }], true), [{ 内容: "鸡肉", 金额: "6463" }]);
assert.deepEqual(approvalFormFields("invalid json"), []);
assert.deepEqual(approvalFormFields({ result: null }), []);
assert.deepEqual(approvalTableRows([null, 3, { rowValue: [null, "bad"] }]), []);
console.log("Approval form envelopes, mixed table rows, zero values and attachment separation passed");
