// Syncs materials, colours and spool weights from SpoolmanDB (MIT). Lower precedence than OFD: it fills gaps,
// and adds brands/materials OFD doesn't have.
// Upstream layout: filaments/<maker>.json = { manufacturer, filaments: [{ name (may contain {color_name}), material, density,
// weights[{weight, spool_weight, spool_type}], diameters[], colors[{name, hex|hexes, ...}], finish, pattern, ... }] }
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MaterialCand, Report, SizeCand, VariantCand } from "./lib/catalog.ts";
import { hex, materialClass, slug } from "./lib/normalize.ts";
import { runSync, type Mapped } from "./lib/sync.ts";

const REPO = "Donkie/SpoolmanDB";
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const pos = (v: unknown) => { const n = num(v); return n !== undefined && n > 0 ? n : undefined; };
const prune = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(typeof v === "object" && v !== null && !Array.isArray(v) && !Object.keys(v).length))) as T;
const range = (r: unknown) => (Array.isArray(r) && r.length === 2 && num(r[0]) !== undefined && num(r[1]) !== undefined && r[0] <= r[1] ? { min: r[0], max: r[1] } : undefined);

const FILL: Record<string, string> = { "glass fiber": "glass-fiber", "carbon fiber": "carbon-fiber", wood: "wood-fill" };
const FINISH: Record<string, string> = { matte: "matte", glossy: "glossy" };

/** `"Basic {color_name}"` -> `"Basic"`; a name that is only the placeholder becomes the material class. */
export function materialName(template: string, cls: string): string {
  const n = template.replace(/\{color_name\}/gi, " ").replace(/\s+/g, " ").replace(/^[\s\-–—:,.]+|[\s\-–—:,.]+$/g, "").trim();
  return n || cls;
}

export function mapFilament(maker: string, f: any, fileName: string, report: Report): MaterialCand | undefined {
  const cls = typeof f.material === "string" ? materialClass(f.material) : undefined;
  if (!cls) { report.skipped.push(`${maker}/${f.name}: unusable material "${f.material}"`); return undefined; }
  if (!Array.isArray(f.colors) || !f.colors.length) { report.skipped.push(`${maker}/${f.name}: no colors`); return undefined; }
  const name = materialName(String(f.name ?? ""), cls);
  const id = `${slug(maker)}/${slug(name, 60)}/${slug(cls, 20)}`;
  const weights: any[] = Array.isArray(f.weights) ? f.weights : [];
  const diameters: number[] = (Array.isArray(f.diameters) ? f.diameters : []).filter((d: unknown) => pos(d) !== undefined);

  const sizes: SizeCand[] = [];
  for (const d of diameters.length ? diameters : [undefined]) {
    for (const w of weights.length ? weights : [{}]) {
      const s = prune({ net_weight_g: pos(w.weight), diameter_mm: d, spool_type: typeof w.spool_type === "string" ? w.spool_type : undefined, tare_weight_g: num(w.spool_weight) !== undefined && w.spool_weight >= 0 ? w.spool_weight : undefined }) as SizeCand;
      if (Object.keys(s).length) sizes.push(s);
    }
  }
  const spoolTypes = new Map<string, object>();
  for (const w of weights) if (num(w.spool_weight) !== undefined && w.spool_weight >= 0) { const st = { type: typeof w.spool_type === "string" ? w.spool_type : "unknown", tare_weight_g: w.spool_weight }; spoolTypes.set(JSON.stringify(st), st); }

  const variants: VariantCand[] = f.colors.filter((c: any) => c?.name).map((c: any): VariantCand => {
    const hexes = (Array.isArray(c.hexes) ? c.hexes : [c.hex]).map(hex).filter((h: string | undefined): h is string => !!h);
    const finish = c.finish ?? f.finish, pattern = c.pattern ?? f.pattern, dir = c.multi_color_direction ?? f.multi_color_direction;
    return prune({
      name: String(c.name), hex: hexes.length === 1 ? hexes[0] : undefined, multi_color_hexes: hexes.length > 1 ? hexes : undefined,
      multi_color_direction: typeof dir === "string" ? dir : undefined, finish: FINISH[finish] ?? undefined, pattern: typeof pattern === "string" ? pattern : undefined,
      translucent: (c.translucent ?? f.translucent) ? true : undefined, glow: (c.glow ?? f.glow) ? true : undefined,
      transmission_distance_mm: pos(c.transmission_distance),
      ext: { spoolmandb_id: `${id}/${slug(String(c.name), 60)}` }, sizes,
    }) as VariantCand;
  });
  if (!variants.length) { report.skipped.push(`${maker}/${f.name}: no usable colors`); return undefined; }

  const single = f.extruder_temp_range ? range(f.extruder_temp_range) : undefined; // a lone extruder_temp is a recommendation, not a range: not imported
  return {
    brandName: maker, name, material_class: cls,
    specs: prune({
      density_g_cm3: pos(f.density), diameter_mm: diameters.length === 1 ? diameters[0] : undefined,
      nozzle_temp_c: single, bed_temp_c: range(f.bed_temp_range),
      spool_types: spoolTypes.size ? [...spoolTypes.values()] : undefined,
      flags: FILL[f.fill] ? [FILL[f.fill]] : undefined,
    }),
    country_of_origin: typeof f.country_of_origin === "string" && /^[A-Z]{2}$/.test(f.country_of_origin) ? f.country_of_origin : undefined,
    ext: { spoolmandb_id: id }, variants, upstreamId: id,
    url: `https://github.com/${REPO}/blob/main/filaments/${fileName}`,
  };
}

