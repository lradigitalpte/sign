"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type HistoryEntry = {
  label: string;
  undo: () => Promise<void> | void;
  redo: () => Promise<void> | void;
  /** Consecutive entries with the same key (e.g. typing in one input, arrow-key nudges) collapse into one step. */
  mergeKey?: string;
};

type StoredEntry = HistoryEntry & { at: number };

const MERGE_WINDOW_MS = 1200;

/**
 * Undo/redo stack for editors whose changes are persisted on a server.
 *
 * Re-creating a deleted item gives it a new server id, so entries refer to items
 * by the id they had when recorded and look up the live id with `resolveId`.
 * Whoever re-creates an item calls `remapId(oldId, newId)`.
 */
export function useUndoHistory({ limit = 100, onError }: { limit?: number; onError?: (error: unknown) => void } = {}) {
  const past = useRef<StoredEntry[]>([]);
  const future = useRef<StoredEntry[]>([]);
  const idMap = useRef(new Map<string, string>());
  const running = useRef(false);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);
  const [summary, setSummary] = useState<{ undoLabel?: string; redoLabel?: string; undoCount: number; redoCount: number }>({
    undoCount: 0,
    redoCount: 0,
  });
  const [busy, setBusy] = useState(false);
  const bump = useCallback(() => {
    setSummary({
      undoCount: past.current.length,
      redoCount: future.current.length,
      undoLabel: past.current[past.current.length - 1]?.label,
      redoLabel: future.current[future.current.length - 1]?.label,
    });
  }, []);

  const resolveId = useCallback((id: string) => {
    let current = id;
    for (let hops = 0; hops < 1000 && idMap.current.has(current); hops += 1) {
      current = idMap.current.get(current)!;
    }
    return current;
  }, []);

  const remapId = useCallback(
    (oldId: string, newId: string) => {
      const from = resolveId(oldId);
      if (from !== newId) {
        idMap.current.set(from, newId);
      }
    },
    [resolveId],
  );

  const record = useCallback(
    (entry: HistoryEntry) => {
      const now = Date.now();
      const last = past.current[past.current.length - 1];
      if (entry.mergeKey && last?.mergeKey === entry.mergeKey && now - last.at < MERGE_WINDOW_MS) {
        past.current = [...past.current.slice(0, -1), { ...entry, undo: last.undo, at: now }];
      } else {
        past.current = [...past.current, { ...entry, at: now }].slice(-limit);
      }
      future.current = [];
      bump();
    },
    [bump, limit],
  );

  const step = useCallback(async (direction: "undo" | "redo") => {
    const from = direction === "undo" ? past : future;
    const to = direction === "undo" ? future : past;
    if (running.current || from.current.length === 0) {
      return;
    }
    const entry = from.current[from.current.length - 1];
    from.current = from.current.slice(0, -1);
    running.current = true;
    setBusy(true);
    try {
      await entry[direction]();
      // at: 0 keeps a replayed step from merging with the next recorded change.
      to.current = [...to.current, { ...entry, at: 0 }];
    } catch (error) {
      // The step failed half-way, so it can no longer be replayed safely: drop it.
      onErrorRef.current?.(error);
    } finally {
      running.current = false;
      setBusy(false);
      bump();
    }
  }, [bump]);

  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);

  return {
    record,
    undo,
    redo,
    resolveId,
    remapId,
    busy,
    canUndo: !busy && summary.undoCount > 0,
    canRedo: !busy && summary.redoCount > 0,
    undoLabel: summary.undoLabel,
    redoLabel: summary.redoLabel,
  };
}

/** True when a key press belongs to a text input rather than to the editor canvas. */
export function isTypingTarget(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  if (!element) {
    return false;
  }
  return (
    element.tagName === "INPUT" ||
    element.tagName === "TEXTAREA" ||
    element.tagName === "SELECT" ||
    element.isContentEditable ||
    element.getAttribute("role") === "combobox"
  );
}

export type ShortcutHandlers = {
  undo?: () => void;
  redo?: () => void;
};

/** Ctrl/Cmd+Z undoes; Ctrl/Cmd+Shift+Z or Ctrl+Y redoes. Returns true when the key was handled. */
export function handleUndoShortcut(event: KeyboardEvent, handlers: ShortcutHandlers) {
  const mod = event.ctrlKey || event.metaKey;
  if (!mod || event.altKey) {
    return false;
  }
  const key = event.key.toLowerCase();
  if (key === "z" && !event.shiftKey) {
    event.preventDefault();
    handlers.undo?.();
    return true;
  }
  if ((key === "z" && event.shiftKey) || key === "y") {
    event.preventDefault();
    handlers.redo?.();
    return true;
  }
  return false;
}
