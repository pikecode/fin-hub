// Run with: node scripts/test-page-loading.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, 'apps/admin-web/node_modules/typescript'));
function load(file, name, context) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let node;
  function visit(n) { if (ts.isFunctionDeclaration(n) && n.name?.text === name) node = n; ts.forEachChild(n, visit); }
  visit(ast); assert.ok(node);
  const code = ts.transpileModule(node.getText(ast) + `\nglobalThis.run = ${name};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2021 },
  }).outputText;
  vm.createContext(context); vm.runInContext(code, context);
  return context.run;
}
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const tick = () => new Promise(resolve => setImmediate(resolve));
(async () => {
  let calls = 0, pending = deferred();
  const jobs = { syncJobsRequest: { current: null },
    loadAllDingTalkPages: async read => { calls++; return read(1, 50); },
    apiClient: { dingtalk: { listSyncJobs: () => pending.promise } },
  };
  const read = load('apps/admin-web/app/dingtalk/page.tsx', 'readSyncJobs', jobs);
  const first = read(), second = read();
  assert.equal(first, second); assert.equal(calls, 1);
  pending.resolve([{ id: 'job', status: 'running' }]);
  assert.equal((await first)[0].status, 'running');
  pending = deferred(); const next = read(); assert.equal(calls, 2);
  pending.reject(new Error('temporary')); await assert.rejects(next);
  pending = deferred(); const recovered = read(); pending.resolve([]); await recovered;
  assert.equal(calls, 3); assert.equal(jobs.syncJobsRequest.current, null);

  for (const mode of ['success', 'balance-error', 'stale']) {
    const list = deferred(), balance = deferred(); let listStarted = false, balanceStarted = false;
    const state = {}, context = { URLSearchParams, listPageSize: 30, queryStoreId: 'store',
      loadRequestIdRef: { current: 0 }, appliedFiltersRef: { current: null },
      filterForm: { getFieldsValue: () => ({ direction: 'income' }) },
      buildFilterParams: () => '?store_id=store&direction=income',
      getStores: async () => [], getLedgers: async () => [],
      apiClient: { bankTransactions: { list: query => { listStarted = true; assert.ok(query.includes('direction=income')); return list.promise; } },
        bankBalance: { get: id => { balanceStarted = true; assert.equal(id, 'store'); return balance.promise; } } },
    };
    for (const key of ['IsLoading', 'ErrorMessage', 'Stores', 'Ledgers', 'Transactions', 'ListPage', 'ListPageSize', 'ListTotal', 'BankBalance']) context['set' + key] = value => { state[key] = value; };
    const run = load('apps/admin-web/app/bank/page.tsx', 'loadData', context);
    const result = run(undefined, 2, 30);
    assert.ok(listStarted && balanceStarted, 'list and balance must start concurrently');
    if (mode === 'stale') context.loadRequestIdRef.current++;
    list.resolve({ items: [{ id: 'bank' }], total: 31 }); await tick();
    if (mode !== 'stale') { assert.equal(state.Transactions[0].id, 'bank'); assert.equal(state.ListPage, 2); }
    if (mode === 'balance-error') balance.reject(new Error('balance unavailable'));
    else balance.resolve({ balance_amount: '123.45' });
    await result;
    if (mode === 'stale') { assert.equal(state.Transactions, undefined); assert.equal(state.BankBalance, undefined); }
    else if (mode === 'balance-error') { assert.ok(state.ErrorMessage); assert.equal(state.Transactions[0].id, 'bank'); }
    else { assert.equal(state.BankBalance.balance_amount, '123.45'); assert.equal(state.IsLoading, false); }
  }
  console.log('Concurrent reads, no settled job cache, failure recovery, list preservation and stale-request guards passed');
})().catch(error => { console.error(error); process.exit(1); });
