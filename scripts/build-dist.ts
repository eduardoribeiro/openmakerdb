import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { colorIndex } from "./lib/color.ts";
import { KINDS, type Kind, loadValidators, readJson, root } from "./lib/schemas.ts";

const validateOnly = process.argv.includes("--validate-only");
const BUNDLE_VERSION = 2;

const walk = (dir: string): string[] =>
  !existsSync(dir) ? [] : readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".json") ? [join(dir, e.name)] : [],
  );

// Deterministic stringify: sorted keys, 2-space indent, trailing newline.
const sortDeep = (v: any): any =>
  Array.isArray(v) ? v.map(sortDeep)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]))
  : v;
const stable = (v: unknown) => JSON.stringify(sortDeep(v), null, 2) + "\n";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const validators = loadValidators();
const sources: Record<string, { name: string; url: string; license: string; notice: string; license_file?: string }> = readJson(join(root, "sources/sources.json"));

const errors: string[] = [];
const warnings: string[] = [];
const items: Record<Kind, any[]> = { brands: [], machines: [], materials: [], accessories: [], profiles: [] };
const fileOf = new Map<string, string>();

for (const kind of KINDS) {
  for (const file of walk(join(root, "data", kind)).sort()) {
    const rel = relative(root, file);
    let doc: any;
    try { doc = readJson(file); } catch (e) { errors.push(`${rel}: invalid JSON (${(e as Error).message})`); continue; }
    const v = validators[kind];
    if (!v(doc)) {
      for (const err of v.errors ?? []) errors.push(`${rel}${err.instancePath || "/"}: ${err.message} ${JSON.stringify(err.params)}`);
      continue;
    }
    const expected = file.split("/").pop()!.replace(/\.json$/, "");
    if (doc.id !== expected) errors.push(`${rel}: id "${doc.id}" must match filename "${expected}"`);
    const key = `${kind}:${doc.id}`;
    if (fileOf.has(key)) errors.push(`${rel}: duplicate ${kind} id "${doc.id}" (also ${fileOf.get(key)})`);
    fileOf.set(key, rel);
    for (const p of doc.provenance) if (!sources[p.source]) errors.push(`${rel}: provenance source "${p.source}" is not in sources/sources.json`);
    items[kind].push(doc);
  }
}

// Referential integrity
const ids = (k: Kind) => new Set(items[k].map((d) => d.id));
const brandIds = ids("brands"), machineIds = ids("machines");
const machineById = new Map(items.machines.map((m) => [m.id, m]));
const materialById = new Map(items.materials.map((m) => [m.id, m]));
const need = (set: Set<string>, id: string, what: string, from: string) => {
  if (!set.has(id)) errors.push(`${from}: ${what} "${id}" does not exist`);
};
for (const m of items.machines) need(brandIds, m.brand_id, "brand_id", fileOf.get(`machines:${m.id}`)!);
const variantIds = new Set<string>();
for (const m of items.materials) {
  const f = fileOf.get(`materials:${m.id}`)!;
  need(brandIds, m.brand_id, "brand_id", f);
  for (const v of m.variants) {
    if (variantIds.has(v.id)) errors.push(`${f}: duplicate variant id "${v.id}" (variant ids are global)`);
    variantIds.add(v.id);
  }
}
for (const a of items.accessories) {
  const f = fileOf.get(`accessories:${a.id}`)!;
  need(brandIds, a.brand_id, "brand_id", f);
  for (const mid of a.compatible_machine_ids ?? []) {
    need(machineIds, mid, "compatible_machine_ids entry", f);
    const mc = machineById.get(mid);
    if (mc && !a.tech_types.includes(mc.tech_type)) errors.push(`${f}: machine "${mid}" is ${mc.tech_type}, not in tech_types ${JSON.stringify(a.tech_types)}`);
  }
}
const matches = (mm: any, mc: any) =>
  (!mm.tech_type || mm.tech_type === mc.tech_type) &&
  (!mm.enclosure || mm.enclosure.includes(mc.enclosure)) &&
  (mm.heated_chamber === undefined || mm.heated_chamber === !!mc.heated_chamber?.active) &&
  (!mm.kinematics || mm.kinematics.includes(mc.kinematics)) &&
  (!mm.min_build_volume_mm || (["x", "y", "z"] as const).every((a) => mm.min_build_volume_mm[a] === undefined || mc.build_volume_mm[a] >= mm.min_build_volume_mm[a]));
