import { test } from "node:test";
import assert from "node:assert/strict";
import { loadValidators } from "../scripts/lib/schemas.ts";

const v = loadValidators();
const prov = [{ source: "maintainer", license: "CC0-1.0", last_synced: "2026-12-30" }];
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

const machine = { schema_version: 2, id: "acme-x1", name: "X1", brand_id: "acme", tech_type: "fdm", kinematics: "corexy", enclosure: "full",
  heated_chamber: { active: false }, build_volume_mm: { x: 220, y: 220, z: 250 }, provenance: prov };
const resinMachine = { schema_version: 2, id: "acme-r1", name: "R1", brand_id: "acme", tech_type: "sla", build_volume_mm: { x: 190, y: 120, z: 200 },
  sla: { screen_type: "mono-lcd", resolution_px: { x: 6480, y: 3600 }, wavelength_nm: 405 }, provenance: prov };
const fdmMaterial = { schema_version: 2, id: "acme-pla", name: "PLA", brand_id: "acme", tech_type: "fdm", material_class: "PLA",
  specs: { diameter_mm: 1.75, density_g_cm3: 1.24, drying: { temp_c: 45, duration_h: 6 }, spool_types: [{ type: "plastic", tare_weight_g: 200 }] },
  variants: [{ id: "acme-pla-red", name: "Red", hex: "#FF0000", transmission_distance_mm: 1.2, sizes: [{ net_weight_g: 1000, gtin: { spool: "4006381333931", refill: "4006381333948" } }] }],
  provenance: prov };
const resinMaterial = { schema_version: 2, id: "acme-resin", name: "Resin", brand_id: "acme", tech_type: "sla", material_class: "STANDARD",
  specs: { wavelength_nm: 405, wash_type: "ipa", viscosity_cps: 150, bottle_sizes_ml: [500, 1000] },
  variants: [{ id: "acme-resin-grey", name: "Grey", hex: "#808080", sizes: [{ volume_ml: 1000, gtin: { bottle: "4006381333931" } }] }], provenance: prov };
const slaProfile = { schema_version: 2, id: "acme-resin--acme-r1", name: "Resin on R1", tech_type: "sla", material_id: "acme-resin", machine_id: "acme-r1",
  environment: { ambient_temp_c: { min: 20, max: 28 }, fep_type: "nfep" },
  settings: { layer_height_um: 50, normal_exposure_s: 2.5, bottom_exposure_s: 25, bottom_layers: 6, z_lift_speed_mm_s: 3, z_retract_speed_mm_s: 3, uv_power_pct: 100, anti_aliasing_level: null },
  trust: { tier: "community_verified", verified_prints: 12, last_verified: "2026-12-01" }, provenance: prov };
const fdmProfile = { schema_version: 2, id: "acme-pla--enclosed", name: "PLA enclosed", tech_type: "fdm", material_id: "acme-pla", machine_match: { enclosure: ["full"] },
  settings: { nozzle_temp_c: 210, bed_temp_c: 55 }, trust: { tier: "community_unverified" }, provenance: prov };

const ok = (kind: keyof typeof v, doc: unknown) => assert.ok(v[kind](doc as object), JSON.stringify(v[kind].errors));
const bad = (kind: keyof typeof v, doc: unknown, fragment: string) => {
  assert.equal(v[kind](doc as object), false, "expected a validation error");
  const text = JSON.stringify(v[kind].errors);
  assert.ok(text.includes(fragment), `expected "${fragment}" in ${text}`);
};

test("valid examples pass", () => {
  ok("machines", machine); ok("machines", resinMachine);
  ok("materials", fdmMaterial); ok("materials", resinMaterial);
  ok("profiles", slaProfile); ok("profiles", fdmProfile);
  ok("brands", { schema_version: 2, id: "acme", name: "Acme", country: "DE", provenance: prov });
});

test("profiles must target exactly one of machine_id / machine_match", () => {
  bad("profiles", { ...clone(fdmProfile), machine_id: "acme-x1" }, "oneOf");
  const none = clone(fdmProfile) as any; delete none.machine_match;
  bad("profiles", none, "oneOf");
});

test("SLA settings enforce canonical units", () => {
  const p = (patch: object) => ({ ...clone(slaProfile), settings: { ...slaProfile.settings, ...patch } });
  bad("profiles", p({ layer_height_um: 0.05 }), "layer_height_um");   // millimetres typed as microns
  bad("profiles", p({ layer_height_um: 0.5 }), "layer_height_um");
  bad("profiles", p({ layer_height_um: 50.5 }), "layer_height_um");   // must be an integer
  bad("profiles", p({ z_lift_speed_mm_s: 120 }), "z_lift_speed_mm_s"); // mm/min typed as mm/s
  bad("profiles", p({ z_retract_speed_mm_s: 0 }), "z_retract_speed_mm_s");
  bad("profiles", p({ uv_power_pct: 150 }), "uv_power_pct");
  bad("profiles", p({ anti_aliasing_level: "high" }), "anti_aliasing_level");
  bad("profiles", p({ nozzle_temp_c: 200 }), "additionalProperties");  // FDM key on an SLA profile
  const missing = clone(slaProfile) as any; delete missing.settings.normal_exposure_s;
  bad("profiles", missing, "normal_exposure_s");
});

