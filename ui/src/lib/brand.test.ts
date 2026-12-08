import { describe, expect, it } from "vitest";

import {
  brandStyles,
  cleanBrand,
  contrast,
  contrastProblems,
  derivePalette,
  fromOklch,
  PALETTE_PRESETS,
  sameBrand as same,
  shownTheme,
  textOnColor,
  toOklch,
  withAppBranded,
  darkFor,
  darkOnDark,
  deeperForLight,
  KIT_FONT,
  kitTokens,
  lighterForDark,
  PAGE,
  paleOnLight,
  parseHex,
  sameBrand,
  SWATCHES,
  textOn,
  themeColor,
} from "./brand";

describe("parseHex", () => {
  it("takes #rgb and #rrggbb, with or without the #, as lowercase #rrggbb", () => {
    expect(parseHex("#0D9488")).toBe("#0d9488");
    expect(parseHex("0d9488")).toBe("#0d9488");
    expect(parseHex(" #f80 ")).toBe("#ff8800");
    expect(parseHex("abc")).toBe("#aabbcc");
  });

  it("refuses anything else", () => {
    for (const bad of ["", "#", "#12", "#1234", "#12345g", "teal", "rgb(0,0,0)", "#0d94880"]) expect(parseHex(bad)).toBeNull();
  });
});

describe("textOn, strut's contrast pick", () => {
  it("is white on a dark color and near-black on a light one", () => {
    expect(textOn("#000000")).toBe("#ffffff");
    expect(textOn("#ffffff")).toBe("#0a0a0a");
    expect(textOn("#1e3a8a")).toBe("#ffffff");
    expect(textOn("#fde047")).toBe("#0a0a0a");
    expect(textOn("#fff")).toBe("#0a0a0a");
  });

  it("picks whichever reads better on a mid-tone", () => {
    // Teal-600: near-black reads at 4.8:1, white only at 3.7:1.
    expect(textOn("#0d9488")).toBe("#0a0a0a");
    expect(contrast("#0d9488", "#0a0a0a")).toBeGreaterThan(contrast("#0d9488", "#ffffff"));
    // Blue-600: white wins.
    expect(textOn("#2563eb")).toBe("#ffffff");
    for (const s of SWATCHES) {
      const other = textOn(s.light) === "#ffffff" ? "#0a0a0a" : "#ffffff";
      expect(contrast(s.light, textOn(s.light))).toBeGreaterThanOrEqual(contrast(s.light, other));
    }
  });

  it("measures contrast the WCAG way", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#777777")).toBe(1);
  });
});

describe("brandStyles and the kit's tokens", () => {
  it("sends nothing for an empty brand or a name alone, and the kit keeps its defaults", () => {
    expect(brandStyles({})).toBeNull();
    expect(brandStyles({ name: "Northwind" })).toBeNull();
    const light = kitTokens({}, "light");
    expect(light["--k-primary"]).toBe("#171717");
    expect(light["--k-radius"]).toBe("0.625rem");
    expect(light["--k-font"]).toBe(KIT_FONT);
    expect(kitTokens({}, "dark")["--k-primary"]).toBe("#e5e5e5");
  });

  it("hands each theme strut's standard variables", () => {
    expect(brandStyles({ color: "#0d9488", radius: "1rem", font: "Georgia, serif" })).toEqual({
      light: {
        variables: {
          "--color-background-inverse": "#0d9488",
          "--color-text-inverse": "#0a0a0a",
          "--color-ring-primary": "#0d9488",
          "--border-radius-md": "1rem",
          "--font-sans": "Georgia, serif",
        },
      },
      dark: {
        variables: {
          "--color-background-inverse": "#0d9488",
          "--color-text-inverse": "#0a0a0a",
          "--color-ring-primary": "#0d9488",
          "--border-radius-md": "1rem",
          "--font-sans": "Georgia, serif",
        },
      },
    });
    // A radius alone sends no color.
    expect(brandStyles({ radius: "0" })?.light.variables).toEqual({ "--border-radius-md": "0" });
  });

  it("falls each color back to the other", () => {
    expect(themeColor({ color: "#1e3a8a", colorDark: "#93c5fd" }, "light")).toBe("#1e3a8a");
    expect(themeColor({ color: "#1e3a8a", colorDark: "#93c5fd" }, "dark")).toBe("#93c5fd");
    expect(themeColor({ color: "#1e3a8a" }, "dark")).toBe("#1e3a8a");
    expect(themeColor({ colorDark: "#93c5fd" }, "light")).toBe("#93c5fd");
  });

  it("maps the color onto primary, its text, the sidebar's primary and the ring", () => {
    const t = kitTokens({ color: "#1e3a8a" }, "light");
    expect(t).toMatchObject({
      "--k-primary": "#1e3a8a",
      "--k-primary-foreground": "#ffffff",
      "--k-sidebar-primary": "#1e3a8a",
      "--k-ring": "#1e3a8a",
    });
    // Unbranded, the dark sidebar's selected item is the kit's blue.
    expect(kitTokens({}, "dark")["--k-sidebar-primary"]).toBe("#1447e6");
  });
});

