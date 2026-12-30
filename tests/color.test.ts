import { test } from "node:test";
import assert from "node:assert/strict";
import { colorIndex, deltaE2000, hexToLab } from "../scripts/lib/color.ts";

test("hexToLab hits the known anchors", () => {
  const [L0] = hexToLab("#000000"), [L1, a1, b1] = hexToLab("#FFFFFF");
  assert.ok(Math.abs(L0) < 0.01 && Math.abs(L1 - 100) < 0.05 && Math.abs(a1) < 0.1 && Math.abs(b1) < 0.1);
});

test("deltaE2000 matches Sharma's reference pairs", () => {
  assert.ok(Math.abs(deltaE2000([50, 2.6772, -79.7751], [50, 0, -82.7485]) - 2.0425) < 1e-3);
  assert.ok(Math.abs(deltaE2000([50, 3.1571, -77.2803], [50, 0, -82.7485]) - 2.8615) < 1e-3);
  assert.equal(deltaE2000([50, 10, 10], [50, 10, 10]), 0);
});

test("colorIndex groups by hex, skips multi-colour, and lists near colours", () => {
  const brands = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
  const mat = (id: string, brand: string, variants: any[]) => ({ id, brand_id: brand, material_class: "PLA", variants });
  const idx = colorIndex([
    mat("a-pla", "a", [{ id: "a-red", hex: "#FF0000" }, { id: "a-dual", hex: "#00FF00", multi_color_hexes: ["#00FF00", "#0000FF"] }]),
    mat("b-pla", "b", [{ id: "b-red", hex: "#FF0000" }, { id: "b-red2", hex: "#FE0101" }, { id: "b-blue", hex: "#0000FF" }]),
  ], brands);
  const red = idx.colors.find((c) => c.hex === "#FF0000")!;
  assert.deepEqual(red.variants.map((v) => v.variant), ["a-red", "b-red"]);
  assert.equal(red.near[0].hex, "#FE0101");
  assert.ok(!red.near.some((n) => n.hex === "#0000FF"));
  assert.ok(!idx.colors.some((c) => c.hex === "#00FF00"));
});
