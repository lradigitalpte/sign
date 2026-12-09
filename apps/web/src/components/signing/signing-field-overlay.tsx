"use client";

import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { clampPlacement } from "@/lib/field-placement";
import type { SigningField } from "@/lib/platform-api";
import { cn } from "@/lib/utils";

/** What a stored field value looks like on the page: text, a signature image, or a check mark. */
export function appearanceFromValue(value: unknown): { text?: string; image?: string } | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.checked === true) return { text: "✓" };
  if (record.checked === false) return null;
  const text = typeof record.text === "string" ? record.text : typeof record.iso === "string" ? record.iso : typeof record.filename === "string" ? record.filename : "";
  const image = typeof record.image === "string" ? record.image : undefined;
  return text || image ? { text, image } : null;
}

type SigningFieldOverlayProps = {
  appearance?: { text?: string; image?: string } | null;
  busy?: boolean;
  className?: string;
  movable?: boolean;
  field: SigningField;
  /** Rendered as data-field-id so the page can scroll a field into view. */
  fieldId?: string;
  onActivate?: () => void;
  onPlacementChange: (placement: { page: number; x: number; y: number; width: number; height: number }) => void;
  onPlacementCommit?: () => void;
  onRemove?: () => void;
  selected?: boolean;
  readOnly?: boolean;
};

export function SigningFieldOverlay({
  appearance,
  busy,
  className,
  movable = false,
  field,
  fieldId,
  onActivate,
  onPlacementChange,
  onPlacementCommit,
  onRemove,
  selected = false,
  readOnly = false,
}: SigningFieldOverlayProps) {
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number; rect: DOMRect; moved: boolean } | null>(null);
  const movedRef = useRef(false);
  const resizeRef = useRef<{ startX: number; startY: number; originWidth: number; originHeight: number; rect: DOMRect } | null>(null);

  const startDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (!movable || busy) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const overlay = event.currentTarget.closest("[data-signing-overlay]") as HTMLElement | null;
    if (!overlay) {
      return;
    }
    movedRef.current = false;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: field.x,
      originY: field.y,
      rect: overlay.getBoundingClientRect(),
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    const dx = ((event.clientX - drag.startX) / drag.rect.width) * 100;
    const dy = ((event.clientY - drag.startY) / drag.rect.height) * 100;
    if (Math.abs(dx) > 0.2 || Math.abs(dy) > 0.2) {
      drag.moved = true;
      movedRef.current = true;
    }
    const next = clampPlacement(drag.originX + dx, drag.originY + dy, field.width, field.height);
    onPlacementChange({ page: field.page, ...next });
  };

  const endDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    const moved = drag.moved;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (moved) {
      event.preventDefault();
      onPlacementCommit?.();
    }
  };

  const startResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!movable || busy) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const overlay = event.currentTarget.closest("[data-signing-overlay]") as HTMLElement | null;
    if (!overlay) {
      return;
    }
    movedRef.current = true;
    resizeRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originWidth: field.width,
      originHeight: field.height,
      rect: overlay.getBoundingClientRect(),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    const resize = resizeRef.current;
    if (!resize) {
      return;
    }
    const dw = ((event.clientX - resize.startX) / resize.rect.width) * 100;
    const dh = ((event.clientY - resize.startY) / resize.rect.height) * 100;
    const next = clampPlacement(field.x, field.y, resize.originWidth + dw, resize.originHeight + dh);
    onPlacementChange({ page: field.page, ...next });
  };

  const endResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!resizeRef.current) {
      return;
    }
    resizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    onPlacementCommit?.();
  };

  const display = appearance ?? (field.value as { text?: string; image?: string } | undefined);

  // Tiny fields (checkboxes) get their handles pushed outside the box so they don't hide it.
  const boxRef = useRef<HTMLDivElement>(null);
  const [small, setSmall] = useState(false);
  useEffect(() => {
    const box = boxRef.current;
    if (!box || !selected) return;
    const observer = new ResizeObserver(([entry]) => {
      const rect = entry.target.getBoundingClientRect();
      setSmall(rect.width < 28 || rect.height < 24);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [selected]);

  return (
    <div
      ref={boxRef}
      data-field-id={fieldId}
      style={{ left: `${field.x}%`, top: `${field.y}%`, width: `${field.width}%`, height: `${field.height}%` }}
      className={cn(
        "absolute z-20 flex items-center justify-center rounded-[2px] bg-white/95 px-1.5 text-zinc-800 shadow-sm ring-2 [container-type:size]",
        field.completed ? "ring-emerald-500" : selected ? "ring-primary shadow-md" : readOnly ? "ring-zinc-300" : "ring-yellow-400 hover:ring-orange-400",
        movable ? "cursor-grab active:cursor-grabbing" : "",
        movable && selected ? "overflow-visible" : "overflow-hidden",
        selected && movable ? "z-30" : "",
        className,
      )}
      onPointerDown={movable ? startDrag : undefined}
      onPointerMove={movable ? moveDrag : undefined}
      onPointerUp={movable ? endDrag : undefined}
      onPointerCancel={movable ? endDrag : undefined}
      onClick={(event) => {
        event.stopPropagation();
        if (movedRef.current) {
          movedRef.current = false;
          return;
        }
        onActivate?.();
      }}
    >
      {display?.image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img alt="" src={display.image} className="pointer-events-none h-full w-full object-contain object-left" />
      ) : (
        <span className={cn("pointer-events-none block w-full truncate text-[clamp(8px,min(18cqw,72cqh),14px)] font-medium leading-tight", display?.text ? "text-left" : "text-center")}>
          {display?.text || field.label || field.type}
        </span>
      )}
      {movable && selected ? (
        <>
          <span className="pointer-events-none absolute -left-1 -top-1 size-2.5 rounded-full border-2 border-white bg-primary shadow" />
          {onRemove ? (
            <button
              type="button"
              aria-label="Remove field"
              title="Remove field (Delete)"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onRemove();
              }}
              className={cn(
                "absolute z-40 flex items-center justify-center rounded-full border-2 border-white bg-destructive text-white shadow-md transition hover:scale-110",
                small ? "-right-5 -top-5 size-4" : "-right-2 -top-2 size-5",
              )}
            >
              <X className={cn("stroke-[3]", small ? "size-2.5" : "size-3")} />
            </button>
          ) : null}
          <button
            type="button"
            aria-label="Resize field"
            draggable={false}
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            className={cn(
              "absolute z-40 cursor-se-resize rounded-full border-2 border-white bg-primary shadow-md",
              small ? "-bottom-5 -right-5 size-4" : "-bottom-2 -right-2 size-5",
            )}
          />
        </>
      ) : null}
    </div>
  );
}

export function SigningOverlaySurface({
  children,
  className,
  onBackgroundClick,
}: {
  children: React.ReactNode;
  className?: string;
  onBackgroundClick?: () => void;
}) {
  return (
    <div data-signing-overlay className={cn("absolute inset-0", className)} onClick={() => onBackgroundClick?.()}>
      {children}
    </div>
  );
}
