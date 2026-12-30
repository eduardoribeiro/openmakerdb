import { test } from "node:test";
import assert from "node:assert/strict";
import { Catalog, Report, type BrandCand, type MaterialCand, type SourceCtx } from "../scripts/lib/catalog.ts";
import { loadValidators } from "../scripts/lib/schemas.ts";

const OFD: SourceCtx = { key: "ofd", license: "MIT", date: "2026-12-30" };
const SPOOLMAN: SourceCtx = { key: "spoolmandb", license: "MIT", date: "2026-12-31" };
const cat = () => new Catalog({ esun: "esun" });
const brand = (name: string, extra: Partial<BrandCand> = {}): BrandCand => ({ name, ext: {}, upstreamId: name, ...extra });
const mat = (over: Partial<MaterialCand> = {}): MaterialCand => ({
  brandName: "eSUN", name: "PLA+", material_class: "PLA", specs: { density_g_cm3: 1.24 }, ext: {}, upstreamId: "x",
  variants: [{ name: "Black", hex: "#000000", ext: {}, sizes: [{ net_weight_g: 1000, diameter_mm: 1.75 }] }], ...over });

test("brand spellings collapse into one brand with an alias", () => {
  const c = cat(), r = new Report();
  const a = c.upsertBrand(brand("eSUN"), OFD, r);
  const b = c.upsertBrand(brand("eSun"), SPOOLMAN, r);
  const d = c.upsertBrand(brand("ESUN "), SPOOLMAN, r);
  assert.equal(a, "esun"); assert.equal(b, a); assert.equal(d, a);
  assert.equal(c.brands.size, 1);
  assert.equal(c.brands.get("esun").provenance.length, 2);
});

test("ofd uuid matches a brand even when names differ", () => {
  const c = cat(), r = new Report();
  const a = c.upsertBrand(brand("3D Fuel", { ext: { ofd_uuid: "u1" } }), OFD, r);
  const b = c.upsertBrand(brand("3DFuel Inc.", { ext: { ofd_uuid: "u1" } }), OFD, r);
  assert.equal(a, b); assert.equal(c.brands.size, 1);
});

test("materials match on external id, then on brand+class+normalised name", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN"), OFD, r);
  const m1 = c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" } }), OFD, r);
  const m2 = c.mergeMaterial(bid, mat({ name: "eSUN PLA+", ext: { spoolmandb_id: "s1" } }), SPOOLMAN, r); // same after normalising
  const m3 = c.mergeMaterial(bid, mat({ name: "PLA+", material_class: "PETG" }), SPOOLMAN, r);           // other class: separate
  assert.equal(m1, m2); assert.notEqual(m1, m3);
  assert.deepEqual(c.materials.get(m1).external_ids, { ofd_uuid: "f1", spoolmandb_id: "s1" });
  assert.equal(c.materials.size, 2);
});

test("id collisions get a class suffix, then a counter", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN"), OFD, r);
  const a = c.mergeMaterial(bid, mat({ name: "Basic", material_class: "PLA", ext: { ofd_uuid: "1" } }), OFD, r);
  const b = c.mergeMaterial(bid, mat({ name: "Basic", material_class: "PETG", ext: { ofd_uuid: "2" } }), OFD, r);
  const d = c.mergeMaterial(bid, mat({ name: "Basic", material_class: "PETG", ext: { ofd_uuid: "3" }, variants: [{ name: "Red", ext: {}, sizes: [] }] }), OFD, r);
  assert.deepEqual([a, b], ["esun-basic-pla", "esun-basic-petg"]);
  assert.equal(d, "esun-basic-petg-2"); // same brand+class+name but a different upstream record: a separate material with a counter
  assert.equal(c.materials.get(b).variants.length, 1);
});

test("a lower-ranked source fills gaps but never overwrites a higher-ranked one", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN"), OFD, r);
  const id = c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" }, specs: { density_g_cm3: 1.24 } }), OFD, r);
  c.mergeMaterial(bid, mat({ ext: { spoolmandb_id: "s1" }, specs: { density_g_cm3: 1.30, nozzle_temp_c: { min: 200, max: 220 } },
    variants: [{ name: "Black", hex: "#111111", transmission_distance_mm: 0.4, ext: {}, sizes: [] }] }), SPOOLMAN, r);
  const m = c.materials.get(id);
  assert.equal(m.specs.density_g_cm3, 1.24);                       // OFD wins
  assert.deepEqual(m.specs.nozzle_temp_c, { min: 200, max: 220 });  // gap filled
  assert.equal(m.variants[0].hex, "#000000");                       // OFD wins
  assert.equal(m.variants[0].transmission_distance_mm, 0.4);        // gap filled
  // ...and the higher-ranked source may correct the lower-ranked one on the next run
  c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" }, specs: { density_g_cm3: 1.25 } }), OFD, r);
  assert.equal(m.specs.density_g_cm3, 1.25);
});

