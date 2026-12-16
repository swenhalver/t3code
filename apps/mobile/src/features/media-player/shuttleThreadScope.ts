import { createContext } from "react";

import type { ShuttleThreadScope } from "./shuttlePlayerHost";

/** The thread on screen, so dark mode is saved per T3 project (or per scratch thread) as on the desktop. */
export const ShuttleThreadScopeContext = createContext<ShuttleThreadScope | null>(null);

/** The chat message holding a player (null outside a message row), so the now-playing bar can open the thread at it. */
export const ThreadMediaMessageContext = createContext<string | null>(null);
