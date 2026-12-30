// One-off: converts schema_version 1 records to version 2. Safe to re-run (already-migrated files are skipped).
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TODAY = "2026-12-30";
const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const write = (p: string, v: unknown) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(v, null, 2) + "\n"); };
const maintainer = (url?: string) => [{ source: "maintainer", license: "CC0-1.0", last_synced: TODAY, ...(url ? { url } : {}) }];
const upper = (h: string) => h.toUpperCase();

for (const f of readdirSync(join(root, "data/brands"))) {
  const p = join(root, "data/brands", f); const d = read(p);
  if (d.schema_version === 2) continue;
  write(p, { ...d, schema_version: 2, provenance: maintainer(d.website) });
}

for (const f of readdirSync(join(root, "data/machines"), { withFileTypes: true })) {
  if (!f.isFile()) continue;
  const p = join(root, "data/machines", f.name); const d = read(p);
  const out = { ...d, schema_version: 2, provenance: maintainer(d.url) };
  write(join(root, "data/machines", d.brand_id, f.name), out);
  renameSync(p, p + ".migrated"); // replaced below
}

for (const f of readdirSync(join(root, "data/materials"), { withFileTypes: true })) {
  if (!f.isFile()) continue;
  const p = join(root, "data/materials", f.name); const d = read(p);
  const specs = { ...d.specs };
  if (specs.drying?.hours !== undefined) { specs.drying = { temp_c: specs.drying.temp_c, duration_h: specs.drying.hours }; }
  const variants = d.variants.map((v: any) => ({
    id: v.id, name: v.color_name, ...(v.color_hex ? { hex: upper(v.color_hex) } : {}),
    ...(v.finish && v.finish !== "standard" ? { finish: v.finish } : {}),
    ...(v.net_weight_g ? { sizes: [{ net_weight_g: v.net_weight_g, ...(v.gtin ? { gtin: { spool: v.gtin } } : {}), ...(v.sku ? { sku: v.sku } : {}) }] } : {}),
  }));
  const prov = d.provenance;
  const provenance = [{ source: prov.source === "seed" ? "maintainer" : prov.source, ...(prov.upstream_id ? { upstream_id: prov.upstream_id } : {}), license: prov.license, last_synced: prov.last_synced }];
  write(join(root, "data/materials", d.brand_id, f.name), { ...d, schema_version: 2, specs, variants, provenance });
  renameSync(p, p + ".migrated");
}

for (const f of readdirSync(join(root, "data/profiles"))) {
  const p = join(root, "data/profiles", f); const d = read(p);
  if (d.schema_version === 2) continue;
  const env: any = { ...d.environment };
  if (env.humidity_pct) { env.relative_humidity_pct = env.humidity_pct; delete env.humidity_pct; }
  if (env.enclosure_closed !== undefined) { env.enclosure_state = env.enclosure_closed ? "closed" : "open"; delete env.enclosure_closed; }
  write(p, { ...d, schema_version: 2, tech_type: "fdm", environment: env, trust: { tier: "community_unverified" }, provenance: maintainer() });
}
console.log("migrated; remove *.migrated files after reviewing the diff");
