import { describe, expect, it } from "vite-plus/test";

import {
  cornerAfterRelease,
  cornerPosition,
  floatingControlsFit,
  floatingPlayerFits,
  floatingPlayerSize,
  inlinePlayerOnScreen,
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

  it("gives every control a finger's width of its own, at every shape of picture", () => {
    for (const aspect of [0.2, 9 / 16, 3 / 4, 1, 4 / 3, 16 / 9, 21 / 9, 2.9, 3.4, 4, 4.5, 20]) {
      const size = floatingPlayerSize(aspect);
      const { fullscreen, close, row, seek } = floatingControlsFit(size);
      const boxes = [fullscreen, close, row, seek];
      for (const [index, box] of boxes.entries()) {
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
        expect(Math.min(box.x, box.y)).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
        expect(box.y + box.height).toBeLessThanOrEqual(size.height);
        for (const other of boxes.slice(index + 1)) {
          const apart =
            box.x + box.width <= other.x ||
            other.x + other.width <= box.x ||
            box.y + box.height <= other.y ||
            other.y + other.height <= box.y;
          expect(apart, `${aspect}`).toBe(true);
        }
      }
    }
    // The time goes first, then the skips.
    expect(floatingControlsFit({ width: 160, height: 284 })).toMatchObject({
      skips: true,
      time: true,
    });
    expect(floatingControlsFit({ width: 148, height: 284 })).toMatchObject({
      skips: true,
      time: false,
    });
    expect(floatingControlsFit({ width: 120, height: 284 })).toMatchObject({
      skips: false,
      time: false,
    });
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
