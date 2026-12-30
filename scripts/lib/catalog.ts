// In-memory brands + materials, and the merge rules every upstream sync goes through.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { alnumKey, colorKey, matchName, similarity, slug } from "./normalize.ts";
import { readJson, root } from "./schemas.ts";

export const SCHEMA_VERSION = 2;
/** Lower rank wins. Maintainer/community records are never overwritten by a sync, only filled in. */
export const RANK: Record<string, number> = { maintainer: 0, community: 0, ofd: 1, spoolmandb: 2, thefilamentdb: 3, filamandb: 4 };

export interface SourceCtx { key: string; license: string; date: string }
export interface BrandCand { name: string; website?: string; country?: string; ext: Record<string, string | undefined>; upstreamId: string; url?: string }
export interface SizeCand { net_weight_g?: number; volume_ml?: number; diameter_mm?: number; spool_type?: string; tare_weight_g?: number; gtin?: Record<string, string>; sku?: string; discontinued?: boolean; external_ids?: Record<string, string> }
export interface VariantCand { name: string; hex?: string; multi_color_hexes?: string[]; multi_color_direction?: string; finish?: string; pattern?: string; translucent?: boolean; glow?: boolean; transmission_distance_mm?: number; discontinued?: boolean; ext: Record<string, string | undefined>; sizes: SizeCand[] }
export interface MaterialCand { brandName: string; name: string; material_class: string; specs: Record<string, any>; discontinued?: boolean; country_of_origin?: string; ext: Record<string, string | undefined>; variants: VariantCand[]; upstreamId: string; url?: string }

export class Report {
  created = { brands: 0, materials: 0, variants: 0 };
  merged = { brands: 0, materials: 0, variants: 0 };
  unchanged = { brands: 0, materials: 0 };
  nearMisses: string[] = [];
  skipped: string[] = [];
  notes: string[] = [];
  toMarkdown(title: string) {
    const L = [`# ${title}`, "", `- created: ${this.created.brands} brands, ${this.created.materials} materials, ${this.created.variants} variants`,
      `- merged into existing: ${this.merged.brands} brands, ${this.merged.materials} materials, ${this.merged.variants} variants`,
      `- unchanged: ${this.unchanged.brands} brands, ${this.unchanged.materials} materials`, `- skipped: ${this.skipped.length}`, `- near-misses for review: ${this.nearMisses.length}`, ""];
    if (this.nearMisses.length) L.push("## Near-misses (same brand and class, similar name, NOT merged)", "", ...this.nearMisses.map((x) => `- ${x}`), "");
    if (this.notes.length) L.push("## Notes", "", ...this.notes.map((x) => `- ${x}`), "");
    if (this.skipped.length) L.push("## Skipped", "", ...this.skipped.map((x) => `- ${x}`), "");
    return L.join("\n");
  }
}

// ---------- helpers ----------
export const sortDeep = (v: any): any =>
  Array.isArray(v) ? v.map(sortDeep)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])])) : v;
export const canonical = (v: unknown) => JSON.stringify(sortDeep(v));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
const rankOf = (s: string) => RANK[s] ?? 9;
/** True when both carry the same kind of upstream id with different values, i.e. they are different upstream records. */
const idConflict = (have: Record<string, string> | undefined, cand: Record<string, string | undefined>) =>
  Object.entries(cand).some(([k, v]) => have?.[k] !== undefined && have[k] !== v);
const defined = (o: Record<string, string | undefined>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v));

/** Sets fields that are missing; replaces existing ones only when `overwrite`. Locked JSON pointers are never touched. */
export function applyFields(t: any, c: any, overwrite: boolean, locked: Set<string>, ptr = ""): boolean {
  let changed = false;
  for (const k of Object.keys(c)) {
    const cv = c[k]; const p = `${ptr}/${k}`;
    if (cv === undefined || cv === null || locked.has(p)) continue;
    const tv = t[k];
    if (tv === undefined) { t[k] = clone(cv); changed = true; }
    else if (isObj(tv) && isObj(cv)) changed = applyFields(tv, cv, overwrite, locked, p) || changed;
    else if (overwrite && canonical(tv) !== canonical(cv)) { t[k] = clone(cv); changed = true; }
  }
  return changed;
}

