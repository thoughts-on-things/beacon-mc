import { requireApprovedUser } from "@/lib/auth-guards";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { listChat } from "@/lib/chat";
import { AppChrome } from "@/components/app-chrome";
import { ChatRoom } from "@/components/chat-room";

export const dynamic = "force-dynamic";

export default async function ChatPage() {
  const me = await requireApprovedUser();
  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);
  const page = listChat({ viewerRole: me.profile.role, limit: 100 });
  const displayName = me.profile.mcUsername ?? me.session.user.name;

  return (
    <AppChrome me={me} active="chat" joinModel={joinModel} compact>
      <div className="container-app py-3 sm:py-4 md:py-5">
        <div className="h-[calc(100dvh-5rem)] min-h-[28rem] sm:h-[calc(100dvh-6rem)] md:h-[calc(100dvh-7rem)]">
          <ChatRoom
            initial={page}
            viewer={{
              userId: me.session.user.id,
              role: me.profile.role,
              displayName,
              mcUsername: me.profile.mcUsername,
            }}
          />
        </div>
      </div>
    </AppChrome>
  );
}
