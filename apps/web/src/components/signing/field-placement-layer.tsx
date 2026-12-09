"use client";

import { useState } from "react";

import { clampPlacement } from "@/lib/field-placement";

type Placement = { x: number; y: number; width: number; height: number };

/**
 * Covers a PDF page while a field type is armed: a dashed ghost follows the pointer
 * and a click drops the field centred on the pointer. Shift+click keeps the tool armed
 * so several fields of the same kind can be placed in a row; right-click cancels.
 */
export function FieldPlacementLayer({
  size,
  label,
  color,
  onPlace,
  onCancel,
}: {
  size: { width: number; height: number };
  label: string;
  color?: string;
  onPlace: (placement: Placement, options: { keepPlacing: boolean }) => void;
  onCancel: () => void;
}) {
  const [ghost, setGhost] = useState<Placement | null>(null);

  const placementAt = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * 100;
    const y = ((event.clientY - rect.top) / rect.height) * 100;
    return clampPlacement(x - size.width / 2, y - size.height / 2, size.width, size.height);
  };

  return (
    <div
      className="absolute inset-0 z-50 cursor-crosshair"
      onPointerMove={(event) => setGhost(placementAt(event))}
      onPointerLeave={() => setGhost(null)}
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.button !== 0) {
          return;
        }
        onPlace(placementAt(event), { keepPlacing: event.shiftKey });
      }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      {ghost ? (
        <div
          className="pointer-events-none absolute flex items-center justify-center rounded-[3px] border-2 border-dashed bg-white/70 text-[11px] font-semibold shadow-sm"
          style={{
            left: `${ghost.x}%`,
            top: `${ghost.y}%`,
            width: `${ghost.width}%`,
            height: `${ghost.height}%`,
            borderColor: color ?? "var(--primary)",
            color: color ?? "var(--primary)",
          }}
        >
          <span className="truncate px-1">{label}</span>
        </div>
      ) : null}
    </div>
  );
}
