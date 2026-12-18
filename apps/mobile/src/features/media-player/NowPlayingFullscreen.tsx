import type { NowPlayingItem } from "./nowPlaying";
import { ShuttleFullscreen } from "./ShuttlePlayer";
import { ShuttleThreadScopeContext } from "./shuttleThreadScope";

/** The current item full screen, opened from the now-playing pill or the floating video; minimize returns to it. */
export function NowPlayingFullscreen(props: {
  readonly item: NowPlayingItem;
  readonly onExit: () => void;
}) {
  const { item } = props;
  return (
    <ShuttleThreadScopeContext.Provider value={item.scope}>
      <ShuttleFullscreen
        uri={item.uri}
        kind={item.kind}
        title={item.title}
        environmentId={item.environmentId}
        cacheKey={item.key}
        autoPlay={false}
        onExit={props.onExit}
      />
    </ShuttleThreadScopeContext.Provider>
  );
}
