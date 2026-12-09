"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, CalendarDays, Check, ImageUp, Loader2, PenLine, Redo2, Trash2, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { FieldPlacementLayer } from "@/components/signing/field-placement-layer";
import { SignatureFontPicker } from "@/components/signing/signature-font-picker";
import { SigningFieldPalette } from "@/components/signing/signing-field-palette";
import { SigningFieldOverlay, SigningOverlaySurface } from "@/components/signing/signing-field-overlay";
import { PdfPages, PdfThumbnails, type PdfPagesHandle } from "@/components/shared/pdf-document";
import { PdfPager } from "@/components/shared/pdf-page";
import { SignaturePad, type SignaturePadHandle } from "@/components/shared/signature-pad";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePlatformToken, useSignaturePreferences } from "@/hooks/use-envelope-api";
import { handleUndoShortcut, isTypingTarget, useUndoHistory } from "@/hooks/use-undo-history";
import { signatureFontById } from "@/lib/signature-fonts";
import { CHECKERBOARD_CLASS, renderTypedSignaturePng, SIGNATURE_INK_COLORS, signatureInkById, trimTransparentCanvas } from "@/lib/signature-maker";
import { clampPlacement, signingLinkErrorMessage, SIGNING_FIELD_LABELS, SIGNING_FIELD_SIZES, type FieldPlacement } from "@/lib/field-placement";
import { ApiError, completeSigning, updateSignaturePreferences, createSigningField, deleteSigningField, getSigningSession, saveSigningField, signingDocumentPath, updateSigningFieldPlacement, uploadSigningFieldFile, viewSigningSession, type SignatureAppearance, type SigningField, type SigningSession } from "@/lib/platform-api";
import { cn } from "@/lib/utils";

type Appearance = { id?: string; name?: string; text: string; image?: string; source?: string; font?: string; color?: string; items?: Appearance[] };

function mergeField(field: SigningField, override?: Partial<SigningField>) {
  return override ? { ...field, ...override } : field;
}

/** One date format everywhere (screen and PDF): "Jan 15, 2026", built from the calendar date. */
export function formatSigningDate(iso: string) {
  const date = new Date(`${iso}T00:00:00`);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function dateValue(iso: string) {
  return { iso, text: formatSigningDate(iso) };
}

/** An unchecked checkbox is stored as {checked:false} but counts as empty. */
function isFilled(field: SigningField) {
  if (!field.completed) return false;
  if (field.type === "checkbox") return (field.value as { checked?: boolean } | null | undefined)?.checked === true;
  return true;
}

function normalizeField(field: SigningField): SigningField {
  const filled = isFilled(field);
  return filled === field.completed ? field : { ...field, completed: filled };
}

function fieldValue(field: SigningField, name: string): unknown {
  if (field.type === "date") {
    return dateValue(todayIso());
  }
  if (field.type === "checkbox") {
    return { checked: true };
  }
  if (field.type === "name") {
    return { text: name };
  }
  return { text: name || field.label || field.type };
}

function completedPath(variant: "public" | "workspace", token: string, envelopeId?: string) {
  if (variant === "workspace" && envelopeId) {
    return `/envelopes/${envelopeId}`;
  }
  return `/sign/${token}/completed`;
}

function initialsFromName(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function parseAppearance(value: unknown): Appearance | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record.checked === true) {
    return { text: "✓" };
  }
  const text =
    typeof record.text === "string"
      ? record.text
      : typeof record.iso === "string"
        ? record.iso
        : "";
  const image = typeof record.image === "string" ? record.image : undefined;
  if (!text && !image) {
    return null;
  }
  return { text, image };
}

function readSaved(kind: "signature" | "initials"): Appearance | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(kind === "initials" ? "yoursign.saved-initials" : "yoursign.saved-signature");
    return raw ? (JSON.parse(raw) as Appearance) : null;
  } catch {
    return null;
  }
}

function writeSaved(kind: "signature" | "initials", value: Appearance) {
  try {
    window.localStorage.setItem(kind === "initials" ? "yoursign.saved-initials" : "yoursign.saved-signature", JSON.stringify(value));
  } catch {
    // Signing still works when browser storage is unavailable.
  }
}

function displayField(field: SigningField, override?: Partial<SigningField>) {
  return mergeField(field, override);
}

type FieldOverrides = Record<string, Partial<SigningField>>;

function placementOf(field: SigningField, override?: Partial<SigningField>): FieldPlacement {
  const shown = mergeField(field, override);
  return { page: shown.page, x: shown.x, y: shown.y, width: shown.width, height: shown.height };
}

function completePlacement(override: Partial<SigningField> | undefined): FieldPlacement | null {
  if (!override?.page || override.x === undefined || override.y === undefined || override.width === undefined || override.height === undefined) {
    return null;
  }
  return { page: override.page, x: override.x, y: override.y, width: override.width, height: override.height };
}

