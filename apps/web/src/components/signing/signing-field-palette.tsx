"use client";

import { Calendar, CheckSquare, FileSignature, Paperclip, PenTool, Type, User } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SIGNING_FIELD_LABELS } from "@/lib/field-placement";
import type { EnvelopeField } from "@/lib/platform-api";
import { cn } from "@/lib/utils";

type FieldType = EnvelopeField["type"];

const FIELD_TYPES: Array<{ type: FieldType; icon: typeof FileSignature }> = [
  { type: "signature", icon: FileSignature },
  { type: "initials", icon: PenTool },
  { type: "name", icon: User },
  { type: "date", icon: Calendar },
  { type: "text", icon: Type },
  { type: "checkbox", icon: CheckSquare },
  { type: "attachment", icon: Paperclip },
];

export function SigningFieldPalette({
  busy,
  armedType,
  onArm,
}: {
  busy?: boolean;
  armedType: FieldType | null;
  onArm: (type: FieldType | null) => void;
}) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Add fields</p>
      <p className="mt-1 text-xs text-muted-foreground">Pick a field, then click on the page where it should go.</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {FIELD_TYPES.map(({ type, icon: Icon }) => {
          const armed = armedType === type;
          return (
            <Button
              key={type}
              type="button"
              variant="outline"
              disabled={busy}
              aria-pressed={armed}
              className={cn("h-auto flex-col gap-1.5 py-3 text-xs", armed && "border-primary bg-primary/10 text-primary ring-2 ring-primary/30")}
              onClick={() => onArm(armed ? null : type)}
            >
              <Icon className="size-4" />
              {SIGNING_FIELD_LABELS[type]}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
