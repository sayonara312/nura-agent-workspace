import { WorkspaceShell } from "@/components/workspace-shell";
import { ROLE_POLICIES } from "@/mastra/auth/scopes";

export default function PermissionsPage() {
  const policies = Object.values(ROLE_POLICIES);

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-8 py-8">
        <h1 className="text-xl font-semibold tracking-tight text-[#14171a]">
          Permissions
        </h1>

        <div className="mt-5 overflow-hidden rounded-lg border border-[#e6e8ec] bg-white">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#e6e8ec] text-[11px] font-medium uppercase tracking-wider text-[#6b7280]">
                <th className="px-5 py-3">Role</th>
                <th className="px-5 py-3">Allowed MCP Servers</th>
                <th className="px-5 py-3">Manage MCP</th>
                <th className="px-5 py-3">Approve Lessons</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eef0f3]">
              {policies.map((p) => (
                <tr key={p.role} className="hover:bg-[#fafbfc]">
                  <td className="px-5 py-3.5 font-medium capitalize text-[#14171a]">
                    {p.role}
                  </td>
                  <td className="px-5 py-3.5">
                    {p.allowedMcpServers.length === 0 ? (
                      <span className="text-xs text-[#6b7280]">Web only</span>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {p.allowedMcpServers.map((id) => (
                          <span
                            key={id}
                            className="rounded bg-[#f5f6f8] px-2 py-0.5 font-mono text-[11px] text-[#4a5056]"
                          >
                            {id}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-xs text-[#4a5056]">
                    {p.canManageMcp ? "Yes" : "No"}
                  </td>
                  <td className="px-5 py-3.5 text-xs text-[#4a5056]">
                    {p.canApproveLessons ? "Yes" : "No"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </WorkspaceShell>
  );
}
