// Run with: node scripts/test-api-fresh-read.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const ts = require(path.join(root, "apps/admin-web/node_modules/typescript"));
function load(file, imports = {}) {
  const result = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
  }).outputText;
  new Function("exports", "require", code)(result, name => { assert.ok(name in imports); return imports[name]; });
  return result;
}
const errors = load("packages/shared-api-client/src/errors.ts");
const { createApiClient } = load("packages/shared-api-client/src/index.ts", { "./errors": errors });
(async () => {
  let reads = 0;
  const client = createApiClient({ baseUrl: "", fetcher: async () => new Response(JSON.stringify({ data: { version: ++reads } }), { status: 200 }) });
  assert.equal((await client.request("/review")).version, 1);
  assert.equal((await client.request("/review")).version, 1);
  assert.equal((await client.request("/review", { cache: "no-store" })).version, 2);
  assert.equal((await client.request("/review", { cache: "reload" })).version, 3);
  assert.equal(reads, 3);
  assert.equal((await client.request("/review")).version, 1, "fresh reads must not mutate unrelated regular GET cache semantics");
  await client.request("/edit", { method: "POST", body: "{}" });
  assert.equal((await client.request("/review")).version, 5, "writes still invalidate cached GETs");
  console.log("Explicit fresh GETs bypass TTL cache; normal reuse and write invalidation passed");
})().catch(error => { console.error(error); process.exit(1); });
