import { useEffect, useEffectEvent, useRef, useState } from "react";

const IDLE_MS = 2500;

/**
 * When a player's controls over the picture show: they hide while playing 2.5 s after the last use, or on a tap, and a
 * pause brings them back. Another `file` starts over from `initially`.
 */
export function useIdleControls(options: {
  readonly file: string;
  readonly playing: boolean;
  /** Keeps them up however long it takes: an open panel, a finger on the seek line. */
  readonly held: boolean;
  readonly initially: boolean;
}) {
  const { file, playing, held, initially } = options;
  const [shown, setShown] = useState(initially);
  const [seen, setSeen] = useState({ file, playing });
  if (seen.file !== file || seen.playing !== playing) {
    setSeen({ file, playing });
    if (seen.file !== file) setShown(initially);
    else if (!playing) setShown(true);
  }
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disarm = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const arm = useEffectEvent(() => {
    disarm();
    if (playing && !held) timer.current = setTimeout(() => setShown(false), IDLE_MS);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the controls' idle timer while the film plays
  useEffect(() => {
    if (playing && !held) arm();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [playing, held]);
  return {
    shown,
    /** Shows them, or keeps them up for another while: call it on every use of a control. */
    wake: () => {
      setShown(true);
      arm();
    },
    hide: () => {
      disarm();
      setShown(false);
    },
  };
}
