// Colour matching helpers: sRGB hex -> CIE Lab, CIEDE2000, and the generated color-index.json.

export type Lab = [number, number, number];

export function hexToLab(hex: string): Lab {
  const lin = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const r = lin(parseInt(hex.slice(1, 3), 16)), g = lin(parseInt(hex.slice(3, 5), 16)), b = lin(parseInt(hex.slice(5, 7), 16));
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** CIEDE2000 colour difference (Sharma et al. reference implementation). */
export function deltaE2000(a: Lab, b: Lab): number {
  const [L1, a1, b1] = a, [L2, a2, b2] = b;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cm7 = ((C1 + C2) / 2) ** 7;
  const G = 0.5 * (1 - Math.sqrt(Cm7 / (Cm7 + 25 ** 7)));
  const ap1 = (1 + G) * a1, ap2 = (1 + G) * a2;
  const Cp1 = Math.hypot(ap1, b1), Cp2 = Math.hypot(ap2, b2);
  const hp = (y: number, x: number) => (x === 0 && y === 0 ? 0 : (deg(Math.atan2(y, x)) + 360) % 360);
  const hp1 = hp(b1, ap1), hp2 = hp(b2, ap2);
  const dLp = L2 - L1, dCp = Cp2 - Cp1;
  let dhp = 0;
  if (Cp1 * Cp2 !== 0) { dhp = hp2 - hp1; if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360; }
  const dHp = 2 * Math.sqrt(Cp1 * Cp2) * Math.sin(rad(dhp / 2));
  const Lpm = (L1 + L2) / 2, Cpm = (Cp1 + Cp2) / 2;
  let hpm = hp1 + hp2;
  if (Cp1 * Cp2 !== 0) { hpm = Math.abs(hp1 - hp2) <= 180 ? (hp1 + hp2) / 2 : hp1 + hp2 < 360 ? (hp1 + hp2 + 360) / 2 : (hp1 + hp2 - 360) / 2; }
  const T = 1 - 0.17 * Math.cos(rad(hpm - 30)) + 0.24 * Math.cos(rad(2 * hpm)) + 0.32 * Math.cos(rad(3 * hpm + 6)) - 0.2 * Math.cos(rad(4 * hpm - 63));
  const dTheta = 30 * Math.exp(-(((hpm - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cpm ** 7 / (Cpm ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lpm - 50) ** 2) / Math.sqrt(20 + (Lpm - 50) ** 2);
  const Sc = 1 + 0.045 * Cpm, Sh = 1 + 0.015 * Cpm * T;
  const Rt = -Math.sin(rad(2 * dTheta)) * Rc;
  return Math.sqrt((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * ((dCp / Sc) * (dHp / Sh)));
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/**
 * Colour index: one entry per distinct hex with the variants that use it and the closest other colours
 * (ΔE2000 <= MAX_DE, at most NEAR of them). Single-colour variants only; multi-colour spools are not indexed.
 * Entries are sorted by hex so output is deterministic.
 */
export const MAX_DE = 8, NEAR = 6;
export function colorIndex(materials: any[], brands: any[]) {
  const brandName = new Map(brands.map((b) => [b.id, b.name as string]));
  const byHex = new Map<string, { variant: string; material: string; brand: string; class: string }[]>();
  for (const m of materials) for (const v of m.variants) {
    if (!v.hex || v.multi_color_hexes?.length) continue;
    const list = byHex.get(v.hex) ?? [];
    list.push({ variant: v.id, material: m.id, brand: brandName.get(m.brand_id) ?? m.brand_id, class: m.material_class });
    byHex.set(v.hex, list);
  }
  const hexes = [...byHex.keys()].sort();
  const labs = hexes.map(hexToLab);
  const colors = hexes.map((hex, i) => {
    const near: [number, number][] = [];
    for (let j = 0; j < hexes.length; j++) {
      if (j === i) continue;
      // ΔE76 is a cheap lower-ish bound for ordinary colours; skip clear misses before the exact formula.
      const d76 = Math.hypot(labs[i][0] - labs[j][0], labs[i][1] - labs[j][1], labs[i][2] - labs[j][2]);
      if (d76 > MAX_DE * 3) continue;
      const de = deltaE2000(labs[i], labs[j]);
      if (de <= MAX_DE) near.push([j, de]);
    }
    near.sort((x, y) => x[1] - y[1] || hexes[x[0]].localeCompare(hexes[y[0]]));
    return {
      hex,
      lab: labs[i].map((n) => round(n)),
      variants: byHex.get(hex)!.sort((a, b) => a.variant.localeCompare(b.variant)),
      near: near.slice(0, NEAR).map(([j, de]) => ({ hex: hexes[j], delta_e: round(de) })),
    };
  });
  return { method: "CIEDE2000", max_delta_e: MAX_DE, colors };
}
