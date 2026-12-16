import type { NativeStackHeaderItem } from "@react-navigation/native-stack";
import { act, Suspense, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

type HeaderOptions = {
  unstable_headerLeftItems?: () => NativeStackHeaderItem[];
  unstable_headerRightItems?: () => NativeStackHeaderItem[];
  unstable_headerToolbarItems?: () => NativeStackHeaderItem[];
};

const harness = vi.hoisted(() => ({
  params: { path: ["first", "guide.pdf"] },
  appliedOptions: {} as HeaderOptions,
  renderedItems: [] as NativeStackHeaderItem[],
  setOptionsCalls: 0,
  navigation: undefined as unknown,
}));

// Native headers retain the actions materialized when navigation applies options. Like React
// Navigation, the header renders again only when the options are no longer shallowly equal.
vi.mock("@react-navigation/native", async () => {
  // vi.mock factories run before the file's imports.
  const { createContext, use } = await vi.importActual<typeof import("react")>("react");
  const navigation = {
    setOptions(options: HeaderOptions) {
      harness.setOptionsCalls += 1;
      const previous: Record<string, unknown> = harness.appliedOptions;
      const next: Record<string, unknown> = { ...previous, ...options };
      harness.appliedOptions = next;
      if (
        Object.keys(next).length === Object.keys(previous).length &&
        Object.keys(next).every((key) => next[key] === previous[key])
      )
        return;
      harness.renderedItems =
        options.unstable_headerLeftItems?.() ??
        options.unstable_headerRightItems?.() ??
        options.unstable_headerToolbarItems?.() ??
        [];
    },
  };
  harness.navigation = navigation;
  const navigationContext = createContext<typeof navigation | undefined>(navigation);
  return {
    // Outside a workspace tab slot the header writes to the route's navigation.
    NavigationRouteContext: createContext(undefined),
    NavigationContext: navigationContext,
    useNavigation: () =>
      use(navigationContext) ?? {
        setOptions() {
          throw new Error("Cannot call setOptions outside a screen");
        },
      },
    useRoute: () => ({ key: "file", name: "ThreadFile", params: harness.params }),
  };
});

import { NavigationContext } from "@react-navigation/native";
import { NativeHeaderToolbar } from "./NativeHeaderToolbar";
import { NativeWorkspaceTabActivityContext } from "./v5-workspace-context";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  harness.appliedOptions = {};
  harness.renderedItems = [];
  harness.setOptionsCalls = 0;
  vi.unstubAllGlobals();
});

it.each(["left"] as const)(
  "dispatches retained %s actions to the latest committed handlers without registering again",
  (placement) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    const onPress = vi.fn();
    const render = (path: string) =>
      act(() =>
        root!.render(
          <NativeHeaderToolbar placement={placement}>
            <NativeHeaderToolbar.Button label="Open" onPress={() => onPress("button", path)} />
            <NativeHeaderToolbar.Menu title="File">
              <NativeHeaderToolbar.MenuAction onPress={() => onPress("menu", path)}>
                Open
              </NativeHeaderToolbar.MenuAction>
              <NativeHeaderToolbar.Menu title="More">
                <NativeHeaderToolbar.MenuAction onPress={() => onPress("nested", path)}>
                  Open
                </NativeHeaderToolbar.MenuAction>
              </NativeHeaderToolbar.Menu>
            </NativeHeaderToolbar.Menu>
          </NativeHeaderToolbar>,
        ),
      );

    render("first/guide.pdf");
    const [button, menu] = harness.renderedItems;
    if (button?.type !== "button" || menu?.type !== "menu") {
      throw new Error("Expected the native button and menu");
    }
    const [action, submenu] = menu.menu.items;
    if (action?.type !== "action" || submenu?.type !== "submenu") {
      throw new Error("Expected the direct action and submenu");
    }
    const nested = submenu.items[0];
    if (nested?.type !== "action") throw new Error("Expected the nested action");
    const press = () => {
      button.onPress?.();
      action.onPress?.();
      nested.onPress?.();
    };
    press();
    expect(onPress.mock.calls).toEqual([
      ["button", "first/guide.pdf"],
      ["menu", "first/guide.pdf"],
      ["nested", "first/guide.pdf"],
    ]);
    onPress.mockClear();
    const registrations = harness.setOptionsCalls;
    expect(registrations).toBeGreaterThan(0);

    render("second/guide.pdf");

    expect(harness.setOptionsCalls).toBe(registrations);
    expect(harness.renderedItems).toEqual([button, menu]);
    press();
    expect(onPress.mock.calls).toEqual([
      ["button", "second/guide.pdf"],
      ["menu", "second/guide.pdf"],
      ["nested", "second/guide.pdf"],
    ]);
  },
);

