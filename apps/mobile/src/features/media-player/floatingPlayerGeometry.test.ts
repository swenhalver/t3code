import { describe, expect, it } from "vite-plus/test";

import {
  cornerAfterRelease,
  cornerPosition,
  dockFrame,
  floatingOpenBox,
  floatingPlayerFits,
  floatingPlayerSize,
  FLOATING_PILL_SIZE,
  inlinePlayerOnScreen,
  placeAfterRelease,
  type FloatingGeometry,
} from "./floatingPlayerGeometry";

const still = { x: 0, y: 0 };
// Swen's iPad, landscape: the tab bar in the sidebar, the composer across the rest.
const tabBar = { left: 10, right: 310, height: 70, keyboardOverlap: null };
const composer = { left: 340, right: 1080, height: 130, keyboardOverlap: 20 };
const landscape: FloatingGeometry = {
  window: { width: 1080, height: 810 },
  insets: { top: 32, bottom: 0, left: 0, right: 0 },
  size: { width: 378, height: 213 },
  obstacles: [tabBar, composer],
  dock: null,
};

describe("floating player geometry", () => {
  it("keeps the video's shape within about the same area, so none is cropped or huge", () => {
    expect(floatingPlayerSize(16 / 9)).toEqual({ width: 378, height: 213 });
    expect(floatingPlayerSize(null)).toEqual({ width: 378, height: 213 });
    expect(floatingPlayerSize(9 / 16)).toEqual({ width: 160, height: 284 });
    expect(floatingPlayerSize(4 / 3)).toEqual({ width: 327, height: 246 });
    expect(floatingPlayerSize(21 / 9)).toEqual({ width: 378, height: 162 });
    // Shapes too thin for the two buttons get a box with bars instead.
    expect(floatingPlayerSize(0.2)).toEqual({ width: 120, height: 284 });
    expect(floatingPlayerSize(20)).toEqual({ width: 378, height: 80 });
  });

  it("leaves the pill in windows as narrow as a phone", () => {
    expect(floatingPlayerFits({ width: 810, height: 1080 })).toBe(true);
    expect(floatingPlayerFits({ width: 535, height: 810 })).toBe(false);
    expect(floatingPlayerFits({ width: 375, height: 810 })).toBe(false);
  });

  it("rests the bottom corners above whatever is under each, and the top ones under the status bar", () => {
    expect(cornerPosition(landscape, "topLeft", 0)).toEqual({ x: 11, y: 43 });
    expect(cornerPosition(landscape, "topRight", 0)).toEqual({ x: 691, y: 43 });
    expect(cornerPosition(landscape, "bottomRight", 0)).toEqual({ x: 691, y: 810 - 130 - 224 });
    // At the left the picture reaches past the sidebar, over the composer too.
    expect(cornerPosition(landscape, "bottomLeft", 0).y).toBe(810 - 130 - 224);
    const rootScreen = { ...landscape, obstacles: [tabBar] };
    expect(cornerPosition(rootScreen, "bottomLeft", 0).y).toBe(810 - 70 - 224);
    expect(cornerPosition(rootScreen, "bottomRight", 0).y).toBe(810 - 224);
  });

  it("rises with the keyboard: over the composer it carries, or over the keyboard that covers the tab bar", () => {
    expect(cornerPosition(landscape, "bottomRight", 320).y).toBe(810 - (130 + 300) - 224);
    const rootScreen = { ...landscape, obstacles: [tabBar] };
    expect(cornerPosition(rootScreen, "bottomLeft", 320).y).toBe(810 - 320 - 224);
    expect(cornerPosition(landscape, "topLeft", 320).y).toBe(43);
  });

  it("never goes above the top when the bars leave no room", () => {
    expect(cornerPosition(landscape, "bottomRight", 600).y).toBe(43);
  });

  it("opens the deck above the bars and keyboard, taking the room from the picture where there is too little", () => {
    const portrait = { ...landscape, size: { width: 160, height: 284 } };
    expect(floatingOpenBox(portrait, "bottomRight", 0, 78)).toMatchObject({
      width: 378,
      height: 362,
      picture: 284,
    });
    const settings = floatingOpenBox(portrait, "bottomRight", 320, 268);
    expect(settings).toMatchObject({ height: 326, picture: 58, deckMax: 282 });
    const { y } = cornerPosition({ ...landscape, size: settings }, "bottomRight", 320);
    expect(y).toBe(43);
    expect(y + settings.height).toBe(810 - (130 + 300) - 11);
    // Growing keeps the edges at its corner where they rest.
    expect(
      cornerPosition({ ...landscape, size: settings }, "bottomRight", 320, portrait.size),
    ).toEqual({ x: 1080 - 11 - 160, y: 810 - (130 + 300) - 11 - 284 });
  });

  it("goes to the nearest corner when let go, and to the one it is thrown at", () => {
    const nearBottomRight = { x: 600, y: 400 };
    expect(cornerAfterRelease(landscape, 0, nearBottomRight, still)).toBe("bottomRight");
    expect(cornerAfterRelease(landscape, 0, { x: 100, y: 400 }, still)).toBe("bottomLeft");
    expect(cornerAfterRelease(landscape, 0, { x: 100, y: 100 }, still)).toBe("topLeft");
    expect(cornerAfterRelease(landscape, 0, { x: 600, y: 100 }, still)).toBe("topRight");
    expect(cornerAfterRelease(landscape, 0, nearBottomRight, { x: -1500, y: 0 })).toBe(
      "bottomLeft",
    );
    expect(cornerAfterRelease(landscape, 0, nearBottomRight, { x: 0, y: -1500 })).toBe("topRight");
    expect(cornerAfterRelease(landscape, 0, nearBottomRight, { x: -1500, y: -1500 })).toBe(
      "topLeft",
    );
  });

  it("docks the pill held over the composer or thrown at its middle, and leaves the bottom corners easy to reach", () => {
    const pill = { ...landscape, size: FLOATING_PILL_SIZE, dock: composer };
    expect(dockFrame(pill, composer, 0)).toEqual({ x: 352, y: 602, width: 716, height: 70 });
    expect(dockFrame(pill, composer, 320).y).toBe(810 - (130 + 300) - 8 - 70);
    const release = {
      from: "topRight",
      moved: { x: 0, y: 300 },
      fingerX: 0,
      velocity: still,
    } as const;
    const letGo = (x: number, y: number, more: object = {}) =>
      placeAfterRelease(pill, 0, { ...release, at: { x, y }, ...more });
    // The right corner's own place is (691, 599).
    expect(letGo(691, 620)).toBe("bottomRight");
    expect(letGo(691, 640)).toBe("dock");
    expect(letGo(100, 640)).toBe("bottomLeft");
    expect(letGo(100, 640, { fingerX: 400 })).toBe("dock");
    expect(letGo(520, 200, { velocity: { x: 0, y: 1800 } })).toBe("dock");
    expect(letGo(680, 200, { velocity: { x: 0, y: 1800 } })).toBe("bottomRight");
    expect(letGo(520, 640, { velocity: { x: 1500, y: 0 } })).toBe("bottomRight");
    expect(letGo(520, 640, { velocity: { x: 0, y: -2500 } })).toBe("topRight");
    const docked = { from: "dock", moved: { x: 0, y: -30 } };
    expect(letGo(520, 572, docked)).toBe("dock");
    expect(letGo(520, 572, { ...docked, velocity: { x: 0, y: -2500 } })).toBe("topRight");
    expect(letGo(560, 530, { ...docked, moved: { x: 40, y: -72 } })).toBe("bottomRight");
  });

  it("counts an inline player as on screen while half of it shows above the composer", () => {
    const at = (y: number) =>
      inlinePlayerOnScreen(
        { x: 400, y, width: 480, height: 300 },
        landscape.window,
        landscape.obstacles,
        0,
      );
    expect(at(200)).toBe(true);
    expect(at(-190)).toBe(true);
    expect(at(-210)).toBe(false);
    expect(at(570)).toBe(true);
    expect(at(590)).toBe(false);
    expect(at(2000)).toBe(false);
    // A view that was never laid out, or left the window, measures as nothing.
    expect(inlinePlayerOnScreen({ x: 0, y: 0, width: 0, height: 0 }, landscape.window, [], 0)).toBe(
      false,
    );
  });
});
