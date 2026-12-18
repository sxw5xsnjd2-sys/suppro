// A small harness for rendering the app's React Native screens in Node tests,
// so a test can press buttons and check what happens instead of matching
// source text.
//
// App modules are compiled with the same Babel the app builds with (it ships
// with babel-preset-expo) and run for real. Only the native layer is replaced:
// react-native primitives become named host nodes ("View", "Pressable", ...),
// and native or third-party modules become stubs a test can override. React
// itself is a minimal hooks runtime (state, memo, refs, effects, context).
//
//   const app = createComponentHarness({ stubs: { "expo-router": {...} } });
//   const { default: Screen } = app.load("app/me/health.jsx");
//   const view = app.render(app.React.createElement(Screen));
//   view.press(view.getByLabel("Add health metric"));

import { readFileSync, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const repoRequire = createRequire(path.join(REPO_ROOT, "package.json"));
const babel = repoRequire("@babel/core");
const presetReact = repoRequire.resolve("@babel/preset-react");
const modulesCommonJs = repoRequire.resolve("@babel/plugin-transform-modules-commonjs");

const FRAGMENT = Symbol.for("componentHarness.fragment");
const EXTENSIONS = [".js", ".jsx", ".ts", ".tsx", "/index.js", "/index.jsx", "/index.ts"];

// ─── React ────────────────────────────────────────────────────────────────────

function createReact() {
  const runtime = { frame: null, pendingEffects: [], dirty: false };

  const nextSlot = () => {
    const frame = runtime.frame;
    if (!frame) throw new Error("Hooks can only be called while rendering");
    const index = frame.index++;
    return { hooks: frame.instance.hooks, index };
  };
  const depsChanged = (previous, next) =>
    !previous ||
    !next ||
    previous.length !== next.length ||
    previous.some((value, i) => !Object.is(value, next[i]));

  const React = {
    Fragment: FRAGMENT,
    createElement(type, props, ...children) {
      const { key = null, ...rest } = props ?? {};
      if (children.length === 1) rest.children = children[0];
      else if (children.length > 1) rest.children = children;
      return { $$element: true, type, key, props: rest };
    },
    useState(initial) {
      const { hooks, index } = nextSlot();
      if (!(index in hooks)) {
        const slot = { value: typeof initial === "function" ? initial() : initial };
        slot.set = (next) => {
          const value = typeof next === "function" ? next(slot.value) : next;
          if (!Object.is(value, slot.value)) {
            slot.value = value;
            runtime.dirty = true;
          }
        };
        hooks[index] = slot;
      }
      return [hooks[index].value, hooks[index].set];
    },
    useReducer(reducer, initialArg, init) {
      const [state, setState] = React.useState(() => (init ? init(initialArg) : initialArg));
      return [state, (action) => setState((current) => reducer(current, action))];
    },
    useRef(initial) {
      const { hooks, index } = nextSlot();
      if (!(index in hooks)) hooks[index] = { current: initial };
      return hooks[index];
    },
    useMemo(factory, deps) {
      const { hooks, index } = nextSlot();
      const slot = hooks[index];
      if (!slot || depsChanged(slot.deps, deps)) {
        hooks[index] = { deps, value: factory() };
      }
      return hooks[index].value;
    },
    useCallback(callback, deps) {
      const { hooks, index } = nextSlot();
      const slot = hooks[index];
      if (!slot || depsChanged(slot.deps, deps)) {
        hooks[index] = { deps, value: callback };
      }
      return hooks[index].value;
    },
    useEffect(effect, deps) {
      const { hooks, index } = nextSlot();
      const slot = hooks[index] ?? (hooks[index] = { deps: undefined, cleanup: null });
      if (slot.ran && !depsChanged(slot.deps, deps)) return;
      slot.ran = true;
      slot.deps = deps;
      runtime.pendingEffects.push(() => {
        if (typeof slot.cleanup === "function") slot.cleanup();
        const cleanup = effect();
        slot.cleanup = typeof cleanup === "function" ? cleanup : null;
      });
    },
    useContext(context) {
      return context.currentValue;
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot();
    },
    useId() {
      const { hooks, index } = nextSlot();
      if (!(index in hooks)) hooks[index] = `id-${Math.random().toString(16).slice(2)}`;
      return hooks[index];
    },
    createContext(defaultValue) {
      const context = { currentValue: defaultValue };
      context.Provider = { $$provider: context };
      context.Consumer = ({ children }) => children(context.currentValue);
      return context;
    },
    memo: (component) => component,
    forwardRef: (render) => {
      const component = (props) => render(props, null);
      component.displayName = render.displayName || render.name;
      return component;
    },
    Children: {
      toArray: (children) => [children].flat(Infinity).filter((c) => c != null && c !== false),
      map: (children, fn) => React.Children.toArray(children).map(fn),
      count: (children) => React.Children.toArray(children).length,
    },
    isValidElement: (value) => Boolean(value?.$$element),
  };
  React.useLayoutEffect = React.useEffect;
  React.default = React;
  React.__esModule = true;

  return { React, runtime };
}

// ─── Native layer ─────────────────────────────────────────────────────────────

// Any export of a stubbed module is a host component named after the export,
// so <LinearGradient>, <Svg> or <Ionicons> render as named nodes.
function hostModule(overrides = {}) {
  const hosts = new Map();
  const host = (name) => {
    if (!hosts.has(name)) hosts.set(name, name);
    return hosts.get(name);
  };
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return target[property];
      if (property === "__esModule") return true;
      if (typeof property === "symbol" || property === "then") return undefined;
      return host(property === "default" ? "Default" : property);
    },
  });
}