function samePlacement(a: FieldPlacement, b: FieldPlacement) {
  return a.page === b.page && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function GuidedSigningSession({ token, variant, layoutMode = false }: { token: string; variant: "public" | "workspace"; layoutMode?: boolean }) {
  const t = useTranslations("RecipientSigning");
  const router = useRouter();
  const preferences = useSignaturePreferences();
  const queryClient = useQueryClient();
  const { getAccessToken } = usePlatformToken();
  const uploadedLocalRef = useRef(false);

  // Signatures adopted while signing used to live only in this browser, so the Signature page
  // (which lists the account's library) never showed them. In the workspace, keep the account
  // library in step: add the adopted appearance if it's new and make it the default.
  const rememberInAccount = async (kind: "signature" | "initials", value: Appearance) => {
    if (variant !== "workspace") return;
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) return;
      const current = queryClient.getQueryData<{ signature?: SignatureAppearance; initials?: SignatureAppearance }>(["signature-preferences"]) ?? preferences.data ?? {};
      const existing = current[kind];
      const library: SignatureAppearance[] = existing?.items?.length ? existing.items : existing ? [existing] : [];
      const { items: _ignored, ...plain } = value;
      void _ignored;
      const match = library.find((item) => (plain.image ? item.image === plain.image : !item.image && item.text === plain.text && item.font === plain.font));
      const chosen: SignatureAppearance = match ?? {
        ...plain,
        id: plain.id ?? crypto.randomUUID(),
        name: plain.name ?? (kind === "initials" ? "Initials" : "My signature"),
        source: plain.source === "draw" || plain.source === "upload" || plain.source === "type" ? plain.source : plain.image ? "draw" : "type",
      };
      const items = match ? library : [...library, chosen];
      const next = { ...current, [kind]: { ...chosen, items } };
      await updateSignaturePreferences(accessToken, next);
      queryClient.setQueryData(["signature-preferences"], next);
    } catch {
      // Signing must not fail because the library couldn't be updated.
    }
  };
  const [session, setSession] = useState<SigningSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fullName, setFullName] = useState("");
  const [adopted, setAdopted] = useState<Appearance | null>(() => readSaved("signature"));
  const [busy, setBusy] = useState(false);
  const [page, setPageInView] = useState(1);
  const [renderedPages, setRenderedPages] = useState(1);
  // Fit the page to the available width (phones), up to the desktop size.
  const pageAreaRef = useRef<HTMLElement | null>(null);
  // The scroll container is also passed to PdfPages, so keep it in state as well as a ref.
  const [pageArea, setPageArea] = useState<HTMLElement | null>(null);
  const setPageAreaRef = useCallback((element: HTMLElement | null) => {
    pageAreaRef.current = element;
    setPageArea(element);
  }, []);
  // All pages are stacked; `page` is the one most in view. pageRef mirrors it for callbacks.
  const pagesRef = useRef<PdfPagesHandle>(null);
  const pageRef = useRef(1);
  const showPage = (target: number) => {
    if (pageRef.current === target) return;
    let tries = 0;
    const attempt = () => {
      if (pageAreaRef.current?.querySelector(`[data-pdf-page="${target}"]`)) {
        pagesRef.current?.scrollToPage(target);
      } else if (tries++ < 100) {
        window.setTimeout(attempt, 50);
      }
    };
    attempt();
  };
  // Brings a field into view only when it is off-screen (after undo/redo or a server update).
  const revealField = (fieldId: string) => {
    let tries = 0;
    const attempt = () => {
      const area = pageAreaRef.current;
      const element = area?.querySelector<HTMLElement>(`[data-field-id="${fieldId}"]`);
      if (!area || !element) {
        if (tries++ < 40) window.setTimeout(attempt, 50);
        return;
      }
      const box = element.getBoundingClientRect();
      const view = area.getBoundingClientRect();
      if (box.top < view.top || box.bottom > view.bottom || box.left < view.left || box.right > view.right) {
        element.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
      }
    };
    window.setTimeout(attempt, 0);
  };
  const [pageWidth, setPageWidth] = useState(820);
  useEffect(() => {
    const area = pageAreaRef.current;
    if (!area) return;
    const update = () => setPageWidth(Math.max(280, Math.min(820, Math.floor(area.clientWidth - 24))));
    const observer = new ResizeObserver(update);
    observer.observe(area);
    update();
    return () => observer.disconnect();
  }, [session]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerTarget, setPickerTarget] = useState<SigningField | null>(null);
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null);
  const [fieldOverrides, setFieldOverridesState] = useState<FieldOverrides>({});
  // Mirror of fieldOverrides so timers and async callbacks always see the latest value.
  const fieldOverridesRef = useRef<FieldOverrides>({});
  const setFieldOverrides = (update: (current: FieldOverrides) => FieldOverrides) => {
    const next = update(fieldOverridesRef.current);
    fieldOverridesRef.current = next;
    setFieldOverridesState(next);
  };
  const placementTimers = useRef(new Map<string, number>());
  // Placement of each field when the current drag/resize gesture started, for undo.
  const gestureStart = useRef(new Map<string, FieldPlacement>());
  const [armedType, setArmedType] = useState<SigningField["type"] | null>(null);
  const [visitedOptional, setVisitedOptional] = useState<Set<string>>(() => new Set());
  const history = useUndoHistory({
    onError: (caught) => setError(caught instanceof Error ? caught.message : "Could not undo that change."),
  });
  const [textTarget, setTextTarget] = useState<SigningField | null>(null);
  const [choiceTarget, setChoiceTarget] = useState<SigningField | null>(null);
  const [draft, setDraft] = useState("");
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const [uploadTarget, setUploadTarget] = useState<SigningField | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load =
      variant === "workspace"
        ? viewSigningSession(token).catch(async (caught) => {
            if (caught instanceof ApiError && caught.status === 409) {
              return getSigningSession(token);
            }
            throw caught;
          })
        : getSigningSession(token);

    load
      .then((value) => {
        if (cancelled) return;
        setSession(value);
        setFullName((current) => current || value.recipient.name);
        const nextField = value.fields.find((field) => field.recipientId === value.recipient.id && !field.completed);
        if (nextField) {
          showPage(nextField.page);
        }
        if (value.recipient.status === "completed") {
          router.replace(completedPath(variant, token, value.envelope.id));
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(signingLinkErrorMessage(caught));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [router, token, variant]);

  useEffect(() => {
    const signature = preferences.data?.signature;
    if (!signature) {
      // One-time catch-up: a signature saved only in this browser goes into the account library.
      const local = preferences.isSuccess ? readSaved("signature") : null;
      if (local && !uploadedLocalRef.current) {
        uploadedLocalRef.current = true;
        void rememberInAccount("signature", local);
      }
      return;
    }
    const items = signature.items?.length ? signature.items : [signature];
    const selected = items.find((item) => item.id === signature.id) ?? items[0];
    if (!selected) {
      return;
    }
    const next = { ...selected, items };
    setAdopted(next);
    writeSaved("signature", next);
    if (preferences.data?.initials) {
      writeSaved("initials", preferences.data.initials);
    }
    // rememberInAccount is guarded by uploadedLocalRef, so re-running it with a stale closure is harmless.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferences.data, preferences.isSuccess]);

  // Latest session for history callbacks, which outlive the render that recorded them.
  const sessionRef = useRef<SigningSession | null>(null);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const document = session?.documents[0];
  // Fields as the UI should treat them: an unchecked checkbox is not filled.
  const fields = useMemo(() => (session?.fields ?? []).map(normalizeField), [session]);
  const ownFields = useMemo(() => fields.filter((field) => field.recipientId === session?.recipient.id), [fields, session]);
  const remaining = ownFields.filter((field) => field.required && !field.completed).length;

  const selectedField = fields.find((field) => field.id === selectedFieldId) ?? null;

  const clearPlacementTimer = (fieldId: string) => {
    const timer = placementTimers.current.get(fieldId);
    if (timer) {
      window.clearTimeout(timer);
      placementTimers.current.delete(fieldId);
    }
  };

  const dropOverride = (fieldId: string, onlyIf?: Partial<SigningField>) => {
    setFieldOverrides((current) => {
      if (!(fieldId in current) || (onlyIf && current[fieldId] !== onlyIf)) {
        return current;
      }
      const next = { ...current };
      delete next[fieldId];
      return next;
    });
  };

  const flushPlacement = async (fieldId: string) => {
    clearPlacementTimer(fieldId);
    const override = fieldOverridesRef.current[fieldId];
    const placement = completePlacement(override);
    if (!placement) {
      return;
    }
    try {
      const result = await updateSigningFieldPlacement(token, fieldId, placement);
      setSession(result.session);
      // Keep a newer override (the field moved again while this save was in flight).
      dropOverride(fieldId, override);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("loadError"));
    }
  };

  const flushAllPlacements = async () => {
    const pending = Object.keys(fieldOverridesRef.current);
    for (const fieldId of pending) {
      await flushPlacement(fieldId);
    }
  };

  const setPlacementOverride = (fieldId: string, placement: FieldPlacement) => {
    setFieldOverrides((current) => ({
      ...current,
      [fieldId]: { ...current[fieldId], ...placement },
    }));
    clearPlacementTimer(fieldId);
    const timer = window.setTimeout(() => {
      void flushPlacement(fieldId);
    }, 350);
    placementTimers.current.set(fieldId, timer);
  };

  const schedulePlacement = (fieldId: string, placement: FieldPlacement) => {
    if (!gestureStart.current.has(fieldId)) {
      const field = session?.fields.find((item) => item.id === fieldId);
      if (field) {
        gestureStart.current.set(fieldId, placementOf(field, fieldOverridesRef.current[fieldId]));
      }
    }
    setPlacementOverride(fieldId, placement);
  };

  const applyPlacement = async (fieldId: string, placement: FieldPlacement) => {
    const liveId = history.resolveId(fieldId);
    clearPlacementTimer(liveId);
    dropOverride(liveId);
    const result = await updateSigningFieldPlacement(token, liveId, placement);
    setSession(result.session);
    revealField(liveId);
  };

  const recordPlacement = (fieldId: string, before: FieldPlacement, after: FieldPlacement, mergeKey?: string) => {
    if (samePlacement(before, after)) {
      return;
    }
    history.record({
      label: "Move field",
      mergeKey,
      undo: () => applyPlacement(fieldId, before),
      redo: () => applyPlacement(fieldId, after),
    });
  };

  const commitPlacement = (fieldId: string) => {
    const before = gestureStart.current.get(fieldId);
    gestureStart.current.delete(fieldId);
    const after = completePlacement(fieldOverridesRef.current[fieldId]);
    if (before && after) {
      recordPlacement(fieldId, before, after);
    }
    void flushPlacement(fieldId);
  };

  const nudgeField = (field: SigningField, dx: number, dy: number) => {
    const before = placementOf(field, fieldOverridesRef.current[field.id]);
    const after = { page: before.page, ...clampPlacement(before.x + dx, before.y + dy, before.width, before.height) };
    setPlacementOverride(field.id, after);
    recordPlacement(field.id, before, after, `nudge:${field.id}`);
  };

  // Saves a value with no history entry (used by undo/redo and by fill).
  const saveValue = async (fieldId: string, value: unknown) => {
    const liveId = history.resolveId(fieldId);
    const result = await saveSigningField(token, liveId, value);
    setSession(result.session);
    revealField(liveId);
    setSelectedFieldId(liveId);
  };

  // Puts a field back to empty. The API cannot clear a value, so in layout mode
  // (where the signer owns the field) it is re-created empty in the same place.
  const resetField = async (fieldId: string) => {
    const liveId = history.resolveId(fieldId);
    const field = sessionRef.current?.fields.find((item) => item.id === liveId);
    if (!field) return;
    const result = await deleteSigningField(token, liveId);
    setSession(result.session);
    const created = await createSigningField(token, {
      documentId: field.documentId,
      type: field.type,
      page: field.page,
      x: field.x,
      y: field.y,
      width: field.width,
      height: field.height,
      label: field.label ?? SIGNING_FIELD_LABELS[field.type],
    });
    setSession(created.session);
    history.remapId(fieldId, created.field.id);
    setSelectedFieldId(created.field.id);
    revealField(created.field.id);
  };

  const fill = async (field: SigningField, value: unknown) => {
    const current = sessionRef.current?.fields.find((item) => item.id === field.id) ?? field;
    const before = current.completed && current.value !== undefined && current.value !== null ? current.value : null;
    const canReset = layoutMode && current.type !== "dropdown" && current.type !== "radio";
    const label = `fill ${(current.label ?? SIGNING_FIELD_LABELS[current.type]).toLowerCase()}`;
    setBusy(true);
    setError(null);
    try {
      const override = fieldOverridesRef.current[field.id];
      const placement =
        override?.page && override.x !== undefined && override.y !== undefined && override.width !== undefined && override.height !== undefined
          ? { page: override.page, x: override.x, y: override.y, width: override.width, height: override.height }
          : undefined;
      if (placement) {
        await flushPlacement(field.id);
      }
      const result = await saveSigningField(token, field.id, value, placement);
      setSession(result.session);
      setFieldOverrides((current) => {
        const next = { ...current };
        delete next[field.id];
        return next;
      });
      setSelectedFieldId(field.id);
      if (before !== null) {
        history.record({ label, undo: () => saveValue(field.id, before), redo: () => saveValue(field.id, value) });
      } else if (canReset) {
        history.record({ label, undo: () => resetField(field.id), redo: () => saveValue(field.id, value) });
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("loadError"));
    } finally {
      setBusy(false);
    }
  };

  const applySignature = async (value: Appearance, field: SigningField) => {
    const kind = field.type === "initials" ? "initials" : "signature";
    const saved = readSaved(kind);
    const next = saved?.items ? { ...value, items: saved.items } : value;
    if (kind === "signature") {
      setAdopted(next);
    }
    writeSaved(kind, next);
    void rememberInAccount(kind, next);
    setPickerOpen(false);
    setPickerTarget(null);
    setSelectedFieldId(field.id);
    await fill(field, { text: next.text, image: next.image });
  };

  type NewFieldInput = Parameters<typeof createSigningField>[1];

  const createRemote = async (input: NewFieldInput) => {
    const result = await createSigningField(token, input);
    setSession(result.session);
    revealField(result.field.id);
    return result.field;
  };

  const deleteRemote = async (fieldId: string) => {
    clearPlacementTimer(fieldId);
    gestureStart.current.delete(fieldId);
    dropOverride(fieldId);
    const result = await deleteSigningField(token, fieldId);
    setSession(result.session);
    setSelectedFieldId((current) => (current === fieldId ? null : current));
  };

  const addField = async (type: SigningField["type"], placement: FieldPlacement) => {
    if (!document || !session) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const input: NewFieldInput = {
        documentId: document.id,
        type,
        page: placement.page,
        x: placement.x,
        y: placement.y,
        width: placement.width,
        height: placement.height,
        label: SIGNING_FIELD_LABELS[type],
      };
      const created = await createRemote(input);
      setSelectedFieldId(created.id);
      history.record({
        label: `Add ${SIGNING_FIELD_LABELS[type].toLowerCase()}`,
        undo: () => deleteRemote(history.resolveId(created.id)),
        redo: async () => {
          const again = await createRemote(input);
          history.remapId(created.id, again.id);
        },
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("loadError"));
    } finally {
      setBusy(false);
    }
  };

  const removeField = async (fieldId: string) => {
    const field = session?.fields.find((item) => item.id === fieldId);
    if (!field) {
      return;
    }
    const placement = placementOf(field, fieldOverridesRef.current[fieldId]);
    const input: NewFieldInput = {
      documentId: field.documentId,
      type: field.type,
      ...placement,
      label: field.label ?? SIGNING_FIELD_LABELS[field.type],
    };
    setBusy(true);
    setError(null);
    try {
      await deleteRemote(fieldId);
      history.record({
        label: `Remove ${(field.label ?? SIGNING_FIELD_LABELS[field.type]).toLowerCase()}`,
        undo: async () => {
          const restored = await createRemote(input);
          history.remapId(fieldId, restored.id);
          if (field.completed && field.value !== undefined && field.value !== null) {
            const filled = await saveSigningField(token, restored.id, field.value);
            setSession(filled.session);
          }
          setSelectedFieldId(restored.id);
        },
        redo: () => deleteRemote(history.resolveId(fieldId)),
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("loadError"));
    } finally {
      setBusy(false);
    }
  };

  const runHistory = (direction: "undo" | "redo") => {
    if (busy) {
      return;
    }
    setError(null);
    void (direction === "undo" ? history.undo() : history.redo());
  };

  // In layout mode the first click selects a field (so it can be moved); a second click fills it.
  const handleFieldClick = (field: SigningField) => {
    if (layoutMode && session && field.recipientId === session.recipient.id && selectedFieldId !== field.id) {
      setSelectedFieldId(field.id);
      return;
    }
    activate(field);
  };

  const openSignaturePicker = (field: SigningField) => {
    const name = fullName || session?.recipient.name || "";
    const current = field.completed ? parseAppearance(field.value)?.text : undefined;
    setDraft(current || (field.type === "initials" ? initialsFromName(name) : name));
    setPickerTarget(field);
    setPickerOpen(true);
  };

  const activate = (field: SigningField) => {
    if (busy || !session || field.recipientId !== session.recipient.id) {
      return;
    }
    setSelectedFieldId(field.id);
    const currentText = field.completed ? parseAppearance(field.value)?.text ?? "" : "";
    switch (field.type) {
      case "checkbox": {
        const checked = (field.value as { checked?: boolean } | null | undefined)?.checked === true;
        void fill(field, { checked: !(field.completed && checked) });
        return;
      }
      case "date":
      case "name":
        if (!field.completed) {
          // One click fills today's date / the signer's name; click again to change it.
          void fill(field, fieldValue(field, fullName || session.recipient.name));
          return;
        }
        setDraft(field.type === "date" ? ((field.value as { iso?: string } | null)?.iso ?? "") : currentText);
        setTextTarget(field);
        return;
      case "signature":
      case "initials":
        openSignaturePicker(field);
        return;
      case "text":
        setDraft(currentText);
        setTextTarget(field);
        return;
      case "dropdown":
      case "radio":
        setChoiceTarget(field);
        return;
      case "attachment":
        setUploadTarget(field);
        uploadInputRef.current?.click();
        return;
    }
  };

  const handleAttachmentUpload = async (field: SigningField, file: File) => {
    setBusy(true);
    setError(null);
    try {
      const result = await uploadSigningFieldFile(token, field.id, file);
      setSession(result.session);
      setUploadTarget(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("loadError"));
    } finally {
      setBusy(false);
    }
  };

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keyHandlerRef.current = (event: KeyboardEvent) => {
      if (!session || pickerOpen || textTarget || choiceTarget || isTypingTarget(event.target)) {
        return;
      }
      if (handleUndoShortcut(event, { undo: () => runHistory("undo"), redo: () => runHistory("redo") })) {
        return;
      }
      if (!layoutMode) {
        return;
      }
      if (event.key === "Escape") {
        if (armedType) {
          setArmedType(null);
        } else {
          setSelectedFieldId(null);
        }
        return;
      }
      const field = fields.find((item) => item.id === selectedFieldId);
      if (!field || field.recipientId !== session.recipient.id || busy) {
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        void removeField(field.id);
        return;
      }
      const step = event.shiftKey ? 2 : 0.5;
      const deltas: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const delta = deltas[event.key];
      if (delta) {
        event.preventDefault();
        nudgeField(field, delta[0], delta[1]);
      }
    };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const pendingScrollRef = useRef<string | null>(null);
  const goToField = (field: SigningField) => {
    pendingScrollRef.current = field.id;
    setSelectedFieldId(field.id);
    setArmedType(null);
    // The field's page may still be rendering, so try a few frames.
    let tries = 0;
    const tryScroll = () => {
      const element = window.document.querySelector<HTMLElement>(`[data-field-id="${field.id}"]`);
      if (element) {
        element.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
        pendingScrollRef.current = null;
      } else if (tries++ < 20 && pendingScrollRef.current === field.id) {
        window.setTimeout(tryScroll, 50);
      }
    };
    window.setTimeout(tryScroll, 0);
  };

  const finish = async () => {
    if (!session) return;
    await flushAllPlacements();
    if (layoutMode && session.recipient.role === "signer" && !ownFields.some((field) => field.type === "signature" && field.completed)) {
      setError("Add and fill at least one signature field before finishing.");
      return;
    }
    setBusy(true);
    try {
      // The completion page shows the legal name the signer typed, which the session doesn't store.
      try {
        if (fullName.trim()) window.sessionStorage.setItem(`yoursign.signed-name:${token}`, fullName.trim());
      } catch {
        // Storage can be unavailable (private mode); the page falls back to the recipient name.
      }
      const completed = await completeSigning(token);
      const redirect = safeRedirect(completed.envelope.redirectUrl);
      if (redirect) {
        // The sender chose where signers land after finishing.
        window.location.assign(redirect);
        return;
      }
      router.push(completedPath(variant, token, session.envelope.id));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("loadError"));
      setBusy(false);
    }
  };

  if (error && !session) {
    return <main className="grid h-full flex-1 place-items-center px-6 text-center font-semibold">{error}</main>;
  }
  if (!session || !document) {
    return (
      <main className="grid h-full flex-1 place-items-center">
        <Loader2 className="size-5 animate-spin" />
      </main>
    );
  }

  const pageCount = Math.max(document.pageCount, renderedPages);
  const documentSrc = signingDocumentPath(token, document.id);
  const byPosition = (a: SigningField, b: SigningField) => a.page - b.page || a.y - b.y || a.x - b.x;
  const guideField = ownFields.filter((field) => field.required && !field.completed).sort(byPosition)[0] ?? null;
  // After the required fields, walk the unfilled optional ones once; Next skips past each.
  const optionalFields = ownFields.filter((field) => !field.required);
  const optionalQueue = guideField ? [] : optionalFields.filter((field) => !field.completed && !visitedOptional.has(field.id)).sort(byPosition);
  const optionalField = optionalQueue[0] ?? null;
  const tagField = guideField ?? optionalField;
  const anyFilled = ownFields.some((field) => field.completed);
  // Fresh self-sign layout: nothing to sign yet, so prompt for a signature field.
  const needsFields = layoutMode && session.recipient.role === "signer" && ownFields.length === 0;
  const guideLabel = guideField ? (anyFilled ? "Next" : "Start") : null;
  const requiredTotal = ownFields.filter((field) => field.required).length;
  const requiredDone = requiredTotal - remaining;
  const progressText = `${requiredDone} of ${requiredTotal} required${optionalFields.length ? ` · ${optionalFields.length} optional` : ""}`;
  const goToOptional = (field: SigningField) => {
    setVisitedOptional((current) => new Set(current).add(field.id));
    goToField(field);
  };
  // Remaining required fields per page, for the thumbnail badges.
  const pageStatus = (pageNumber: number) => {
    const onPage = ownFields.filter((field) => field.page === pageNumber && field.required);
    if (onPage.length === 0) return null;
    const open = onPage.filter((field) => !field.completed).length;
    return open === 0 ? (
      <span className="grid size-4 place-items-center rounded-full bg-emerald-500 text-white shadow" title="All required fields done">
        <Check className="size-2.5" />
      </span>
    ) : (
      <span className="grid h-4 min-w-4 place-items-center rounded-full bg-amber-400 px-1 text-[9px] font-bold text-black shadow" title={`${open} required field${open === 1 ? "" : "s"} left`}>
        {open}
      </span>
    );
  };
  const isApprover = session.recipient.role === "approver";
  const finishLabel = isApprover ? t("finishApprove") : t("finishSubmit");
  const canFinish =
    // Approvers too: any required field assigned to this recipient must be filled before finishing.
    remaining === 0 &&
    (!layoutMode || session.recipient.role !== "signer" || ownFields.some((field) => field.type === "signature" && field.completed));

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-zinc-100 dark:bg-background">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b bg-background px-3 sm:px-5">
        {variant === "workspace" ? (
          <Button asChild size="sm" variant="ghost" className="shrink-0">
            <Link href="/inbox">
              <ArrowLeft className="size-4" />
              Inbox
            </Link>
          </Button>
        ) : null}
        {session.organizationBrand.logoDataUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={session.organizationBrand.logoDataUrl} alt={session.organizationName} className="h-7 max-w-[120px] shrink-0 object-contain" />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{session.envelope.title}</p>
          <p className="truncate text-[11px] text-muted-foreground">
            {needsFields
              ? "Add a signature field to start"
              : isApprover && requiredTotal === 0 && optionalFields.length === 0
              ? t("approvalProgress")
              : progressText}
          </p>
        </div>
        {layoutMode || history.canUndo || history.canRedo ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              className="size-8"
              disabled={busy || !history.canUndo}
              onClick={() => runHistory("undo")}
              aria-label="Undo"
              title={history.undoLabel ? `Undo ${history.undoLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"}
            >
              {history.busy ? <Loader2 className="size-4 animate-spin" /> : <Undo2 className="size-4" />}
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="size-8"
              disabled={busy || !history.canRedo}
              onClick={() => runHistory("redo")}
              aria-label="Redo"
              title={history.redoLabel ? `Redo ${history.redoLabel} (Ctrl+Shift+Z)` : "Redo (Ctrl+Shift+Z)"}
            >
              <Redo2 className="size-4" />
            </Button>
          </div>
        ) : null}
        <Button
          size="sm"
          className="shrink-0 rounded-full bg-amber-400 px-4 font-semibold text-black shadow-sm hover:bg-amber-300"
          onClick={() =>
            needsFields ? setArmedType("signature") : guideField ? (selectedFieldId === guideField.id ? activate(guideField) : goToField(guideField)) : optionalField ? goToOptional(optionalField) : void finish()
          }
          disabled={busy}
          title={
            needsFields
              ? "Pick where your signature goes"
              : guideField
                ? `Go to ${guideField.label ?? SIGNING_FIELD_LABELS[guideField.type]}`
                : optionalField
                  ? `Optional: ${optionalField.label ?? SIGNING_FIELD_LABELS[optionalField.type]}. Click again to skip to the next one.`
                  : undefined
          }
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : null}
          {needsFields ? "Add signature" : (guideLabel ?? (optionalField ? `Review optional (${optionalQueue.length})` : finishLabel))}
          {guideField || optionalField || needsFields ? <ArrowRight className="size-4 rtl:rotate-180" /> : null}
        </Button>
      </header>
      {error ? <p className="shrink-0 bg-destructive/5 px-4 py-2 text-xs text-destructive">{error}</p> : null}
      <input
        ref={uploadInputRef}
        type="file"
        className="hidden"
        accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.doc,.docx"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file && uploadTarget) {
            void handleAttachmentUpload(uploadTarget, file);
          }
        }}
      />

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {pageCount > 1 ? (
          <nav aria-label="Pages" className="hidden w-[128px] shrink-0 overflow-y-auto border-e bg-background/70 py-4 lg:block">
            <PdfThumbnails
              src={documentSrc}
              currentPage={page}
              onSelect={(target) => pagesRef.current?.scrollToPage(target)}
              badge={pageStatus}
            />
          </nav>
        ) : null}
        <section ref={setPageAreaRef} className="relative min-h-0 flex-1 overflow-auto">
          {/* Zero-height sticky holder: page controls float in the corner without pushing or covering the page top. */}
          <div className="pointer-events-none sticky top-3 z-30 flex h-0 justify-end px-3">
            <div className="pointer-events-auto flex flex-col items-end gap-2">
              <PdfPager page={page} pageCount={pageCount} onChange={(target) => pagesRef.current?.scrollToPage(target)} />
              {layoutMode && armedType ? (
                <div className="flex items-center gap-2 rounded-full border border-primary/40 bg-background/95 px-3 py-1 text-xs font-medium shadow-sm">
                  <span>
                    Click on the page to place <strong>{SIGNING_FIELD_LABELS[armedType]}</strong> · Shift+click to place more · Esc to cancel
                  </span>
                  <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setArmedType(null)}>
                    Cancel
                  </button>
                </div>
              ) : null}
            </div>
          </div>
          <div className="flex justify-center-safe px-3 pb-10 pt-12 sm:px-4 lg:pt-4">
            <PdfPages
              ref={pagesRef}
              src={documentSrc}
              width={pageWidth}
              scrollRoot={pageArea}
              onDocumentLoad={({ pageCount: count }) => setRenderedPages(count)}
              onPageInView={(inView) => {
                pageRef.current = inView;
                setPageInView(inView);
              }}
              renderOverlay={(pageNumber) => (
                <>
                  <SigningOverlaySurface onBackgroundClick={() => setSelectedFieldId(null)}>
                    {fields
                      .filter((field) => displayField(field, fieldOverrides[field.id]).page === pageNumber)
                      .map((field) => {
                        const shown = displayField(field, fieldOverrides[field.id]);
                        const isSelected = selectedFieldId === field.id;
                        const isOwn = field.recipientId === session.recipient.id;
                        return (
                          <SigningFieldOverlay
                            key={field.id}
                            fieldId={field.id}
                            busy={busy}
                            // Only a self-signer laying out their own document may move fields; others fill them where the sender put them.
                            movable={layoutMode && isSelected && isOwn}
                            readOnly={!isOwn}
                            field={shown}
                            selected={isSelected}
                            appearance={parseAppearance(field.value)}
                            onActivate={() => handleFieldClick(field)}
                            onPlacementChange={(placement) => schedulePlacement(field.id, placement)}
                            onPlacementCommit={() => commitPlacement(field.id)}
                            onRemove={layoutMode && isOwn ? () => void removeField(field.id) : undefined}
                          />
                        );
                      })}
                    {tagField && tagField.page === pageNumber && !armedType ? (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          if (tagField === optionalField) setVisitedOptional((current) => new Set(current).add(tagField.id));
                          goToField(tagField);
                          activate(tagField);
                        }}
                        className={cn(
                          "absolute z-40 flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-bold text-black shadow-md transition",
                          tagField === guideField ? "bg-amber-400 hover:bg-amber-300" : "bg-sky-300 hover:bg-sky-200",
                          tagField.x + tagField.width < 80 ? "-translate-y-1/2" : "-translate-y-full",
                        )}
                        // Sit to the right of the field (pointing back at it) so the document's own label
                        // on the left stays readable; near the right edge, sit just above the field instead.
                        style={
                          tagField.x + tagField.width < 80
                            ? { top: `${tagField.y + tagField.height / 2}%`, left: `${tagField.x + tagField.width + 0.8}%` }
                            : { top: `${Math.max(0, tagField.y - 0.4)}%`, left: `${tagField.x}%` }
                        }
                      >
                        <ArrowRight className="size-3 rotate-180 rtl:rotate-0" />
                        {tagField === optionalField ? "Optional" : tagField.type === "signature" || tagField.type === "initials" ? "Sign" : "Fill"}
                      </button>
                    ) : null}
                  </SigningOverlaySurface>
                  {layoutMode && armedType ? (
                    <FieldPlacementLayer
                      size={SIGNING_FIELD_SIZES[armedType]}
                      label={SIGNING_FIELD_LABELS[armedType]}
                      onPlace={(placement, { keepPlacing }) => {
                        const type = armedType;
                        if (!keepPlacing) {
                          setArmedType(null);
                        }
                        void addField(type, { ...placement, page: pageNumber });
                      }}
                      onCancel={() => setArmedType(null)}
                    />
                  ) : null}
                </>
              )}
            />
          </div>
        </section>

        <aside className="flex max-h-[46vh] shrink-0 flex-col border-t bg-background lg:max-h-none lg:w-[360px] lg:border-s lg:border-t-0">
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
            <div>
              <Label htmlFor="signing-full-name">{t("fullNameLabel")}</Label>
              <Input
                id="signing-full-name"
                className="mt-2"
                value={fullName}
                onChange={(event) => setFullName(event.target.value)}
              />
            </div>

            {layoutMode ? (
              <SigningFieldPalette busy={busy} armedType={armedType} onArm={setArmedType} />
            ) : null}

            {selectedField ? (
              <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
                <p className="text-sm font-semibold">{selectedField.label ?? selectedField.type}</p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  {layoutMode
                    ? "Drag to move, use the corner handle to resize, click again to fill or change it. Arrow keys nudge, Delete removes, Ctrl+Z undoes."
                    : "Click a field to fill it, or click a filled field to change it."}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {selectedField.recipientId === session.recipient.id ? (
                    <Button size="sm" disabled={busy} onClick={() => activate(selectedField)}>
                      {selectedField.type === "signature" || selectedField.type === "initials"
                        ? `${selectedField.completed ? "Change" : "Choose"} ${selectedField.type === "initials" ? "initials" : "signature"}`
                        : selectedField.type === "checkbox"
                          ? selectedField.completed && (selectedField.value as { checked?: boolean } | null)?.checked
                            ? "Uncheck"
                            : "Check"
                          : selectedField.completed
                            ? "Edit value"
                            : "Fill"}
                    </Button>
                  ) : null}
                  {layoutMode ? (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void removeField(selectedField.id)}>
                      <Trash2 className="size-4" />
                      Remove
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="rounded-xl border border-dashed px-3 py-2 text-xs text-muted-foreground">
                {layoutMode
                  ? "Click a field to select it, drag to move, click again to fill."
                  : "Click a field on the document to select it, then drag or resize."}
              </p>
            )}

            {ownFields.some((field) => field.type === "signature" || field.type === "initials") ? (
              <div>
                <Label>Signature library</Label>
                <button
                  type="button"
                  className={cn("mt-2 flex aspect-[3/1] w-full items-center justify-center overflow-hidden rounded-lg border text-zinc-800", CHECKERBOARD_CLASS)}
                  onClick={() => {
                    setPickerTarget(null);
                    setDraft(fullName || session.recipient.name);
                    setPickerOpen(true);
                  }}
                >
                  {adopted?.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img alt="" src={adopted.image} className="h-full w-full object-contain p-2" />
                  ) : adopted?.text ? (
                    <span className="font-[cursive] text-2xl">{adopted.text}</span>
                  ) : (
                    <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                      <PenLine className="size-4" />
                      {t("clickToSign")}
                    </span>
                  )}
                </button>
                <p className="mt-2 text-xs text-muted-foreground">Click a field on the document or choose a saved style here.</p>
              </div>
            ) : null}

            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {remaining} remaining
              </p>
              <div className="mt-2 space-y-1.5">
                {[...ownFields].sort(byPosition).map((field) => (
                  <button
                    key={field.id}
                    type="button"
                    onClick={() => activate(field)}
                    className={cn(
                      "flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-sm",
                      field.completed ? "border-emerald-200 bg-emerald-50 text-emerald-900" : selectedFieldId === field.id ? "border-primary bg-primary/5" : "hover:bg-muted",
                    )}
                  >
                    <span className="truncate">{field.label ?? field.type}</span>
                    {field.completed ? <Check className="size-3.5" /> : null}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="border-t p-4">
            <Button className="w-full" size="lg" disabled={busy || !canFinish} onClick={() => void finish()}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {finishLabel}
            </Button>
            {!session.organizationBrand.hidePlatformBranding ? (
              <p className="mt-2 text-center text-[10px] text-muted-foreground">Powered by Secure Sign</p>
            ) : null}
          </div>
        </aside>
      </div>

      <SignaturePickerDialog
        busy={busy}
        draft={draft}
        initials={pickerTarget?.type === "initials"}
        saved={readSaved(pickerTarget?.type === "initials" ? "initials" : "signature")}
        open={pickerOpen}
        onChangeDraft={setDraft}
        onOpenChange={(open) => {
          setPickerOpen(open);
          if (!open) {
            setPickerTarget(null);
          }
        }}
        onPick={(value) => {
          if (pickerTarget) {
            void applySignature(value, pickerTarget);
            return;
          }
          const next = { ...value, items: readSaved("signature")?.items };
          setAdopted(next);
          writeSaved("signature", next);
          void rememberInAccount("signature", next);
          setPickerOpen(false);
        }}
      />

      <Dialog open={Boolean(textTarget)} onOpenChange={(open) => !open && setTextTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{textTarget?.label ?? t("clickToFill")}</DialogTitle>
          </DialogHeader>
          {textTarget?.type === "date" ? (
            <div className="relative">
              <CalendarDays className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input type="date" className="pl-9" value={draft} onChange={(event) => setDraft(event.target.value)} />
            </div>
          ) : (
            <Input
              autoFocus
              value={draft}
              placeholder={textTarget?.type === "name" ? "Full name" : "Type here"}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && draft.trim() && textTarget) {
                  const field = textTarget;
                  setTextTarget(null);
                  void fill(field, { text: draft.trim() });
                }
              }}
            />
          )}
          <DialogFooter>
            <Button
              disabled={busy || !draft.trim()}
              onClick={() => {
                if (!textTarget) return;
                const field = textTarget;
                setTextTarget(null);
                if (field.type === "date") {
                  const iso = draft.trim();
                  void fill(field, dateValue(iso));
                  return;
                }
                void fill(field, { text: draft.trim() });
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(choiceTarget)} onOpenChange={(open) => !open && setChoiceTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{choiceTarget?.label ?? t("clickToFill")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            {(choiceTarget?.options ?? []).map((option) => (
              <button
                key={option}
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!choiceTarget) return;
                  const field = choiceTarget;
                  setChoiceTarget(null);
                  void fill(field, { text: option });
                }}
                className={cn(
                  "flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left text-sm transition hover:border-primary hover:bg-primary/5",
                  choiceTarget?.completed && parseAppearance(choiceTarget.value)?.text === option && "border-primary bg-primary/5 font-semibold",
                )}
              >
                {option}
                {choiceTarget?.completed && parseAppearance(choiceTarget.value)?.text === option ? <Check className="size-4 text-primary" /> : null}
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SignaturePickerDialog({
  open,
  busy,
  draft,
  initials,
  saved,
  onOpenChange,
  onChangeDraft,
  onPick,
}: {
  open: boolean;
  busy: boolean;
  draft: string;
  initials: boolean;
  saved: Appearance | null;
  onOpenChange: (open: boolean) => void;
  onChangeDraft: (value: string) => void;
  onPick: (value: Appearance) => void;
}) {
  const t = useTranslations("RecipientSigning");
  const padRef = useRef<SignaturePadHandle | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<"saved" | "type" | "draw" | "upload">("saved");
  const [hasStroke, setHasStroke] = useState(false);
  const [fontId, setFontId] = useState("dancing");
  const [inkId, setInkId] = useState<"black" | "blue">("black");
  const [rendering, setRendering] = useState(false);
  const ink = signatureInkById(inkId);
  const savedChoices = saved?.items?.length ? saved.items : saved ? [saved] : [];

  useEffect(() => {
    if (open) {
      setTab(savedChoices.length ? "saved" : "type");
      setHasStroke(false);
    }
  }, [open, savedChoices.length]);

  const normalizeUpload = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const image = new window.Image();
      image.onload = () => {
        const scale = Math.min(1, 1000 / image.naturalWidth, 320 / image.naturalHeight);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext("2d");
        if (!context) {
          reject(new Error("Canvas unavailable"));
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        for (let i = 0; i < pixels.data.length; i += 4) {
          const r = pixels.data[i];
          const g = pixels.data[i + 1];
          const b = pixels.data[i + 2];
          if (r > 245 && g > 245 && b > 245) {
            pixels.data[i + 3] = 0;
          }
        }
        context.putImageData(pixels, 0, 0);
        resolve(trimTransparentCanvas(canvas).toDataURL("image/png"));
        URL.revokeObjectURL(image.src);
      };
      image.onerror = reject;
      image.src = URL.createObjectURL(file);
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{initials ? "Choose initials" : t("adoptModalTitle")}</DialogTitle>
          <DialogDescription>{initials ? "Pick saved initials or create a new set." : t("adoptModalDesc")}</DialogDescription>
        </DialogHeader>

        <div className="flex gap-1 rounded-xl border bg-muted p-1 text-xs font-semibold">
          {savedChoices.length ? (
            <button type="button" className={cn("flex-1 rounded-lg px-3 py-1.5", tab === "saved" ? "bg-background shadow-xs" : "text-muted-foreground")} onClick={() => setTab("saved")}>
              Saved
            </button>
          ) : null}
          <button type="button" className={cn("flex-1 rounded-lg px-3 py-1.5", tab === "type" ? "bg-background shadow-xs" : "text-muted-foreground")} onClick={() => setTab("type")}>
            {t("tabType")}
          </button>
          <button type="button" className={cn("flex-1 rounded-lg px-3 py-1.5", tab === "draw" ? "bg-background shadow-xs" : "text-muted-foreground")} onClick={() => setTab("draw")}>
            {t("tabDraw")}
          </button>
          <button type="button" className={cn("flex-1 rounded-lg px-3 py-1.5", tab === "upload" ? "bg-background shadow-xs" : "text-muted-foreground")} onClick={() => setTab("upload")}>
            Upload
          </button>
        </div>

        {tab === "saved" ? (
          <div className="grid max-h-72 grid-cols-2 gap-2 overflow-y-auto">
            {savedChoices.map((item, index) => (
              <button
                key={item.id ?? `${item.text}-${index}`}
                type="button"
                onClick={() => onPick(item)}
                className={cn("rounded-xl border bg-white p-3 text-left transition hover:border-primary hover:ring-2 hover:ring-primary/15", CHECKERBOARD_CLASS)}
              >
                <span className="flex h-16 items-center justify-center overflow-hidden">
                  {item.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img alt={item.name ?? "Saved appearance"} src={item.image} className="h-full w-full object-contain" />
                  ) : (
                    <span className={cn("text-2xl text-zinc-900", item.font ? signatureFontById(item.font).font.className : "font-[cursive]")}>{item.text}</span>
                  )}
                </span>
                <span className="mt-2 flex items-center justify-between gap-2 text-xs font-semibold text-zinc-800">
                  <span className="truncate">{item.name || (initials ? "My initials" : "My signature")}</span>
                  <span className="shrink-0 capitalize text-zinc-500">{item.source || "saved"}</span>
                </span>
              </button>
            ))}
          </div>
        ) : null}

        {tab !== "saved" ? (
          <div className="space-y-3">
            <Input
              value={draft}
              onChange={(event) => onChangeDraft(event.target.value)}
              placeholder={initials ? t("initialsLabel") : t("fullNameLabel")}
            />
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex gap-2">
                {SIGNATURE_INK_COLORS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-label={item.label}
                    onClick={() => setInkId(item.id)}
                    className={cn("size-7 rounded-full border-2", inkId === item.id ? "border-primary" : "border-transparent")}
                    style={{ background: item.value }}
                  />
                ))}
              </div>
              {tab === "type" ? <SignatureFontPicker compact value={fontId} onChange={setFontId} /> : null}
            </div>

            {tab === "draw" ? (
              <>
                <div className={cn("overflow-hidden rounded-xl border", CHECKERBOARD_CLASS)}>
                  <SignaturePad handleRef={padRef} color={ink.value} onEmptyChange={(empty) => setHasStroke(!empty)} className="h-36 w-full touch-none bg-transparent" />
                </div>
                <p className="text-xs text-muted-foreground">{t("drawHint")}</p>
              </>
            ) : null}

            {tab === "type" ? (
              <div className={cn("grid h-36 place-items-center rounded-xl border", CHECKERBOARD_CLASS)}>
                <p className={cn("px-4 text-center text-3xl", signatureFontById(fontId).font.className)} style={{ color: ink.value }}>
                  {draft || " "}
                </p>
              </div>
            ) : null}

            {tab === "upload" ? (
              <>
                <input
                  ref={uploadRef}
                  type="file"
                  accept="image/png,image/jpeg"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file || !/image\/(png|jpeg)/.test(file.type)) {
                      return;
                    }
                    void normalizeUpload(file).then((image) => onPick({ text: draft.trim(), image, source: "upload" }));
                  }}
                />
                <button
                  type="button"
                  onClick={() => uploadRef.current?.click()}
                  className="grid min-h-36 w-full place-items-center rounded-xl border-2 border-dashed border-primary/30 bg-primary/3 text-center"
                >
                  <span>
                    <ImageUp className="mx-auto size-8 text-primary" />
                    <span className="mt-2 block text-sm font-semibold">Upload signature image</span>
                    <span className="mt-1 block text-xs text-muted-foreground">PNG or JPG up to 3 MB</span>
                  </span>
                </button>
              </>
            ) : null}
          </div>
        ) : null}

        {tab !== "saved" && tab !== "upload" ? (
          <DialogFooter>
            {tab === "draw" ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  padRef.current?.clear();
                  setHasStroke(false);
                }}
              >
                {t("clear")}
              </Button>
            ) : null}
            <Button
              disabled={busy || rendering || !draft.trim() || (tab === "draw" && !hasStroke)}
              onClick={() => {
                if (tab === "type") {
                  setRendering(true);
                  void renderTypedSignaturePng({ text: draft.trim(), fontId, color: ink.value, fontSize: initials ? 64 : 72 })
                    .then((image) => onPick({ text: draft.trim(), image, source: "type", font: fontId, color: ink.value }))
                    .catch(() => onPick({ text: draft.trim() }))
                    .finally(() => setRendering(false));
                  return;
                }
                const image = padRef.current?.toDataURL();
                if (!image) {
                  return;
                }
                onPick({ text: draft.trim(), image, source: "draw", color: ink.value });
              }}
            >
              {rendering ? <Loader2 className="size-4 animate-spin" /> : null}
              Use this {initials ? "initials" : "signature"}
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function safeRedirect(value?: string) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}
