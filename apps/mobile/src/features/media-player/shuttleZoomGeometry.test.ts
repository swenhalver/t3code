import { describe, expect, it } from "vite-plus/test";

import {
  pannedZoom,
  pictureInFrame,
  pinchedZoom,
  settledZoom,
  UNZOOMED,
} from "./shuttleZoomGeometry";

const picture = { width: 400, height: 200 };

describe("zooming a video's picture", () => {
  it("keeps the spot between the fingers there, from 1× and again while zoomed", () => {
    const spot = { x: 120, y: -60 };
    const first = pinchedZoom(
      { zoom: UNZOOMED, between: spot },
      { between: spot, scale: 2 },
      picture,
    );
    expect(first).toEqual({ scale: 2, x: -120, y: 60 });

    // The second pinch starts elsewhere and both fingers move on 10 pt: the content under them follows.
    const from = { x: -80, y: 20 };
    const to = { x: -70, y: 20 };
    const second = pinchedZoom(
      { zoom: first, between: from },
      { between: to, scale: 1.5 },
      picture,
    );
    const content = (at: typeof from, zoom: typeof first) => (at.x - zoom.x) / zoom.scale;
    expect(second.scale).toBe(3);
    expect(content(to, second)).toBeCloseTo(content(from, first));
    expect(settledZoom(second, picture)).toEqual(second);
  });

  it("stops at the picture's own edge, not at its black bars, with a little give until let go", () => {
    const portrait = pictureInFrame({ width: 400, height: 200 }, 0.5);
    expect(portrait).toEqual({ width: 100, height: 200 });
    const dragged = pannedZoom({ scale: 3, x: 0, y: 0 }, { x: 5000, y: -50 }, portrait);
    expect(dragged.x).toBeGreaterThan(100);
    expect(dragged.x).toBeLessThan(5000);
    expect(settledZoom(dragged, portrait)).toEqual({ scale: 3, x: 100, y: -50 });
  });

  it("returns to 1× when pinched in or nearly so, and goes no further than 8×", () => {
    const middle = { x: 0, y: 0 };
    const start = { zoom: { scale: 2, x: 50, y: 0 }, between: middle };
    for (const scale of [0.1, 0.5, 0.54]) {
      const zoom = pinchedZoom(start, { between: middle, scale }, picture);
      expect(zoom.scale).toBeGreaterThan(0.5);
      expect(settledZoom(zoom, picture)).toEqual(UNZOOMED);
    }
    const spot = { x: 100, y: 50 };
    const far = pinchedZoom(
      { zoom: UNZOOMED, between: spot },
      { between: spot, scale: 20 },
      picture,
    );
    expect(far.scale).toBeGreaterThan(8);
    // Still on the same spot.
    const rest = settledZoom(far, picture);
    expect(rest.scale).toBe(8);
    expect(rest.x).toBeCloseTo(-700);
    expect(rest.y).toBeCloseTo(-350);
  });
});