function flattenStyle(style) {
  if (!style) return {};
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
  return typeof style === "object" ? style : {};
}

function createReactNative(calls, { fontScale, overrides }) {
  return hostModule({
    StyleSheet: {
      create: (styles) => styles,
      flatten: flattenStyle,
      compose: (a, b) => [a, b],
      hairlineWidth: 0.5,
      absoluteFill: {},
      absoluteFillObject: {},
    },
    Platform: { OS: "ios", Version: "18.0", select: (options) => options.ios ?? options.default },
    Alert: {
      alert: (...args) => {
        calls.alerts.push(args);
      },
    },
    Keyboard: { dismiss() {}, addListener: () => ({ remove() {} }) },
    Dimensions: {
      get: () => ({ width: 390, height: 844, scale: 3, fontScale }),
      addEventListener: () => ({ remove() {} }),
    },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale }),
    PanResponder: {
      create: (config) => ({
        panHandlers: {
          onMoveShouldSetResponderCapture: config.onMoveShouldSetPanResponderCapture,
          onResponderGrant: config.onPanResponderGrant,
          onResponderMove: config.onPanResponderMove,
          onResponderRelease: config.onPanResponderRelease,
        },
      }),
    },
    AccessibilityInfo: { announceForAccessibility() {} },
    I18nManager: { isRTL: false },
    Linking: { openURL: async () => {}, openSettings: async () => {} },
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    Animated: hostModule({
      Value: class {
        constructor(value) {
          this.value = value;
        }
        setValue(value) {
          this.value = value;
        }
        interpolate() {
          return this;
        }
      },
      timing: () => ({ start: (done) => done?.({ finished: true }), stop() {} }),
      spring: () => ({ start: (done) => done?.({ finished: true }), stop() {} }),
      loop: () => ({ start() {}, stop() {} }),
      sequence: () => ({ start: (done) => done?.({ finished: true }), stop() {} }),
      parallel: () => ({ start: (done) => done?.({ finished: true }), stop() {} }),
      event: () => () => {},
    }),
    ...overrides,
  });
}

function createMemoryStorage() {
  const items = new Map();
  return {
    items,
    getItem: async (key) => (items.has(key) ? items.get(key) : null),
    setItem: async (key, value) => {
      items.set(key, value);
    },
    removeItem: async (key) => {
      items.delete(key);
    },
    clear: async () => items.clear(),
  };
}

// zustand's React binding needs React's internals; the harness renders by
// reading the store directly, so a hook is just a selector over getState().
function createZustand() {
  const { createStore } = repoRequire("zustand/vanilla");
  const bind = (initializer) => {
    const api = createStore(initializer);
    const useStore = (selector = (state) => state) => selector(api.getState());
    return Object.assign(useStore, api);
  };
  return { create: (initializer) => (initializer ? bind(initializer) : bind) };
}