describe("reading a color against its page", () => {
  it("flags a pale color on white and a dark one on the dark theme", () => {
    expect(paleOnLight("#fde047")).toBe(true);
    expect(paleOnLight("#0d9488")).toBe(false);
    expect(darkOnDark("#1e3a8a")).toBe(true);
    expect(darkOnDark("#0d9488")).toBe(false);
  });

  it("suggests a deeper shade for light and a lighter tint for dark, both comfortably readable", () => {
    for (const hex of ["#fde047", "#ffffff", "#a5f3fc"]) {
      expect(contrast(deeperForLight(hex), PAGE.light)).toBeGreaterThanOrEqual(4.5);
    }
    for (const hex of ["#1e3a8a", "#000000", "#123456", "#4c1d95"]) {
      expect(contrast(lighterForDark(hex), PAGE.dark)).toBeGreaterThanOrEqual(4.5);
    }
    // Same hue, only lighter: navy stays blue.
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(lighterForDark("#1e3a8a").slice(i, i + 2), 16));
    expect(b).toBeGreaterThan(r!);
    expect(b).toBeGreaterThan(g!);
  });

  it("offers the dark theme a swatch's twin, a lighter tint of a dark custom color, or the color itself", () => {
    expect(darkFor("#1e3a8a")).toBe("#93c5fd");
    expect(darkFor("#123456")).toBe(lighterForDark("#123456"));
    expect(darkFor("#ff8800")).toBe("#ff8800");
    for (const s of SWATCHES) expect(darkOnDark(s.dark), s.name).toBe(false);
    for (const s of SWATCHES) expect(paleOnLight(s.light), s.name).toBe(false);
  });
});

describe("sameBrand", () => {
  it("compares the four fields, with empty as unset", () => {
    expect(sameBrand({}, {})).toBe(true);
    expect(sameBrand({ color: "#0d9488" }, { color: "#0d9488", font: "" })).toBe(true);
    expect(sameBrand({ color: "#0d9488" }, { color: "#0d9489" })).toBe(false);
    expect(sameBrand({ radius: "0" }, {})).toBe(false);
  });

  it("preserves, dedupes and sorts unbranded opt-outs in cleanBrand", () => {
    expect(cleanBrand({ color: "#0d9488", unbranded: [" strut/jamie ", "acme/books", "strut/jamie"] })).toEqual({
      color: "#0d9488",
      unbranded: ["acme/books", "strut/jamie"],
    });
    expect(cleanBrand({ color: "#0d9488", unbranded: [] })).toEqual({ color: "#0d9488" });
    expect(sameBrand({ color: "#0d9488", unbranded: ["a", "b"] }, { color: "#0d9488", unbranded: ["b", "a"] })).toBe(true);
    expect(sameBrand({ color: "#0d9488", unbranded: ["a"] }, { color: "#0d9488" })).toBe(false);
  });

  it("toggles a single app in withAppBranded without touching other brand settings", () => {
    const base = { name: "Acme", color: "#0d9488" };
    const offJamie = withAppBranded(base, "strut/jamie", false);
    expect(offJamie).toEqual({ name: "Acme", color: "#0d9488", unbranded: ["strut/jamie"] });

    const offBoth = withAppBranded(offJamie, "acme/books", false);
    expect(offBoth).toEqual({ name: "Acme", color: "#0d9488", unbranded: ["acme/books", "strut/jamie"] });

    const onJamie = withAppBranded(offBoth, "strut/jamie", true);
    expect(onJamie).toEqual({ name: "Acme", color: "#0d9488", unbranded: ["acme/books"] });

    const allOn = withAppBranded(onJamie, "acme/books", true);
    expect(allOn).toEqual(base);
  });
});

