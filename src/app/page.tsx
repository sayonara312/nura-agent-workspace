import { ChatWorkspace } from "@/components/chat-workspace";
import { WorkspaceShell } from "@/components/workspace-shell";

export default function HomePage() {
  return (
    <WorkspaceShell>
      <ChatWorkspace />
    </WorkspaceShell>
  );
}
