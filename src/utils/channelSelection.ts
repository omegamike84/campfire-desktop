export interface ActiveConversationRef {
  accountKey: string;
  channelId: string;
}

export interface MediaChannelStateRef {
  status: string;
  mode: string | null;
  accountKey: string | null;
  channelId: string | null;
}

export function isConversationRowActive(params: {
  accountKey: string;
  channelId: string;
  activeConversation: ActiveConversationRef | null;
  showMediaStage?: boolean;
}): boolean {
  if (params.showMediaStage) return false;
  return (
    params.activeConversation?.accountKey === params.accountKey &&
    params.activeConversation?.channelId === params.channelId
  );
}

export function isMediaChannelRowActive(params: {
  accountKey: string;
  channelId: string;
  activeConversation: ActiveConversationRef | null;
  mediaState?: MediaChannelStateRef | null;
  showMediaStage?: boolean;
}): boolean {
  if (params.showMediaStage) {
    const ms = params.mediaState;
    return Boolean(
      ms &&
        ms.status !== "idle" &&
        ms.mode === "channel" &&
        ms.accountKey === params.accountKey &&
        ms.channelId === params.channelId,
    );
  }
  return isConversationRowActive({
    accountKey: params.accountKey,
    channelId: params.channelId,
    activeConversation: params.activeConversation,
    showMediaStage: false,
  });
}
