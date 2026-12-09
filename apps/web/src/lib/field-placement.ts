import type { EnvelopeField } from "@/lib/platform-api";

export function roundCoord(value: number) {
  return Math.round(value * 100) / 100;
}

export function clampPlacement(x: number, y: number, width: number, height: number) {
  const nextWidth = Math.min(100, Math.max(0.5, roundCoord(width)));
  const nextHeight = Math.min(100, Math.max(0.5, roundCoord(height)));
  return {
    x: Math.max(0, Math.min(roundCoord(100 - nextWidth), roundCoord(x))),
    y: Math.max(0, Math.min(roundCoord(100 - nextHeight), roundCoord(y))),
    width: nextWidth,
    height: nextHeight,
  };
}

export type FieldPlacement = {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

type FieldType = EnvelopeField["type"];

// Percent of page width/height. Heights are sized to sit on one line of a typical
// form (about 2.4% of a Letter page is ~19pt); a checkbox is near-square on Letter.
export const SIGNING_FIELD_SIZES: Record<FieldType, { width: number; height: number }> = {
  signature: { width: 24, height: 4.5 },
  initials: { width: 10, height: 4 },
  name: { width: 22, height: 2.4 },
  date: { width: 16, height: 2.4 },
  text: { width: 22, height: 2.4 },
  checkbox: { width: 2.6, height: 2 },
  attachment: { width: 24, height: 4 },
  dropdown: { width: 22, height: 2.4 },
  radio: { width: 24, height: 2.4 },
};

export const SIGNING_FIELD_LABELS: Record<FieldType, string> = {
  signature: "Signature",
  initials: "Initials",
  name: "Name",
  date: "Date signed",
  text: "Text",
  checkbox: "Checkbox",
  attachment: "File upload",
  dropdown: "Dropdown",
  radio: "Multiple choice",
};

/** A readable message for a signing link that failed to load. */
export function signingLinkErrorMessage(caught: unknown) {
  const status = typeof caught === "object" && caught && "status" in caught ? (caught as { status?: number }).status : undefined;
  const message = caught instanceof Error ? caught.message : "";
  if (status === 404 || status === 410 || /not found|expired|revoked|invalid/i.test(message)) {
    return "This signing link is invalid or has expired. Ask the sender to send it again.";
  }
  return message || "We couldn't open this document. Check your connection and try again.";
}
