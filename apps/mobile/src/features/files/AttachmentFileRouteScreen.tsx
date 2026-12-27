import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { ThreadMediaScreen } from "../media-player/ThreadMediaScreen";
import { AttachmentFileScreen, type AttachmentFileScreenProps } from "./AttachmentFileScreen";

export function AttachmentFileRouteScreen(props: AttachmentFileScreenProps) {
  const { environmentId, threadId } = props.route.params;
  return (
    <ThreadMediaScreen
      environmentId={environmentId?.trim() ? EnvironmentId.make(environmentId) : null}
      threadId={threadId ?? null}
    >
      <AttachmentFileScreen {...props} />
    </ThreadMediaScreen>
  );
}
