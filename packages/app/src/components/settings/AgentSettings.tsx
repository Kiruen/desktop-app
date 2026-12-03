import { PromptManagement } from "./PromptManagement";
import { useAgent } from "@/lib/reader/agent";
export function AgentSettings() {
  const settings = useAgent();
  return (
    <section className="space-y-4">
      <h2 className="font-semibold">阅读 Agent</h2>
      <label className="block">
        推理服务{" "}
        <select
          value={settings.provider}
          onChange={(e) => settings.set({ provider: e.target.value as "model" | "codex" })}
        >
          <option value="model">当前 AI 端点</option>
          <option value="codex">Codex CLI · gpt-6-luna · max</option>
        </select>
      </label>
      {(
        [
          ["collect", "阅读时自动收集代码"],
          ["run", "书页要求运行 JavaScript 时弹出结果"],
          ["images", "允许说书后台预读图片页"],
        ] as const
      ).map(([key, name]) => (
        <label key={key} className="flex gap-2">
          <input
            type="checkbox"
            checked={settings[key]}
            onChange={(e) => settings.set({ [key]: e.target.checked })}
          />
          {name}
        </label>
      ))}
      <p className="text-sm">
        每本书有独立项目目录。选择 Codex 后，手动生成学习资料会将当前页的文字提交给已登录的 Codex
        CLI。
      </p>
      <PromptManagement />
    </section>
  );
}
