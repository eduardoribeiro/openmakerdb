import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const validateOnly = process.argv.includes("--validate-only");
const KINDS = ["brands", "machines", "materials", "profiles"] as const;
type Kind = (typeof KINDS)[number];
const SCHEMA_FOR: Record<Kind, string> = { brands: "brand", machines: "machine", materials: "material", profiles: "profile" };

const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".json") ? [join(dir, e.name)] : [],
  );

// Deterministic stringify: sorted keys, 2-space indent, trailing newline.
const sortDeep = (v: any): any =>
  Array.isArray(v) ? v.map(sortDeep)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]))
  : v;
const stable = (v: unknown) => JSON.stringify(sortDeep(v), null, 2) + "\n";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
addFormats(ajv);
ajv.addSchema(readJson(join(root, "schemas/common.schema.json")));
const validators = Object.fromEntries(
  KINDS.map((k) => [k, ajv.compile(readJson(join(root, `schemas/${SCHEMA_FOR[k]}.schema.json`)))]),
) as Record<Kind, ReturnType<typeof ajv.compile>>;

const errors: string[] = [];
const warnings: string[] = [];
const items: Record<Kind, any[]> = { brands: [], machines: [], materials: [], profiles: [] };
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
    items[kind].push(doc);
  }
}

// Referential integrity
const ids = (k: Kind) => new Set(items[k].map((d) => d.id));
const brandIds = ids("brands"), machineIds = ids("machines"), materialIds = ids("materials");
const need = (set: Set<string>, id: string, what: string, from: string) => {
  if (!set.has(id)) errors.push(`${from}: ${what} "${id}" does not exist`);
};
for (const m of items.machines) need(brandIds, m.brand_id, "brand_id", fileOf.get(`machines:${m.id}`)!);
for (const m of items.materials) {
  const f = fileOf.get(`materials:${m.id}`)!;
  need(brandIds, m.brand_id, "brand_id", f);
  const vids = new Set<string>();
  for (const v of m.variants) { if (vids.has(v.id)) errors.push(`${f}: duplicate variant id "${v.id}"`); vids.add(v.id); }
}
const matches = (mm: any, mc: any) =>
  (!mm.tech_type || mm.tech_type === mc.tech_type) &&
  (!mm.enclosure || mm.enclosure.includes(mc.enclosure)) &&
  (mm.heated_chamber === undefined || mm.heated_chamber === mc.heated_chamber.active) &&
  (!mm.kinematics || mm.kinematics.includes(mc.kinematics)) &&
  (!mm.min_build_volume_mm || (["x", "y", "z"] as const).every((a) => mm.min_build_volume_mm[a] === undefined || mc.build_volume_mm[a] >= mm.min_build_volume_mm[a]));
for (const p of items.profiles) {
  const f = fileOf.get(`profiles:${p.id}`)!;
  need(materialIds, p.material_id, "material_id", f);
  if (p.machine_id) need(machineIds, p.machine_id, "machine_id", f);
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

// Build dist
const byId = <T extends { id: string }>(a: T[]) => [...a].sort((x, y) => x.id.localeCompare(y.id));
const all = Object.fromEntries(KINDS.map((k) => [k, byId(items[k])]));
const fdmMachines = items.machines.filter((m) => m.tech_type === "fdm");
const fdmMaterials = items.materials.filter((m) => m.tech_type === "fdm");
const fdmMachineIds = new Set(fdmMachines.map((m) => m.id));
const fdmMaterialIds = new Set(fdmMaterials.map((m) => m.id));
const fdmProfiles = items.profiles.filter((p) => fdmMaterialIds.has(p.material_id) && (!p.machine_id || fdmMachineIds.has(p.machine_id)));
const usedBrands = new Set([...fdmMachines, ...fdmMaterials].map((x) => x.brand_id));
const fdm = {
  brands: byId(items.brands.filter((b) => usedBrands.has(b.id))),
  machines: byId(fdmMachines), materials: byId(fdmMaterials), profiles: byId(fdmProfiles),
};

const out = join(root, "dist/v1");
mkdirSync(out, { recursive: true });
const files: Record<string, { body: string; counts: Record<string, number> }> = {
  "all.json": { body: stable({ version: 1, ...all }), counts: Object.fromEntries(KINDS.map((k) => [k, all[k].length])) },
  "fdm.json": { body: stable({ version: 1, ...fdm }), counts: Object.fromEntries(KINDS.map((k) => [k, (fdm as any)[k].length])) },
};
for (const [name, f] of Object.entries(files)) writeFileSync(join(out, name), f.body);

const index = {
  version: 1,
  generated_at: process.env.SOURCE_DATE_EPOCH ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString() : new Date().toISOString(),
  files: Object.fromEntries(Object.entries(files).sort().map(([name, f]) => [name, { path: name, sha256: sha256(f.body), bytes: Buffer.byteLength(f.body), counts: f.counts }])),
};
writeFileSync(join(out, "index.json"), stable(index));
console.log(`wrote dist/v1/{index,fdm,all}.json`);