test("maintainer-owned records are only ever filled in", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN"), OFD, r);
  const id = c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" } }), OFD, r);
  c.materials.get(id).provenance.unshift({ source: "maintainer", license: "CC0-1.0", last_synced: "2026-01-01" });
  c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" }, specs: { density_g_cm3: 9, diameter_mm: 1.75 } }), OFD, r);
  assert.equal(c.materials.get(id).specs.density_g_cm3, 1.24);
  assert.equal(c.materials.get(id).specs.diameter_mm, 1.75);
});

test("locked_fields are never changed, even when the source may overwrite", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN"), OFD, r);
  const id = c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" } }), OFD, r);
  c.materials.get(id).locked_fields = ["/specs/density_g_cm3", "/variants/0/hex"];
  c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" }, specs: { density_g_cm3: 1.5 }, variants: [{ name: "Black", hex: "#222222", ext: {}, sizes: [] }] }), OFD, r);
  assert.equal(c.materials.get(id).specs.density_g_cm3, 1.24);
  assert.equal(c.materials.get(id).variants[0].hex, "#000000");
});

test("variants match by external id, then colour name, then hex; ids stay globally unique", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN"), OFD, r);
  const id = c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" }, variants: [{ name: "Jet Black", hex: "#000000", ext: { ofd_uuid: "v1" }, sizes: [] }] }), OFD, r);
  c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" }, variants: [
    { name: "other name", hex: "#000000", ext: { ofd_uuid: "v1" }, sizes: [] },     // by external id
    { name: "jet-black", ext: { spoolmandb_id: "x" }, sizes: [] },                   // by normalised name (same variant as above)
    { name: "Midnight", hex: "#000000", ext: {}, sizes: [] },                        // by hex
    { name: "Red", hex: "#FF0000", ext: {}, sizes: [] }] }), OFD, r);
  const m = c.materials.get(id);
  assert.equal(m.variants.length, 2);
  assert.deepEqual(m.variants.map((v: any) => v.id).sort(), ["esun-pla-plus-jet-black", "esun-pla-plus-red"]);
});

test("sizes merge by weight+diameter and keep gtins from either source", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN"), OFD, r);
  const id = c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" }, variants: [{ name: "Black", ext: {}, sizes: [{ net_weight_g: 1000, diameter_mm: 1.75, gtin: { spool: "4006381333931" } }] }] }), OFD, r);
  c.mergeMaterial(bid, mat({ ext: { spoolmandb_id: "s" }, variants: [{ name: "Black", ext: {}, sizes: [{ net_weight_g: 1000, diameter_mm: 1.75, tare_weight_g: 170, gtin: { refill: "4006381333948" } }, { net_weight_g: 250, diameter_mm: 1.75 }] }] }), SPOOLMAN, r);
  const sizes = c.materials.get(id).variants[0].sizes;
  assert.equal(sizes.length, 2);
  assert.deepEqual(sizes.find((s: any) => s.net_weight_g === 1000), { net_weight_g: 1000, diameter_mm: 1.75, tare_weight_g: 170, gtin: { spool: "4006381333931", refill: "4006381333948" } });
});

test("near-misses are reported, not merged", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN"), OFD, r);
  c.mergeMaterial(bid, mat({ name: "Matte Silk Basic", ext: { ofd_uuid: "a" } }), OFD, r);
  c.mergeMaterial(bid, mat({ name: "Matte Silk Basic Pro", ext: { ofd_uuid: "b" } }), OFD, r);
  assert.equal(c.materials.size, 2);
  assert.equal(r.nearMisses.length, 1);
});

