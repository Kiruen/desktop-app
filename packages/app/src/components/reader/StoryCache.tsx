import { StoryImages } from "./StoryImages";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useStorytellerStore } from "@app/core/stores";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
export function StoryCache({ book, hit, clearAll }: { book: string; hit: boolean; clearAll: () => void }) {
  const [open, setOpen] = useState(false),
    [filter, setFilter] = useState("");
  const { t } = useTranslation();
  const records = useStorytellerStore((s) => s.cachedPagesByBook);
  const clear = useStorytellerStore((s) => s.clearCachedPage);
  const entries = Object.entries(records)
    .filter(([scope]) => scope === book || scope.startsWith("[" + JSON.stringify(book) + ","))
    .flatMap(([scope, pages]) => Object.entries(pages).map(([id, page]) => ({ scope, id, page })))
    .sort((a, b) => Number(a.id.split(":")[1]) - Number(b.id.split(":")[1]));
  return (
    <>
      <button className="shrink-0 whitespace-nowrap rounded-full bg-muted px-2 py-0.5" onClick={() => setOpen(true)}>
        {hit ? t("storyteller.fromCache") : "缓存 · " + entries.length}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[80vh] overflow-y-auto">
          <DialogTitle>本书讲稿缓存 · {entries.length}</DialogTitle>
          <button type="button" className="justify-self-start rounded border px-3 py-1.5 text-sm text-destructive" disabled={!entries.length} onClick={clearAll}>清除本书全部缓存</button>
          <input
            aria-label="筛选缓存"
            placeholder="按页码或稿件内容筛选"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {entries
            .filter(({ page }) => (page.pageLabel + page.script).includes(filter))
            .map(({ scope, id, page }) => (
              <div key={JSON.stringify([scope, id])} className="flex items-start gap-2 rounded border p-2">
              <details className="min-w-0 flex-1">
                <summary>
                  {page.pageLabel} · {new Date(page.cachedAt).toLocaleString()} ·{" "}
                  {page.script.slice(0, 20)}
                </summary>
                <p className="my-2 whitespace-pre-wrap">{page.script}</p>
                <p>
                  {page.speechSegments.length} 段 · {page.promptPreview?.durationMs ?? "—"} ms
                </p>
                <details>
                  <summary>来源、设置和提示词</summary>
                  <pre className="whitespace-pre-wrap break-all">
                    {[
                      id,
                      scope,
                      page.sourceExcerpt,
                      page.promptPreview?.systemPrompt,
                      page.promptPreview?.userPrompt,
                    ].join("\n\n")}
                  </pre>
                  {page.promptPreview && <StoryImages disclosure group={page.promptPreview.imageGroup} inline={page.promptPreview.pageImages} count={page.promptPreview.imageCount}/>}
                </details>
              </details>
              <button type="button" aria-label={"删除此版本 · " + page.pageLabel} className="shrink-0 rounded border px-2 py-1 text-xs hover:text-destructive" onClick={() => clear(scope, id)}>删除此版本</button>
              </div>
            ))}
        </DialogContent>
      </Dialog>
    </>
  );
}