test("FDM settings reject SLA keys", () => {
  bad("profiles", { ...clone(fdmProfile), settings: { nozzle_temp_c: 210, layer_height_um: 50 } }, "additionalProperties");
});

test("profiles need trust and provenance", () => {
  const a = clone(fdmProfile) as any; delete a.trust; bad("profiles", a, "trust");
  const b = clone(fdmProfile) as any; delete b.provenance; bad("profiles", b, "provenance");
  const c = clone(fdmProfile) as any; c.trust.tier = "trust-me"; bad("profiles", c, "tier");
});

test("material specs are checked per technology", () => {
  bad("materials", { ...clone(resinMaterial), specs: { diameter_mm: 1.75 } }, "additionalProperties");
  bad("materials", { ...clone(fdmMaterial), specs: { wash_type: "ipa" } }, "additionalProperties");
  bad("materials", { ...clone(resinMaterial), specs: { wash_type: "vinegar" } }, "wash_type");
});

test("variants: colours, gtins and ids are validated", () => {
  const withVariant = (patch: object) => { const m = clone(fdmMaterial) as any; Object.assign(m.variants[0], patch); return m; };
  bad("materials", withVariant({ hex: "ff0000" }), "hex");                 // needs # and upper-case
  bad("materials", withVariant({ multi_color_hexes: ["#FF0000"] }), "multi_color_hexes");
  bad("materials", withVariant({ multi_color_direction: "sideways" }), "multi_color_direction");
  bad("materials", withVariant({ sizes: [{ net_weight_g: 1000, gtin: { spool: "12" } }] }), "gtin");
  bad("materials", withVariant({ sizes: [{ net_weight_g: 1000, gtin: { cassette: "4006381333931" } }] }), "additionalProperties");
  ok("materials", withVariant({ multi_color_hexes: ["#FF0000", "#0000FF"], multi_color_direction: "coaxial", glow: true, translucent: true, pattern: "sparkle" }));
});

test("provenance is a non-empty list of well-formed entries", () => {
  bad("materials", { ...clone(fdmMaterial), provenance: [] }, "minItems");
  bad("materials", { ...clone(fdmMaterial), provenance: prov[0] }, "type");
  bad("materials", { ...clone(fdmMaterial), provenance: [{ source: "ofd", license: "MIT" }] }, "last_synced");
});

test("machines: FDM needs motion fields, SLA needs its screen block", () => {
  const noKin = clone(machine) as any; delete noKin.kinematics; bad("machines", noKin, "kinematics");
  const noSla = clone(resinMachine) as any; delete noSla.sla; bad("machines", noSla, "sla");
  bad("machines", { ...clone(machine), sla: { screen_type: "mono-lcd" } }, "not");
  bad("machines", { ...clone(resinMachine), sla: { screen_type: "mono-lcd", wavelength_nm: 5 } }, "wavelength_nm");
});

test("locked_fields must be JSON pointers", () => {
  ok("materials", { ...clone(fdmMaterial), locked_fields: ["/specs/density_g_cm3"] });
  bad("materials", { ...clone(fdmMaterial), locked_fields: ["specs.density"] }, "pattern");
});

// ---- accessories ----
const plate = { schema_version: 2, id: "acme-pei-plate", name: "Textured PEI plate", brand_id: "acme", category: "build_plate", tech_types: ["fdm"],
  compatible_machine_ids: ["acme-x1"], specs: { surface: "pei_textured", width_mm: 235, depth_mm: 235, double_sided: true, max_temp_c: 110 }, provenance: prov };
const cfs = { schema_version: 2, id: "acme-feeder-4", name: "Feeder 4", brand_id: "acme", category: "multi_material_system", tech_types: ["fdm"],
  compatible_machine_ids: ["acme-x1"], compatible_match: { enclosure: ["full"] }, specs: { system_type: "cfs", slots: 4, external: true, rfid: true, spool_diameter_mm: { max: 200 } }, provenance: prov };

test("accessories validate per category", () => {
  ok("accessories", plate); ok("accessories", cfs);
  ok("accessories", { ...clone(plate), id: "acme-hotend", category: "hotend", specs: { nozzle_diameters_mm: [0.4, 0.6], nozzle_material: "hardened_steel", max_temp_c: 350, quick_swap: true } });
  ok("accessories", { ...clone(plate), id: "acme-dryer", category: "dryer", specs: { max_temp_c: 70, spool_capacity: 2, feed_through: true } });
  ok("accessories", { ...clone(plate), id: "acme-labels", category: "label_printer", specs: { technology: "thermal_direct", print_width_mm: 48, resolution_dpi: 203, connectivity: ["usb", "bluetooth"] } });
});

test("accessory specs are strict and category-specific", () => {
  bad("accessories", { ...clone(plate), specs: { surface: "pei_textured", slots: 4 } }, "additionalProperties");
  bad("accessories", { ...clone(plate), category: "hotend" }, "additionalProperties");   // build-plate spec on a hotend
  bad("accessories", { ...clone(cfs), specs: { slots: 4 } }, "system_type");
  bad("accessories", { ...clone(cfs), tech_types: [] }, "minItems");
  bad("accessories", { ...clone(plate), category: "toaster" }, "enum");
});