test("merging the same data twice changes nothing, including last_synced", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN"), OFD, r);
  const id = c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" } }), OFD, r);
  const first = JSON.stringify(c.materials.get(id)) + JSON.stringify(c.brands.get(bid));
  c.original.set(`materials/${bid}/${id}`, JSON.stringify(c.materials.get(id)));
  c.original.set(`brands/${bid}`, JSON.stringify(c.brands.get(bid)));
  const r2 = new Report();
  const later = { ...OFD, date: "2027-01-05" };
  c.upsertBrand(brand("eSUN"), later, r2); c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" } }), later, r2);
  assert.equal(JSON.stringify(c.materials.get(id)) + JSON.stringify(c.brands.get(bid)), first);
  assert.deepEqual([r2.unchanged.materials, r2.unchanged.brands, r2.merged.materials], [1, 1, 0]);
});

test("everything the merge produces passes the schemas", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN", { country: "CN", website: "https://esun3d.com" }), OFD, r);
  c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" }, specs: { diameter_mm: 1.75, density_g_cm3: 1.24, spool_types: [{ type: "cardboard", tare_weight_g: 170 }], flags: ["toughened"] },
    variants: [{ name: "Black", hex: "#000000", ext: { ofd_uuid: "v" }, sizes: [{ net_weight_g: 1000, diameter_mm: 1.75, gtin: { spool: "4006381333931" } }] }] }), OFD, r);
  const v = loadValidators();
  for (const b of c.brands.values()) assert.ok(v.brands(b), JSON.stringify(v.brands.errors));
  for (const m of c.materials.values()) assert.ok(v.materials(m), JSON.stringify(v.materials.errors));
});

test("distinct records of one source are never merged by name or hex", () => {
  const c = cat(), r = new Report();
  const bid = c.upsertBrand(brand("eSUN"), OFD, r);
  const id = c.mergeMaterial(bid, mat({ ext: { ofd_uuid: "f1" }, variants: [
    { name: "White", hex: "#FFFFFF", ext: { ofd_uuid: "v1" }, sizes: [] },
    { name: "Clear", hex: "#FFFFFF", ext: { ofd_uuid: "v2" }, sizes: [] },     // same hex, different upstream record
    { name: "Clear", hex: "#EEEEEE", ext: { ofd_uuid: "v3" }, sizes: [] }] }), OFD, r); // same name, different upstream record
  assert.equal(c.materials.get(id).variants.length, 3);
  // two OFD filaments with the same name stay two materials
  const a = c.mergeMaterial(bid, mat({ name: "Same", ext: { ofd_uuid: "m1" } }), OFD, r);
  const b = c.mergeMaterial(bid, mat({ name: "Same", ext: { ofd_uuid: "m2" } }), OFD, r);
  assert.notEqual(a, b);
  // ...while another source can still link to them by name
  const d = c.mergeMaterial(bid, mat({ name: "Same", ext: { spoolmandb_id: "s" } }), SPOOLMAN, r);
  assert.ok([a, b].includes(d));
});

import { combineDuplicates, materialName } from "../scripts/sync-spoolmandb.ts";
test("SpoolmanDB: placeholder-only names fall back to the class; duplicate entries combine without flip-flopping", () => {
  assert.equal(materialName("{color_name}", "PLA"), "PLA");
  assert.equal(materialName("Basic {color_name}", "PLA"), "Basic");
  assert.equal(materialName("{color_name} - Silk", "PLA"), "Silk");
  const base = { brandName: "Anycubic", name: "PLA", material_class: "PLA", ext: {}, upstreamId: "anycubic/pla/pla" };
  const a = { ...base, specs: { density_g_cm3: 1.24, spool_types: [{ type: "plastic", tare_weight_g: 127 }] }, variants: [{ name: "Red", ext: { spoolmandb_id: "r" }, sizes: [{ net_weight_g: 1000 }] }] };
  const b = { ...base, specs: { density_g_cm3: 1.30, spool_types: [{ type: "cardboard", tare_weight_g: 125 }] }, variants: [{ name: "Red", ext: { spoolmandb_id: "r" }, sizes: [{ net_weight_g: 500 }] }, { name: "Blue", ext: { spoolmandb_id: "b" }, sizes: [] }] };
  const [m, ...rest] = combineDuplicates([a, b]);
  assert.equal(rest.length, 0);
  assert.equal(m.specs.density_g_cm3, 1.24);                       // first entry wins
  assert.equal(m.specs.spool_types.length, 2);                     // spool types unioned
  assert.deepEqual(m.variants.map((v) => v.name), ["Red", "Blue"]);
  assert.equal(m.variants[0].sizes.length, 2);                     // sizes unioned
});
