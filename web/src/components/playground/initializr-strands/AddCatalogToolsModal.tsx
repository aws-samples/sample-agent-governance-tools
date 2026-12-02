"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { SensitivityBadge } from "@/components/SensitivityBadge";
import { getAssetToolDescriptors } from "@/lib/api";
import type { ToolOption } from "@/lib/initializr";
import { cn } from "@/lib/ui";
import {
  JUSTIFICATION_MIN_LENGTH,
  MCP_EMPTY_SELECTION_MESSAGE_KEY,
  defaultSelectedOperationIds,
  operationKey,
  parseMcpOperations,
  type CatalogOperation,
  type OperationJustifications,
  type SelectedCatalogTool,
} from "./model";

function cloneSelection(tools: SelectedCatalogTool[]): Map<string, SelectedCatalogTool> {
  return new Map(tools.map((tool) => [
    tool.id,
    { ...tool, selectedOperations: new Set(tool.selectedOperations) },
  ]));
}

export function AddCatalogToolsModal({
  tools,
  selected,
  justifications,
  onConfirm,
  onClose,
}: {
  tools: ToolOption[];
  selected: SelectedCatalogTool[];
  justifications: OperationJustifications;
  onConfirm: (
    tools: SelectedCatalogTool[],
    justifications: OperationJustifications,
  ) => void;
  onClose: () => void;
}) {
  const t = useTranslations("initializr");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState(() => cloneSelection(selected));
  const [draftJustifications, setDraftJustifications] =
    useState<OperationJustifications>(justifications);
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set());
  const pending = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const requests = pending.current;
    return () => {
      for (const controller of requests.values()) controller.abort();
      requests.clear();
    };
  }, []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(selected.filter((tool) => tool.kind === "mcp").map((tool) => tool.id)),
  );
  const [reasonTarget, setReasonTarget] = useState<{
    tool: ToolOption;
    operation: CatalogOperation;
  } | null>(null);
  const [reason, setReason] = useState("");

  const results = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return tools.filter((tool) => (
      !normalized
      || tool.name.toLowerCase().includes(normalized)
      || tool.description.toLowerCase().includes(normalized)
    ));
  }, [query, tools]);

  function toggleSkill(tool: ToolOption) {
    setDraft((current) => {
      const next = new Map(current);
      if (next.has(tool.id)) next.delete(tool.id);
      else {
        next.set(tool.id, {
          ...tool,
          operations: [],
          selectedOperations: new Set(),
        });
      }
      return next;
    });
  }

  async function expandMcp(tool: ToolOption) {
    if (pending.current.has(tool.id)) return;
    if (expanded.has(tool.id)) {
      setExpanded((current) => {
        const next = new Set(current);
        next.delete(tool.id);
        return next;
      });
      return;
    }

    let operations = draft.get(tool.id)?.operations;
    if (!operations) {
      const controller = new AbortController();
      pending.current.set(tool.id, controller);
      setLoadingIds((current) => new Set(current).add(tool.id));
      try {
        operations = parseMcpOperations(await getAssetToolDescriptors(tool.id, controller.signal));
        if (controller.signal.aborted) return;
        if (operations.length === 0) {
          setErrors((current) => ({
            ...current,
            [tool.id]: t("strandsTools.operationsUnavailable"),
          }));
          return;
        }
        setDraft((current) => {
          const next = new Map(current);
          next.set(tool.id, {
            ...tool,
            operations: operations!,
            selectedOperations: new Set(defaultSelectedOperationIds(operations!)),
          });
          return next;
        });
        setErrors((current) => {
          const next = { ...current };
          delete next[tool.id];
          return next;
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        setErrors((current) => ({
          ...current,
          [tool.id]: error instanceof Error
            ? error.message
            : t("strandsTools.operationsLoadFailed"),
        }));
        return;
      } finally {
        pending.current.delete(tool.id);
        if (!controller.signal.aborted) setLoadingIds((current) => {
          const next = new Set(current);
          next.delete(tool.id);
          return next;
        });
      }
    }
    setExpanded((current) => new Set(current).add(tool.id));
  }

  function commitOperation(
    tool: ToolOption,
    operation: CatalogOperation,
    checked: boolean,
  ) {
    setDraft((current) => {
      const existing = current.get(tool.id);
      if (!existing) return current;
      const next = new Map(current);
      const selectedOperations = new Set(existing.selectedOperations);
      if (checked) selectedOperations.add(operation.id);
      else selectedOperations.delete(operation.id);
      next.set(tool.id, { ...existing, selectedOperations });
      return next;
    });
  }

  function toggleOperation(
    tool: ToolOption,
    operation: CatalogOperation,
    checked: boolean,
  ) {
    if (checked && operation.sensitivity !== "READ") {
      setReasonTarget({ tool, operation });
      setReason(draftJustifications[operationKey(tool.id, operation.id)] ?? "");
      return;
    }
    commitOperation(tool, operation, checked);
    if (!checked) {
      const key = operationKey(tool.id, operation.id);
      setDraftJustifications((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  function saveReason() {
    if (!reasonTarget || reason.trim().length < JUSTIFICATION_MIN_LENGTH) return;
    const key = operationKey(reasonTarget.tool.id, reasonTarget.operation.id);
    setDraftJustifications((current) => ({ ...current, [key]: reason.trim() }));
    commitOperation(reasonTarget.tool, reasonTarget.operation, true);
    setReasonTarget(null);
  }

  function removeMcp(toolId: string) {
    setDraft((current) => {
      const next = new Map(current);
      next.delete(toolId);
      return next;
    });
  }

  return (
    <>
      <Modal
        open
        size="lg"
        title={t("strandsTools.title")}
        description={t("strandsTools.description")}
        onClose={onClose}
        footer={(
          <>
            <Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button>
            <Button
              disabled={loadingIds.size > 0}
              onClick={() => {
                const selectedTools = [...draft.values()].filter((tool) => (
                  tool.kind !== "mcp" || tool.selectedOperations.size > 0
                ));
                onConfirm(selectedTools, draftJustifications);
                onClose();
              }}
            >
              {t("action.add")}
            </Button>
          </>
        )}
      >
        <Input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("strandsTools.searchPlaceholder")}
        />
        <div className="mt-3 max-h-[52vh] space-y-2 overflow-y-auto pr-1">
          {results.length === 0 && (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("strandsTools.noResults")}
            </p>
          )}
          {results.map((tool) => {
            const selectedTool = draft.get(tool.id);
            if (tool.kind === "skill") {
              return (
                <label
                  key={tool.id}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-lg border p-3",
                    selectedTool ? "border-blue-300 bg-blue-50/50" : "border-border",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(selectedTool)}
                    onChange={() => toggleSkill(tool)}
                    className="mt-0.5 h-4 w-4 accent-blue-600"
                  />
                  <ToolSummary tool={tool} />
                </label>
              );
            }

            const isExpanded = expanded.has(tool.id);
            return (
              <div key={tool.id} className="rounded-lg border border-border">
                <button
                  type="button"
                  disabled={loadingIds.has(tool.id)}
                  onClick={() => void expandMcp(tool)}
                  className="flex w-full items-start gap-3 p-3 text-left hover:bg-accent/40"
                >
                  <span className="mt-0.5 text-xs text-muted-foreground">
                    {loadingIds.has(tool.id) ? "…" : isExpanded ? "−" : "+"}
                  </span>
                  <ToolSummary tool={tool} />
                  {selectedTool && selectedTool.selectedOperations.size > 0 && (
                    <span className="ml-auto shrink-0 text-xs font-medium text-blue-700">
                      {t("strandsTools.selectedCount", {
                        count: selectedTool.selectedOperations.size,
                      })}
                    </span>
                  )}
                </button>
                {errors[tool.id] && (
                  <p className="border-t border-border px-3 py-2 text-xs text-red-700">
                    {errors[tool.id]}
                  </p>
                )}
                {isExpanded && selectedTool && (
                  <div className="border-t border-border px-3 py-2">
                    <div className="space-y-1">
                      {selectedTool.operations.map((operation) => {
                        const checked = selectedTool.selectedOperations.has(operation.id);
                        return (
                          <label
                            key={operation.id}
                            className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 hover:bg-accent/50"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(event) => (
                                toggleOperation(tool, operation, event.target.checked)
                              )}
                              className="h-4 w-4 accent-blue-600"
                            />
                            <span className="min-w-0 flex-1 truncate font-mono text-xs">
                              {operation.id}
                            </span>
                            <SensitivityBadge sensitivity={operation.sensitivity} />
                            {operation.sensitivity !== "READ" && checked && (
                              <span className="text-[11px] text-amber-700">{t("strandsTools.reasonSaved")}</span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                    {selectedTool.selectedOperations.size === 0 && (
                      <p className="mt-2 text-xs text-amber-700">
                        {t(MCP_EMPTY_SELECTION_MESSAGE_KEY)}
                      </p>
                    )}
                    {selectedTool.selectedOperations.size > 0 && (
                      <button
                        type="button"
                        onClick={() => removeMcp(tool.id)}
                        className="mt-2 text-xs text-red-700 hover:underline"
                      >
                        {t("strandsTools.deselect")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Modal>

      <Modal
        open={Boolean(reasonTarget)}
        size="sm"
        title={t("strandsTools.reasonTitle", {
          operation: reasonTarget?.operation.id ?? "",
        })}
        description={t("strandsTools.reasonDescription", {
          min: JUSTIFICATION_MIN_LENGTH,
        })}
        onClose={() => setReasonTarget(null)}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setReasonTarget(null)}>{t("action.cancel")}</Button>
            <Button
              disabled={reason.trim().length < JUSTIFICATION_MIN_LENGTH}
              onClick={saveReason}
            >
              {t("action.save")}
            </Button>
          </>
        )}
      >
        <textarea
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={4}
          placeholder={t("strandsTools.reasonPlaceholder")}
          className="w-full resize-none rounded-lg border border-input bg-card px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <p className="mt-1 text-right text-xs text-muted-foreground">
          {t("strandsTools.reasonCounter", {
            length: reason.trim().length,
            min: JUSTIFICATION_MIN_LENGTH,
          })}
        </p>
      </Modal>
    </>
  );
}

function ToolSummary({ tool }: { tool: ToolOption }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-2">
        <span className="font-mono text-sm font-medium">{tool.name}</span>
        <span className={cn(
          "rounded px-1.5 py-0.5 text-[10px] font-medium",
          tool.kind === "mcp"
            ? "bg-violet-50 text-violet-700"
            : "bg-sky-50 text-sky-700",
        )}>
          {tool.kind === "mcp" ? "MCP" : "Skill"}
        </span>
      </span>
      <span className="mt-0.5 block text-xs text-muted-foreground">
        {tool.description}
      </span>
    </span>
  );
}
