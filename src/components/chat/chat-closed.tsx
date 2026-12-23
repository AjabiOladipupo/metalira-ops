import type { ChatState } from "@/lib/chat-types";

/** Why there is no chat for this person now, in place of the chats. */
export function ChatClosed({ state }: { state: ChatState | null }) {
  const why =
    state === null
      ? "Team chat can't be read now. Check your network and open it again."
      : state.state === "plan"
        ? "Team chat isn't part of your company's plan."
        : state.state === "paused"
          ? "Metalira support has paused team chat for now. Your messages are kept."
          : state.state === "held"
            ? "Your company's account is on hold, so team chat is closed."
            : "Team chat is off for you. An owner turns it on in Settings, under App and features.";
  return (
    <p className="m-0 max-w-xl text-[15px] text-fg-muted" data-testid="chat-off">
      {why}
    </p>
  );
}
