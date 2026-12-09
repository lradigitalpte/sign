"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  ArrowLeft,
  ArrowRight,
  Calendar,
  CheckSquare,
  Copy,
  Download,
  Eye,
  FileCheck2,
  CopyPlus,
  FilePenLine,
  FileSignature,
  FileText,
  HelpCircle,
  Layers,
  ListChecks,
  ListTree,
  Loader2,
  Minus,
  Paperclip,
  PenTool,
  MoreHorizontal,
  MousePointerClick,
  Plus,
  Redo2,
  Send,
  Settings,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  User,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useMemo, useRef, useState } from "react";

import { AttachmentsDialog } from "@/components/envelopes/attachments-dialog";
import { DocumentSettingsDialog } from "@/components/envelopes/document-settings-dialog";
import { getPdfPageText, PdfPages, type PdfPagesHandle, PdfThumbnails, suggestFieldLabel, type PdfTextItem } from "@/components/shared/pdf-document";
import { PdfPager } from "@/components/shared/pdf-page";
import { FieldPlacementLayer } from "@/components/signing/field-placement-layer";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  useEnvelope,
  useEnvelopeAttachments,
  useEnvelopeDocuments,
  useEnvelopeFields,
  useEnvelopeRecipients,
  useMe,
  usePlatformToken,
} from "@/hooks/use-envelope-api";
import { handleUndoShortcut, isTypingTarget, useUndoHistory } from "@/hooks/use-undo-history";
import {
  ApiError,
  createEnvelopeField,
  deleteEnvelope,
  deleteEnvelopeDocument,
  deleteEnvelopeField,
  documentFilePath,
  duplicateEnvelope,
  platformApiUrl,
  recipientPalette,
  saveEnvelopeAsTemplate,
  updateEnvelopeField,
  type EnvelopeField,
  type EnvelopeRecipient,
} from "@/lib/platform-api";
import { workspaceHeaders } from "@/lib/active-workspace";
import { isSoloSelfSign, openWorkspaceSigningSession } from "@/lib/self-sign-flow";
import { cn } from "@/lib/utils";

type FieldType = EnvelopeField["type"];
type FieldPatch = Partial<Pick<EnvelopeField, "recipientId" | "page" | "x" | "y" | "width" | "height" | "label" | "required" | "options">>;
type FieldSnapshot = Omit<EnvelopeField, "id" | "createdAt" | "updatedAt">;

function snapshotOf(field: EnvelopeField): FieldSnapshot {
  return {
    documentId: field.documentId,
    recipientId: field.recipientId,
    type: field.type,
    page: field.page,
    x: field.x,
    y: field.y,
    width: field.width,
    height: field.height,
    label: field.label,
    required: field.required,
    options: field.options,
  };
}

function pickPatch(field: EnvelopeField, keys: Array<keyof FieldPatch>): FieldPatch {
  return Object.fromEntries(keys.map((key) => [key, field[key]])) as FieldPatch;
}

const defaultSizes: Record<FieldType, { width: number; height: number }> = {
  // Percent of the page. Heights are about one line of form text on a Letter/A4 page.
  signature: { width: 24, height: 4.5 },
  initials: { width: 10, height: 4 },
  name: { width: 24, height: 2.4 },
  date: { width: 16, height: 2.4 },
  text: { width: 24, height: 2.4 },
  checkbox: { width: 2.6, height: 2 },
  attachment: { width: 24, height: 4 },
  dropdown: { width: 22, height: 2.4 },
  radio: { width: 26, height: 2.4 },
};

const DEFAULT_CHOICE_OPTIONS = ["Option 1", "Option 2"];

function roundCoord(value: number) {
  return Math.round(value * 100) / 100;
}

function clampPlacement(x: number, y: number, width: number, height: number) {
  const nextWidth = Math.min(100, Math.max(1.5, roundCoord(width)));
  const nextHeight = Math.min(100, Math.max(1.5, roundCoord(height)));
  return {
    x: Math.max(0, Math.min(roundCoord(100 - nextWidth), roundCoord(x))),
    y: Math.max(0, Math.min(roundCoord(100 - nextHeight), roundCoord(y))),
    width: nextWidth,
    height: nextHeight,
  };
}

function recipientStyle(index: number) {
  return recipientPalette[index % recipientPalette.length];
}

type EditorTab = "fields" | "preview";