const FOREST = PALETTE_PRESETS.find((p) => p.name === "Forest")!.brand;

describe("the palette and scheme (strut#988)", () => {
  it("sends each theme's palette as strut's variables, the scheme beside them", () => {
    const styles = brandStyles(FOREST)!;
    expect(styles.scheme).toBe("dark");
    expect(styles.dark.variables).toEqual({
      "--color-background-primary": "#0d3b29",
      "--color-background-secondary": "#21503c",
      "--color-background-tertiary": "#1a4a35",
      "--color-text-primary": "#f2f5ee",
      "--color-text-secondary": "#a7c2b1",
      "--color-border-primary": "#2a5c46",
      "--color-text-success": "#6ee7b7",
      "--color-text-warning": "#f5d87a",
      "--color-text-danger": "#fca5a5",
      "--color-background-inverse": "#d0ff4f",
      // Dark green on lime: the page's color carried into its buttons.
      "--color-text-inverse": "#0d3b29",
      "--color-ring-primary": "#d0ff4f",
    });
    // No light palette: the light theme has the color alone, its text picked for contrast.
    expect(styles.light.variables).toEqual({ "--color-background-inverse": "#d0ff4f", "--color-text-inverse": "#0a0a0a", "--color-ring-primary": "#d0ff4f" });
    expect(brandStyles({ scheme: "light" })).toEqual({ light: { variables: {} }, dark: { variables: {} }, scheme: "light" });
  });

  it("puts the palette's background on the color only where it reads at 4.5:1", () => {
    expect(textOnColor("#d0ff4f", "#0d3b29")).toBe("#0d3b29");
    expect(textOnColor("#2563eb", "#0d3b29")).toBe(textOn("#2563eb"));
    expect(textOnColor("#2563eb")).toBe("#ffffff");
  });

  it("draws a card as the quiet fill without one, and on the page without either, as the kit does", () => {
    expect(brandStyles({ palette: { light: { muted: "#eeeeee" } } })!.light.variables["--color-background-tertiary"]).toBe("#eeeeee");
    expect(kitTokens({ palette: { light: { muted: "#eeeeee" } } }, "light")["--k-card"]).toBe("#eeeeee");
    expect(kitTokens({ palette: { light: { background: "#fafaf0" } } }, "light")["--k-card"]).toBe("#fafaf0");
    const t = kitTokens(FOREST, "dark");
    expect(t).toMatchObject({
      "--k-background": "#0d3b29",
      "--k-foreground": "#f2f5ee",
      "--k-card": "#1a4a35",
      "--k-muted": "#21503c",
      "--k-sidebar": "#21503c",
      "--k-muted-foreground": "#a7c2b1",
      "--k-border": "#2a5c46",
      "--k-input": "#2a5c46",
      "--k-success": "#6ee7b7",
      "--k-warning": "#f5d87a",
      "--k-danger": "#fca5a5",
      "--k-primary": "#d0ff4f",
      "--k-primary-foreground": "#0d3b29",
    });
    // A theme the palette leaves out keeps the kit's surfaces.
    expect(kitTokens(FOREST, "light")["--k-background"]).toBe("#ffffff");
  });

  it("shows the scheme's theme whatever is asked for", () => {
    expect(shownTheme(FOREST, "light")).toBe("dark");
    expect(shownTheme({}, "light")).toBe("light");
  });

  it("compares palettes and the scheme", () => {
    expect(same(FOREST, { ...FOREST })).toBe(true);
    expect(same(FOREST, { ...FOREST, scheme: undefined })).toBe(false);
    expect(same(FOREST, { ...FOREST, palette: { dark: { ...FOREST.palette!.dark, card: "#1a4a36" } } })).toBe(false);
    expect(same({ palette: { light: { text: "" } } }, {})).toBe(true);
  });

  it("treats an empty palette object as no look", () => {
    expect(brandStyles({ palette: {} })).toBeNull();
    expect(brandStyles({ palette: { light: {}, dark: { text: "" } } })).toBeNull();
  });
});

