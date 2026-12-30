import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

export const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
export const KINDS = ["brands", "machines", "materials", "accessories", "profiles"] as const;
export type Kind = (typeof KINDS)[number];
const SCHEMA_FOR: Record<Kind, string> = { brands: "brand", machines: "machine", materials: "material", accessories: "accessory", profiles: "profile" };

export const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

export function loadValidators() {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
  addFormats(ajv);
  ajv.addSchema(readJson(join(root, "schemas/common.schema.json")));
  return Object.fromEntries(
    KINDS.map((k) => [k, ajv.compile(readJson(join(root, `schemas/${SCHEMA_FOR[k]}.schema.json`)))]),
  ) as Record<Kind, ReturnType<typeof ajv.compile>>;
}
