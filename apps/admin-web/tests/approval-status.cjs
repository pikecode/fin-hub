const assert = require('node:assert/strict'), fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const output={};new Function('exports',ts.transpileModule(fs.readFileSync(path.join(__dirname,'../app/lib/approvalStatus.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(output);
for(const [raw,label] of [['agree','已通过'],[' RETURNED ','已退回'],['withdrawn','已撤销'],['refuse','已拒绝'],['running','审批中'],['completed','已完成'],['unexpected','未知状态（unexpected）'],['来源暂不可访问，需核实','来源暂不可访问，需核实'],[null,'未提供']])assert.equal(output.approvalStatusMeta(raw).label,label);
console.log('Approval status localization: aliases, casing, whitespace, missing and unknown values passed');