describe("deriving page colors from a background", () => {
  it("converts to OKLCH and back", () => {
    for (const hex of ["#0d3b29", "#d0ff4f", "#f6f4ee", "#000000", "#ffffff", "#2563eb"]) expect(fromOklch(...toOklch(hex))).toBe(hex);
  });

  it("draws Forest from its background within a shade", () => {
    const derived = derivePalette("#0d3b29");
    for (const k of ["muted", "card", "text", "textMuted", "border"] as const) {
      expect(contrast(derived[k]!, FOREST.palette!.dark![k]!), k).toBeLessThan(1.1);
    }
  });

  it("keeps the background's hue and reads at 4.5:1, dark or light", () => {
    for (const bg of ["#0d3b29", "#1e1b4b", "#3b0a0a", "#0a0a0a", "#f6f4ee", "#eef6ff", "#ffffff", "#fde68a", "#7c7c7c"]) {
      const p = derivePalette(bg);
      expect(p.background).toBe(bg);
      expect(contrast(p.text!, bg), `${bg} text`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.textMuted!, bg), `${bg} secondary text`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.text!, p.card!), `${bg} text on a card`).toBeGreaterThanOrEqual(4.5);
      if (bg !== "#7c7c7c") expect(contrast(p.text!, p.muted!), `${bg} text on choices`).toBeGreaterThanOrEqual(4.5);
      const [, c, h] = toOklch(bg);
      if (c > 0.03) for (const k of ["muted", "card", "border"] as const) expect(Math.abs(toOklch(p[k]!)[2] - h), `${bg} ${k}`).toBeLessThan(6);
    }
    // Mid-tone greys where lifted/darkened surfaces fall short fall all the way back to pure white or black.
    expect(derivePalette("#757575").text).toBe("#ffffff");
    expect(derivePalette("#7c7c7c").text).toBe("#000000");
  });

  it("flags text and status colors under 4.5:1, and every preset reads", () => {
    expect(contrastProblems({ palette: { dark: { background: "#444444", text: "#666666" } } }, "dark").map((p) => p.what)).toContain("Text");
    expect(contrastProblems({ palette: { dark: { ...FOREST.palette!.dark, muted: "#dddddd" } } }, "dark").map((p) => p.what)).toEqual(["Text on choices"]);
    expect(contrastProblems({ color: "#777777", palette: { light: { background: "#ffffff" } } }, "light").map((p) => p.what)).toEqual(["Button text"]);
    // Status colors are validated against both background and card (reporting the tighter surface).
    expect(contrastProblems({ palette: { dark: { ...FOREST.palette!.dark, warning: "#6b4f00" } } }, "dark").map((p) => p.what)).toEqual(["Warning on a card"]);
    expect(contrastProblems({ palette: { light: { ...PALETTE_PRESETS[0]!.brand.palette!.light, danger: "#e30117" } } }, "light").map((p) => p.what)).toEqual(["Danger"]);
    // Without tuned status colors on Forest, the kit's default dark danger (#ff6668) falls short on the card.
    const forestNoDanger = { ...FOREST.palette!.dark!, danger: undefined };
    expect(contrastProblems({ palette: { dark: forestNoDanger } }, "dark").map((p) => p.what)).toEqual(["Danger on a card"]);
    for (const p of PALETTE_PRESETS) for (const t of ["light", "dark"] as const) if (p.brand.palette?.[t]) expect(contrastProblems(p.brand, t), `${p.name} ${t}`).toEqual([]);
    // Forest's status colors read at >= 4.5:1 on both background and card.
    const forestDark = FOREST.palette!.dark!;
    for (const k of ["success", "warning", "danger"] as const) {
      expect(contrast(forestDark[k]!, forestDark.background!), `Forest ${k} on background`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(forestDark[k]!, forestDark.card!), `Forest ${k} on card`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("includes the Stakwork preset with WCAG-readable light and dark themes and omits amber/orange button swatches", () => {
    const stakwork = PALETTE_PRESETS.find((p) => p.name === "Stakwork");
    expect(stakwork).toBeDefined();
    expect(stakwork!.brand.color).toBe("#1e7e3e");
    expect(stakwork!.brand.colorDark).toBe("#45c66e");
    expect(contrastProblems(stakwork!.brand, "light")).toEqual([]);
    expect(contrastProblems(stakwork!.brand, "dark")).toEqual([]);
    expect(SWATCHES.some((s) => s.name === "Stakwork Green")).toBe(true);
    expect(SWATCHES.some((s) => s.name === "Amber" || s.name === "Orange")).toBe(false);
  });
});
