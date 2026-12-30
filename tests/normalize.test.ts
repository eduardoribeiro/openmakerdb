import { test } from "node:test";
import assert from "node:assert/strict";
import { alnumKey, colorKey, hex, matchName, materialClass, similarity, slug } from "../scripts/lib/normalize.ts";

test("slug produces valid ids", () => {
  assert.equal(slug("Pro ABS"), "pro-abs");
  assert.equal(slug("PLA+"), "pla-plus");
  assert.equal(slug("Café  Brûlé!"), "cafe-brule");
  assert.equal(slug("3D Fuel"), "3d-fuel");
  assert.equal(slug("PolyLite™ PETG"), "polylite-petg");
  assert.equal(slug("  --x-- "), "x");
  assert.equal(slug("a".repeat(200)).length, 80);
});

test("alnumKey collapses brand spellings", () => {
  for (const b of ["eSun", "eSUN", "ESUN ", "e-Sun"]) assert.equal(alnumKey(b), "esun");
});

test("hex normalises or rejects", () => {
  assert.equal(hex("ff0000"), "#FF0000");
  assert.equal(hex("#f0a"), "#FF00AA");
  assert.equal(hex(" #abcdef "), "#ABCDEF");
  for (const bad of ["", "#12345", "red", "#GGGGGG", undefined, 5]) assert.equal(hex(bad as any), undefined);
});

test("materialClass applies aliases", () => {
  assert.equal(materialClass("PLA"), "PLA");
  assert.equal(materialClass("pla+"), "PLA");
  assert.equal(materialClass("Nylon"), "PA");
  assert.equal(materialClass("Wood Fill"), "WOOD-FILL");
  assert.equal(materialClass(""), undefined);
  assert.equal(materialClass("???"), undefined);
});

test("matchName ignores brand, class, placeholders and punctuation", () => {
  assert.equal(matchName("Basic {color_name}", "eSUN", "PLA"), "basic");
  assert.equal(matchName("eSUN PLA+ Basic", "eSUN", "PLA"), "plus basic");
  assert.equal(matchName("PLA+", "eSun", "PLA"), "plus");
  assert.equal(matchName("Pro-ABS", "3D Fuel", "ABS"), "pro");
});

test("colorKey and similarity", () => {
  assert.equal(colorKey("Concrete  Grey!"), "concrete grey");
  assert.ok(similarity("matte black", "matte") >= 0.5);
  assert.equal(similarity("", "x"), 0);
});
