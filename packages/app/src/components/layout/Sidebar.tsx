import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAppStore } from "@/stores/app-store";
import { useLibraryStore } from "@/stores/library-store";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Hash,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export function HomeSidebar() {
  const { t } = useTranslation();
  const setActiveTab = useAppStore((state) => state.setActiveTab);
  const {
    filter,
    setFilter,
    allTags,
    activeTag,
    activeGroupId,
    groups,
    setActiveTag,
    setActiveGroupId,
    addTag,
    removeTag,
    renameTag,
    removeGroup,
  } = useLibraryStore();
  const setShowSettings = useAppStore((s) => s.setShowSettings);
  const [isSearchVisible, setIsSearchVisible] = useState(false);
  const [compactNavOpen, setCompactNavOpen] = useState(false);
  const [isLibraryExpanded, setIsLibraryExpanded] = useState(true);
  const [isAddingTag, setIsAddingTag] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const [editingTag, setEditingTag] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [isTagsExpanded, setIsTagsExpanded] = useState(false);
  const newTagInputRef = useRef<HTMLInputElement>(null);

  return (
    <aside className="library-sidebar z-40 flex h-full min-h-0 w-48 shrink-0 select-none flex-col overflow-hidden" data-expanded={compactNavOpen}>
      <button
        type="button"
        className="library-nav-toggle"
        aria-controls="library-navigation"
        aria-expanded={compactNavOpen}
        onClick={() => setCompactNavOpen((open) => !open)}
      >
        <BookOpen size={16} />
        <span>{t("sidebar.library")}</span>
        <ChevronDown size={14} />
      </button>
      <div id="library-navigation" className="flex min-h-0 flex-1 flex-col">
      <div className="px-2 pt-2">
        {isSearchVisible ? (
          <div className="flex w-full items-center gap-1.5 rounded-lg bg-muted px-2.5 py-1.5 transition-colors">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input
              type="text"
              placeholder={`${t("common.search")}...`}
              className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              value={filter.search}
              onChange={(e) => {
                setFilter({ search: e.target.value });
              }}
              onBlur={() => {
                if (!filter.search) setIsSearchVisible(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setFilter({ search: "" });
                  setIsSearchVisible(false);
                }
              }}
            />
          </div>
        ) : (
          <button
            type="button"
            className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={() => setIsSearchVisible(true)}
          >
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="text-sm">{t("common.search")}</span>
          </button>
        )}
      </div>
      <nav className="flex min-h-0 flex-1 flex-col space-y-1 overflow-y-auto px-1 pt-2 pl-2">
        <div className="flex w-full items-center">
          <button
            type="button"
            className="flex flex-1 items-center gap-2 rounded-md p-1 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted"
            onClick={() => setActiveTab("home")}
          >
            <BookOpen size={16} className="shrink-0" />
            {t("sidebar.library")}
          </button>
          <button
            type="button"
            aria-label={t("sidebar.library")}
            aria-expanded={isLibraryExpanded}
            className="flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted"
            onClick={() => setIsLibraryExpanded(!isLibraryExpanded)}
          >
            {isLibraryExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
        </div>
        {isLibraryExpanded && (
          <div className="ml-6 mt-1 space-y-0.5">
            {/* All Books */}
            <button
              type="button"
              className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-muted ${
                !activeTag && !activeGroupId
                  ? "bg-muted text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => {
                setActiveTag("");
                setCompactNavOpen(false);
                setActiveGroupId("");
                setActiveTab("home");
              }}
            >
              <span>{t("sidebar.allBooks")}</span>
            </button>

            {/* Group chips — horizontal, like mobile */}
            {groups.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-1">
                {groups.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    className={`rounded-full px-2.5 py-0.5 text-[11px] transition-colors ${
                      activeGroupId === group.id
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground"
                    }`}
                    onClick={() => {
                      setActiveGroupId(group.id);
                      setCompactNavOpen(false);
                      setActiveTab("home");
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      const action = window.confirm(
                        `${group.name}\n\n${t("sidebar.deleteGroupConfirm")}`,
                      );
                      if (action) void removeGroup(group.id);
                    }}
                  >
                    {group.name}
                  </button>
                ))}
              </div>
            )}

            {/* Tag list */}
            {(() => {
              const MAX_VISIBLE = 3;
              const needsCollapse = allTags.length > MAX_VISIBLE;
              const visibleTags =
                needsCollapse && !isTagsExpanded
                  ? (() => {
                      // Always include active tag in visible set
                      const first = allTags.slice(0, MAX_VISIBLE);
                      if (
                        activeTag &&
                        !first.includes(activeTag) &&
                        allTags.includes(activeTag)
                      ) {
                        first[MAX_VISIBLE - 1] = activeTag;
                      }
                      return first;
                    })()
                  : allTags;
              return (
                <>
                  <div
                    className={
                      needsCollapse && isTagsExpanded ? "max-h-40 overflow-y-auto" : ""
                    }
                  >
                    {visibleTags.map((tag) => (
                      <div key={tag} className="group/tag relative flex items-center">
                        {editingTag === tag ? (
                          <input
                            type="text"
                            className="w-full rounded-md border border-primary/40 bg-background px-2 py-1 text-xs outline-none"
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                renameTag(tag, editingName);
                                setEditingTag(null);
                              } else if (e.key === "Escape") {
                                setEditingTag(null);
                              }
                            }}
                            onBlur={() => {
                              if (editingName.trim() && editingName.trim() !== tag) {
                                renameTag(tag, editingName);
                              }
                              setEditingTag(null);
                            }}
                          />
                        ) : (
                          <>
                            <button
                              type="button"
                              className={`flex flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-muted ${
                                activeTag === tag
                                  ? "bg-muted text-foreground font-medium"
                                  : "text-muted-foreground hover:text-foreground"
                              }`}
                              onClick={() => {
                                setActiveTag(tag);
                                setCompactNavOpen(false);
                                setActiveTab("home");
                              }}
                            >
                              <Hash size={11} className="shrink-0 opacity-50" />
                              <span className="truncate">{tag}</span>
                            </button>
                            {/* Tag context menu using DropdownMenu (Portal-based, won't be clipped) */}
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button
                                  type="button"
                                  className="absolute right-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover/tag:opacity-100"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <MoreHorizontal size={12} />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="min-w-28">
                                <DropdownMenuItem
                                  className="text-xs"
                                  onClick={() => {
                                    setEditingTag(tag);
                                    setEditingName(tag);
                                  }}
                                >
                                  <Pencil size={12} className="mr-2" />
                                  {t("sidebar.renameTag")}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  className="text-xs text-destructive focus:text-destructive"
                                  onClick={() => removeTag(tag)}
                                >
                                  <Trash2 size={12} className="mr-2" />
                                  {t("sidebar.deleteTag")}
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </>
                        )}
                      </div>
                    ))}
                  </div>

                  {needsCollapse && (
                    <button
                      type="button"
                      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground"
                      onClick={() => setIsTagsExpanded(!isTagsExpanded)}
                    >
                      <ChevronsUpDown size={11} className="shrink-0" />
                      <span>
                        {isTagsExpanded
                          ? t("sidebar.collapseTags")
                          : t("sidebar.expandTags", { count: allTags.length - MAX_VISIBLE })}
                      </span>
                    </button>
                  )}
                </>
              );
            })()}

            {/* Uncategorized */}
            <button
              type="button"
              className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-muted ${
                activeTag === "__uncategorized__"
                  ? "bg-muted text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => {
                setActiveTag("__uncategorized__");
                setCompactNavOpen(false);
                setActiveTab("home");
              }}
            >
              <Hash size={11} className="shrink-0 opacity-50" />
              <span className="truncate">{t("sidebar.uncategorized")}</span>
            </button>

            {/* Add tag input */}
            {isAddingTag ? (
              <div className="flex items-center gap-1 px-1">
                <input
                  ref={newTagInputRef}
                  type="text"
                  className="w-full rounded-md border border-primary/40 bg-background px-2 py-1 text-xs outline-none"
                  placeholder={t("sidebar.tagPlaceholder")}
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && newTagName.trim()) {
                      addTag(newTagName.trim());
                      setNewTagName("");
                      setIsAddingTag(false);
                    } else if (e.key === "Escape") {
                      setNewTagName("");
                      setIsAddingTag(false);
                    }
                  }}
                  onBlur={() => {
                    if (newTagName.trim()) addTag(newTagName.trim());
                    setNewTagName("");
                    setIsAddingTag(false);
                  }}
                />
                <button
                  type="button"
                  className="p-0.5 text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setNewTagName("");
                    setIsAddingTag(false);
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => setIsAddingTag(true)}
              >
                <Plus size={11} className="shrink-0" />
                <span>{t("sidebar.addTag")}</span>
              </button>
            )}
          </div>
        )}
      </nav>
      <div className="shrink-0 space-y-1 px-2 py-3">
        <button
          id="tour-settings"
          type="button"
          className="relative flex w-full items-center gap-2 rounded-md p-1 py-1 text-left text-muted-foreground text-sm hover:bg-muted hover:text-foreground"
          onClick={() => {
            setCompactNavOpen(false);
            setShowSettings(true);
          }}
        >
          <Settings size={16} className="shrink-0" />
          <span className="text-sm">{t("common.settings")}</span>
        </button>
      </div>
      </div>
    </aside>
  );
}