for (const p of items.profiles) {
  const f = fileOf.get(`profiles:${p.id}`)!;
  const mat = materialById.get(p.material_id);
  if (!mat) errors.push(`${f}: material_id "${p.material_id}" does not exist`);
  else {
    if (mat.tech_type !== p.tech_type) errors.push(`${f}: tech_type "${p.tech_type}" differs from material "${mat.id}" (${mat.tech_type})`);
    if (p.variant_id && !mat.variants.some((v: any) => v.id === p.variant_id)) errors.push(`${f}: variant_id "${p.variant_id}" is not a variant of "${mat.id}"`);
  }
  if (p.machine_id) {
    need(machineIds, p.machine_id, "machine_id", f);
    const mc = machineById.get(p.machine_id);
    if (mc && mc.tech_type !== p.tech_type) errors.push(`${f}: tech_type "${p.tech_type}" differs from machine "${mc.id}" (${mc.tech_type})`);
  }
  if (p.machine_match && !items.machines.some((mc) => matches(p.machine_match, mc))) warnings.push(`${f}: machine_match matches no known machine`);
}

for (const w of warnings) console.warn(`warn  ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`error ${e}`);
  console.error(`\n${errors.length} error(s); dist not written.`);
  process.exit(1);
}
const total = KINDS.reduce((n, k) => n + items[k].length, 0);
console.log(`validated ${total} files (${KINDS.map((k) => `${items[k].length} ${k}`).join(", ")})`);
if (validateOnly) process.exit(0);

// ---------------- build dist ----------------
const byId = <T extends { id: string }>(a: T[]) => [...a].sort((x, y) => x.id.localeCompare(y.id));
const all = Object.fromEntries(KINDS.map((k) => [k, byId(items[k])])) as Record<Kind, any[]>;

/** One technology's slice: its machines and materials, profiles for those materials, and the brands they use. */
function slice(tech: string): Record<Kind, any[]> {
  const machines = items.machines.filter((m) => m.tech_type === tech);
  const materials = items.materials.filter((m) => m.tech_type === tech);
  const machineIdSet = new Set(machines.map((m) => m.id));
  const materialIdSet = new Set(materials.map((m) => m.id));
  const profiles = items.profiles.filter((p) => p.tech_type === tech && materialIdSet.has(p.material_id) && (!p.machine_id || machineIdSet.has(p.machine_id)));
  const accessories = items.accessories.filter((a) => a.tech_types.includes(tech));
  const used = new Set([...machines, ...materials, ...accessories].map((x) => x.brand_id));
  return { brands: byId(items.brands.filter((b) => used.has(b.id))), machines: byId(machines), materials: byId(materials), accessories: byId(accessories), profiles: byId(profiles) };
}

// NOTICE.md: every source that contributed to a record, with its notice and (when it has one) its licence text.
const usedSources = [...new Set(KINDS.flatMap((k) => items[k].flatMap((d) => d.provenance.map((p: any) => p.source as string))))].sort();
const notice = [
  "# Notices",
  "",
  "openmakerdb is a collection. Original contributions are CC0 1.0; records imported from other databases keep their",
  "upstream licence, recorded in each record's `provenance`. The sources used in this bundle:",
  "",
  ...usedSources.flatMap((key) => {
    const s = sources[key];
    const text = s.license_file ? readFileSync(join(root, s.license_file), "utf8").trim() : null;
    return [`## ${s.name} (${s.license})`, "", s.notice, "", ...(text ? ["```text", text, "```", ""] : [])];
  }),
].join("\n");

const out = join(root, "dist/v1");
mkdirSync(out, { recursive: true });
const counts = (d: Record<Kind, any[]>) => Object.fromEntries(KINDS.map((k) => [k, d[k].length]));
const files: Record<string, { body: string; counts?: Record<string, number> }> = {
  "all.json": { body: stable({ version: BUNDLE_VERSION, ...all }), counts: counts(all) },
  "fdm.json": { body: stable({ version: BUNDLE_VERSION, ...slice("fdm") }), counts: counts(slice("fdm")) },
  "sla.json": { body: stable({ version: BUNDLE_VERSION, ...slice("sla") }), counts: counts(slice("sla")) },
  "color-index.json": { body: stable({ version: BUNDLE_VERSION, ...colorIndex(items.materials, items.brands) }) },
  "NOTICE.md": { body: notice + "\n" },
};
for (const [name, f] of Object.entries(files)) writeFileSync(join(out, name), f.body);

const index = {
  version: BUNDLE_VERSION,
  generated_at: process.env.SOURCE_DATE_EPOCH ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString() : new Date().toISOString(),
  sources: usedSources,
  files: Object.fromEntries(Object.entries(files).sort().map(([name, f]) => [name, { path: name, sha256: sha256(f.body), bytes: Buffer.byteLength(f.body), ...(f.counts ? { counts: f.counts } : {}) }])),
};
writeFileSync(join(out, "index.json"), stable(index));
console.log(`wrote dist/v1/{index,fdm,sla,all,color-index}.json and NOTICE.md`);
