import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { View } from "react-native";

import { useEnvironmentServerConfig, useProject, useThreadShell } from "../../state/entities";
import { NowPlayingFooter } from "./NowPlayingBar";
import { ShuttleThreadScopeContext } from "./shuttleThreadScope";

/**
 * A thread's screen outside its chat (a file, an attachment): players on it belong to the thread as the chat's do, and
 * the now-playing bar sits at its foot. `threadId` is null for a new task's draft.
 */
export function ThreadMediaScreen(props: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: string | null;
  readonly children: ReactNode;
}) {
  const { environmentId, threadId } = props;
  const thread = useThreadShell(
    environmentId !== null && threadId !== null
      ? { environmentId, threadId: ThreadId.make(threadId) }
      : null,
  );
  const project = useProject(
    environmentId !== null && thread !== null
      ? { environmentId, projectId: thread.projectId }
      : null,
  );
  const scratchRoot = useEnvironmentServerConfig(environmentId)?.scratchWorkspaceRoot;
  const scope =
    environmentId === null || threadId === null
      ? null
      : {
          environmentId,
          threadId,
          projectId: thread?.projectId ?? null,
          projectIsScratch: project !== null && isScratchProject(project, scratchRoot),
          ...(thread === null ? {} : { threadTitle: thread.title }),
          projectTitle: project?.title ?? null,
        };
  return (
    <ShuttleThreadScopeContext.Provider value={scope}>
      <View className="flex-1 bg-sheet">
        <View className="flex-1">{props.children}</View>
        <NowPlayingFooter />
      </View>
    </ShuttleThreadScopeContext.Provider>
  );
}
