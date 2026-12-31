import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PRESET,
  PRESET_ORDER,
  PRESETS,
  REQUIRED_TOKENS,
  SYSTEM_PRESET,
  applyThemeToDocument,
  computeContrast,
  exportThemeJson,
  getPalette,
  isValidHexColor,
  loadThemeState,
  parseCustomThemeJson,
  resolveSystemPreset,
  saveThemeState,
  slugifyThemeName,
  validateCustomTheme,
} from "../src/themes.ts";

test("13 canonical tokens and all 9 presets including pager_dark and pager_light", () => {
  assert.equal(REQUIRED_TOKENS.length, 13);
  assert.deepEqual([...REQUIRED_TOKENS], [
    "bg_base",
    "bg_surface",
    "bg_elevated",
    "border",
    "text_primary",
    "text_muted",
    "accent",
    "accent_hover",
    "success",
    "warning",
    "danger",
    "mention_bg",
    "code_bg",
  ]);
  assert.equal(PRESET_ORDER.length, 9);
  assert.ok(PRESET_ORDER.includes("pager_dark"));
  assert.ok(PRESET_ORDER.includes("pager_light"));
  assert.equal(DEFAULT_PRESET, SYSTEM_PRESET);

  for (const id of PRESET_ORDER) {
    const pal = PRESETS[id];
    assert.equal(Object.keys(pal).length, 13, `Preset ${id} must have 13 tokens`);
    for (const tok of REQUIRED_TOKENS) {
      assert.ok(isValidHexColor(pal[tok]), `Invalid hex for ${id}.${tok}: ${pal[tok]}`);
    }
    const contrast = computeContrast(pal.text_primary, pal.bg_base);
    assert.ok(contrast >= 4.5, `Low text contrast on ${id}: ${contrast.toFixed(2)}`);
  }
});

test("pager_light and all presets satisfy WCAG AA contrast checks", () => {
  for (const id of PRESET_ORDER) {
    const pal = PRESETS[id];
    const primaryBase = computeContrast(pal.text_primary, pal.bg_base);
    assert.ok(primaryBase >= 4.5, `${id} text_primary/bg_base contrast ${primaryBase.toFixed(2)} < 4.5`);
    const primarySurface = computeContrast(pal.text_primary, pal.bg_surface);
    assert.ok(primarySurface >= 4.5, `${id} text_primary/bg_surface contrast ${primarySurface.toFixed(2)} < 4.5`);
    const mutedBase = computeContrast(pal.text_muted, pal.bg_base);
    assert.ok(mutedBase >= 4.5, `${id} text_muted/bg_base contrast ${mutedBase.toFixed(2)} < 4.5`);
  }

  const pl = PRESETS.pager_light;
  assert.equal(pl.success, "#167447");
  assert.equal(pl.warning, "#8a5900");
  assert.ok(computeContrast(pl.success, pl.bg_base) >= 4.5, "pager_light success/bg_base < 4.5");
  assert.ok(computeContrast(pl.warning, pl.bg_base) >= 4.5, "pager_light warning/bg_base < 4.5");
  assert.ok(computeContrast(pl.danger, pl.bg_base) >= 4.5, "pager_light danger/bg_base < 4.5");
  assert.ok(computeContrast(pl.accent, pl.mention_bg) >= 4.5, "pager_light accent/mention_bg < 4.5");
});

test("system auto-follow resolves live between pager_dark and pager_light", () => {
  assert.equal(resolveSystemPreset(false), "pager_dark");
  assert.equal(resolveSystemPreset(true), "pager_light");

  const props = new Map<string, string>();
  const attrs = new Map<string, string>();
  const mockRoot = {
    style: { setProperty: (k: string, v: string) => props.set(k, v) },
    setAttribute: (k: string, v: string) => attrs.set(k, v),
  };

  applyThemeToDocument("system", { prefersLight: true, root: mockRoot });
  assert.equal(attrs.get("data-theme"), "pager_light");
  assert.equal(props.get("--cf-ui-scale"), "1.15");

  applyThemeToDocument("system", { prefersLight: true, uiScale: 1.25, root: mockRoot });
  assert.equal(attrs.get("data-theme"), "pager_light");
  assert.equal(props.get("--cf-bg-base"), PRESETS.pager_light.bg_base);
  assert.equal(props.get("--cf-ui-scale"), "1.25");

  applyThemeToDocument("system", { prefersLight: false, uiScale: 2.0, root: mockRoot });
  assert.equal(attrs.get("data-theme"), "pager_dark");
  assert.equal(props.get("--cf-bg-base"), PRESETS.pager_dark.bg_base);
  assert.equal(props.get("--cf-ui-scale"), "1.75");
});

test("custom theme JSON validation rejects bad hex, extra keys, and prototype pollution", () => {
  const validJson = exportThemeJson("Nord Night", { ...PRESETS.pager_dark, accent: "#88c0d0" });
  const parsed = parseCustomThemeJson(validJson);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.slug, "nord_night");
    assert.equal(parsed.tokens.accent, "#88c0d0");
  }

  assert.equal(slugifyThemeName("  My Theme!! "), "my_theme");
  assert.equal(slugifyThemeName("__proto__"), "proto");
  assert.equal(slugifyThemeName("constructor"), "custom_theme");
  assert.equal(slugifyThemeName("___"), "custom_theme");

  const badHex = validateCustomTheme({ name: "Bad", tokens: { ...PRESETS.pager_dark, accent: "red" } });
  assert.equal(badHex.ok, false);

  const extraKey = validateCustomTheme({ name: "Bad", tokens: { ...PRESETS.pager_dark }, extra: true });
  assert.equal(extraKey.ok, false);

  const protoJson = `{"name":"Evil","tokens":${JSON.stringify(PRESETS.pager_dark)},"__proto__":{"polluted":true}}`;
  const protoRes = parseCustomThemeJson(protoJson);
  assert.equal(protoRes.ok, false);

  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
  };
  saveThemeState(
    {
      preset: "custom:nord_night",
      uiScale: 1.1,
      customThemes: parsed.ok ? { "custom:nord_night": { id: "custom:nord_night", ...parsed } } : {},
    },
    storage,
  );
  const loaded = loadThemeState(storage);
  assert.equal(loaded.preset, "custom:nord_night");
  assert.equal(loaded.uiScale, 1.1);
  assert.equal(getPalette(loaded.preset, loaded.customThemes).accent, "#88c0d0");
});

test("loadThemeState defaults to 1.15 and migrates untouched 1.0 once", () => {
  const empty = loadThemeState({ getItem: () => null });
  assert.equal(empty.uiScale, 1.15);

  const legacyMem = new Map<string, string>([["campfire_desktop_ui_scale", "1"]]);
  const legacy = loadThemeState({ getItem: (k: string) => legacyMem.get(k) ?? null });
  assert.equal(legacy.uiScale, 1.15);

  const explicitMem = new Map<string, string>([
    ["campfire_desktop_ui_scale", "1"],
    ["campfire_desktop_ui_scale_v2", "1"],
  ]);
  const explicit = loadThemeState({ getItem: (k: string) => explicitMem.get(k) ?? null });
  assert.equal(explicit.uiScale, 1.0);
});
