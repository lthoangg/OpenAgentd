/**
 * Curated 4-color palettes, procedural harmonious palette generator,
 * and RGB/HSL/Hex color utilities — 100% parity with VSCode Gradient Themes.
 */

export type RgbTuple = [number, number, number];

export interface GradientAngles {
  base: number;
  bar: number;
  side: number;
  panel: number;
}

export interface PaletteDef {
  name: string;
  stops: [RgbTuple, RgbTuple, RgbTuple, RgbTuple];
  isDefault?: boolean;
  isCustom?: boolean;
  category?: "curated" | "pure" | "custom";
  angles?: GradientAngles;
}

export const DEFAULT_PALETTE_NAME = "Gradient Classic";

export const DEFAULT_ANGLES: GradientAngles = {
  base: 135,
  bar: 90,
  side: 165,
  panel: 105,
};

/** All 31 curated 4-stop palettes (1 default + 21 multi-color + 9 monochrome Pure washes). */
export const CURATED_PALETTES: readonly PaletteDef[] = [
  {
    name: DEFAULT_PALETTE_NAME,
    isDefault: true,
    category: "curated",
    stops: [
      [234, 67, 53],   // #EA4335 Red
      [251, 188, 4],   // #FBBC04 Yellow
      [52, 168, 83],   // #34A853 Green
      [66, 133, 244],  // #4285F4 Blue
    ],
  },
  {
    name: "Borealis",
    category: "curated",
    stops: [
      [0, 180, 216],   // Glacier Cyan
      [72, 202, 228],  // Ice Sky
      [6, 214, 160],   // Aurora Mint
      [114, 9, 183],   // Polar Violet
    ],
  },
  {
    name: "Sakura",
    category: "curated",
    stops: [
      [255, 117, 143], // Sakura Pink
      [255, 179, 198], // Rose Quartz
      [199, 125, 255], // Orchid Mist
      [76, 201, 240],  // Sky Frost
    ],
  },
  {
    name: "Matcha Yuzu",
    category: "curated",
    stops: [
      [82, 183, 136],  // Matcha Leaf
      [149, 213, 178], // Dew Bamboo
      [250, 204, 21],  // Yuzu Citrus
      [56, 189, 248],  // Spring Stream
    ],
  },
  {
    name: "Iris Dusk",
    category: "curated",
    stops: [
      [139, 92, 246],  // Amethyst
      [236, 72, 153],  // Nebula Rose
      [59, 130, 246],  // Starlight Blue
      [45, 212, 191],  // Comet Teal
    ],
  },
  {
    name: "Sunset Lagoon",
    category: "curated",
    stops: [
      [251, 113, 133], // Coral
      [251, 191, 36],  // Amber Sun
      [45, 212, 191],  // Tropical Lagoon
      [96, 165, 250],  // Ocean Breeze
    ],
  },
  {
    name: "Fjord",
    category: "curated",
    stops: [
      [56, 189, 248],  // Fjord Blue
      [129, 140, 248], // Indigo Ice
      [52, 211, 153],  // Pine Frost
      [192, 132, 252], // Twilight Lilac
    ],
  },
  {
    name: "Peach Sorbet",
    category: "curated",
    stops: [
      [251, 146, 60],  // Nectarine
      [244, 114, 182], // Guava Pink
      [250, 204, 21],  // Mango Glow
      [167, 139, 250], // Violet Cream
    ],
  },
  {
    name: "Kyoto Autumn",
    category: "curated",
    stops: [
      [244, 63, 94],   // #F43F5E
      [249, 115, 22],  // #F97316
      [234, 179, 8],   // #EAB308
      [139, 92, 246],  // #8B5CF6
    ],
  },
  {
    name: "Coral Reef",
    category: "curated",
    stops: [
      [6, 182, 212],   // #06B6D4
      [16, 185, 129],  // #10B981
      [59, 130, 246],  // #3B82F6
      [99, 102, 241],  // #6366F1
    ],
  },
  {
    name: "Rose Champagne",
    category: "curated",
    stops: [
      [251, 113, 133], // #FB7185
      [251, 191, 36],  // #FBBF24
      [244, 114, 182], // #F472B6
      [192, 132, 252], // #C084FC
    ],
  },
  {
    name: "Glacier",
    category: "curated",
    stops: [
      [56, 189, 248],  // #38BDF8
      [129, 140, 248], // #818CF8
      [45, 212, 191],  // #2DD4BF
      [232, 121, 249], // #E879F9
    ],
  },
  {
    name: "Cafe Matcha",
    category: "curated",
    stops: [
      [52, 211, 153],  // #34D399
      [163, 230, 53],  // #A3E635
      [251, 191, 36],  // #FBBF24
      [45, 212, 191],  // #2DD4BF
    ],
  },
  {
    name: "Neon Pastel",
    category: "curated",
    stops: [
      [244, 63, 94],   // #F43F5E
      [139, 92, 246],  // #8B5CF6
      [6, 182, 212],   // #06B6D4
      [250, 204, 21],  // #FACC15
    ],
  },
  {
    name: "Desert Sun",
    category: "curated",
    stops: [
      [251, 146, 60],  // #FB923C
      [244, 63, 94],   // #F43F5E
      [250, 204, 21],  // #FACC15
      [56, 189, 248],  // #38BDF8
    ],
  },
  {
    name: "Orchid",
    category: "curated",
    stops: [
      [168, 85, 247],  // #A855F7
      [236, 72, 153],  // #EC4899
      [99, 102, 241],  // #6366F1
      [20, 184, 166],  // #14B8A6
    ],
  },
  {
    name: "Tokyo Neon",
    category: "curated",
    stops: [
      [244, 63, 94],   // #F43F5E
      [217, 70, 239],  // #D946EF
      [99, 102, 241],  // #6366F1
      [6, 182, 212],   // #06B6D4
    ],
  },
  {
    name: "Amalfi Citrus",
    category: "curated",
    stops: [
      [250, 204, 21],  // #FACC15
      [251, 146, 60],  // #FB923C
      [52, 211, 153],  // #34D399
      [56, 189, 248],  // #38BDF8
    ],
  },
  {
    name: "Taro Milk Tea",
    category: "curated",
    stops: [
      [192, 132, 252], // #C084FC
      [244, 114, 182], // #F472B6
      [251, 191, 36],  // #FBBF24
      [129, 140, 248], // #818CF8
    ],
  },
  {
    name: "Emerald",
    category: "curated",
    stops: [
      [16, 185, 129],  // #10B981
      [6, 182, 212],   // #06B6D4
      [59, 130, 246],  // #3B82F6
      [168, 85, 247],  // #A855F7
    ],
  },
  {
    name: "Sangria",
    category: "curated",
    stops: [
      [225, 29, 72],   // #E11D48
      [219, 39, 119],  // #DB2777
      [147, 51, 234],  // #9333EA
      [245, 158, 11],  // #F59E0B
    ],
  },
  {
    name: "Sunbeam",
    category: "curated",
    stops: [
      [56, 189, 248],  // #38BDF8
      [45, 212, 191],  // #2DD4BF
      [253, 224, 71],  // #FDE047
      [129, 140, 248], // #818CF8
    ],
  },
  {
    name: "Pure Cyan",
    category: "pure",
    stops: [
      [8, 145, 178],   // #0891B2
      [6, 182, 212],   // #06B6D4
      [34, 211, 238],  // #22D3EE
      [103, 232, 249], // #67E8F9
    ],
  },
  {
    name: "Pure Peach",
    category: "pure",
    stops: [
      [234, 88, 12],   // #EA580C
      [249, 115, 22],  // #F97316
      [251, 146, 60],  // #FB923C
      [253, 186, 116], // #FDBA74
    ],
  },
  {
    name: "Pure Indigo",
    category: "pure",
    stops: [
      [79, 70, 229],   // #4F46E5
      [99, 102, 241],  // #6366F1
      [129, 140, 248], // #818CF8
      [165, 180, 252], // #A5B4FC
    ],
  },
  {
    name: "Pure Rose",
    category: "pure",
    stops: [
      [225, 29, 72],   // #E11D48
      [244, 63, 94],   // #F43F5E
      [251, 113, 133], // #FB7185
      [253, 164, 175], // #FDA4AF
    ],
  },
  {
    name: "Pure Blue",
    category: "pure",
    stops: [
      [37, 99, 235],   // #2563EB
      [59, 130, 246],  // #3B82F6
      [96, 165, 250],  // #60A5FA
      [147, 197, 253], // #93C5FD
    ],
  },
  {
    name: "Pure Matcha",
    category: "pure",
    stops: [
      [5, 150, 105],   // #059669
      [16, 185, 129],  // #10B981
      [52, 211, 153],  // #34D399
      [110, 231, 183], // #6EE7B7
    ],
  },
  {
    name: "Pure Honey",
    category: "pure",
    stops: [
      [217, 119, 6],   // #D97706
      [245, 158, 11],  // #F59E0B
      [251, 191, 36],  // #FBBF24
      [253, 224, 71],  // #FDE047
    ],
  },
  {
    name: "Pure Violet",
    category: "pure",
    stops: [
      [124, 58, 237],  // #7C3AED
      [139, 92, 246],  // #8B5CF6
      [167, 139, 250], // #A78BFA
      [196, 181, 253], // #C4B5FD
    ],
  },
  {
    name: "Pure Gray",
    category: "pure",
    stops: [
      [82, 82, 91],    // #52525B Graphite
      [113, 113, 122], // #71717A Zinc
      [161, 161, 170], // #A1A1AA Silver
      [212, 212, 216], // #D4D4D8 Mist
    ],
  },
];

