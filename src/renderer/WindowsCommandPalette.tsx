import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Command,
  FolderOpen,
  MessageSquare,
  Search,
  SquarePen,
  X,
} from "lucide-react";
import type { Job } from "../shared/types";
import type { Project } from "../core/desktop";
import { Dialog } from "./Dialog";
import { t, useI18n } from "./i18n";
import {
  commandEntries,
  commandIndex,
  searchCommands,
  type CommandAction,
  type CommandEntry,
} from "./windows-commands";

export function WindowsCommandPalette({
  jobs,
  projects,
  actions,
  choose,
  close,
  initialQuery = "",
  chatsOnly = false,
  newChat,
}: {
  jobs: Job[];
  projects: Project[];
  actions: CommandAction[];
  choose: (entry: CommandEntry) => void;
  close: () => void;
  initialQuery?: string;
  chatsOnly?: boolean;
  newChat?: () => void;
}) {
  useI18n();
  const [query, setQuery] = useState(initialQuery);
  const [selectedId, setSelectedId] = useState<string>();
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const entries = useMemo(
    () =>
      commandEntries(jobs, projects, actions, "win32").filter(
        (entry) => !chatsOnly || entry.kind === "chat",
      ),
    [jobs, projects, actions, chatsOnly],
  );
  const results = useMemo(
    () => searchCommands(entries, chatsOnly ? `# ${query}` : query),
    [entries, query, chatsOnly],
  );
  const index = Math.max(
    0,
    results.findIndex((entry) => entry.id === selectedId),
  );
  const selected = results[index];

  useEffect(() => {
    list.current
      ?.querySelector(`[data-index="${index}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  const groups = { action: "操作", project: "项目", chat: "会话" };

  return (
    <Dialog title={t(chatsOnly ? "搜索全部聊天" : "命令面板")} onClose={close}>
      <div
        className="ww-command-palette"
        data-testid={
          chatsOnly ? "windows-chat-search" : "windows-command-palette"
        }
      >
        <header>
          <Search size={18} />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listId}
            aria-activedescendant={selected ? `${listId}-${index}` : undefined}
            aria-label={t(chatsOnly ? "查找聊天或项目" : "搜索命令、项目和会话")}
            placeholder={t(
              chatsOnly ? "搜索聊天和项目…" : "想去哪里，或做什么？",
            )}
            value={query}
            maxLength={240}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedId(undefined);
            }}
            onKeyDown={(event) => {
              if (
                event.nativeEvent.isComposing ||
                event.keyCode === 229 ||
                (event.repeat && event.key === "Enter")
              )
                return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setSelectedId(
                  results[
                    commandIndex(
                      index,
                      event.key === "ArrowDown" ? 1 : -1,
                      results.length,
                    )
                  ]?.id,
                );
              }
              if (event.key === "Home" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                setSelectedId(results[0]?.id);
              }
              if (event.key === "End" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                setSelectedId(results.at(-1)?.id);
              }
              if (event.key === "Enter" && selected) {
                event.preventDefault();
                choose(selected);
              }
            }}
          />
          <kbd>Esc</kbd>
          <button
            type="button"
            className="ww-command-close"
            aria-label={t("关闭")}
            onClick={close}
          >
            <X size={16} />
          </button>
        </header>
        {!chatsOnly && (
          <p className="ww-command-hint">
            <kbd>&gt;</kbd>
            {t("操作")}
            <kbd>@</kbd>
            {t("项目")}
            <kbd>#</kbd>
            {t("会话")}
            <span>{t("只导航，不自动执行任务")}</span>
          </p>
        )}
        <div
          id={listId}
          ref={list}
          role="listbox"
          aria-label={t("搜索结果")}
          className="ww-command-results"
        >
          {results.map((entry, itemIndex) => (
            <React.Fragment key={entry.id}>
              {(itemIndex === 0 ||
                results[itemIndex - 1].kind !== entry.kind) && (
                <div className="ww-command-group" role="presentation">
                  {t(groups[entry.kind])}
                </div>
              )}
              <div
                role="option"
                id={`${listId}-${itemIndex}`}
                aria-selected={itemIndex === index}
                data-index={itemIndex}
                className={`ww-command-result ${itemIndex === index ? "selected" : ""}`}
                onMouseEnter={() => setSelectedId(entry.id)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(entry)}
              >
                {entry.kind === "action" ? (
                  <Command size={16} />
                ) : entry.kind === "project" ? (
                  <FolderOpen size={16} />
                ) : (
                  <MessageSquare size={16} />
                )}
                <span>
                  <strong>{entry.label}</strong>
                  {entry.detail && (
                    <small>
                      {entry.detail}
                      {entry.archived ? ` · ${t("已归档")}` : ""}
                    </small>
                  )}
                </span>
                {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
                <ArrowRight size={14} />
              </div>
            </React.Fragment>
          ))}
          {!results.length && (
            <div className="ww-command-empty">
              <Search size={24} />
              <p>{t("没有匹配的结果")}</p>
              <small>
                {t("尝试更短的关键词，或用 >、@、# 限定范围。")}
              </small>
            </div>
          )}
        </div>
        <footer>
          {newChat && (
            <button type="button" onClick={newChat}>
              <SquarePen size={13} />
              {t("新聊天")}
            </button>
          )}
          <span role="status" aria-live="polite">
            {t("显示 {count} 项结果", { count: results.length })}
          </span>
          <span>{t("↑↓ 选择 · Enter 打开")}</span>
        </footer>
      </div>
    </Dialog>
  );
}
