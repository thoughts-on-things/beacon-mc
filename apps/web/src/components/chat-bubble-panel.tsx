"use client";

import Link from "next/link";
import { ExternalLink, X } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";
import { ChatRoom, type ChatRoomViewer } from "@/components/chat-room";

// The heavy half of the floating chat: the room itself (and, through it,
// motion/react). `ChatBubble` loads this chunk only when the panel opens.
export default function ChatBubblePanel({
  viewer,
  onClose,
}: {
  viewer: ChatRoomViewer;
  onClose: () => void;
}) {
  const action = cn(
    "inline-flex size-7 items-center justify-center rounded-block text-text-muted",
    "transition-colors hover:bg-secondary/50 hover:text-foreground",
  );
  return (
    <ChatRoom
      viewer={viewer}
      variant="panel"
      headerActions={
        <>
          <Link
            href="/chat"
            onClick={onClose}
            aria-label="Open the full chat page"
            title="Open the full chat page"
            className={action}
          >
            <ExternalLink className="size-3.5" aria-hidden />
          </Link>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chat"
            className={action}
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </>
      }
    />
  );
}
