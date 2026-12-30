// Shared runner for the upstream sync scripts.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Catalog, Report, type BrandCand, type MaterialCand, type SourceCtx } from "./catalog.ts";
import { loadValidators, readJson, root } from "./schemas.ts";
import { fetchTree, headSha, readLock, writeLock } from "./upstream.ts";

export interface Mapped { brand: BrandCand; materials: MaterialCand[] }
export interface SyncSpec {
  key: string;                 // key in sources/sources.json
  repo: string;                // owner/name
  map: (treeDir: string, report: Report) => Mapped[];
}

/** `--update` moves the pin to the upstream head; `--tree <dir>` syncs from a local checkout (no network, lock untouched). */
export async function runSync(spec: SyncSpec, argv = process.argv.slice(2)) {
  const update = argv.includes("--update");
  const treeArg = argv.includes("--tree") ? argv[argv.indexOf("--tree") + 1] : undefined;
  const sources = readJson(join(root, "sources/sources.json"));
  const date = process.env.SYNC_DATE ?? new Date().toISOString().slice(0, 10);
  const src: SourceCtx = { key: spec.key, license: sources[spec.key].license, date };

  let tree = treeArg, sha = "local";
  if (!tree) {
    const lock = readLock(spec.key);
    sha = update || !lock ? await headSha(spec.repo) : lock.sha;
    tree = await fetchTree(spec.repo, sha);
  }
  const report = new Report();
  const catalog = Catalog.load();
  const mapped = spec.map(tree, report);
  for (const { brand, materials } of mapped) {
    const brandId = catalog.upsertBrand(brand, src, report);
    for (const m of materials) catalog.mergeMaterial(brandId, m, src, report);
  }
  // Never write records that fail the schema: a bad upstream value must be handled (sanitised in the mapper) or fixed upstream.
  const v = loadValidators();
  const bad: string[] = [];
  for (const b of catalog.brands.values()) if (!v.brands(b)) bad.push(`brand ${b.id}: ${(v.brands.errors ?? []).map((e) => `${e.instancePath} ${e.message}`).join("; ")}`);
  for (const m of catalog.materials.values()) if (!v.materials(m)) bad.push(`material ${m.id}: ${(v.materials.errors ?? []).map((e) => `${e.instancePath} ${e.message}`).join("; ")}`);
  if (bad.length) {
    console.error(`${bad.length} record(s) fail the schema; nothing written:\n` + bad.slice(0, 25).map((x) => `  ${x}`).join("\n"));
    process.exit(1);
  }
  const { written } = catalog.save();
  if (!treeArg) writeLock(spec.key, { repo: spec.repo, sha, synced_at: date });
  mkdirSync(join(root, "reports"), { recursive: true });
  writeFileSync(join(root, "reports", `merge-${spec.key}.md`), report.toMarkdown(`${sources[spec.key].name} sync (${sha.slice(0, 12)})`));
  console.log(`${spec.key} @ ${sha.slice(0, 12)}: ${mapped.length} brands, ${mapped.reduce((n, m) => n + m.materials.length, 0)} materials read; ` +
    `created ${report.created.brands}/${report.created.materials}/${report.created.variants} (brands/materials/variants), ` +
    `merged ${report.merged.brands}/${report.merged.materials}/${report.merged.variants}, unchanged ${report.unchanged.brands}/${report.unchanged.materials}, ` +
    `skipped ${report.skipped.length}, near-misses ${report.nearMisses.length}; wrote ${written} files. Report: reports/merge-${spec.key}.md`);
}