export function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
}

export function hslToRgb(h: number, s: number, l: number): RgbTuple {
  const hue = ((h % 360) + 360) % 360;
  const sat = s / 100;
  const lit = l / 100;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = sat * Math.min(lit, 1 - lit);
  const f = (n: number) =>
    lit - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [
    Math.round(255 * f(0)),
    Math.round(255 * f(8)),
    Math.round(255 * f(4)),
  ];
}

export function rgbToHsl([r, g, b]: RgbTuple): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s * 100, l * 100];
}

export function rgbToHex([r, g, b]: RgbTuple): string {
  return (
    "#" +
    [r, g, b]
      .map((v) => clampByte(v).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

export function hexToRgb(hex: string): RgbTuple | null {
  const clean = String(hex || "").replace(/^#/, "").trim();
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return null;
}

export function parseFourHexStops(input: string): [RgbTuple, RgbTuple, RgbTuple, RgbTuple] | null {
  const matches = String(input || "").match(/#?[0-9a-fA-F]{6}\b/g);
  if (!matches || matches.length < 4) return null;
  const stops: RgbTuple[] = [];
  for (let i = 0; i < 4; i++) {
    const rgb = hexToRgb(matches[i]);
    if (!rgb) return null;
    stops.push(rgb);
  }
  return stops as [RgbTuple, RgbTuple, RgbTuple, RgbTuple];
}

export function normalizeStops(raw: unknown): [RgbTuple, RgbTuple, RgbTuple, RgbTuple] | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const out: RgbTuple[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const rgb = hexToRgb(item);
      if (!rgb) return null;
      out.push(rgb);
    } else if (Array.isArray(item) && item.length === 3) {
      out.push([clampByte(item[0]), clampByte(item[1]), clampByte(item[2])]);
    } else {
      return null;
    }
  }
  return out as [RgbTuple, RgbTuple, RgbTuple, RgbTuple];
}

export function rgba([r, g, b]: RgbTuple, alpha: number): string {
  const clamped = Math.max(0.02, Math.min(0.78, alpha));
  return `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${clamped.toFixed(2)})`;
}

export function toReadableSyntaxRgb(rgb: RgbTuple, isDark: boolean): RgbTuple {
  const [h, s, l] = rgbToHsl(rgb);
  // Preserve neutral monochrome character for achromatic / gray stops.
  if (s < 12) {
    const neutralSat = Math.min(10, s);
    if (isDark) {
      return hslToRgb(h, neutralSat, Math.max(76, Math.min(88, l + 24)));
    }
    return hslToRgb(h, neutralSat, Math.max(22, Math.min(34, l - 22)));
  }
  if (isDark) {
    return hslToRgb(h, Math.max(78, Math.min(96, s + 12)), Math.max(74, Math.min(86, l + 10)));
  }
  return hslToRgb(h, Math.max(76, Math.min(94, s + 12)), Math.max(22, Math.min(34, l - 10)));
}

export function normalizePaletteName(name: string): string {
  return name === "Prism Classic" ? DEFAULT_PALETTE_NAME : name;
}

export function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function generateProceduralPalette(): PaletteDef {
  const baseHue = randInt(0, 359);
  const step = randInt(42, 95);
  const stops = [0, 1, 2, 3].map((i) =>
    hslToRgb(baseHue + i * step, randInt(72, 90), randInt(54, 64))
  ) as [RgbTuple, RgbTuple, RgbTuple, RgbTuple];
  return {
    name: `Gradient #${baseHue}°`,
    stops,
    angles: {
      base: randInt(115, 160),
      bar: randInt(82, 102),
      side: randInt(150, 185),
      panel: randInt(95, 130),
    },
  };
}