// ─── Module loader ────────────────────────────────────────────────────────────

function resolveFile(base) {
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const extension of EXTENSIONS) {
    const candidate = `${base}${extension}`;
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * @param {{ stubs?: Record<string, unknown>, fontScale?: number, reactNative?: Record<string, unknown> }} [options]
 *   stubs: modules to replace, by import specifier ("expo-router") or by
 *   repo-relative path ("features/health/store.js").
 *   fontScale: the member's text size (1 is the default, 3.12 the largest).
 *   reactNative: replacements for single react-native exports.
 */
export function createComponentHarness({ stubs = {}, fontScale = 1, reactNative = {} } = {}) {
  const { React, runtime } = createReact();
  const calls = { alerts: [] };
  const asyncStorage = createMemoryStorage();
  const cache = new Map();

  const builtIns = {
    react: React,
    "react-native": createReactNative(calls, { fontScale, overrides: reactNative }),
    zustand: createZustand(),
    "zustand/middleware": repoRequire("zustand/middleware"),
    "@react-native-async-storage/async-storage": { __esModule: true, default: asyncStorage },
    "react-native-safe-area-context": hostModule({
      useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
      useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
    }),
    "expo-haptics": hostModule({
      impactAsync: async () => {},
      selectionAsync: async () => {},
      notificationAsync: async () => {},
      ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
      NotificationFeedbackType: { Success: "success", Warning: "warning", Error: "error" },
    }),
    "@react-navigation/native": hostModule({
      useFocusEffect: () => {},
      useIsFocused: () => true,
      useNavigation: () => ({ navigate() {}, goBack() {}, addListener: () => () => {} }),
    }),
  };

  // A stub applies however the module is imported: "@src/lib/supabase",
  // "./supabase" and "src/lib/supabase.js" are the same file.
  function stubFor(specifier, file) {
    if (specifier in stubs) return stubs[specifier];
    if (file) {
      const relative = path.relative(REPO_ROOT, file).split(path.sep).join("/");
      const bare = relative.replace(/(\/index)?\.(jsx?|tsx?)$/u, "");
      const aliases = [relative, bare, `@/${bare}`];
      if (bare.startsWith("src/")) aliases.push(`@src/${bare.slice(4)}`);
      const match = aliases.find((alias) => alias in stubs);
      if (match) return stubs[match];
    }
    if (specifier in builtIns) return builtIns[specifier];
    return undefined;
  }

  function resolve(specifier, fromFile) {
    if (specifier.startsWith("@src/")) {
      return resolveFile(path.join(REPO_ROOT, "src", specifier.slice(5)));
    }
    if (specifier.startsWith("@/")) return resolveFile(path.join(REPO_ROOT, specifier.slice(2)));
    if (specifier.startsWith(".")) return resolveFile(path.resolve(path.dirname(fromFile), specifier));
    return null;
  }

  function requireFrom(fromFile) {
    return (specifier) => {
      const file = resolve(specifier, fromFile);
      const stub = stubFor(specifier, file);
      if (stub !== undefined) return stub;
      if (!file) return hostModule();
      if (file.endsWith(".json")) return JSON.parse(readFileSync(file, "utf8"));
      if (!/\.(jsx?|tsx?)$/u.test(file)) return hostModule(); // images, svg icons
      return loadFile(file);
    };
  }

  function loadFile(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const { code } = babel.transformSync(readFileSync(file, "utf8"), {
      filename: file,
      babelrc: false,
      configFile: false,
      sourceType: "module",
      presets: [[presetReact, { runtime: "classic" }]],
      plugins: [modulesCommonJs],
    });
    // __DEV__ is false: the screens run their production code paths.
    const run = new Function("require", "module", "exports", "React", "__DEV__", code);
    run(requireFrom(file), module, module.exports, React, false);
    return module.exports;
  }

  return {
    React,
    calls,
    asyncStorage,
    load: (relativePath) => loadFile(path.join(REPO_ROOT, relativePath)),
    render: (element) => mount(element, React, runtime),
  };
}

// ─── Renderer ─────────────────────────────────────────────────────────────────

function nameOf(type) {
  if (typeof type === "string") return type;
  return type?.displayName || type?.name || "Anonymous";
}

function mount(rootElement, React, runtime) {
  let instances = new Map();
  let element = rootElement;
  let tree = null;

  function expand(node, pathKey, live) {
    if (node == null || typeof node === "boolean") return [];
    if (typeof node === "string" || typeof node === "number") {
      return [{ type: "#text", text: String(node), props: {}, children: [] }];
    }
    if (Array.isArray(node)) {
      return node.flatMap((child, i) => expand(child, `${pathKey}.${child?.key ?? i}`, live));
    }
    if (!node.$$element) return [];

    const { type, props } = node;
    if (type === FRAGMENT) return expand(props.children, `${pathKey}~f`, live);

    if (type?.$$provider) {
      const context = type.$$provider;
      const previous = context.currentValue;
      context.currentValue = props.value;
      try {
        return expand(props.children, `${pathKey}~p`, live);
      } finally {
        context.currentValue = previous;
      }
    }

    if (typeof type === "function") {
      const key = `${pathKey}/${nameOf(type)}`;
      const instance = instances.get(key) ?? { hooks: {} };
      live.set(key, instance);
      const previousFrame = runtime.frame;
      runtime.frame = { instance, index: 0 };
      let output;
      try {
        output = type(props);
      } finally {
        runtime.frame = previousFrame;
      }
      return [{ type, name: nameOf(type), props, children: expand(output, key, live) }];
    }

    // Host node: render-prop children (Pressable) get the idle state.
    const children =
      typeof props.children === "function" ? props.children({ pressed: false }) : props.children;
    return [{ type, name: type, props, children: expand(children, `${pathKey}/${type}`, live) }];
  }

  function renderOnce() {
    const live = new Map();
    runtime.dirty = false;
    runtime.pendingEffects = [];
    tree = { type: "#root", name: "#root", props: {}, children: expand(element, "root", live) };
    for (const [key, instance] of instances) {
      if (!live.has(key)) {
        Object.values(instance.hooks).forEach((slot) => slot?.cleanup?.());
      }
    }
    instances = live;
    const effects = runtime.pendingEffects;
    runtime.pendingEffects = [];
    effects.forEach((effect) => effect());
  }

  function flush() {
    let passes = 0;
    do {
      renderOnce();
      passes += 1;
      if (passes > 25) throw new Error("Render did not settle (update loop)");
    } while (runtime.dirty);
  }

  function all(predicate, node = tree, found = []) {
    if (node !== tree && predicate(node)) found.push(node);
    node.children.forEach((child) => all(predicate, child, found));
    return found;
  }

  const textOf = (node) =>
    node.type === "#text" ? node.text : node.children.map(textOf).join("");

  const view = {
    get tree() {
      return tree;
    },
    rerender(nextElement = element) {
      element = nextElement;
      flush();
      return view;
    },
    /** Runs a callback (a press, a store action) then re-renders. */
    act(callback) {
      const result = callback();
      flush();
      return result;
    },
    /** Every node matching the predicate, in the whole tree or under `root`. */
    findAll: (predicate, root = tree) => all(predicate, root),
    /** Components or host nodes by component function or host name. */
    findAllByType: (type, root = tree) =>
      all((node) => node.type === type || (typeof type === "string" && node.name === type), root),
    queryByLabel: (label) =>
      all((node) => typeof node.type === "string" && node.props.accessibilityLabel === label)[0] ??
      null,
    getByLabel(label) {
      const node = view.queryByLabel(label);
      if (!node) throw new Error(`No element labelled "${label}"`);
      return node;
    },
    queryByText: (text) =>
      all((node) => node.type === "Text" && textOf(node) === text)[0] ?? null,
    getByText(text) {
      const node = view.queryByText(text);
      if (!node) throw new Error(`No text "${text}"`);
      return node;
    },
    textOf,
    /** Calls the node's onPress, as a tap would, then re-renders. */
    press(node) {
      if (node.props.disabled) throw new Error(`${node.name} is disabled`);
      const handler = node.props.onPress;
      if (typeof handler !== "function") {
        throw new Error(`${node.name} has no onPress handler`);
      }
      return view.act(() => handler({ nativeEvent: {} }));
    },
  };

  flush();
  return view;
}