it("isolates toolbar handlers and ignores retained actions after their toolbar unmounts", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  const onPress = vi.fn();
  const toolbar = (id: string, value: string) => (
    <NativeHeaderToolbar key={id}>
      <NativeHeaderToolbar.Button label={id} onPress={() => onPress(id, value)} />
    </NativeHeaderToolbar>
  );
  act(() => root!.render([toolbar("first", "initial")]));
  const first = harness.renderedItems[0];
  if (first?.type !== "button") throw new Error("Expected the first native button");
  act(() => root!.render([toolbar("first", "initial"), toolbar("second", "initial")]));
  const second = harness.renderedItems[0];
  if (second?.type !== "button") throw new Error("Expected the second native button");

  act(() => root!.render([toolbar("first", "updated"), toolbar("second", "updated")]));
  first.onPress?.();
  second.onPress?.();
  expect(onPress.mock.calls).toEqual([
    ["first", "updated"],
    ["second", "updated"],
  ]);

  onPress.mockClear();
  act(() => root!.render([toolbar("second", "remaining")]));
  first.onPress?.();
  second.onPress?.();
  expect(onPress.mock.calls).toEqual([["second", "remaining"]]);

  onPress.mockClear();
  act(() => root!.render(null));
  second.onPress?.();
  expect(onPress).not.toHaveBeenCalled();
});

it.each([
  {
    trigger: "the screen options writer changes identity",
    wrap: (step: number, children: ReactNode) => (
      <NavigationContext value={{ ...(harness.navigation as object), step } as never}>
        {children}
      </NavigationContext>
    ),
  },
  {
    trigger: "the retained tab activity reader changes identity",
    wrap: (_step: number, children: ReactNode) => (
      <NativeWorkspaceTabActivityContext value={{ active: true, isActive: () => true }}>
        {children}
      </NativeWorkspaceTabActivityContext>
    ),
  },
])("keeps right actions when $trigger", ({ wrap }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  const toolbar = (
    <NativeHeaderToolbar placement="right">
      <NativeHeaderToolbar.Button label="New chat" />
    </NativeHeaderToolbar>
  );
  act(() => root!.render(wrap(1, toolbar)));
  act(() => root!.render(wrap(2, toolbar)));
  expect(harness.renderedItems.map((item) => item.type === "button" && item.label)).toEqual([
    "New chat",
  ]);
});

it("restores right actions when a suspended screen reappears", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  let resume = () => {};
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  function MaybeSuspend(props: { readonly suspend: boolean }) {
    if (props.suspend) throw pending;
    return null;
  }
  const screen = (suspend: boolean) => (
    <Suspense fallback={null}>
      <NativeHeaderToolbar placement="right">
        <NativeHeaderToolbar.Button label="New chat" />
      </NativeHeaderToolbar>
      <MaybeSuspend suspend={suspend} />
    </Suspense>
  );
  act(() => root!.render(screen(false)));
  act(() => root!.render(screen(true)));
  expect(harness.renderedItems).toEqual([]);

  await act(async () => {
    root!.render(screen(false));
    resume();
  });
  expect(harness.renderedItems.map((item) => item.type === "button" && item.label)).toEqual([
    "New chat",
  ]);
});