/** May `src` overwrite this record's data? Not if a higher-ranked source (or the maintainers) already owns it. */
function mayOverwrite(rec: any, src: string): boolean {
  const others = rec.provenance.filter((p: any) => p.source !== src).map((p: any) => rankOf(p.source));
  return others.length === 0 || rankOf(src) <= Math.min(...others);
}

function touchProvenance(rec: any, src: SourceCtx, upstreamId: string, url: string | undefined) {
  let e = rec.provenance.find((p: any) => p.source === src.key);
  if (!e) { e = { source: src.key }; rec.provenance.push(e); }
  e.license = src.license; e.last_synced = src.date;
  if (e.upstream_id === undefined) e.upstream_id = upstreamId;
  if (url && e.url === undefined) e.url = url;
  rec.provenance.sort((a: any, b: any) => rankOf(a.source) - rankOf(b.source) || a.source.localeCompare(b.source));
}
/** Canonical form with this source's last_synced masked, to tell real changes from date bumps. */
const maskDate = (rec: any, src: string) => { const r = clone(rec); for (const p of r.provenance ?? []) if (p.source === src) delete p.last_synced; return canonical(r); };

// ---------- catalog ----------
export class Catalog {
  brands = new Map<string, any>();
  materials = new Map<string, any>();
  original = new Map<string, string>(); // "brands/x" | "materials/brand/x" -> canonical JSON as loaded
  private variantIds = new Set<string>();
  private brandAliases: Record<string, string>;
  constructor(brandAliases?: Record<string, string>) {
    this.brandAliases = brandAliases ?? Object.fromEntries(Object.entries(readJson(join(root, "sources/brand-aliases.json"))).filter(([k]) => !k.startsWith("_")) as [string, string][]);
  }

