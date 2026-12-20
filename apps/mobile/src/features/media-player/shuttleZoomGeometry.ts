/** A picture's scale about its own centre, and how far that centre has moved, in points. */
export type Zoom = {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
};

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

export const UNZOOMED: Zoom = { scale: 1, x: 0, y: 0 };

const MAX_ZOOM = 8;
/** A pinch let go below this returns to 1×. */
const SNAP_ZOOM = 1.1;
/** How much of a movement past the end still shows while the fingers are down. */
const GIVE = 0.3;

/** The picture itself in its frame, without the black bars (the whole frame until its shape is known). */
export function pictureInFrame(frame: Size, aspect: number | null): Size {
  "worklet";
  if (aspect === null) return { width: frame.width, height: frame.height };
  const width = Math.min(frame.width, frame.height * aspect);
  return { width, height: width / aspect };
}

/** The picture always covers at least the place it has at 1×, so it can't be pushed out of sight. */
function reach(scale: number, length: number) {
  "worklet";
  return Math.max(0, ((scale - 1) * length) / 2);
}

function give(value: number, end: number) {
  "worklet";
  const past = Math.abs(value) - end;
  return past <= 0 ? value : Math.sign(value) * (end + past * GIVE);
}

function withGive(zoom: Zoom, picture: Size): Zoom {
  "worklet";
  return {
    scale: zoom.scale,
    x: give(zoom.x, reach(zoom.scale, picture.width)),
    y: give(zoom.y, reach(zoom.scale, picture.height)),
  };
}

/**
 * While two fingers pinch: what lay between them as they began stays between them, so it zooms in on that spot and
 * follows when both move. Points count from the picture's centre at 1×.
 */
export function pinchedZoom(
  start: { readonly zoom: Zoom; readonly between: Point },
  now: { readonly between: Point; readonly scale: number },
  picture: Size,
): Zoom {
  "worklet";
  const wanted = start.zoom.scale * now.scale;
  const scale =
    wanted < 1
      ? 1 - (1 - wanted) * GIVE
      : wanted > MAX_ZOOM
        ? MAX_ZOOM + (wanted - MAX_ZOOM) * GIVE
        : wanted;
  const grown = scale / start.zoom.scale;
  return withGive(
    {
      scale,
      x: now.between.x - grown * (start.between.x - start.zoom.x),
      y: now.between.y - grown * (start.between.y - start.zoom.y),
    },
    picture,
  );
}

/** While one finger drags a zoomed picture. */
export function pannedZoom(start: Zoom, moved: Point, picture: Size): Zoom {
  "worklet";
  return withGive({ scale: start.scale, x: start.x + moved.x, y: start.y + moved.y }, picture);
}

/** Where it comes to rest once the fingers lift. */
export function settledZoom(zoom: Zoom, picture: Size): Zoom {
  "worklet";
  if (zoom.scale < SNAP_ZOOM) return { scale: 1, x: 0, y: 0 };
  const scale = Math.min(zoom.scale, MAX_ZOOM);
  // Scaling back to the maximum keeps the spot it was zoomed in on.
  const back = (scale - 1) / (zoom.scale - 1);
  const x = reach(scale, picture.width);
  const y = reach(scale, picture.height);
  return {
    scale,
    x: Math.min(x, Math.max(-x, zoom.x * back)),
    y: Math.min(y, Math.max(-y, zoom.y * back)),
  };
}
