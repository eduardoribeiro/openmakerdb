// Syncs brands, materials, variants and sizes from the Open Filament Database (MIT).
// Upstream layout: data/<brand>/{brand.json, <TYPE>/{material.json, <filament>/{filament.json, <variant>/{variant.json, sizes.json}}}}
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MaterialCand, Report, SizeCand, VariantCand } from "./lib/catalog.ts";
import { hex, materialClass, url } from "./lib/normalize.ts";
import { runSync, type Mapped } from "./lib/sync.ts";

const REPO = "SimplyPrint/open-filament-database";
const J = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const dirs = (p: string) => readdirSync(p).filter((n) => statSync(join(p, n)).isDirectory()).sort();
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const prune = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(typeof v === "object" && v !== null && !Array.isArray(v) && !Object.keys(v).length))) as T;
const range = (min: unknown, max: unknown) => { const a = num(min), b = num(max); return a !== undefined && b !== undefined && a > b ? undefined : prune({ min: a, max: b }); };
const pos = (v: unknown) => { const n = num(v); return n !== undefined && n > 0 ? n : undefined; };

export function mapVariant(v: any, sizesJson: any): VariantCand {
  const t = v.traits ?? {};
  const colors: unknown[] = Array.isArray(v.color_hex) ? v.color_hex : [v.color_hex];
  const hexes = colors.map(hex).filter((h): h is string => !!h);
  const pattern = t.imitates_marble ? "marble" : t.glitter ? "sparkle" : t.imitates_wood ? "wood" : t.imitates_stone ? "stone" : t.gradual_color_change ? "gradient" : undefined;
  return prune({
    name: String(v.name),
    hex: hexes.length === 1 ? hexes[0] : undefined,
    multi_color_hexes: hexes.length > 1 ? hexes : undefined,
    multi_color_direction: t.coextruded ? "coaxial" : undefined,
    finish: t.silk ? "silk" : t.matte ? "matte" : undefined,
    pattern,
    translucent: t.translucent || t.transparent ? true : undefined,
    glow: t.glow ? true : undefined,
    transmission_distance_mm: pos(v.transmission_distance),
    discontinued: v.discontinued === true ? true : undefined,
    ext: { ofd_uuid: v.uuid },
    sizes: (Array.isArray(sizesJson) ? sizesJson : []).map(mapSize).filter((s) => Object.keys(s).length),
  }) as VariantCand;
}

export function mapSize(s: any): SizeCand {
  const code = [s.gtin, s.ean].find((x) => typeof x === "string" && /^[0-9]{8,14}$/.test(x));
  return prune({
    net_weight_g: num(s.filament_weight), diameter_mm: num(s.diameter),
    spool_type: s.spool_refill ? "refill" : typeof s.container_material === "string" ? s.container_material : undefined,
    tare_weight_g: num(s.empty_spool_weight),
    gtin: code ? { [s.spool_refill ? "refill" : "spool"]: code } : undefined,
    sku: typeof s.article_number === "string" && s.article_number ? s.article_number : undefined,
    discontinued: s.discontinued === true ? true : undefined,
    external_ids: typeof s.uuid === "string" ? { ofd_uuid: s.uuid } : undefined,
  }) as SizeCand;
}

