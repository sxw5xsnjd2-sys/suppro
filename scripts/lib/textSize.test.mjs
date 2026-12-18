// Dynamic Type: the whole app follows the member's text size. Text grows, rows
// that sit side by side stack, and nothing is limited to one line at large
// sizes. At ordinary sizes every layout stays as designed.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const flat = (style) =>
  Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : style || {};
const sources = ["app", "components", "features", "src"].flatMap((folder) =>
  readdirSync(new URL(`${folder}/`, root), { recursive: true })
    .filter((name) => /\.jsx?$/.test(name))
    .map((name) => `${folder}/${name}`),
);
const LARGEST = 3.12;
const harness = (fontScale) =>
  createComponentHarness({
    fontScale,
    stubs: {
      "@src/lib/supabase": { __esModule: true, supabase: { auth: {} } },
      "expo-web-browser": { maybeCompleteAuthSession() {} },
    },
  });

test("text grows with the text size: small text most, headings least, nothing is fixed", () => {
  const { getMaxTextScale, LARGEST_TEXT_POINTS } = createComponentHarness().load(
    "components/common/ui/AppText.jsx",
  );
  for (const size of [10, 12, 14, 16, 18]) {
    const grown = size * Math.min(LARGEST, getMaxTextScale(size));
    assert.ok(grown >= size * 2, `${size}-point text can at least double`);
    assert.ok(grown <= LARGEST_TEXT_POINTS + 0.01);
  }
  for (const size of [24, 30, 40]) assert.ok(getMaxTextScale(size) >= 1.35);
  // Ordinary sizes (up to the largest standard one) are never held back.
  for (let size = 9; size <= 40; size += 1) assert.ok(getMaxTextScale(size) >= 1.35);
});

test("every screen uses the app's own text components, and font scaling is never switched off globally", () => {
  for (const path of sources) {
    const code = read(path);
    const fromReactNative = code.match(/import \{([^}]*)\} from "react-native";/)?.[1] ?? "";
    if (path !== "components/common/ui/AppText.jsx") {
      const names = fromReactNative.split(",").map((name) => name.trim());
      assert.ok(!names.includes("Text"), `${path} uses react-native's Text`);
      // The product page animates a number in one, with its own limit.
      if (path !== "app/(modals)/modal/supplement-info.jsx")
        assert.ok(!names.includes("TextInput"), `${path} uses react-native's TextInput`);
    }
    assert.doesNotMatch(code, /(Text|TextInput)\.defaultProps/, path);
  }
  // Only three marks are a fixed size: the initials inside a profile picture,
  // the tick over the camera and the already very large age wheel.
  const fixed = sources.filter((path) => read(path).includes("allowFontScaling={false}"));
  assert.deepEqual(fixed.sort(), [
    "app/scanner/photo-rescue.jsx",
    "features/stacks/components/ProfileAvatar.jsx",
    "src/features/onboarding/profile/AgeWheel.jsx",
  ]);
});

test("a button's label keeps the usual limit unless it asks for another", () => {
  const app = harness(LARGEST);
  const { AppButton } = app.load("components/common/ui/AppButton.jsx");
  const limit = (props) =>
    app.render(app.React.createElement(AppButton, { label: "Go", textStyle: { fontSize: 18 }, ...props }))
      .findAllByType("Text")[0].props.maxFontSizeMultiplier;
  assert.equal(limit({}), 2);
  assert.equal(limit({ maxFontSizeMultiplier: 1.6 }), 1.6);
});

test("segmented controls give each option its own width at large sizes, and equal widths otherwise", () => {
  for (const fontScale of [1, 1.35, LARGEST]) {
    const app = harness(fontScale);
    const { SegmentedControl } = app.load("components/common/ui/SegmentedControl.jsx");
    const view = app.render(app.React.createElement(SegmentedControl, {
      options: [{ key: "a", label: "Daily" }, { key: "b", label: "Monthly" }], value: "a", onChange() {},
    }));
    const large = fontScale > 1.35;
    const [track] = view.findAll((node) => node.props?.accessibilityRole === "tablist");
    const tab = view.getByLabel("Monthly");
    const style = flat(typeof tab.props.style === "function" ? tab.props.style({ pressed: false }) : tab.props.style);
    assert.equal(flat(track.props.style).flexWrap, large ? "wrap" : undefined);
    assert.equal(style.flexBasis, large ? "auto" : undefined);
    assert.equal(style.flex, 1);
    assert.equal(style.height, undefined);
  }
});

test("privacy choices put the words under the switch at large sizes, in Settings and onboarding", () => {
  const draw = (fontScale, compact) => {
    const app = harness(fontScale);
    const { PrivacyChoiceList } = app.load("features/privacy/PrivacyChoiceList.jsx");
    const changes = [];
    const view = app.render(app.React.createElement(PrivacyChoiceList, {
      compact, values: {}, onChange: (key, value) => changes.push([key, value]),
    }));
    return { view, changes };
  };
  for (const compact of [false, true]) {
    const ordinary = draw(1, compact);
    const large = draw(LARGEST, compact);
    const words = ({ view }) => view.findAllByType("Text").map((node) => view.textOf(node)).join(" | ");
    assert.equal(words(large), words(ordinary), "the same words at every size");
    const switches = large.view.findAllByType("Switch");
    assert.equal(switches.length, 4);
    switches[2].props.onValueChange(true);
    assert.deepEqual(large.changes, [["photo", true]]);
    const rows = large.view.findAll((node) => flat(node.props?.style).justifyContent === "space-between");
    assert.equal(rows.length, 4, "icon and switch share a line of their own");
    assert.ok(rows.every((row) => large.view.textOf(row) === ""));
  }
});

test("names are never cut to a line at large sizes, and scores move underneath", () => {
  const row = (fontScale) => {
    const app = harness(fontScale);
    const { PublicStackItemRow } = app.load("features/stacks/components/PublicStackItemRow.jsx");
    const view = app.render(app.React.createElement(PublicStackItemRow, {
      item: { key: "k", name: "Magnesium Bisglycinate Complex", brand: "Brand", evidenceScore: 78 }, onPress() {},
    }));
    const [name] = view.findAll((node) => node.name === "Text" && view.textOf(node).startsWith("Magnesium"));
    const stacked = view.findAll((node) => flat(node.props?.style).flexDirection === "column").length > 0;
    return { lines: name.props.numberOfLines, stacked };
  };
  assert.deepEqual(row(1), { lines: 2, stacked: false });
  assert.deepEqual(row(LARGEST), { lines: undefined, stacked: true });
});

test("a fixed one-line limit is only used where the text also shrinks to fit or a full copy is shown", () => {
  // Collapsed page titles and long usernames; everything else depends on size.
  const allowed = {
    "app/(tabs)/_layout.jsx": 1,
    "components/common/ui/CompactTitleHeader.jsx": 1,
    "app/(modals)/modal/supplement-info.jsx": 1,
    "app/people/index.jsx": 1,
    "app/people/[publicId].jsx": 1,
    "app/scanner/photo-rescue.jsx": 1,
  };
  const found = {};
  for (const path of sources) {
    const count = (read(path).match(/numberOfLines=\{\d+\}/g) ?? []).length;
    if (count) found[path] = count;
  }
  assert.deepEqual(found, allowed);
});