export default function FieldEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useTranslations("FieldEditor");
  const router = useRouter();
  const queryClient = useQueryClient();
  const { getAccessToken } = usePlatformToken();

  const envelopeQuery = useEnvelope(id);
  const documentsQuery = useEnvelopeDocuments(id);
  const recipientsQuery = useEnvelopeRecipients(id);
  const fieldsQuery = useEnvelopeFields(id);
  const attachmentsQuery = useEnvelopeAttachments(id);
  const me = useMe().data?.user;

  const [activeTab, setActiveTab] = useState<EditorTab>("fields");
  const [activeRecipientId, setActiveRecipientId] = useState<string | null>(null);
  const [fields, setFields] = useState<EnvelopeField[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([]);
  const [marqueeRect, setMarqueeRect] = useState<{ page: number; left: number; top: number; width: number; height: number } | null>(null);
  const marqueeStateRef = useRef<{ startX: number; startY: number; rect: DOMRect; additive: boolean } | null>(null);
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoomLevel, setZoomLevel] = useState(100);
  const [renderedPages, setRenderedPages] = useState(1);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selfParam] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("self") === "1");

  // Modals
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isAttachmentsOpen, setIsAttachmentsOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isSaveTemplateOpen, setIsSaveTemplateOpen] = useState(false);

  const [placingType, setPlacingType] = useState<FieldType | null>(null);
  const history = useUndoHistory({
    onError: (caught) => setError(caught instanceof ApiError ? caught.message : t("saveError")),
  });
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const canvasRef = useRef<HTMLElement | null>(null);
  // The scrolling canvas, held in state so the stacked pages can observe it once it mounts.
  const [canvasEl, setCanvasEl] = useState<HTMLElement | null>(null);
  const pagesRef = useRef<PdfPagesHandle>(null);
  const pageTextCache = useRef(new Map<string, Promise<PdfTextItem[]>>());
  // Fields whose label was read off the document (shown as a hint until the user edits it).
  const [documentLabeledIds, setDocumentLabeledIds] = useState<Set<string>>(() => new Set());

  const pendingPatches = useRef(new Map<string, FieldPatch>());
  const patchTimers = useRef(new Map<string, number>());
  const inFlightSaves = useRef(new Set<Promise<unknown>>());
  const flushAllRef = useRef<() => Promise<void>>(async () => {});
  const justDraggedRef = useRef(false);

  const envelope = envelopeQuery.data;
  const documents = documentsQuery.data ?? [];
  const recipients = recipientsQuery.data ?? [];
  const attachments = attachmentsQuery.data ?? [];
  const selfFlow = selfParam || isSoloSelfSign(recipients, me?.email);

  const selectedDocument = useMemo(
    () => documents.find((document) => document.id === activeDocumentId) ?? documents[0],
    [activeDocumentId, documents],
  );
  const pageCount = Math.max(1, selectedDocument?.pageCount ?? 1, renderedPages);
  const isDraft = envelope?.status === "draft";

  useEffect(() => {
    if (fieldsQuery.data && !hydrated) {
      setFields(fieldsQuery.data);
      setHydrated(true);
    }
  }, [fieldsQuery.data, hydrated]);

  useEffect(() => {
    if (recipients.length === 0) {
      return;
    }
    setActiveRecipientId((current) => current ?? recipients.find((recipient) => recipient.role === "signer")?.id ?? recipients[0].id);
  }, [recipients]);

  useEffect(() => {
    const timers = patchTimers.current;
    const flushOnExit = flushAllRef;
    return () => {
      // Leaving the editor: send queued edits instead of dropping them.
      void flushOnExit.current().catch(() => undefined);
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
    };
  }, []);

  useEffect(() => {
    const warnIfUnsaved = (event: BeforeUnloadEvent) => {
      if (pendingPatches.current.size > 0 || inFlightSaves.current.size > 0) {
        event.preventDefault();
      }
    };
    window.addEventListener("beforeunload", warnIfUnsaved);
    return () => window.removeEventListener("beforeunload", warnIfUnsaved);
  }, []);


  const activeRecipient = recipients.find((recipient) => recipient.id === activeRecipientId) ?? recipients[0];
  const selectedField = fields.find((field) => field.id === selectedFieldId) ?? null;

  const fieldTypes = [
    { type: "signature" as const, label: t("fieldSignature"), icon: FileSignature },
    { type: "initials" as const, label: t("fieldInitials"), icon: PenTool },
    { type: "name" as const, label: t("fieldName"), icon: User },
    { type: "date" as const, label: t("fieldDate"), icon: Calendar },
    { type: "text" as const, label: t("fieldText"), icon: Type },
    { type: "checkbox" as const, label: t("fieldCheckbox"), icon: CheckSquare },
    { type: "attachment" as const, label: t("fieldAttachment"), icon: Paperclip },
    { type: "dropdown" as const, label: t("fieldDropdown"), icon: ListTree },
    { type: "radio" as const, label: t("fieldRadio"), icon: ListChecks },
  ];

  const sequentialOrder = useMemo(() => new Set(recipients.map((recipient) => recipient.signingOrder)).size > 1, [recipients]);

  const requireToken = async () => {
    const token = await getAccessToken();
    if (!token) {
      throw new Error(t("loadError"));
    }
    return token;
  };

  const flushField = async (fieldId: string) => {
    const timer = patchTimers.current.get(fieldId);
    if (timer) {
      window.clearTimeout(timer);
      patchTimers.current.delete(fieldId);
    }
    const payload = pendingPatches.current.get(fieldId);
    pendingPatches.current.delete(fieldId);
    if (!payload || Object.keys(payload).length === 0) {
      return;
    }
    const save = (async () => {
      const token = await requireToken();
      const updated = await updateEnvelopeField(token, id, fieldId, payload);
      // Keep edits made while this save was in flight; they go out with the next save.
      const stillPending = pendingPatches.current.get(fieldId) ?? {};
      setFields((current) => current.map((field) => (field.id === fieldId ? { ...updated, ...stillPending } : field)));
    })();
    inFlightSaves.current.add(save);
    try {
      await save;
    } catch (caught) {
      // The server did not take the change: reload fields so the page shows what is really saved.
      void fieldsQuery.refetch().then((result) => {
        if (result.data) {
          const serverField = result.data.find((field) => field.id === fieldId);
          setFields((current) => current.map((field) => (field.id === fieldId && serverField ? serverField : field)));
        }
      });
      throw caught;
    } finally {
      inFlightSaves.current.delete(save);
    }
  };

  const flushAll = async () => {
    await Promise.all([...pendingPatches.current.keys()].map((fieldId) => flushField(fieldId)));
    await Promise.allSettled([...inFlightSaves.current]);
  };

  useEffect(() => {
    flushAllRef.current = flushAll;
  });

  // Saves everything, then navigates; on a failed save it stays and shows the error.
  const leaveTo = async (href: string) => {
    try {
      await flushAll();
      router.push(href);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : t("saveError"));
    }
  };

  const schedulePatch = (fieldId: string, updates: FieldPatch) => {
    const current = pendingPatches.current.get(fieldId) ?? {};
    pendingPatches.current.set(fieldId, { ...current, ...updates });
    const existing = patchTimers.current.get(fieldId);
    if (existing) {
      window.clearTimeout(existing);
    }
    const timer = window.setTimeout(() => {
      void flushField(fieldId).catch((caught) => {
        setError(caught instanceof ApiError ? caught.message : t("saveError"));
      });
    }, 400);
    patchTimers.current.set(fieldId, timer);
  };

  const cancelPendingPatch = (fieldId: string) => {
    const timer = patchTimers.current.get(fieldId);
    if (timer) {
      window.clearTimeout(timer);
      patchTimers.current.delete(fieldId);
    }
    pendingPatches.current.delete(fieldId);
  };

  const refreshFieldQueries = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["envelope-fields", id] }),
      queryClient.invalidateQueries({ queryKey: ["envelope-review", id] }),
    ]);

  const createFieldRemote = async (snapshot: FieldSnapshot) => {
    const token = await requireToken();
    const created = await createEnvelopeField(token, id, {
      ...snapshot,
      ...clampPlacement(snapshot.x, snapshot.y, snapshot.width, snapshot.height),
      label: snapshot.label ?? "",
      options: snapshot.type === "dropdown" || snapshot.type === "radio" ? (snapshot.options?.length ? snapshot.options : DEFAULT_CHOICE_OPTIONS) : undefined,
    });
    setFields((current) => [...current, created]);
    return created;
  };

  const deleteFieldsRemote = async (fieldIds: string[]) => {
    if (fieldIds.length === 0) return;
    const token = await requireToken();
    fieldIds.forEach(cancelPendingPatch);
    await Promise.all(fieldIds.map((fieldId) => deleteEnvelopeField(token, id, fieldId)));
    setFields((current) => current.filter((field) => !fieldIds.includes(field.id)));
    setSelectedFieldId((current) => (current && fieldIds.includes(current) ? null : current));
    setMultiSelectedIds((current) => current.filter((fieldId) => !fieldIds.includes(fieldId)));
  };

  // Records that these fields now exist, so undo removes them and redo brings them back.
  const recordCreated = (created: EnvelopeField[], label: string) => {
    const items = created.map((field) => ({ id: field.id, snapshot: snapshotOf(field) }));
    history.record({
      label,
      undo: async () => {
        await deleteFieldsRemote(items.map((item) => history.resolveId(item.id)));
        await refreshFieldQueries();
      },
      redo: async () => {
        for (const item of items) {
          const again = await createFieldRemote(item.snapshot);
          history.remapId(item.id, again.id);
        }
        await refreshFieldQueries();
      },
    });
  };

  const applyPatches = (patches: Map<string, FieldPatch>) => {
    setFields((current) => current.map((field) => (patches.has(field.id) ? { ...field, ...patches.get(field.id) } : field)));
    for (const [fieldId, patch] of patches) {
      schedulePatch(fieldId, patch);
    }
  };

  const resolvePatches = (patches: Map<string, FieldPatch>) =>
    new Map([...patches].map(([fieldId, patch]) => [history.resolveId(fieldId), patch] as const));

  const recordPatches = (label: string, before: Map<string, FieldPatch>, after: Map<string, FieldPatch>, mergeKey?: string) => {
    history.record({
      label,
      mergeKey,
      undo: () => applyPatches(resolvePatches(before)),
      redo: () => applyPatches(resolvePatches(after)),
    });
  };

  // Applies a change to existing fields and makes it undoable.
  const changeFields = (label: string, patches: Map<string, FieldPatch>, mergeKey?: string) => {
    if (!isDraft || patches.size === 0) return;
    const before = new Map<string, FieldPatch>();
    for (const [fieldId, patch] of patches) {
      const field = fields.find((item) => item.id === fieldId);
      if (field) {
        before.set(fieldId, pickPatch(field, Object.keys(patch) as Array<keyof FieldPatch>));
      }
    }
    applyPatches(patches);
    recordPatches(label, before, patches, mergeKey);
  };

  const fieldTypeLabel = (type: FieldType) => fieldTypes.find((field) => field.type === type)?.label ?? type;

  // Names a new field after the text printed next to it ("Home address: ____"), if any.
  const suggestLabelFromDocument = async (page: number, placement: { x: number; y: number; width: number; height: number }) => {
    if (!selectedDocument) return null;
    const key = `${selectedDocument.id}:${page}`;
    let items = pageTextCache.current.get(key);
    if (!items) {
      items = getPdfPageText(documentFilePath(id, selectedDocument.id), page).catch(() => []);
      pageTextCache.current.set(key, items);
    }
    try {
      return suggestFieldLabel(await items, placement);
    } catch {
      return null;
    }
  };

  const persistNewField = async (input: {
    type: FieldType;
    x: number;
    y: number;
    width: number;
    height: number;
    label: string;
    options?: string[];
    recipientId?: string;
    page?: number;
    required?: boolean;
    /** Try to name the field after nearby text on the page; falls back to `label`. */
    autoLabel?: boolean;
  }) => {
    if (!selectedDocument || !activeRecipient || !isDraft) {
      return;
    }
    setIsBusy(true);
    setError(null);
    try {
      const page = input.page ?? currentPage;
      const suggested = input.autoLabel ? await suggestLabelFromDocument(page, input) : null;
      const created = await createFieldRemote({
        documentId: selectedDocument.id,
        recipientId: input.recipientId ?? activeRecipient.id,
        type: input.type,
        page,
        x: input.x,
        y: input.y,
        width: input.width,
        height: input.height,
        label: suggested ?? input.label,
        required: input.required ?? input.type !== "checkbox",
        options: input.options,
      });
      setSelectedFieldId(created.id);
      setMultiSelectedIds([created.id]);
      if (suggested) setDocumentLabeledIds((current) => new Set(current).add(created.id));
      recordCreated([created], `Add ${fieldTypeLabel(input.type)}`);
      await refreshFieldQueries();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : t("saveError"));
    } finally {
      setIsBusy(false);
    }
  };

  const newFieldLabel = (type: FieldType) => fieldTypeLabel(type);

  const handlePlaceField = (type: FieldType, placement: { x: number; y: number; width: number; height: number }, keepPlacing: boolean, page: number) => {
    if (!keepPlacing) {
      setPlacingType(null);
    }
    void persistNewField({ type, ...placement, page, label: newFieldLabel(type), autoLabel: true });
  };

  const handleDocumentDrop = (event: React.DragEvent<HTMLDivElement>, page: number) => {
    event.preventDefault();
    if (!isDraft || activeTab === "preview") {
      return;
    }
    const payload = event.dataTransfer.getData("application/x-yoursign-field");
    if (!payload) {
      return;
    }
    let data: { kind: "new"; type?: FieldType };
    try {
      data = JSON.parse(payload) as { kind: "new"; type?: FieldType };
    } catch {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const pointerX = ((event.clientX - rect.left) / rect.width) * 100;
    const pointerY = ((event.clientY - rect.top) / rect.height) * 100;
    const place = (width: number, height: number) => clampPlacement(pointerX - width / 2, pointerY - height / 2, width, height);

    if (data.kind === "new" && data.type) {
      const size = defaultSizes[data.type];
      setPlacingType(null);
      void persistNewField({ type: data.type, ...place(size.width, size.height), page, label: newFieldLabel(data.type), autoLabel: true });
    }
  };

  const handleUpdateSelectedField = (updates: FieldPatch) => {
    if (!selectedFieldId || !isDraft) {
      return;
    }
    changeFields("Edit field", new Map([[selectedFieldId, updates]]), `edit:${selectedFieldId}:${Object.keys(updates).join(",")}`);
  };

  const handleDeleteFields = async (fieldIds: string[]) => {
    if (!isDraft || fieldIds.length === 0) {
      return;
    }
    const items = fields.filter((field) => fieldIds.includes(field.id)).map((field) => ({ id: field.id, snapshot: snapshotOf(field) }));
    setIsBusy(true);
    setError(null);
    try {
      await deleteFieldsRemote(fieldIds);
      await refreshFieldQueries();
      history.record({
        label: items.length > 1 ? `Delete ${items.length} fields` : "Delete field",
        undo: async () => {
          const restored: string[] = [];
          for (const item of items) {
            const again = await createFieldRemote(item.snapshot);
            history.remapId(item.id, again.id);
            restored.push(again.id);
          }
          setMultiSelectedIds(restored);
          setSelectedFieldId(restored.length === 1 ? restored[0] : null);
          await refreshFieldQueries();
        },
        redo: async () => {
          await deleteFieldsRemote(items.map((item) => history.resolveId(item.id)));
          await refreshFieldQueries();
        },
      });
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : t("saveError"));
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteSelectedField = (fieldId: string) => handleDeleteFields([fieldId]);
  const handleBulkDelete = () => handleDeleteFields([...multiSelectedIds]);

  const handleDuplicateFields = async (fieldIds: string[]) => {
    if (!isDraft) return;
    const sources = fields.filter((field) => fieldIds.includes(field.id));
    if (sources.length === 0) return;
    setIsBusy(true);
    setError(null);
    try {
      const created: EnvelopeField[] = [];
      for (const field of sources) {
        // Keep the copy on the source's page, document and recipient.
        created.push(await createFieldRemote({ ...snapshotOf(field), x: field.x + 2, y: field.y + 3 }));
      }
      setMultiSelectedIds(created.map((field) => field.id));
      setSelectedFieldId(created.length === 1 ? created[0].id : null);
      recordCreated(created, created.length > 1 ? `Duplicate ${created.length} fields` : "Duplicate field");
      await refreshFieldQueries();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : t("saveError"));
    } finally {
      setIsBusy(false);
    }
  };

  const handleDuplicateField = (fieldId: string) => void handleDuplicateFields([fieldId]);
  const handleBulkDuplicate = () => handleDuplicateFields([...multiSelectedIds]);

  const handleBulkReassign = (recipientId: string) => {
    if (multiSelectedIds.length === 0 || !isDraft) return;
    changeFields("Reassign fields", new Map(multiSelectedIds.map((fieldId) => [fieldId, { recipientId }] as const)));
  };

  const handleNudge = (dx: number, dy: number) => {
    const ids = multiSelectedIds.length > 0 ? multiSelectedIds : selectedFieldId ? [selectedFieldId] : [];
    const patches = new Map<string, FieldPatch>();
    for (const field of fields.filter((item) => ids.includes(item.id))) {
      const next = clampPlacement(field.x + dx, field.y + dy, field.width, field.height);
      patches.set(field.id, { x: next.x, y: next.y });
    }
    changeFields(ids.length > 1 ? "Move fields" : "Move field", patches, `nudge:${ids.join(",")}`);
  };

  const handleAlign = (mode: "left" | "right" | "centerX" | "top" | "bottom" | "centerY") => {
    if (multiSelectedIds.length < 2 || !isDraft) return;
    const selected = fields.filter((field) => multiSelectedIds.includes(field.id));
    if (selected.length < 2) return;
    const minX = Math.min(...selected.map((field) => field.x));
    const maxRight = Math.max(...selected.map((field) => field.x + field.width));
    const minY = Math.min(...selected.map((field) => field.y));
    const maxBottom = Math.max(...selected.map((field) => field.y + field.height));
    const centerX = (minX + maxRight) / 2;
    const centerY = (minY + maxBottom) / 2;

    const updates = new Map<string, FieldPatch>();
    for (const field of selected) {
      let nextX = field.x;
      let nextY = field.y;
      if (mode === "left") nextX = minX;
      else if (mode === "right") nextX = maxRight - field.width;
      else if (mode === "centerX") nextX = centerX - field.width / 2;
      else if (mode === "top") nextY = minY;
      else if (mode === "bottom") nextY = maxBottom - field.height;
      else if (mode === "centerY") nextY = centerY - field.height / 2;
      const placed = clampPlacement(nextX, nextY, field.width, field.height);
      updates.set(field.id, { x: placed.x, y: placed.y });
    }
    changeFields("Align fields", updates);
  };

  const handleCanvasPointerDown = (event: React.PointerEvent<HTMLDivElement>, page: number) => {
    // Leave any sidebar input (e.g. Field Label) so keyboard shortcuts reach the canvas again.
    if (isTypingTarget(document.activeElement)) (document.activeElement as HTMLElement).blur();
    if (!isDraft || activeTab === "preview") return;
    if (event.target !== event.currentTarget) return;
    if (event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const additive = event.shiftKey;
    const state = { startX: event.clientX, startY: event.clientY, rect, additive };
    marqueeStateRef.current = state;
    setMarqueeRect({ page, left: event.clientX - rect.left, top: event.clientY - rect.top, width: 0, height: 0 });

    const onMove = (pointerEvent: PointerEvent) => {
      const currentX = pointerEvent.clientX - rect.left;
      const currentY = pointerEvent.clientY - rect.top;
      const startXRel = state.startX - rect.left;
      const startYRel = state.startY - rect.top;
      setMarqueeRect({
        page,
        left: Math.min(startXRel, currentX),
        top: Math.min(startYRel, currentY),
        width: Math.abs(currentX - startXRel),
        height: Math.abs(currentY - startYRel),
      });
    };

    const onUp = (pointerEvent: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      marqueeStateRef.current = null;
      setMarqueeRect(null);

      const dragDistance = Math.hypot(pointerEvent.clientX - state.startX, pointerEvent.clientY - state.startY);
      if (dragDistance < 4) {
        if (!state.additive) {
          setSelectedFieldId(null);
          setMultiSelectedIds([]);
        }
        return;
      }

      const selLeft = Math.min(state.startX, pointerEvent.clientX);
      const selRight = Math.max(state.startX, pointerEvent.clientX);
      const selTop = Math.min(state.startY, pointerEvent.clientY);
      const selBottom = Math.max(state.startY, pointerEvent.clientY);

      const hits = pageFields(page)
        .filter((field) => {
          const fieldLeft = rect.left + (field.x / 100) * rect.width;
          const fieldTop = rect.top + (field.y / 100) * rect.height;
          const fieldRight = fieldLeft + (field.width / 100) * rect.width;
          const fieldBottom = fieldTop + (field.height / 100) * rect.height;
          return fieldLeft < selRight && fieldRight > selLeft && fieldTop < selBottom && fieldBottom > selTop;
        })
        .map((field) => field.id);

      setMultiSelectedIds((current) => {
        const next = state.additive ? Array.from(new Set([...current, ...hits])) : hits;
        setSelectedFieldId(next.length === 1 ? next[0] : null);
        return next;
      });
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  };

  const handleFieldMoveStart = (event: React.PointerEvent<HTMLDivElement>, field: EnvelopeField) => {
    // Leave any sidebar input (e.g. Field Label) so keyboard shortcuts reach the canvas again.
    if (isTypingTarget(document.activeElement)) (document.activeElement as HTMLElement).blur();
    if (!isDraft || activeTab === "preview") return;
    if ((event.target as HTMLElement).closest("button")) return;

    event.preventDefault();
    event.stopPropagation();
    justDraggedRef.current = false;

    const isPartOfGroup = multiSelectedIds.length > 1 && multiSelectedIds.includes(field.id);
    const groupIds = isPartOfGroup ? multiSelectedIds : [field.id];
    if (!isPartOfGroup && !event.shiftKey) {
      setSelectedFieldId(field.id);
      setMultiSelectedIds([field.id]);
    }

    const overlay = (event.currentTarget.closest("[data-field-overlay]") || event.currentTarget.parentElement) as HTMLElement | null;
    if (!overlay) return;

    const rect = overlay.getBoundingClientRect();
    const startPointerX = event.clientX;
    const startPointerY = event.clientY;
    const startPositions = new Map(
      groupIds.map((fieldId) => {
        const item = fields.find((f) => f.id === fieldId);
        return [fieldId, { x: item?.x ?? 0, y: item?.y ?? 0, width: item?.width ?? field.width, height: item?.height ?? field.height }] as const;
      }),
    );
    let hasMoved = false;

    const onPointerMove = (pointerEvent: PointerEvent) => {
      const deltaXPercent = ((pointerEvent.clientX - startPointerX) / rect.width) * 100;
      const deltaYPercent = ((pointerEvent.clientY - startPointerY) / rect.height) * 100;

      if (!hasMoved && (Math.abs(pointerEvent.clientX - startPointerX) > 2 || Math.abs(pointerEvent.clientY - startPointerY) > 2)) {
        hasMoved = true;
      }

      setFields((current) =>
        current.map((item) => {
          const start = startPositions.get(item.id);
          if (!start) return item;
          const next = clampPlacement(start.x + deltaXPercent, start.y + deltaYPercent, start.width, start.height);
          return { ...item, x: next.x, y: next.y };
        }),
      );
    };

    const onPointerUp = (pointerEvent: PointerEvent) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);

      if (hasMoved) {
        justDraggedRef.current = true;
        const deltaXPercent = ((pointerEvent.clientX - startPointerX) / rect.width) * 100;
        const deltaYPercent = ((pointerEvent.clientY - startPointerY) / rect.height) * 100;

        // Dropped a single field on another page: move it there, keeping where it was grabbed.
        const targetOverlay = document
          .elementsFromPoint(pointerEvent.clientX, pointerEvent.clientY)
          .map((element) => element.closest<HTMLElement>("[data-field-overlay]"))
          .find((element): element is HTMLElement => Boolean(element && element !== overlay));
        const targetPage = Number(targetOverlay?.dataset.page);
        const start = startPositions.get(field.id);
        if (targetOverlay && targetPage && targetPage !== field.page && startPositions.size === 1 && start) {
          const target = targetOverlay.getBoundingClientRect();
          const grabX = ((startPointerX - rect.left) / rect.width) * 100 - start.x;
          const grabY = ((startPointerY - rect.top) / rect.height) * 100 - start.y;
          const placed = clampPlacement(
            ((pointerEvent.clientX - target.left) / target.width) * 100 - grabX,
            ((pointerEvent.clientY - target.top) / target.height) * 100 - grabY,
            start.width,
            start.height,
          );
          const patch = { page: targetPage, x: placed.x, y: placed.y };
          setFields((current) => current.map((item) => (item.id === field.id ? { ...item, ...patch } : item)));
          schedulePatch(field.id, patch);
          recordPatches("Move field to page", new Map([[field.id, { page: field.page, x: start.x, y: start.y }]]), new Map([[field.id, patch]]));
          return;
        }

        const before = new Map<string, FieldPatch>();
        const after = new Map<string, FieldPatch>();
        for (const [fieldId, start] of startPositions) {
          const finalPlacement = clampPlacement(start.x + deltaXPercent, start.y + deltaYPercent, start.width, start.height);
          schedulePatch(fieldId, { x: finalPlacement.x, y: finalPlacement.y });
          before.set(fieldId, { x: start.x, y: start.y });
          after.set(fieldId, { x: finalPlacement.x, y: finalPlacement.y });
        }
        recordPatches(startPositions.size > 1 ? "Move fields" : "Move field", before, after);
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp, { once: true });
  };

  const handleEditorKeyDown = (event: KeyboardEvent) => {
    if (!isDraft || activeTab === "preview" || isTypingTarget(event.target)) return;
    if (handleUndoShortcut(event, { undo: () => void history.undo(), redo: () => void history.redo() })) return;
    const mod = event.ctrlKey || event.metaKey;
    const hasSelection = multiSelectedIds.length > 0 || Boolean(selectedFieldId);
    if (event.key === "Escape") {
      if (placingType) {
        setPlacingType(null);
      } else {
        setSelectedFieldId(null);
        setMultiSelectedIds([]);
      }
    } else if (event.key === "Delete" || event.key === "Backspace") {
      if (multiSelectedIds.length > 1) {
        event.preventDefault();
        void handleBulkDelete();
      } else if (selectedFieldId) {
        event.preventDefault();
        void handleDeleteSelectedField(selectedFieldId);
      }
    } else if (mod && event.key.toLowerCase() === "d" && hasSelection) {
      event.preventDefault();
      void handleDuplicateFields(multiSelectedIds.length > 0 ? [...multiSelectedIds] : [selectedFieldId!]);
    } else if (event.key.startsWith("Arrow") && hasSelection) {
      event.preventDefault();
      const step = event.shiftKey ? 2 : 0.5;
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      handleNudge(dx, dy);
    }
  };

  // Re-point the ref after each render so the window listener always sees fresh state.
  useEffect(() => {
    keyHandlerRef.current = handleEditorKeyDown;
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleContinueToSend = async () => {
    setIsBusy(true);
    setError(null);
    try {
      await flushAll();
      if (selfFlow) {
        const recipient = recipients.find((item) => item.role === "signer") ?? recipients[0];
        if (!recipient) throw new Error("Add yourself as the signer before continuing.");
        const token = await requireToken();
        await openWorkspaceSigningSession(token, id, recipient.id, router);
        return;
      }
      router.push(`/envelopes/${id}/send`);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : t("saveError"));
      setIsBusy(false);
    }
  };

  const handleDuplicate = async () => {
    setIsBusy(true);
    try {
      await flushAll();
      const token = await requireToken();
      const duplicated = await duplicateEnvelope(token, id);
      router.push(`/envelopes/${duplicated.id}/editor`);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Failed to duplicate document.");
      setIsBusy(false);
    }
  };

  const handleSaveAsTemplate = async () => {
    setIsBusy(true);
    setError(null);
    try {
      await flushAll();
      const token = await requireToken();
      await saveEnvelopeAsTemplate(token, id);
      await queryClient.invalidateQueries({ queryKey: ["envelopes", "templates"] });
      setIsSaveTemplateOpen(false);
      router.push("/templates");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Failed to save template.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteDocument = async () => {
    setIsBusy(true);
    try {
      const token = await requireToken();
      await deleteEnvelope(token, id);
      router.push("/envelopes");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Failed to delete document.");
      setIsBusy(false);
    }
  };

  const handleDownloadPdf = async () => {
    try {
      await flushAll();
      const token = await requireToken();
      const res = await fetch(`${platformApiUrl}/v1/envelopes/${id}/documents/${selectedDocument.id}/download`, {
        headers: { Authorization: `Bearer ${token}`, ...workspaceHeaders() },
      });
      if (!res.ok) throw new Error("Download failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = selectedDocument.filename || "document.pdf";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError("Failed to download PDF.");
    }
  };

  const recipientIndex = (recipientId: string) => Math.max(0, recipients.findIndex((recipient) => recipient.id === recipientId));
  const styledRecipient = (recipient: EnvelopeRecipient | undefined, recipientId: string) => {
    const style = recipientStyle(recipientIndex(recipientId));
    return {
      name: recipient?.name ?? t("unknownRecipient"),
      role: recipient?.role ?? "signer",
      ...style,
    };
  };

  if (envelopeQuery.error || documentsQuery.error || recipientsQuery.error || fieldsQuery.error) {
    const notFound = envelopeQuery.error instanceof ApiError && envelopeQuery.error.status === 404;
    return (
      <div className="grid h-full min-h-0 place-items-center bg-surface-subtle px-6">
        <div className="max-w-md rounded-3xl border bg-background p-6 text-center shadow-sm">
          <p className="font-semibold">{notFound ? t("notFound") : t("loadError")}</p>
          <Button asChild className="mt-4">
            <Link href="/envelopes">{t("backToEnvelopes")}</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (envelopeQuery.isLoading || documentsQuery.isLoading || recipientsQuery.isLoading || fieldsQuery.isLoading || !hydrated || !envelope) {
    return (
      <div className="grid h-full min-h-0 place-items-center bg-surface-subtle">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t("loading")}
        </div>
      </div>
    );
  }

  if (!selectedDocument) {
    return (
      <div className="grid h-full min-h-0 place-items-center bg-surface-subtle px-6">
        <div className="max-w-md rounded-3xl border bg-background p-6 text-center shadow-sm">
          <p className="font-semibold">{t("noDocuments")}</p>
          <Button asChild className="mt-4">
            <Link href="/envelopes">{t("backToEnvelopes")}</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (recipients.length === 0) {
    return (
      <div className="grid h-full min-h-0 place-items-center bg-surface-subtle px-6">
        <div className="max-w-md rounded-3xl border bg-background p-6 text-center shadow-sm">
          <p className="font-semibold">{t("noRecipients")}</p>
          <Button asChild className="mt-4">
            <Link href={`/envelopes/${id}/recipients`}>{t("addRecipients")}</Link>
          </Button>
        </div>
      </div>
    );
  }

  const pageFields = (page: number) => fields.filter((field) => field.documentId === selectedDocument.id && field.page === page);
  const documentSrc = documentFilePath(id, selectedDocument.id);

  // Everything drawn on top of one page: placement layer, marquee and that page's fields.
  const renderPageOverlay = (page: number) => (
            <div
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = [...event.dataTransfer.types].includes("application/x-yoursign-field") ? "copy" : "none";
              }}
              onDrop={(event) => handleDocumentDrop(event, page)}
              onPointerDown={(event) => handleCanvasPointerDown(event, page)}
              data-field-overlay
              data-page={page}
              className="absolute inset-0"
            >
              {activeTab === "fields" && isDraft && placingType ? (
                <FieldPlacementLayer
                  size={defaultSizes[placingType]}
                  label={fieldTypeLabel(placingType)}
                  color={recipientStyle(recipientIndex(activeRecipient.id)).color}
                  onPlace={(placement, { keepPlacing }) => handlePlaceField(placingType, placement, keepPlacing, page)}
                  onCancel={() => setPlacingType(null)}
                />
              ) : null}
              {marqueeRect?.page === page ? (
                <div
                  className="absolute z-40 rounded-sm border-2 border-primary/70 bg-primary/10 pointer-events-none"
                  style={{ left: marqueeRect.left, top: marqueeRect.top, width: marqueeRect.width, height: marqueeRect.height }}
                />
              ) : null}
              {pageFields(page).map((field) => {
                const rec = styledRecipient(
                  recipients.find((recipient) => recipient.id === field.recipientId),
                  field.recipientId,
                );
                const isMultiSelected = multiSelectedIds.length > 1 && multiSelectedIds.includes(field.id);
                const isSelected = field.id === selectedFieldId || isMultiSelected;
                const FieldIcon = fieldTypes.find((item) => item.type === field.type)?.icon ?? FileSignature;

                // Preview Mode rendering
                if (activeTab === "preview") {
                  return (
                    <div
                      key={field.id}
                      style={{
                        left: `${field.x}%`,
                        top: `${field.y}%`,
                        width: `${field.width}%`,
                        height: `${field.height}%`,
                      }}
                      className="absolute flex items-center justify-center rounded-[3px] border border-primary/40 bg-primary/10 px-2 text-[10px] font-semibold text-primary overflow-hidden"
                    >
                      <span className="truncate">
                        {field.type === "signature" ? `✍️ [Signed: ${rec.name}]` : field.type === "date" ? new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : field.label || field.type}
                      </span>
                    </div>
                  );
                }

                // Add Fields mode interactive rendering (Documenso style: crisp square cards, smooth pointer dragging)
                return (
                  <div
                    key={field.id}
                    onPointerDown={(event) => handleFieldMoveStart(event, field)}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (justDraggedRef.current) {
                        justDraggedRef.current = false;
                        return;
                      }
                      if (event.shiftKey) {
                        setMultiSelectedIds((current) => {
                          const base = current.length > 0 ? current : selectedFieldId ? [selectedFieldId] : [];
                          const exists = base.includes(field.id);
                          const next = exists ? base.filter((fid) => fid !== field.id) : [...base, field.id];
                          setSelectedFieldId(next.length === 1 ? next[0] : null);
                          return next;
                        });
                        return;
                      }
                      setSelectedFieldId(field.id);
                      setMultiSelectedIds([field.id]);
                    }}
                    style={{
                      left: `${field.x}%`,
                      top: `${field.y}%`,
                      width: `${field.width}%`,
                      height: `${field.height}%`,
                    }}
                    className={cn(
                      "absolute flex items-center justify-between rounded-[3px] border-[1.5px] bg-white/95 dark:bg-card/95 font-sans transition-shadow select-none [container-type:size]",
                      isDraft ? "cursor-move" : "cursor-default",
                      isSelected
                        ? "z-30 shadow-md ring-2 ring-primary ring-offset-1"
                        : "z-10 shadow-2xs hover:shadow-xs",
                      rec.borderTone,
                    )}
                  >
                    {/* Content inside field: crisp, clean typography without overlapping */}
                    <div
                      className="pointer-events-none flex h-full w-full items-center gap-[0.35em] overflow-hidden px-[0.4em] text-[clamp(7px,62cqh,13px)]"
                      style={{ backgroundColor: `color-mix(in oklch, ${rec.color} 12%, transparent)` }}
                      title={`${field.label || fieldTypeLabel(field.type)} · ${rec.name}`}
                    >
                      <FieldIcon className="size-[1.1em] shrink-0" style={{ color: rec.color }} />
                      {field.type !== "checkbox" ? (
                        <span className="min-w-0 flex-1 truncate font-semibold leading-none text-foreground">
                          {field.label || fieldTypeLabel(field.type)}
                          {!field.required ? <span className="font-normal text-muted-foreground"> (optional)</span> : null}
                        </span>
                      ) : null}
                    </div>

                    {isSelected && isDraft && !isMultiSelected ? (
                      <>
                        {/* Floating Quick Action Toolbar */}
                        <div
                          className="absolute -top-8 right-0 z-50 flex items-center gap-1 rounded-lg border border-border bg-card/95 px-1.5 py-0.5 shadow-md backdrop-blur-xs animate-in fade-in zoom-in-95 pointer-events-auto"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="text-[10px] font-bold text-foreground px-1 truncate max-w-[100px]">
                            {field.label ?? field.type}
                          </span>
                          <button
                            type="button"
                            aria-label="Duplicate field"
                            title="Duplicate field"
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              handleDuplicateField(field.id);
                            }}
                            className="flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
                          >
                            <CopyPlus className="size-3" />
                          </button>
                          <button
                            type="button"
                            aria-label="Delete field"
                            title="Delete field (Backspace / Delete)"
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              void handleDeleteSelectedField(field.id);
                            }}
                            className="flex size-5 items-center justify-center rounded text-destructive hover:bg-destructive/15 transition cursor-pointer"
                          >
                            <Trash2 className="size-3" />
                          </button>
                        </div>

                        {/* Square Corner Resize Handle (Documenso Style) */}
                        <button
                          type="button"
                          aria-label="Resize field"
                          title="Drag to resize"
                          draggable={false}
                          onDragStart={(event) => event.preventDefault()}
                          onPointerDown={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            const overlay = event.currentTarget.closest("[data-field-overlay]") as HTMLElement | null;
                            if (!overlay) return;
                            const rect = overlay.getBoundingClientRect();
                            const startX = event.clientX;
                            const startY = event.clientY;
                            const startWidth = field.width;
                            const startHeight = field.height;
                            const move = (pointer: PointerEvent) => {
                              const next = clampPlacement(
                                field.x,
                                field.y,
                                startWidth + ((pointer.clientX - startX) / rect.width) * 100,
                                startHeight + ((pointer.clientY - startY) / rect.height) * 100,
                              );
                              lastSize = { width: next.width, height: next.height };
                              setFields((current) => current.map((item) => (item.id === field.id ? { ...item, ...next } : item)));
                            };
                            let lastSize: { width: number; height: number } | null = null;
                            const up = () => {
                              window.removeEventListener("pointermove", move);
                              window.removeEventListener("pointerup", up);
                              if (lastSize) {
                                schedulePatch(field.id, lastSize);
                                recordPatches(
                                  "Resize field",
                                  new Map([[field.id, { width: startWidth, height: startHeight }]]),
                                  new Map([[field.id, lastSize]]),
                                );
                              }
                            };
                            window.addEventListener("pointermove", move);
                            window.addEventListener("pointerup", up, { once: true });
                          }}
                          className="absolute -bottom-1.5 -right-1.5 size-3.5 cursor-se-resize rounded-[2px] border-2 border-white bg-primary shadow-sm"
                        />
                      </>
                    ) : null}
                  </div>
                );
              })}
            </div>
  );


  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-surface-subtle">
      {/* Top Header Bar Matching Screenshot */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b bg-background px-4 shadow-2xs sm:px-6">
        {/* Left: Document Title + Status */}
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={() => void leaveTo("/envelopes")}
            aria-label="Back to documents"
            title="Back to documents"
            className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground transition hover:text-foreground"
          >
            <ArrowLeft className="size-3.5 rtl:rotate-180" />
          </button>

          <span className="hidden h-4 w-px bg-border sm:block" />

          <div className="flex items-center gap-2 min-w-0">
            <span className="truncate text-sm font-bold text-foreground">
              {envelope.title || selectedDocument.filename}
            </span>
            <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-500 capitalize">
              {envelope.status}
            </span>
          </div>
        </div>

        {/* Center: Pager & Zoom controls */}
        <div className="hidden md:flex items-center gap-2">
          {isDraft && (
            <div className="flex items-center gap-0.5 rounded-xl border bg-card px-1 py-0.5 shadow-2xs">
              <button
                type="button"
                onClick={() => void history.undo()}
                disabled={!history.canUndo}
                className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent"
                title={history.undoLabel ? `Undo ${history.undoLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"}
                aria-label="Undo"
              >
                {history.busy ? <Loader2 className="size-3.5 animate-spin" /> : <Undo2 className="size-3.5" />}
                <span className="hidden lg:inline">Undo</span>
              </button>
              <button
                type="button"
                onClick={() => void history.redo()}
                disabled={!history.canRedo}
                className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent"
                title={history.redoLabel ? `Redo ${history.redoLabel} (Ctrl+Shift+Z)` : "Redo (Ctrl+Shift+Z)"}
                aria-label="Redo"
              >
                <Redo2 className="size-3.5" />
                <span className="hidden lg:inline">Redo</span>
              </button>
            </div>
          )}
          <div className="flex items-center gap-1 rounded-xl border bg-card px-2 py-1 text-xs font-medium shadow-2xs">
            <button
              type="button"
              onClick={() => setZoomLevel((value) => Math.max(50, value - 25))}
              className="p-1 transition hover:text-primary"
              title={t("zoom")}
            >
              <Minus className="size-3.5" />
            </button>
            <span className="min-w-10 text-center font-mono">{zoomLevel}%</span>
            <button
              type="button"
              onClick={() => setZoomLevel((value) => Math.min(200, value + 25))}
              className="p-1 transition hover:text-primary"
              title={t("zoom")}
            >
              <Plus className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                const available = (canvasRef.current?.clientWidth ?? 728) - 48;
                setZoomLevel(Math.max(50, Math.min(200, Math.round((available / 680) * 100))));
              }}
              className="rounded-md px-1.5 py-0.5 text-[11px] font-semibold transition hover:bg-muted hover:text-primary"
              title="Fit page to width"
            >
              Fit
            </button>
          </div>
          <PdfPager page={currentPage} pageCount={pageCount} onChange={(page) => pagesRef.current?.scrollToPage(page)} />
        </div>

        {/* Right Header Action Buttons: Attachments, Settings, Send Document */}
        <div className="flex items-center gap-2">
          {/* Attachments Button */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setIsAttachmentsOpen(true)}
            className="h-9 gap-1.5 rounded-xl text-xs"
          >
            <Paperclip className="size-3.5" />
            <span>Attachments</span>
            {attachments.length > 0 && (
              <span className="rounded-full bg-primary/10 px-1.5 py-0.2 text-[10px] font-bold text-primary">
                {attachments.length}
              </span>
            )}
          </Button>

          {/* Document actions */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-9 rounded-xl text-muted-foreground hover:text-foreground"
                title="More actions"
                aria-label="More actions"
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onSelect={() => setIsSettingsOpen(true)}>
                <Settings className="size-3.5" />
                Document settings
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleDuplicate()}>
                <Copy className="size-3.5" />
                Duplicate document
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setIsSaveTemplateOpen(true)}>
                <Sparkles className="size-3.5" />
                Save as template
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleDownloadPdf()}>
                <Download className="size-3.5" />
                Download PDF
              </DropdownMenuItem>
              {isDraft && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setIsDeleteOpen(true)} className="text-destructive focus:text-destructive">
                    <Trash2 className="size-3.5" />
                    Delete document
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Send Document Primary CTA */}
          <Button
            onClick={() => void handleContinueToSend()}
            disabled={isBusy || history.busy}
            className="h-9 gap-2 rounded-xl text-xs font-semibold bg-[#a3e635] hover:bg-[#84cc16] text-black shadow-xs"
          >
            {isBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
            <span>{selfFlow ? "Continue to Sign" : "Send Document"}</span>
          </Button>
        </div>
      </header>

      {error ? <p className="border-b bg-destructive/5 px-4 py-2 text-xs text-destructive">{error}</p> : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Workflow Sidebar Matching Screenshot */}
        <aside className="flex w-80 shrink-0 flex-col justify-between overflow-y-auto border-e bg-card p-4 shadow-xs">
          <div className="space-y-5">
            {/* Compact steps: back to recipients, then Fields / Preview */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void leaveTo(`/envelopes/${id}/recipients`)}
                title="Document & recipients"
                className="flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-semibold text-muted-foreground transition hover:bg-surface-subtle hover:text-foreground"
              >
                <ArrowLeft className="size-3 rtl:rotate-180" />
                <Users className="size-3.5" />
                <span>Recipients</span>
              </button>
              <div className="ms-auto flex items-center gap-0.5 rounded-xl border bg-background p-0.5">
                {[
                  { tab: "fields" as const, label: "Fields", icon: PenTool },
                  { tab: "preview" as const, label: "Preview", icon: Eye },
                ].map(({ tab, label, icon: Icon }) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    aria-pressed={activeTab === tab}
                    className={cn(
                      "flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition",
                      activeTab === tab ? "bg-primary text-primary-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3" />
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* In "Add Fields" Mode: Active Recipient + Fields Palette + Properties */}
            {activeTab === "fields" && (
              <div className="space-y-3 border-t pt-3">
                {/* Active Signer: who the next placed field belongs to */}
                <div>
                  <Label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                    Placing fields for
                  </Label>
                  {recipients.length > 4 ? (
                    <Select value={activeRecipient.id} onValueChange={setActiveRecipientId}>
                      <SelectTrigger
                        className="mt-1.5 h-9 rounded-xl text-xs font-semibold"
                        style={{ borderColor: recipientStyle(recipientIndex(activeRecipient.id)).color, boxShadow: `0 0 0 1px ${recipientStyle(recipientIndex(activeRecipient.id)).color}` }}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {recipients.map((recipient) => (
                          <SelectItem key={recipient.id} value={recipient.id}>
                            <span className="flex items-center gap-2">
                              <span className="size-2.5 rounded-full" style={{ backgroundColor: recipientStyle(recipientIndex(recipient.id)).color }} />
                              {sequentialOrder ? `${recipient.signingOrder}. ` : ""}
                              {recipient.name}
                              <span className="text-[10px] capitalize text-muted-foreground">{recipient.role}</span>
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {recipients.map((recipient) => {
                        const active = recipient.id === activeRecipient.id;
                        const color = recipientStyle(recipientIndex(recipient.id)).color;
                        const count = fields.filter((field) => field.recipientId === recipient.id).length;
                        return (
                          <button
                            key={recipient.id}
                            type="button"
                            onClick={() => setActiveRecipientId(recipient.id)}
                            aria-pressed={active}
                            title={`${recipient.name} · ${recipient.role}${sequentialOrder ? ` · signs in step ${recipient.signingOrder}` : ""}`}
                            className={cn(
                              "flex max-w-full items-center gap-1.5 rounded-full border-2 px-2.5 py-1 text-[11px] font-semibold transition",
                              active ? "text-foreground shadow-xs" : "border-transparent bg-background text-muted-foreground hover:text-foreground",
                            )}
                            style={active ? { borderColor: color, backgroundColor: `color-mix(in oklch, ${color} 12%, transparent)` } : undefined}
                          >
                            <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                            <span className="truncate">{recipient.name}</span>
                            <span className="text-[10px] font-normal text-muted-foreground">{count}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Fields Palette */}
                <div>
                  <Label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                    Form Fields
                  </Label>
                  <p className="mt-1 flex items-start gap-1.5 text-[10px] leading-4 text-muted-foreground">
                    <MousePointerClick className="mt-0.5 size-3 shrink-0" />
                    Pick a field, then click on the page where it goes. Shift+click to place several.
                  </p>
                  <div className="mt-2 grid grid-cols-3 gap-1.5">
                    {fieldTypes.map(({ icon: Icon, label, type }) => (
                      <button
                        key={type}
                        type="button"
                        draggable={isDraft}
                        disabled={!isDraft}
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = "copyMove";
                          event.dataTransfer.setData("application/x-yoursign-field", JSON.stringify({ kind: "new", type }));
                        }}
                        onClick={() => setPlacingType((current) => (current === type ? null : type))}
                        aria-pressed={placingType === type}
                        title={`Click, then click on the page to place a ${label} field (or drag it onto the page)`}
                        className={cn(
                          "group flex cursor-grab flex-col items-center justify-center gap-1 rounded-xl border bg-background px-1 py-2 text-center shadow-2xs transition hover:border-primary/50 hover:bg-primary/5 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50",
                          placingType === type && "border-primary bg-primary/10 ring-2 ring-primary/40",
                        )}
                      >
                        <span
                          className="grid size-6 place-items-center rounded-md text-white shadow-2xs transition group-hover:scale-105"
                          style={{ backgroundColor: recipientStyle(recipientIndex(activeRecipient.id)).color }}
                        >
                          <Icon className="size-3.5" />
                        </span>
                        <span className="w-full truncate text-[10px] font-semibold leading-tight text-foreground">{label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Selected Field Properties */}
                {selectedField && (
                  <div className="rounded-2xl border bg-surface-subtle/70 p-3 space-y-2.5 text-xs animate-in fade-in">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[11px] text-foreground uppercase tracking-wider">
                        {selectedField.type} properties
                      </span>
                      {isDraft && (
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => void handleDeleteSelectedField(selectedField.id)}
                          className="size-6 text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      )}
                    </div>

                    <div className="space-y-1">
                      <Label className="text-[10px] text-muted-foreground">Assigned To</Label>
                      <Select
                        value={selectedField.recipientId}
                        disabled={!isDraft}
                        onValueChange={(val) => handleUpdateSelectedField({ recipientId: val })}
                      >
                        <SelectTrigger className="h-8 rounded-lg text-xs">
                          <SelectValue placeholder="Select recipient" />
                        </SelectTrigger>
                        <SelectContent>
                          {recipients.map((recipient) => (
                            <SelectItem key={recipient.id} value={recipient.id}>
                              {recipient.name} ({recipient.role})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1">
                      <Label className="text-[10px] text-muted-foreground">Field Label</Label>
                      <Input
                        className="h-7 text-xs bg-background"
                        value={selectedField.label ?? ""}
                        disabled={!isDraft}
                        onChange={(event) => {
                          handleUpdateSelectedField({ label: event.target.value });
                          if (documentLabeledIds.has(selectedField.id)) {
                            setDocumentLabeledIds((current) => {
                              const next = new Set(current);
                              next.delete(selectedField.id);
                              return next;
                            });
                          }
                        }}
                      />
                      {documentLabeledIds.has(selectedField.id) ? (
                        <p className="flex items-center gap-1 text-[10px] text-muted-foreground">
                          <Sparkles className="size-3" />
                          Suggested from the document
                        </p>
                      ) : null}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <Label className="text-[10px] text-muted-foreground">Page</Label>
                      <Input
                        type="number"
                        min={1}
                        max={pageCount}
                        className="h-7 w-20 bg-background text-xs"
                        value={selectedField.page}
                        disabled={!isDraft}
                        onChange={(event) => {
                          const page = Math.round(Number(event.target.value));
                          if (!Number.isFinite(page) || page < 1 || page > pageCount || page === selectedField.page) return;
                          changeFields("Move field to page", new Map([[selectedField.id, { page }]]));
                          pagesRef.current?.scrollToPage(page);
                        }}
                      />
                    </div>

                    <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border bg-background px-2.5 py-1.5">
                      <span className="text-[11px] font-medium text-foreground">Required</span>
                      <input
                        type="checkbox"
                        className="size-3.5 accent-primary"
                        checked={selectedField.required}
                        disabled={!isDraft}
                        onChange={(event) => handleUpdateSelectedField({ required: event.target.checked })}
                      />
                    </label>

                    {(selectedField.type === "dropdown" || selectedField.type === "radio") && (
                      <div className="space-y-1.5">
                        <Label className="text-[10px] text-muted-foreground">Choices</Label>
                        {(selectedField.options ?? []).map((option, index) => (
                          <div key={index} className="flex items-center gap-1.5">
                            <Input
                              className="h-7 text-xs bg-background"
                              value={option}
                              disabled={!isDraft}
                              onChange={(event) => {
                                const next = [...(selectedField.options ?? [])];
                                next[index] = event.target.value;
                                handleUpdateSelectedField({ options: next });
                              }}
                            />
                            {isDraft && (selectedField.options?.length ?? 0) > 2 && (
                              <button
                                type="button"
                                aria-label="Remove choice"
                                onClick={() => {
                                  const next = (selectedField.options ?? []).filter((_, i) => i !== index);
                                  handleUpdateSelectedField({ options: next });
                                }}
                                className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                              >
                                <X className="size-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                        {isDraft && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 w-full gap-1.5 rounded-lg text-[11px]"
                            onClick={() => handleUpdateSelectedField({ options: [...(selectedField.options ?? []), `Option ${(selectedField.options?.length ?? 0) + 1}`] })}
                          >
                            <Plus className="size-3" />
                            Add choice
                          </Button>
                        )}
                      </div>
                    )}

                    {isDraft && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleDeleteSelectedField(selectedField.id)}
                        className="w-full h-8 gap-1.5 rounded-xl text-xs font-semibold text-destructive hover:bg-destructive/10 hover:text-destructive border-destructive/30 mt-1"
                      >
                        <Trash2 className="size-3.5" />
                        <span>Delete Field</span>
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

        </aside>

        {/* Center Main Canvas Area */}
        {/* Page thumbnails: jump to a page; badges show how many fields each page has */}
        <div className="hidden w-[116px] shrink-0 overflow-y-auto border-e bg-card/60 py-4 lg:block">
          <PdfThumbnails
            key={selectedDocument.id}
            src={documentSrc}
            currentPage={currentPage}
            width={80}
            onSelect={(page) => pagesRef.current?.scrollToPage(page)}
            badge={(page) => {
              const onPage = pageFields(page);
              if (onPage.length === 0) return null;
              const owners = Array.from(new Set(onPage.map((field) => field.recipientId)));
              return (
                <span className="flex items-center gap-0.5 rounded-full bg-background/95 px-1 py-px text-[9px] font-bold text-foreground shadow-sm ring-1 ring-border">
                  {owners.slice(0, 3).map((owner) => (
                    <span key={owner} className="size-1.5 rounded-full" style={{ backgroundColor: recipientStyle(recipientIndex(owner)).color }} />
                  ))}
                  {onPage.length}
                </span>
              );
            }}
          />
        </div>

        <main
          ref={(element) => {
            canvasRef.current = element;
            setCanvasEl(element);
          }}
          className="flex min-w-0 flex-1 flex-col items-center-safe overflow-auto bg-slate-200/50 p-6 dark:bg-slate-900/50"
        >
          {/* Document Header Pill Tabs */}
          <div className="flex items-center gap-2 mb-4">
            {documents.map((doc, i) => (
              <button
                key={doc.id}
                type="button"
                onClick={() => {
                  setActiveDocumentId(doc.id);
                  setCurrentPage(1);
                  setRenderedPages(1);
                  canvasRef.current?.scrollTo({ top: 0 });
                  setSelectedFieldId(null);
                  setMultiSelectedIds([]);
                }}
                className={cn(
                  "flex items-center gap-2 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition border",
                  selectedDocument.id === doc.id
                    ? "bg-card text-foreground border-primary/40 shadow-xs ring-1 ring-primary/20"
                    : "bg-card/70 text-muted-foreground hover:text-foreground border-transparent",
                )}
              >
                <span className="grid size-4 place-items-center rounded-full bg-primary/10 text-primary text-[10px] font-bold">
                  {i + 1}
                </span>
                <span>{doc.filename}</span>
                <span className="text-[10px] text-muted-foreground">
                  • {fields.filter((f) => f.documentId === doc.id).length} Fields
                </span>
                <span className="size-1.5 rounded-full bg-emerald-500" />
              </button>
            ))}
          </div>

          {/* Preview Mode Notice Banner */}
          {activeTab === "preview" && (
            <div className="w-full max-w-[680px] mb-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-amber-900 dark:text-amber-200">
              <p className="font-bold text-xs">Preview Mode</p>
              <p className="text-[11px] opacity-90 mt-0.5">
                Preview what the signed document will look like with placeholder data before sending.
              </p>
            </div>
          )}

          {/* Multi-select Toolbar */}
          {activeTab === "fields" && isDraft && multiSelectedIds.length > 1 && (
            <div className="sticky top-2 z-40 mb-4 flex w-full max-w-[680px] flex-wrap items-center gap-1.5 rounded-2xl border bg-card/95 p-2 shadow-md backdrop-blur-sm animate-in fade-in">
              <span className="px-2 text-[11px] font-bold text-foreground">{multiSelectedIds.length} selected</span>
              <span className="h-4 w-px bg-border" />
              {[
                { mode: "left" as const, icon: AlignHorizontalJustifyStart, label: "Align left" },
                { mode: "centerX" as const, icon: AlignHorizontalJustifyCenter, label: "Align center" },
                { mode: "right" as const, icon: AlignHorizontalJustifyEnd, label: "Align right" },
                { mode: "top" as const, icon: AlignVerticalJustifyStart, label: "Align top" },
                { mode: "centerY" as const, icon: AlignVerticalJustifyCenter, label: "Align middle" },
                { mode: "bottom" as const, icon: AlignVerticalJustifyEnd, label: "Align bottom" },
              ].map(({ mode, icon: Icon, label }) => (
                <button
                  key={mode}
                  type="button"
                  title={label}
                  aria-label={label}
                  onClick={() => handleAlign(mode)}
                  className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
                >
                  <Icon className="size-3.5" />
                </button>
              ))}
              <span className="h-4 w-px bg-border" />
              <Select onValueChange={handleBulkReassign}>
                <SelectTrigger className="h-7 w-auto min-w-[9rem] rounded-lg text-[11px]">
                  <SelectValue placeholder="Reassign to…" />
                </SelectTrigger>
                <SelectContent>
                  {recipients.map((recipient) => (
                    <SelectItem key={recipient.id} value={recipient.id}>
                      {recipient.name} ({recipient.role})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <button
                type="button"
                title="Duplicate selection"
                aria-label="Duplicate selection"
                onClick={() => void handleBulkDuplicate()}
                className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
              >
                <CopyPlus className="size-3.5" />
              </button>
              <button
                type="button"
                title="Delete selection"
                aria-label="Delete selection"
                onClick={() => void handleBulkDelete()}
                className="flex size-7 items-center justify-center rounded-lg text-destructive hover:bg-destructive/15 transition cursor-pointer"
              >
                <Trash2 className="size-3.5" />
              </button>
              <span className="h-4 w-px bg-border" />
              <button
                type="button"
                title="Clear selection"
                aria-label="Clear selection"
                onClick={() => {
                  setSelectedFieldId(null);
                  setMultiSelectedIds([]);
                }}
                className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          {activeTab === "fields" && placingType && (
            // Zero-height sticky holder: the hint floats over the page instead of pushing it down,
            // so a field lands exactly where the user had already aimed.
            <div className="pointer-events-none sticky top-2 z-40 h-0 w-full max-w-[680px]">
            <div className="pointer-events-auto absolute inset-x-0 top-0 flex items-center justify-between gap-2 rounded-2xl border border-primary/40 bg-card/95 px-3 py-2 text-xs shadow-md backdrop-blur-sm">
              <span>
                Click on the page to place <strong>{fieldTypeLabel(placingType)}</strong> for {activeRecipient.name}. Shift+click to keep placing.
              </span>
              <Button size="sm" variant="ghost" className="h-7 rounded-lg text-xs" onClick={() => setPlacingType(null)}>
                Cancel (Esc)
              </Button>
            </div>
            </div>
          )}

          {/* All pages, stacked: scroll through the document like DocuSign */}
          <PdfPages
            key={selectedDocument.id}
            ref={pagesRef}
            src={documentSrc}
            width={Math.round(680 * (zoomLevel / 100))}
            scrollRoot={canvasEl}
            onDocumentLoad={({ pageCount: count }) => setRenderedPages(count)}
            onPageInView={setCurrentPage}
            renderOverlay={renderPageOverlay}
          />
        </main>
      </div>

      {/* Document Settings Modal */}
      {envelope && (
        <DocumentSettingsDialog
          envelope={envelope}
          open={isSettingsOpen}
          onOpenChange={setIsSettingsOpen}
          onSuccess={() => void envelopeQuery.refetch()}
        />
      )}

      {/* Attachments Modal */}
      <AttachmentsDialog
        envelopeId={id}
        open={isAttachmentsOpen}
        onOpenChange={setIsAttachmentsOpen}
      />

      {/* Delete Confirmation Dialog */}
      <Dialog open={isDeleteOpen} onOpenChange={setIsDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Document</DialogTitle>
            <DialogDescription>
              Are you sure you want to permanently delete this document and its placed fields? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsDeleteOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={isBusy} onClick={() => void handleDeleteDocument()}>
              {isBusy ? <Loader2 className="size-4 animate-spin" /> : null}
              Delete Document
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Save as Template Dialog */}
      <Dialog open={isSaveTemplateOpen} onOpenChange={(open) => !isBusy && setIsSaveTemplateOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save as Reusable Template</DialogTitle>
            <DialogDescription>
              This document, its placed fields, and recipient roles will be saved as a reusable template. Recipient names/emails can be
              swapped out each time you start a new envelope from it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={isBusy} onClick={() => setIsSaveTemplateOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={isBusy}
              className="bg-[#a3e635] hover:bg-[#84cc16] text-black font-semibold"
              onClick={() => void handleSaveAsTemplate()}
            >
              {isBusy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              Save Template
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