  static load(dataDir = join(root, "data")): Catalog {
    const cat = new Catalog();
    const readDir = (d: string, fn: (doc: any) => void) => {
      if (!existsSync(d)) return;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) readDir(p, fn); else if (e.name.endsWith(".json")) fn(readJson(p));
      }
    };
    readDir(join(dataDir, "brands"), (b) => { cat.brands.set(b.id, b); cat.original.set(`brands/${b.id}`, canonical(b)); });
    readDir(join(dataDir, "materials"), (m) => {
      cat.materials.set(m.id, m); for (const v of m.variants) cat.variantIds.add(v.id);
      cat.original.set(`materials/${m.brand_id}/${m.id}`, canonical(m));
    });
    return cat;
  }

  save(dataDir = join(root, "data")): { written: number } {
    let written = 0;
    const write = (key: string, path: string, rec: any) => {
      if (this.original.get(key) === canonical(rec)) return;
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(sortDeep(rec), null, 2) + "\n");
      this.original.set(key, canonical(rec)); written++;
    };
    for (const b of this.brands.values()) write(`brands/${b.id}`, join(dataDir, "brands", `${b.id}.json`), b);
    for (const m of this.materials.values()) {
      m.variants.sort((a: any, b: any) => a.id.localeCompare(b.id));
      write(`materials/${m.brand_id}/${m.id}`, join(dataDir, "materials", m.brand_id, `${m.id}.json`), m);
    }
    return { written };
  }

  private uniqueId(base: string, taken: (id: string) => boolean): string {
    if (!taken(base)) return base;
    for (let i = 2; ; i++) { const id = `${base}-${i}`; if (!taken(id)) return id; }
  }
  /** Keeps a source's last_synced when nothing but the date would change, so unchanged records produce no diff. */
  private restoreDate(kind: string, rec: any, src: string) {
    const was = this.original.get(kind);
    const e = rec.provenance.find((p: any) => p.source === src);
    const old = was && JSON.parse(was).provenance?.find((p: any) => p.source === src)?.last_synced;
    if (e && old) e.last_synced = old;
  }

  // ----- brands -----
  upsertBrand(c: BrandCand, src: SourceCtx, report: Report): string {
    const key = alnumKey(c.name);
    const aliasId = this.brandAliases[key];
    let b = [...this.brands.values()].find((x) =>
      (c.ext.ofd_uuid && x.external_ids?.ofd_uuid === c.ext.ofd_uuid) || x.id === aliasId || alnumKey(x.name) === key || x.aliases?.some((a: string) => alnumKey(a) === key));
    const ext = defined(c.ext);
    if (!b) {
      const id = this.uniqueId(aliasId ?? slug(c.name), (i) => this.brands.has(i));
      b = { schema_version: SCHEMA_VERSION, id, name: c.name, provenance: [], ...(c.website ? { website: c.website } : {}), ...(c.country ? { country: c.country } : {}), ...(Object.keys(ext).length ? { external_ids: ext } : {}) };
      this.brands.set(id, b);
      touchProvenance(b, src, c.upstreamId, c.url);
      report.created.brands++;
      return id;
    }
    const before = maskDate(b, src.key);
    const locked = new Set<string>(b.locked_fields ?? []);
    applyFields(b, { website: c.website, country: c.country }, mayOverwrite(b, src.key), locked);
    if (Object.keys(ext).length) applyFields((b.external_ids ??= {}), ext, true, locked, "/external_ids");
    if (alnumKey(c.name) !== alnumKey(b.name) && !(b.aliases ?? []).includes(c.name)) { (b.aliases ??= []).push(c.name); b.aliases.sort(); }
    touchProvenance(b, src, c.upstreamId, c.url);
    if (maskDate(b, src.key) === before) { this.restoreDate(`brands/${b.id}`, b, src.key); report.unchanged.brands++; } else report.merged.brands++;
    return b.id;
  }

  // ----- materials -----
  private findMaterial(brandId: string, c: MaterialCand): any | undefined {
    const ext = (m: any) => (c.ext.ofd_uuid && m.external_ids?.ofd_uuid === c.ext.ofd_uuid) || (c.ext.spoolmandb_id && m.external_ids?.spoolmandb_id === c.ext.spoolmandb_id);
    const mine = [...this.materials.values()].filter((m) => m.brand_id === brandId);
    const want = matchName(c.name, c.brandName, c.material_class);
    const cext = defined(c.ext);
    return mine.find(ext) ?? mine.find((m) => !idConflict(m.external_ids, cext) && m.material_class === c.material_class && matchName(m.name, c.brandName, m.material_class) === want);
  }

  mergeMaterial(brandId: string, c: MaterialCand, src: SourceCtx, report: Report): string {
    let m = this.findMaterial(brandId, c);
    if (!m) {
      const nameHasClass = matchName(c.name, "", "").split(" ").includes(c.material_class.toLowerCase());
      const base = `${brandId}-${slug(c.name, 70)}${nameHasClass ? "" : `-${slug(c.material_class, 20)}`}`;
      const id = this.uniqueId(base, (i) => this.materials.has(i));
      const want = matchName(c.name, c.brandName, c.material_class);
      for (const x of this.materials.values()) {
        if (x.brand_id !== brandId || x.material_class !== c.material_class) continue;
        const s = similarity(matchName(x.name, c.brandName, x.material_class), want);
        if (s >= 0.6) report.nearMisses.push(`${brandId}: "${c.name}" (${c.material_class}, ${src.key}) ~ "${x.name}" (${x.id}) [${s.toFixed(2)}]`);
      }
      m = { schema_version: SCHEMA_VERSION, id, name: c.name, brand_id: brandId, tech_type: "fdm", material_class: c.material_class, specs: {}, variants: [], provenance: [] };
      this.materials.set(id, m);
      this.applyMaterial(m, c, true, report);
      touchProvenance(m, src, c.upstreamId, c.url);
      report.created.materials++;
      return id;
    }
    const before = maskDate(m, src.key);
    this.applyMaterial(m, c, mayOverwrite(m, src.key), report);
    touchProvenance(m, src, c.upstreamId, c.url);
    if (maskDate(m, src.key) === before) { this.restoreDate(`materials/${m.brand_id}/${m.id}`, m, src.key); report.unchanged.materials++; } else report.merged.materials++;
    return m.id;
  }

  private applyMaterial(m: any, c: MaterialCand, overwrite: boolean, report: Report) {
    const locked = new Set<string>(m.locked_fields ?? []);
    const { spool_types, flags, ...specs } = c.specs;
    applyFields(m.specs, specs, overwrite, locked, "/specs");
    if (spool_types?.length && !locked.has("/specs/spool_types")) {
      const have = new Set<string>((m.specs.spool_types ??= []).map(canonical));
      for (const s of spool_types) if (!have.has(canonical(s))) m.specs.spool_types.push(s);
      m.specs.spool_types.sort((a: any, b: any) => canonical(a).localeCompare(canonical(b)));
    }
    if (flags?.length && !locked.has("/specs/flags")) m.specs.flags = [...new Set([...(m.specs.flags ?? []), ...flags])].sort();
    applyFields(m, { discontinued: c.discontinued, country_of_origin: c.country_of_origin }, overwrite, locked);
    const ext = defined(c.ext);
    if (Object.keys(ext).length) applyFields((m.external_ids ??= {}), ext, true, locked, "/external_ids");
    for (const vc of c.variants) this.mergeVariant(m, vc, overwrite, locked, report);
  }

  private mergeVariant(m: any, vc: VariantCand, overwrite: boolean, locked: Set<string>, report: Report) {
    let idx = m.variants.findIndex((v: any) => (vc.ext.ofd_uuid && v.external_ids?.ofd_uuid === vc.ext.ofd_uuid) || (vc.ext.spoolmandb_id && v.external_ids?.spoolmandb_id === vc.ext.spoolmandb_id));
    const extDefined = defined(vc.ext);
    // Name/hex fallbacks link records across sources only: two records of one source with different ids stay distinct.
    if (idx < 0) idx = m.variants.findIndex((v: any) => !idConflict(v.external_ids, extDefined) && colorKey(v.name) === colorKey(vc.name));
    if (idx < 0 && vc.hex) idx = m.variants.findIndex((v: any) => !idConflict(v.external_ids, extDefined) && v.hex === vc.hex);
    const { sizes, ext: _ext, name, ...fields } = vc;
    if (idx < 0) {
      const id = this.uniqueId(`${m.id}-${slug(name, 60) || "variant"}`.slice(0, 150), (i) => this.variantIds.has(i));
      this.variantIds.add(id);
      const v: any = { id, name };
      m.variants.push(v);
      applyFields(v, fields, true, new Set());
      if (Object.keys(extDefined).length) v.external_ids = { ...extDefined };
      this.mergeSizes(v, sizes, true);
      report.created.variants++;
      return;
    }
    const v = m.variants[idx]; const p = `/variants/${idx}`;
    const before = canonical(v);
    applyFields(v, fields, overwrite, locked, p);
    if (Object.keys(extDefined).length) applyFields((v.external_ids ??= {}), extDefined, true, locked, `${p}/external_ids`);
    this.mergeSizes(v, sizes, overwrite);
    if (canonical(v) !== before) report.merged.variants++;
  }

  private mergeSizes(v: any, sizes: SizeCand[], overwrite: boolean) {
    if (!sizes.length) return;
    const key = (s: SizeCand) => `${s.net_weight_g ?? `v${s.volume_ml ?? ""}`}|${s.diameter_mm ?? ""}`;
    v.sizes ??= [];
    for (const sc of sizes) {
      const have = v.sizes.find((s: any) => (sc.external_ids?.ofd_uuid && s.external_ids?.ofd_uuid === sc.external_ids.ofd_uuid) || key(s) === key(sc));
      if (have) applyFields(have, sc, overwrite, new Set()); else v.sizes.push(clone(sc));
    }
    v.sizes.sort((a: any, b: any) => key(a).localeCompare(key(b), undefined, { numeric: true }));
  }
}
