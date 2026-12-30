import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, root } from "./schemas.ts";

/** `"Pro ABS"` -> `"pro-abs"`; ids must match common.schema.json#/$defs/id. */
export function slug(s: string, max = 80): string {
  const out = s
    .replace(/[™℠®©]/g, "")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/\+/g, " plus ").replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return out.slice(0, max).replace(/-+$/g, "");
}

/** Lower-case letters and digits only: "eSUN", "e-Sun" and "ESUN " all become "esun". */
export const alnumKey = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** `"ff0000"`, `"#f00"`, `"#FF0000"` -> `"#FF0000"`; anything else -> undefined. */
export function hex(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  let h = v.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = [...h].map((c) => c + c).join("");
  return /^[0-9a-f]{6}$/i.test(h) ? `#${h.toUpperCase()}` : undefined;
}

let classAliases: Record<string, string> | undefined;
/** Canonical material class: alias table first, then upper-case with spaces as dashes. */
export function materialClass(raw: string, aliases = (classAliases ??= readJson(join(root, "sources/class-aliases.json")))): string | undefined {
  const t = raw.trim().toUpperCase();
  if (!t) return undefined;
  const mapped = aliases[t] ?? t.replace(/\s+/g, "-");
  return /^[A-Z0-9][A-Za-z0-9+-]*$/.test(mapped) ? mapped : undefined;
}

/** Name used only for matching: lower-case, without brand, material class, colour placeholders or punctuation. */
export function matchName(name: string, brandName: string, cls: string): string {
  let n = ` ${alnumWords(name)} `;
  for (const w of [alnumWords(brandName), alnumWords(cls)]) if (w) n = n.replace(new RegExp(` ${w} `, "g"), " ");
  return n.replace(/\bcolor name\b/g, " ").replace(/\s+/g, " ").trim();
}
const alnumWords = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\{[^}]*\}/g, " ").replace(/\+/g, " plus ").replace(/[^a-z0-9]+/g, " ").trim();

/** Colour names compared across sources: case and punctuation are ignored, spelling is not. */
export const colorKey = (s: string) => alnumWords(s);

/** Token overlap 0..1, for reporting near-miss material names (never for merging). */
export function similarity(a: string, b: string): number {
  const A = new Set(a.split(" ").filter(Boolean)), B = new Set(b.split(" ").filter(Boolean));
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

export const readText = (p: string) => readFileSync(p, "utf8");

/** A schema-valid http(s) URL, or undefined. Adds https:// to bare domains and percent-encodes characters RFC 3986 forbids. */
export function url(u: unknown): string | undefined {
  if (typeof u !== "string" || !u.trim()) return undefined;
  const raw = u.trim();
  try {
    const href = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).href;
    return href.replace(/[^A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/g, (c) => encodeURIComponent(c));
  } catch { return undefined; }
}