/** Entries of one maker that map to the same id (same name and material, e.g. several spool types) become one material:
 *  the first entry's values win, and sizes, spool types, flags and colours are unioned. */
export function combineDuplicates(list: MaterialCand[], report?: Report): MaterialCand[] {
  const byId = new Map<string, MaterialCand>();
  for (const m of list) {
    const first = byId.get(m.upstreamId);
    if (!first) { byId.set(m.upstreamId, m); continue; }
    report?.notes.push(`${m.upstreamId}: combined duplicate upstream entries`);
    for (const [k, v] of Object.entries(m.specs)) {
      if (k === "spool_types") { const have = new Set((first.specs.spool_types ?? []).map((x: object) => JSON.stringify(x))); first.specs.spool_types = [...(first.specs.spool_types ?? []), ...v.filter((x: object) => !have.has(JSON.stringify(x)))]; }
      else if (k === "flags") first.specs.flags = [...new Set([...(first.specs.flags ?? []), ...v])];
      else if (first.specs[k] === undefined) first.specs[k] = v;
    }
    first.country_of_origin ??= m.country_of_origin;
    for (const v of m.variants) {
      const same = first.variants.find((x) => x.ext.spoolmandb_id === v.ext.spoolmandb_id);
      if (!same) { first.variants.push(v); continue; }
      const key = (z: SizeCand) => `${z.net_weight_g ?? ""}|${z.diameter_mm ?? ""}`;
      for (const z of v.sizes) if (!same.sizes.some((y) => key(y) === key(z))) same.sizes.push(z);
    }
  }
  return [...byId.values()];
}

export function mapSpoolman(tree: string, report: Report): Mapped[] {
  const out: Mapped[] = [];
  const dir = join(tree, "filaments");
  for (const file of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    let doc: any;
    try { doc = JSON.parse(readFileSync(join(dir, file), "utf8")); } catch (e) { report.skipped.push(`${file}: invalid JSON`); continue; }
    const maker = typeof doc.manufacturer === "string" ? doc.manufacturer.trim() : "";
    if (!maker) { report.skipped.push(`${file}: no manufacturer`); continue; }
    const materials = combineDuplicates((doc.filaments ?? []).map((f: any) => mapFilament(maker, f, file, report)).filter((m: MaterialCand | undefined): m is MaterialCand => !!m), report);
    out.push({ brand: { name: maker, ext: { spoolmandb_name: maker }, upstreamId: maker, url: `https://github.com/${REPO}/blob/main/filaments/${file}` }, materials });
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await runSync({ key: "spoolmandb", repo: REPO, map: mapSpoolman });
