import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  localGlossary,
  wikipediaNotes,
  type KnowledgeNote,
  type KnowledgeProvider,
} from "@app/core/storyteller";
import { Button } from "@/components/ui/button";
import { openUrl } from "@tauri-apps/plugin-opener";
export function KnowledgeNotes({ provider = wikipediaNotes }: { provider?: KnowledgeProvider }) {
  const { i18n } = useTranslation(),
    zh = i18n.language.startsWith("zh");
  const [term, setTerm] = useState(""),
    [notes, setNotes] = useState<KnowledgeNote[]>([]);
  const [status, setStatus] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function search(source: KnowledgeProvider) {
    request.current?.abort();
    const ctrl = new AbortController();
    request.current = ctrl;
    setStatus(zh ? "正在查询…" : "Searching…");
    setNotes([]);
    try {
      const hits = await source.search(
        term,
        AbortSignal.any([ctrl.signal, AbortSignal.timeout(12000)]),
      );
      if (!ctrl.signal.aborted) {
        setNotes(hits);
        setStatus(hits.length ? "" : zh ? "没有找到相关条目" : "No matching entries");
      }
    } catch (error) {
      if (!ctrl.signal.aborted) setStatus(String(error));
    }
  }
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer">
        {zh ? "知识脚注（实验）" : "Knowledge notes (experimental)"}
      </summary>
      <input
        aria-label={zh ? "查询术语" : "Lookup term"}
        maxLength={120}
        placeholder={zh ? "输入术语" : "Enter a term"}
        value={term}
        className="w-full rounded border p-1"
        onChange={(e) => {
          request.current?.abort();
          setTerm(e.target.value);
          setStatus("");
          setNotes([]);
        }}
      />
      <div className="flex gap-1">
        <Button size="sm" disabled={!term.trim()} onClick={() => void search(localGlossary)}>
          {zh ? "查本地词条" : "Local glossary"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!term.trim()}
          onClick={() => void search(provider)}
        >
          {zh ? "查维基百科" : "Search Wikipedia"}
        </Button>
      </div>
      {status && <p role="status">{status}</p>}
      {notes.map((note) => (
        <article key={note.url}>
          <button
            className="text-left underline"
            onClick={() => void openUrl(note.url).catch((e) => setStatus(String(e)))}
          >
            {note.title}
          </button>
          <p>{note.text}</p>
        </article>
      ))}
    </details>
  );
}