export function mapFilament(f: any, cls: string, brandName: string, variants: VariantCand[], rawSizes: any[], path: string): MaterialCand {
  const diameters = rawSizes.map((s) => num(s.diameter)).filter((d): d is number => d !== undefined);
  const mode = [...new Set(diameters)].sort((a, b) => diameters.filter((x) => x === b).length - diameters.filter((x) => x === a).length)[0];
  const spoolTypes = new Map<string, object>();
  for (const s of rawSizes) {
    const w = num(s.empty_spool_weight);
    if (w === undefined) continue;
    const st = prune({ type: typeof s.container_material === "string" ? s.container_material : "unknown", tare_weight_g: w, outer_diameter_mm: num(s.container_outer_diameter), width_mm: num(s.container_width), hub_diameter_mm: num(s.container_hole_diameter) });
    spoolTypes.set(JSON.stringify(st), st);
  }
  const shore = num(f.shore_hardness_a) !== undefined ? `${f.shore_hardness_a}A` : num(f.shore_hardness_d) !== undefined ? `${f.shore_hardness_d}D` : undefined;
  const dry = num(f.dry_temperature) ?? num(f.max_dry_temperature);
  const chamber = range(f.min_chamber_temperature, f.max_chamber_temperature);
  return {
    brandName, name: String(f.name), material_class: cls,
    specs: prune({
      diameter_mm: mode, diameter_tolerance_mm: num(f.diameter_tolerance), density_g_cm3: num(f.density),
      nozzle_temp_c: range(f.min_print_temperature, f.max_print_temperature), bed_temp_c: range(f.min_bed_temperature, f.max_bed_temperature),
      chamber_temp_c: Object.keys(chamber ?? {}).length ? chamber : num(f.chamber_temperature) !== undefined ? { min: f.chamber_temperature, max: f.chamber_temperature } : undefined,
      drying: dry !== undefined ? prune({ temp_c: dry, duration_h: num(f.dry_time) }) : undefined,
      shore_hardness: shore, abrasive: f.traits?.abrasive ? true : undefined,
      spool_types: spoolTypes.size ? [...spoolTypes.values()] : undefined,
    }),
    discontinued: f.discontinued === true ? true : undefined,
    ext: { ofd_uuid: f.uuid, ofd_path: path },
    variants, upstreamId: String(f.uuid ?? path),
    url: `https://github.com/${REPO}/tree/main/data/${path}`,
  };
}

export function mapOfd(tree: string, report: Report): Mapped[] {
  const data = join(tree, "data");
  const out: Mapped[] = [];
  for (const b of dirs(data)) {
    const bj = join(data, b, "brand.json");
    if (!existsSync(bj)) { report.skipped.push(`${b}: no brand.json`); continue; }
    const brand = J(bj);
    const materials: MaterialCand[] = [];
    for (const type of dirs(join(data, b))) {
      const mj = join(data, b, type, "material.json");
      const cls = existsSync(mj) ? materialClass(String(J(mj).material ?? type)) : materialClass(type);
      if (!cls) { report.skipped.push(`${b}/${type}: unusable material type`); continue; }
      for (const fil of dirs(join(data, b, type))) {
        const fp = join(data, b, type, fil, "filament.json");
        if (!existsSync(fp)) continue;
        const f = J(fp);
        const variants: VariantCand[] = [], allSizes: any[] = [];
        for (const vd of dirs(join(data, b, type, fil))) {
          const vp = join(data, b, type, fil, vd, "variant.json");
          if (!existsSync(vp)) continue;
          const sp = join(data, b, type, fil, vd, "sizes.json");
          const sizes = existsSync(sp) ? J(sp) : [];
          allSizes.push(...(Array.isArray(sizes) ? sizes : []));
          const v = J(vp);
          if (!v.name) { report.skipped.push(`${b}/${type}/${fil}/${vd}: variant without name`); continue; }
          variants.push(mapVariant(v, sizes));
        }
        if (!variants.length) { report.skipped.push(`${b}/${type}/${fil}: no variants`); continue; }
        materials.push(mapFilament(f, cls, brand.name, variants, allSizes, `${b}/${type}/${fil}`));
      }
    }
    out.push({
      brand: { name: String(brand.name), website: url(brand.website), country: typeof brand.origin === "string" && /^[A-Z]{2}$/.test(brand.origin) ? brand.origin : undefined,
        ext: { ofd_uuid: brand.uuid, ofd_id: brand.id }, upstreamId: String(brand.uuid ?? b), url: `https://github.com/${REPO}/tree/main/data/${b}` },
      materials,
    });
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await runSync({ key: "ofd", repo: REPO, map: mapOfd });
