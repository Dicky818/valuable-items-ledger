import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useTheme } from "@/contexts/ThemeContext";
import { trpc } from "@/lib/trpc";
import {
  ledgerOfflineDb,
  type LedgerStatus,
  type OfflineItem,
} from "@/lib/offlineLedger";
import { toInsuranceReportRows } from "@/lib/insuranceReport";
import { isSupportedImageSource, normalizedCanvasImage } from "@/lib/imageInput";
import { applyPhotoAutofillSuggestion } from "@/lib/photoSuggestion";
import { preparePhotoAutofill } from "@/lib/photoAutofillFlow";
import { applyReceiptSuggestion, prepareReceiptAutofill } from "@/lib/receiptAutofill";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import {
  ArchiveRestore,
  ChevronDown,
  CircleAlert,
  CalendarClock,
  ChartPie,
  CircleDollarSign,
  Download,
  FileText,
  FileSpreadsheet,
  Filter,
  History,
  ImagePlus,
  Loader2,
  Moon,
  PackageOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import React, {
  ChangeEvent,
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

type Mode = "active" | "recycle";
type Status = LedgerStatus;
type LedgerItem = {
  id: number;
  categoryId: number;
  categoryName: string;
  name: string;
  merchantName: string | null;
  purchaseAmount: string;
  currency: string;
  purchaseDate: Date;
  warrantyExpiryDate: Date | null;
  status: Status;
  note: string | null;
  customFields?: Record<string, string> | null;
  imageUrl: string | null;
  receiptDocumentId: number | null;
  deletedAt: Date | null;
};

type ItemDraft = {
  name: string;
  merchantName: string;
  purchaseAmount: string;
  currency: string;
  purchaseDate: string;
  warrantyExpiryDate: string;
  categoryId: string;
  status: Status;
  note: string;
  customFields?: Record<string, string>;
};

type ReceiptImage = {
  dataUrl: string;
  contentType: "image/jpeg" | "image/png" | "image/webp";
};

type ReceiptLineDraft = ItemDraft & {
  clientId: string;
  selected: boolean;
  evidence: string[];
  fieldConfidence?: Partial<{ name: "high" | "medium" | "low"; purchaseAmount: "high" | "medium" | "low" }>;
};

type ReceiptReviewField = "merchantName" | "purchaseAmount" | "currency" | "purchaseDate";
type ReceiptHistoryEntry = {
  id: number;
  source: "capture" | "saved_proof";
  merchantName: string | null;
  purchaseAmount: string | null;
  currency: string | null;
  purchaseDate: Date | null;
  confidence: "high" | "medium" | "low";
  evidence: string[];
  createdAt: Date;
};

type ImportMapping = Record<
  | "name"
  | "purchaseAmount"
  | "purchaseDate"
  | "warrantyExpiryDate"
  | "category"
  | "currency"
  | "status"
  | "note",
  string
>;
type WarrantyFilter = "overdue" | "upcoming" | "covered" | "none";

type DashboardData = {
  preferences: { preferredCurrency: string; warrantyReminderDays: number };
  converted: {
    baseCurrency: string;
    total: number;
    categories: {
      categoryId: number;
      name: string;
      total: number;
      count: number;
    }[];
    rates: { rateDate: string; isStale: boolean }[];
    unavailableCurrencies: string[];
  };
  warranty: {
    overdue: {
      id: number;
      name: string;
      categoryName: string;
      warrantyExpiryDate: Date;
      daysRemaining: number;
    }[];
    upcoming: {
      id: number;
      name: string;
      categoryName: string;
      warrantyExpiryDate: Date;
      daysRemaining: number;
    }[];
  };
};

const statusLabels: Record<Status, string> = {
  owned: "持有中",
  sold: "已售出",
  gifted: "已贈與",
  lost: "已遺失",
};

const statusStyles: Record<Status, string> = {
  owned: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  sold: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  gifted: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  lost: "bg-rose-500/10 text-rose-700 dark:text-rose-300",
};

const defaultDraft = (categoryId = ""): ItemDraft => ({
  name: "",
  merchantName: "",
  purchaseAmount: "",
  currency: "TWD",
  purchaseDate: new Date().toISOString().slice(0, 10),
  warrantyExpiryDate: "",
  categoryId,
  status: "owned",
  note: "",
  customFields: {},
});

const receiptReviewLabels: Record<ReceiptReviewField, string> = {
  merchantName: "商家名稱",
  purchaseAmount: "購買金額",
  currency: "幣別",
  purchaseDate: "購買日期",
};

function getLowConfidenceReceiptFields(suggestion: {
  merchantName: string | null;
  purchaseAmount: number | null;
  currency: string | null;
  purchaseDate: string | null;
  fieldConfidence: Record<ReceiptReviewField, "high" | "medium" | "low">;
}): ReceiptReviewField[] {
  return (Object.keys(receiptReviewLabels) as ReceiptReviewField[]).filter(field => {
    const value = suggestion[field];
    return value !== null && suggestion.fieldConfidence[field] === "low";
  });
}

function formatMoney(value: number | string, currency = "TWD") {
  const amount = Number(value || 0);
  try {
    return new Intl.NumberFormat("zh-TW", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString("zh-TW", { maximumFractionDigits: 2 })}`;
  }
}

function formatDate(value: Date | string) {
  const date =
    typeof value === "string" ? new Date(`${value}T00:00:00`) : value;
  return new Intl.DateTimeFormat("zh-TW", {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(date);
}

function daysHeld(value: Date | string) {
  const date =
    typeof value === "string" ? new Date(`${value}T00:00:00`) : value;
  const localToday = new Date();
  localToday.setHours(0, 0, 0, 0);
  return Math.max(
    0,
    Math.floor((localToday.getTime() - date.getTime()) / 86_400_000)
  );
}

function compactTotals(items: LedgerItem[], ownedOnly: boolean) {
  const grouped = new Map<string, { amount: number; count: number }>();
  for (const item of items) {
    if (ownedOnly && item.status !== "owned") continue;
    const current = grouped.get(item.currency) ?? { amount: 0, count: 0 };
    current.amount += Number(item.purchaseAmount);
    current.count += 1;
    grouped.set(item.currency, current);
  }
  return Array.from(grouped.entries()).map(([currency, value]) => ({
    currency,
    ...value,
  }));
}

async function loadImageForCanvas(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  dispose: () => void;
}> {
  try {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, dispose: () => bitmap.close() };
  } catch {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    try {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("無法讀取這張圖片。"));
        image.src = objectUrl;
      });
      if (!image.naturalWidth || !image.naturalHeight) throw new Error("無法讀取這張圖片。");
      return {
        source: image,
        width: image.naturalWidth,
        height: image.naturalHeight,
        dispose: () => URL.revokeObjectURL(objectUrl),
      };
    } catch {
      URL.revokeObjectURL(objectUrl);
      throw new Error("無法讀取這張圖片。請改用 JPEG、PNG，或使用 iPhone 重新拍攝後再試一次。");
    }
  }
}

export async function compressImage(file: File) {
  if (!isSupportedImageSource(file)) throw new Error("請選擇 JPEG、PNG、WebP 或 iPhone HEIC／HEIF 圖片檔案。");
  const image = await loadImageForCanvas(file);
  try {
    const longest = Math.max(image.width, image.height);
    const scale = Math.min(1, 1600 / longest);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("無法處理圖片。");
    context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(resolve, "image/webp", 0.84)
    );
    if (!blob) throw new Error("無法壓縮圖片。");
    if (blob.size > 5 * 1024 * 1024)
      throw new Error("壓縮後照片仍超過 5 MB，請換一張較小的圖片。");
    return new Promise<{ dataUrl: string; contentType: "image/jpeg" | "image/png" | "image/webp" }>(
      (resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          try {
            resolve(normalizedCanvasImage(blob, String(reader.result)));
          } catch (error) {
            reject(error);
          }
        };
        reader.onerror = () => reject(new Error("無法讀取壓縮後圖片。"));
        reader.readAsDataURL(blob);
      }
    );
  } finally {
    image.dispose();
  }
}

function parseCsv(content: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    const next = content[index + 1];
    if (char === '"' && quoted && next === '"') {
      cell += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(value => value.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell.trim());
  if (row.some(value => value.length > 0)) rows.push(row);
  return rows;
}

function csvEscape(value: string | number | null | undefined) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function normaliseStatus(value: string): Status | null {
  const status = value.trim().toLowerCase();
  const mapping: Record<string, Status> = {
    owned: "owned",
    持有中: "owned",
    持有: "owned",
    sold: "sold",
    已售出: "sold",
    售出: "sold",
    gifted: "gifted",
    已贈與: "gifted",
    贈與: "gifted",
    lost: "lost",
    已遺失: "lost",
    遺失: "lost",
  };
  return mapping[status] ?? null;
}

export default function Ledger({ mode = "active" }: { mode?: Mode }) {
  const { user } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const utils = trpc.useUtils();
  const [search, setSearch] = useState("");
  const [categoryIds, setCategoryIds] = useState<number[]>([]);
  const [statuses, setStatuses] = useState<Status[]>([]);
  const [amountMin, setAmountMin] = useState("");
  const [amountMax, setAmountMax] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [warrantyStatus, setWarrantyStatus] = useState<WarrantyFilter | "">("");
  const [sort, setSort] = useState("purchaseDate-desc");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [isOnline, setIsOnline] = useState(
    typeof navigator === "undefined" ? true : navigator.onLine
  );
  const [queuedItems, setQueuedItems] = useState<OfflineItem[]>([]);
  const [cachedItems, setCachedItems] = useState<LedgerItem[]>([]);
  const [itemDialogOpen, setItemDialogOpen] = useState(false);
  const [receiptHistoryOpen, setReceiptHistoryOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<LedgerItem | null>(null);
  const [draft, setDraft] = useState<ItemDraft>(defaultDraft());
  const [photo, setPhoto] = useState<{
    dataUrl: string;
    contentType: "image/jpeg" | "image/png" | "image/webp";
  } | null>(null);
  const [receipt, setReceipt] = useState<ReceiptImage | null>(null);
  const [saveReceipt, setSaveReceipt] = useState(false);
  const [saveReceiptHistory, setSaveReceiptHistory] = useState(false);
  const [receiptAnalysisId, setReceiptAnalysisId] = useState<number | null>(null);
  const [receiptReviewFields, setReceiptReviewFields] = useState<ReceiptReviewField[]>([]);
  const [receiptLines, setReceiptLines] = useState<ReceiptLineDraft[]>([]);
  const [receiptPreviewOpen, setReceiptPreviewOpen] = useState(false);
  const [receiptProofItemId, setReceiptProofItemId] = useState<number | null>(null);
  const [removeExistingPhoto, setRemoveExistingPhoto] = useState(false);
  const [categoryName, setCategoryName] = useState("");
  const [bulkCategory, setBulkCategory] = useState("");
  const [bulkStatus, setBulkStatus] = useState("");
  const [importHeaders, setImportHeaders] = useState<string[]>([]);
  const [importRows, setImportRows] = useState<string[][]>([]);
  const [importMapping, setImportMapping] = useState<ImportMapping>({
    name: "",
    purchaseAmount: "",
    purchaseDate: "",
    warrantyExpiryDate: "",
    category: "",
    currency: "",
    status: "",
    note: "",
  });
  const parentRef = useRef<HTMLDivElement>(null);
  const preferencesQuery = trpc.ledger.preferences.get.useQuery(undefined, {
    enabled: !!user,
  });
  const warrantyWindowDays = preferencesQuery.data?.warrantyReminderDays ?? 30;
  const queryFilters = useMemo(() => {
    const [sortBy, sortDirection] = sort.split("-") as [
      "purchaseDate" | "purchaseAmount",
      "asc" | "desc",
    ];
    return {
      categoryIds: categoryIds.length ? categoryIds : undefined,
      statuses: statuses.length ? statuses : undefined,
      minAmount: amountMin ? Number(amountMin) : undefined,
      maxAmount: amountMax ? Number(amountMax) : undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      warrantyStatus: warrantyStatus || undefined,
      warrantyWindowDays,
      includeDeleted: mode === "recycle",
      sortBy,
      sortDirection,
    };
  }, [
    amountMax,
    amountMin,
    categoryIds,
    endDate,
    mode,
    sort,
    startDate,
    statuses,
    warrantyStatus,
    warrantyWindowDays,
  ]);
  const categoriesQuery = trpc.ledger.categories.list.useQuery(undefined, {
    enabled: !!user,
  });
  const itemsQuery = trpc.ledger.items.list.useQuery(queryFilters, {
    enabled: !!user && isOnline,
    retry: false,
  });
  const dashboardQuery = trpc.ledger.items.dashboard.useQuery(queryFilters, {
    enabled: !!user && isOnline && mode === "active",
    retry: false,
  });
  const createItem = trpc.ledger.items.create.useMutation();
  const createItemsFromReceipt = trpc.ledger.items.createFromReceipt.useMutation();
  const updateItem = trpc.ledger.items.update.useMutation();
  const deleteItem = trpc.ledger.items.delete.useMutation();
  const restoreItem = trpc.ledger.items.restore.useMutation();
  const bulkUpdate = trpc.ledger.items.bulkUpdate.useMutation();
  const importItems = trpc.ledger.items.importRows.useMutation();
  const createCategory = trpc.ledger.categories.create.useMutation();
  const deleteCategory = trpc.ledger.categories.delete.useMutation();
  const updatePreferences = trpc.ledger.preferences.update.useMutation();
  const analyzePhoto = trpc.ledger.items.analyzePhoto.useMutation();
  const analyzeReceipt = trpc.ledger.items.analyzeReceipt.useMutation();
  const reanalyzeReceipt = trpc.ledger.items.receipt.reanalyze.useMutation();
  const receiptProofQuery = trpc.ledger.items.receipt.get.useQuery(
    { itemId: receiptProofItemId ?? 1 },
    { enabled: receiptProofItemId !== null }
  );
  const removeReceiptProof = trpc.ledger.items.receipt.remove.useMutation();
  const receiptHistoryQuery = trpc.ledger.items.receipt.history.useQuery(
    { itemId: editingItem?.id ?? 1 },
    { enabled: Boolean(editingItem?.receiptDocumentId) },
  );
  const recentReceiptHistoryQuery = trpc.ledger.items.receiptHistory.useQuery(undefined, { enabled: !!user });
  const categories = categoriesQuery.data ?? [];

  const refreshOffline = useCallback(async () => {
    setQueuedItems(
      await ledgerOfflineDb.pendingItems.orderBy("createdAt").toArray()
    );
    const stored = await ledgerOfflineDb.cache.get("items");
    setCachedItems((stored?.value as LedgerItem[]) ?? []);
  }, []);

  useEffect(() => {
    void refreshOffline();
  }, [refreshOffline]);
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  useEffect(() => {
    if (itemsQuery.data) {
      void ledgerOfflineDb.cache.put({
        key: "items",
        value: itemsQuery.data,
        updatedAt: Date.now(),
      });
      setCachedItems(itemsQuery.data);
    }
  }, [itemsQuery.data]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.key.toLowerCase() === "n" &&
        !itemDialogOpen &&
        !target?.matches("input, textarea, select, [contenteditable='true']")
      ) {
        event.preventDefault();
        openCreate();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [itemDialogOpen, categories]);

  const syncQueued = useCallback(async () => {
    if (!isOnline || queuedItems.length === 0) return;
    let synced = 0;
    for (const pending of queuedItems) {
      try {
        await createItem.mutateAsync({
          values: pending.values,
          image: pending.image ?? null,
        });
        if (pending.id) await ledgerOfflineDb.pendingItems.delete(pending.id);
        synced += 1;
      } catch {
        break;
      }
    }
    if (synced > 0) {
      await refreshOffline();
      await utils.ledger.items.list.invalidate();
      await utils.ledger.items.dashboard.invalidate();
      toast.success(`${synced} 筆離線紀錄已同步`);
    }
  }, [createItem, isOnline, queuedItems, refreshOffline, utils]);
  useEffect(() => {
    void syncQueued();
  }, [isOnline, queuedItems.length]);

  const sourceItems = isOnline ? (itemsQuery.data ?? cachedItems) : cachedItems;
  const queuedAsItems: LedgerItem[] = queuedItems.map((pending, index) => ({
    id: -(pending.id ?? index + 1),
    categoryId: pending.values.categoryId,
    categoryName:
      categories.find(category => category.id === pending.values.categoryId)
        ?.name ?? "待同步分類",
    name: pending.values.name,
    merchantName: pending.values.merchantName ?? null,
    purchaseAmount: String(pending.values.purchaseAmount),
    currency: pending.values.currency,
    purchaseDate: new Date(`${pending.values.purchaseDate}T00:00:00`),
    warrantyExpiryDate: pending.values.warrantyExpiryDate
      ? new Date(`${pending.values.warrantyExpiryDate}T00:00:00`)
      : null,
    status: pending.values.status,
    note: pending.values.note ?? null,
    imageUrl: pending.image?.dataUrl ?? null,
    receiptDocumentId: null,
    deletedAt: null,
  }));
  const visibleItems = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase("zh-TW");
    return [
      ...(mode === "active"
        ? sourceItems.filter(item => !item.deletedAt)
        : sourceItems.filter(item => item.deletedAt)),
      ...(mode === "active" ? queuedAsItems : []),
    ].filter(
      item =>
        !needle ||
        `${item.name} ${item.note ?? ""}`
          .toLocaleLowerCase("zh-TW")
          .includes(needle)
    );
  }, [mode, queuedAsItems, search, sourceItems]);
  const currentTotals = useMemo(
    () => compactTotals(visibleItems, true),
    [visibleItems]
  );
  const historicalTotals = useMemo(
    () => compactTotals(visibleItems, false),
    [visibleItems]
  );
  const dashboard = dashboardQuery.data as DashboardData | undefined;
  const virtualizer = useVirtualizer({
    count: visibleItems.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 96,
    overscan: 8,
  });
  const selectedItems = selected.filter(id =>
    visibleItems.some(item => item.id === id)
  );
  const allSelected =
    visibleItems.length > 0 && selectedItems.length === visibleItems.length;

  function openCreate() {
    setEditingItem(null);
    setDraft(defaultDraft(String(categories[0]?.id ?? "")));
    setPhoto(null);
    setReceipt(null);
    setSaveReceipt(false);
    setSaveReceiptHistory(false);
    setReceiptAnalysisId(null);
    setReceiptReviewFields([]);
    setReceiptLines([]);
    setReceiptPreviewOpen(false);
    setRemoveExistingPhoto(false);
    setItemDialogOpen(true);
  }

  function openEdit(item: LedgerItem) {
    if (item.id < 0) {
      toast.message("此離線紀錄將在恢復連線後自動同步。", {
        description: "目前可保留在本機佇列中。",
      });
      return;
    }
    setEditingItem(item);
    setDraft({
      name: item.name,
      merchantName: item.merchantName ?? "",
      purchaseAmount: String(item.purchaseAmount),
      currency: item.currency,
      purchaseDate: new Date(item.purchaseDate).toISOString().slice(0, 10),
      warrantyExpiryDate: item.warrantyExpiryDate
        ? new Date(item.warrantyExpiryDate).toISOString().slice(0, 10)
        : "",
      categoryId: String(item.categoryId),
      status: item.status,
      note: item.note ?? "",
      customFields: item.customFields ?? {},
    });
    setPhoto(null);
    setReceiptAnalysisId(null);
    setReceiptReviewFields([]);
    setRemoveExistingPhoto(false);
    setItemDialogOpen(true);
  }

  async function onPhotoChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const result = await compressImage(file);
      setPhoto(result);
      setRemoveExistingPhoto(false);
      if (!isOnline) {
        toast.message("照片已加入，但離線時無法自動辨識。", {
          description: "恢復連線後可自行填寫資料。",
        });
        return;
      }
      const outcome = await preparePhotoAutofill({
        photo: result,
        draft,
        categories,
        analyze: image => analyzePhoto.mutateAsync({ image }),
      });
      if (outcome.state === "manual") {
        toast.error(outcome.error, {
          description: "照片和原有表單內容已保留，您仍可直接手動填寫後儲存。",
        });
        return;
      }
      setDraft(outcome.draft);
      const confidenceLabel =
        outcome.suggestion.confidence === "high"
          ? "較高信心"
          : outcome.suggestion.confidence === "medium"
            ? "中等信心"
            : "低信心";
      toast.success("已依照片內容預填建議", {
        description: `${confidenceLabel}；請逐欄核對後再儲存。`,
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "照片處理失敗");
    }
  }

async function onReceiptChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const nextReceipt = await compressImage(file);
      setReceipt(nextReceipt);
      if (!isOnline) {
        toast.message("收據已拍攝，但離線時無法自動擷取。", {
          description: "恢復連線後可重新拍攝，或直接手動填寫。",
        });
        return;
      }
      const outcome = await prepareReceiptAutofill({
        photo: nextReceipt,
        draft,
        analyze: image => analyzeReceipt.mutateAsync({ image, saveHistory: saveReceiptHistory }),
      });
      if (outcome.state === "manual") {
        toast.error(outcome.error, {
          description: "原有表單內容已保留，您仍可直接手動填寫後儲存。",
        });
        return;
      }
      setDraft(outcome.draft);
      setReceiptAnalysisId(outcome.suggestion.historyId ?? null);
      setReceiptReviewFields(getLowConfidenceReceiptFields(outcome.suggestion));
      const lineItems = outcome.suggestion.lineItems ?? [];
      if (lineItems.length > 0) {
        setReceiptLines(lineItems.map(line => ({
          ...outcome.draft,
          clientId: crypto.randomUUID(),
          selected: true,
          name: line.name,
          purchaseAmount: line.purchaseAmount === null ? "" : String(line.purchaseAmount),
          evidence: line.evidence,
          fieldConfidence: line.fieldConfidence,
        })));
      }
      const confidenceLabel =
        outcome.suggestion.confidence === "high"
          ? "較高信心"
          : outcome.suggestion.confidence === "medium"
            ? "中等信心"
            : "低信心";
      toast.success("已依收據預填資料", {
        description: lineItems.length > 0 ? `辨識到 ${lineItems.length} 個明細品項；${confidenceLabel}，請逐項確認。` : `${confidenceLabel}；請核對商家、總金額與日期後再儲存。`,
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "收據處理失敗");
    }
  }

  async function onReanalyzeSavedReceipt() {
    if (!editingItem?.receiptDocumentId) return;
    try {
      const suggestion = await reanalyzeReceipt.mutateAsync({ itemId: editingItem.id });
      setDraft(current => applyReceiptSuggestion(current, suggestion));
      setReceiptAnalysisId(suggestion.historyId);
      setReceiptReviewFields(getLowConfidenceReceiptFields(suggestion));
      await utils.ledger.items.receipt.history.invalidate({ itemId: editingItem.id });
      toast.success("已重新分析私密收據", {
        description: "建議已預填在可編輯欄位；請核對標示為低信心的內容後再儲存。",
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "無法重新分析私密收據。");
    }
  }

  async function saveItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.categoryId) {
      toast.error("請選擇分類");
      return;
    }
    const values = {
      ...draft,
      merchantName: draft.merchantName || null,
      purchaseAmount: Number(draft.purchaseAmount),
      categoryId: Number(draft.categoryId),
      warrantyExpiryDate: draft.warrantyExpiryDate || null,
      note: draft.note || null,
    };
    if (!Number.isFinite(values.purchaseAmount) || values.purchaseAmount <= 0) {
      toast.error("購買金額必須大於 0");
      return;
    }
    try {
      if (!editingItem && receipt && saveReceipt && !isOnline) {
        toast.error("離線時無法私密保存收據", {
          description: "請恢復連線後再建立附有購買憑證的物品。",
        });
        return;
      }
      if (!isOnline && !editingItem) {
        await ledgerOfflineDb.pendingItems.add({
          clientId: crypto.randomUUID(),
          values,
          image: photo,
          createdAt: Date.now(),
        });
        await refreshOffline();
        toast.success("已安全儲存在此裝置，恢復連線後會自動同步。");
      } else if (editingItem) {
        await updateItem.mutateAsync({
          id: editingItem.id,
          values,
          image: photo,
          removeImage: removeExistingPhoto,
        });
        toast.success("物品已更新");
      } else {
        if (receipt && saveReceipt) {
          await createItemsFromReceipt.mutateAsync({
            items: [values],
            receipt,
            saveReceipt: true,
            receiptAnalysisId: receiptAnalysisId ?? undefined,
          });
          toast.success("已加入帳本並私密保存購買憑證");
        } else {
          await createItem.mutateAsync({ values, image: photo });
          toast.success("已加入帳本");
        }
      }
      setItemDialogOpen(false);
      await utils.ledger.items.list.invalidate();
      await utils.ledger.items.dashboard.invalidate();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "儲存失敗，請再試一次。"
      );
    }
  }

  async function saveReceiptLines() {
    const selectedLines = receiptLines.filter(line => line.selected);
    if (!selectedLines.length) {
      toast.error("請至少選擇一個明細品項。");
      return;
    }
    if (!isOnline) {
      toast.error("離線時無法分析或拆分收據。", {
        description: "請恢復連線後再建立多件物品。",
      });
      return;
    }
    const invalid = selectedLines.find(
      line =>
        !line.name.trim() ||
        !line.categoryId ||
        !Number.isFinite(Number(line.purchaseAmount)) ||
        Number(line.purchaseAmount) <= 0
    );
    if (invalid) {
      toast.error("請為每個選取品項填寫名稱、有效金額與分類。");
      return;
    }
    try {
      const result = await createItemsFromReceipt.mutateAsync({
        items: selectedLines.map(
          ({ clientId: _clientId, selected: _selected, evidence: _evidence, fieldConfidence: _fieldConfidence, ...line }) => ({
            ...line,
            merchantName: line.merchantName || null,
            purchaseAmount: Number(line.purchaseAmount),
            categoryId: Number(line.categoryId),
            warrantyExpiryDate: line.warrantyExpiryDate || null,
            note: line.note || null,
          })
        ),
        receipt: saveReceipt ? receipt : null,
        saveReceipt,
        receiptAnalysisId: receiptAnalysisId ?? undefined,
      });
      setReceiptPreviewOpen(false);
      setReceiptLines([]);
      setReceipt(null);
      setSaveReceipt(false);
      await utils.ledger.items.list.invalidate();
      await utils.ledger.items.dashboard.invalidate();
      toast.success(
        `已建立 ${result.created} 件物品${result.receiptSaved ? "，並私密保存購買憑證" : ""}`
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "無法建立收據明細品項，請再試一次。"
      );
    }
  }

  async function removeItems(ids: number[]) {
    const serverIds = ids.filter(id => id > 0);
    if (!serverIds.length) return;
    await deleteItem.mutateAsync({ ids: serverIds });
    setSelected([]);
    await utils.ledger.items.list.invalidate();
    await utils.ledger.items.dashboard.invalidate();
    toast.success("已移至回收桶", { description: "您可隨時從回收桶還原。" });
  }

  async function restoreItems(ids: number[]) {
    await restoreItem.mutateAsync({ ids });
    setSelected([]);
    await utils.ledger.items.invalidate();
    toast.success("物品已還原至帳本");
  }

  async function applyBulkUpdate() {
    if (!selectedItems.length || (!bulkCategory && !bulkStatus)) return;
    await bulkUpdate.mutateAsync({
      ids: selectedItems.filter(id => id > 0),
      categoryId: bulkCategory ? Number(bulkCategory) : undefined,
      status: bulkStatus ? (bulkStatus as Status) : undefined,
    });
    setSelected([]);
    setBulkCategory("");
    setBulkStatus("");
    await utils.ledger.items.list.invalidate();
    await utils.ledger.items.dashboard.invalidate();
    toast.success("已更新選取項目");
  }

  function exportCsv() {
    const header = [
      "名稱",
      "購買金額",
      "幣別",
      "購買日期",
      "保固到期日",
      "分類",
      "狀態",
      "備註",
    ];
    const content = [
      header,
      ...visibleItems.map(item => [
        item.name,
        item.purchaseAmount,
        item.currency,
        new Date(item.purchaseDate).toISOString().slice(0, 10),
        item.warrantyExpiryDate
          ? new Date(item.warrantyExpiryDate).toISOString().slice(0, 10)
          : "",
        item.categoryName,
        item.status,
        item.note ?? "",
      ]),
    ]
      .map(row => row.map(csvEscape).join(","))
      .join("\r\n");
    const href = URL.createObjectURL(
      new Blob([`\uFEFF${content}`], { type: "text/csv;charset=utf-8" })
    );
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `珍藏帳本_${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(href);
    toast.success(`已匯出 ${visibleItems.length} 筆目前結果`);
  }

  function printInsuranceReport() {
    if (!visibleItems.length) {
      toast.error("目前篩選沒有可列入報表的物品。");
      return;
    }
    window.print();
  }

  async function onImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const parsed = parseCsv(
      await file.text().then(text => text.replace(/^\uFEFF/, ""))
    );
    if (parsed.length < 2) {
      toast.error("CSV 必須包含標題列與至少一筆資料。");
      return;
    }
    const headers = parsed[0];
    const findHeader = (...names: string[]) =>
      headers.find(header => names.includes(header)) ?? "";
    setImportHeaders(headers);
    setImportRows(parsed.slice(1, 251));
    setImportMapping({
      name: findHeader("名稱", "name", "Name"),
      purchaseAmount: findHeader(
        "購買金額",
        "金額",
        "purchaseAmount",
        "amount"
      ),
      purchaseDate: findHeader("購買日期", "日期", "purchaseDate", "date"),
      warrantyExpiryDate: findHeader(
        "保固到期日",
        "保固",
        "warrantyExpiryDate",
        "warranty"
      ),
      category: findHeader("分類", "category"),
      currency: findHeader("幣別", "currency"),
      status: findHeader("狀態", "status"),
      note: findHeader("備註", "note", "notes"),
    });
  }

  const importPreview = useMemo(() => {
    const index = (field: keyof ImportMapping) =>
      importHeaders.indexOf(importMapping[field]);
    const otherCategory =
      categories.find(category => category.name === "其他")?.id ??
      categories[0]?.id;
    return importRows.map((row, rowIndex) => {
      const value = (field: keyof ImportMapping) => {
        const position = index(field);
        return position >= 0 ? (row[position] ?? "") : "";
      };
      const name = value("name").trim();
      const amount = Number(value("purchaseAmount").replace(/,/g, ""));
      const rawDate = value("purchaseDate").replaceAll("/", "-");
      const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : "";
      const warrantyRawDate = value("warrantyExpiryDate").replaceAll("/", "-");
      const warrantyExpiryDate =
        warrantyRawDate && /^\d{4}-\d{2}-\d{2}$/.test(warrantyRawDate)
          ? warrantyRawDate
          : "";
      const category = categories.find(
        entry => entry.name === value("category").trim()
      );
      const status = value("status")
        ? normaliseStatus(value("status"))
        : "owned";
      const errors = [
        !name && "缺少名稱",
        (!Number.isFinite(amount) || amount <= 0) && "金額無效",
        !date && "日期需為 YYYY-MM-DD",
        warrantyRawDate && !warrantyExpiryDate && "保固日期需為 YYYY-MM-DD",
        warrantyExpiryDate && warrantyExpiryDate < date && "保固早於購買日期",
        !status && "狀態無效",
      ].filter(Boolean) as string[];
      return {
        rowIndex: rowIndex + 2,
        name,
        errors,
        value: {
          name,
          purchaseAmount: amount,
          purchaseDate: date,
          warrantyExpiryDate: warrantyExpiryDate || null,
          categoryId: category?.id ?? otherCategory,
          currency: (value("currency") || "TWD").toUpperCase(),
          status: status ?? "owned",
          note: value("note") || null,
        },
        categoryFallback: !category && Boolean(value("category")),
      };
    });
  }, [categories, importHeaders, importMapping, importRows]);

  async function commitImport() {
    if (
      !importMapping.name ||
      !importMapping.purchaseAmount ||
      !importMapping.purchaseDate
    ) {
      toast.error("請對應名稱、購買金額與購買日期欄位。");
      return;
    }
    const invalid = importPreview.filter(row => row.errors.length);
    if (invalid.length) {
      toast.error(
        `仍有 ${invalid.length} 筆資料無法匯入，請先修正欄位對應或來源檔案。`
      );
      return;
    }
    await importItems.mutateAsync({
      rows: importPreview.map(row => row.value),
    });
    setImportDialogOpen(false);
    await utils.ledger.items.invalidate();
    toast.success(`已匯入 ${importPreview.length} 筆物品`);
  }

  const heading = mode === "recycle" ? "回收桶" : "我的帳本";
  return (
    <div className="mx-auto max-w-7xl space-y-5 pb-8">
      <section className="relative overflow-hidden rounded-[1.75rem] bg-[#0c332e] px-5 py-6 text-[#f8f4e9] shadow-[0_24px_60px_-32px_rgba(12,51,46,0.65)] sm:px-7 sm:py-8">
        <div className="absolute inset-y-0 right-0 w-2/5 bg-[radial-gradient(circle_at_80%_15%,rgba(216,197,143,0.22),transparent_50%)]" />
        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="mb-2 text-xs font-semibold tracking-[0.18em] text-[#d8c58f]">
              CHERISH LEDGER
            </p>
            <h1 className="font-serif text-3xl tracking-tight sm:text-4xl">
              {heading}
            </h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-[#e8e1cd]/80">
              妥善記下每一件值得珍視的物品；資產、記憶與資料主控權，都在您手中。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="rounded-xl text-[#f8f4e9] hover:bg-white/10 hover:text-white"
              onClick={() => toggleTheme?.()}
              aria-label="切換深色模式"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </Button>
            {mode === "active" && (
              <Button
                variant="ghost"
                size="icon"
                className="rounded-xl text-[#f8f4e9] hover:bg-white/10 hover:text-white"
                onClick={() => setPreferencesOpen(true)}
                aria-label="帳本偏好設定"
              >
                <Settings2 className="h-4 w-4" />
              </Button>
            )}
            {mode === "active" && (
              <Button
                variant="ghost"
                size="icon"
                className="rounded-xl text-[#f8f4e9] hover:bg-white/10 hover:text-white"
                onClick={() => setReceiptHistoryOpen(true)}
                aria-label="收據辨識歷程"
              >
                <History className="h-4 w-4" />
              </Button>
            )}
            {mode === "active" && (
              <Button
                onClick={openCreate}
                className="rounded-xl bg-[#d8c58f] text-[#143f38] hover:bg-[#eadbb0]"
              >
                <Plus className="mr-2 h-4 w-4" />
                新增物品{" "}
                <kbd className="ml-2 hidden rounded bg-[#143f38]/10 px-1.5 py-0.5 text-[10px] sm:inline">
                  N
                </kbd>
              </Button>
            )}
          </div>
        </div>
      </section>

      {!isOnline && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <strong>離線模式</strong>
            <p className="mt-0.5 text-xs opacity-80">
              新的物品會安全保留在此裝置，恢復連線後自動同步。
            </p>
          </div>
        </div>
      )}
      {queuedItems.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#e8f2ef] px-4 py-3 text-sm text-[#165c51] dark:bg-emerald-950/40 dark:text-emerald-200">
          <span>
            <strong>{queuedItems.length} 筆</strong>紀錄等待同步
          </span>
          <Button
            variant="outline"
            size="sm"
            className="rounded-lg border-[#83b6ab]"
            disabled={!isOnline || createItem.isPending}
            onClick={() => void syncQueued()}
          >
            <RefreshCw
              className={`mr-2 h-3.5 w-3.5 ${createItem.isPending ? "animate-spin" : ""}`}
            />
            立即同步
          </Button>
        </div>
      )}

      {mode === "active" ? (
        <>
          <section className="grid gap-3 md:grid-cols-3">
            <TotalCard
              eyebrow="目前持有"
              label="仍在身邊的資產"
              totals={currentTotals}
              fallback="尚未有持有中的物品"
              tone="emerald"
            />
            <TotalCard
              eyebrow="歷史累積"
              label="所有未刪除的購入紀錄"
              totals={historicalTotals}
              fallback="目前篩選沒有物品"
              tone="sand"
            />
            <ConvertedTotalCard dashboard={dashboard} />
          </section>
          <AssetInsights dashboard={dashboard} />
        </>
      ) : (
        <section className="rounded-2xl border border-dashed bg-muted/30 px-5 py-4 text-sm text-muted-foreground">
          <ArchiveRestore className="mr-2 inline h-4 w-4" />
          回收桶中的物品不會計入資產總額。選取後可安全還原至帳本。
        </section>
      )}

      <section className="rounded-[1.5rem] border bg-card p-3 shadow-[0_14px_35px_-26px_rgba(20,63,56,0.35)] sm:p-4">
        <div className="flex flex-col gap-3 lg:flex-row">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="搜尋名稱或備註"
              className="h-11 rounded-xl border-0 bg-muted/70 pl-10 focus-visible:ring-2"
            />
          </div>
          <div className="flex gap-2">
            <Select value={sort} onValueChange={setSort}>
              <SelectTrigger className="h-11 min-w-40 rounded-xl">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="purchaseDate-desc">
                  購買日期：新到舊
                </SelectItem>
                <SelectItem value="purchaseDate-asc">
                  購買日期：舊到新
                </SelectItem>
                <SelectItem value="purchaseAmount-desc">
                  價格：高到低
                </SelectItem>
                <SelectItem value="purchaseAmount-asc">價格：低到高</SelectItem>
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              className="h-11 rounded-xl"
              onClick={() => setAdvancedOpen(value => !value)}
            >
              <Filter className="mr-2 h-4 w-4" />
              篩選{" "}
              <ChevronDown
                className={`ml-1 h-3.5 w-3.5 transition-transform ${advancedOpen ? "rotate-180" : ""}`}
              />
            </Button>
          </div>
        </div>
        <div
          className="mt-3 flex gap-2 overflow-x-auto pb-1"
          aria-label="分類篩選"
        >
          {categories.map(category => {
            const active = categoryIds.includes(category.id);
            return (
              <button
                key={category.id}
                onClick={() =>
                  setCategoryIds(current =>
                    active
                      ? current.filter(id => id !== category.id)
                      : [...current, category.id]
                  )
                }
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition ${active ? "bg-[#166458] text-white" : "bg-muted text-muted-foreground hover:bg-accent"}`}
              >
                {category.name}
              </button>
            );
          })}
          <button
            onClick={() => setCategoryDialogOpen(true)}
            className="whitespace-nowrap rounded-full border border-dashed px-3 py-1.5 text-xs text-muted-foreground hover:border-[#166458] hover:text-[#166458]"
          >
            管理分類
          </button>
        </div>
        {advancedOpen && (
          <div className="mt-4 grid gap-3 border-t pt-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="最低金額">
              <Input
                type="number"
                min="0"
                inputMode="decimal"
                value={amountMin}
                onChange={event => setAmountMin(event.target.value)}
                placeholder="不限"
              />
            </Field>
            <Field label="最高金額">
              <Input
                type="number"
                min="0"
                inputMode="decimal"
                value={amountMax}
                onChange={event => setAmountMax(event.target.value)}
                placeholder="不限"
              />
            </Field>
            <Field label="購買日期從">
              <Input
                type="date"
                value={startDate}
                onChange={event => setStartDate(event.target.value)}
              />
            </Field>
            <Field label="購買日期至">
              <Input
                type="date"
                value={endDate}
                onChange={event => setEndDate(event.target.value)}
              />
            </Field>
            <Field label="保固狀態">
              <Select
                value={warrantyStatus || "all"}
                onValueChange={value =>
                  setWarrantyStatus(
                    value === "all" ? "" : (value as WarrantyFilter)
                  )
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部保固狀態</SelectItem>
                  <SelectItem value="overdue">已到期</SelectItem>
                  <SelectItem value="upcoming">
                    {warrantyWindowDays} 天內到期
                  </SelectItem>
                  <SelectItem value="covered">保固有效</SelectItem>
                  <SelectItem value="none">未登錄保固</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <div className="sm:col-span-2 lg:col-span-3">
              <p className="mb-2 text-xs font-medium text-muted-foreground">
                狀態
              </p>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(statusLabels) as Status[]).map(status => (
                  <button
                    key={status}
                    onClick={() =>
                      setStatuses(current =>
                        current.includes(status)
                          ? current.filter(item => item !== status)
                          : [...current, status]
                      )
                    }
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${statuses.includes(status) ? statusStyles[status] : "bg-muted text-muted-foreground"}`}
                  >
                    {statusLabels[status]}
                  </button>
                ))}
                <button
                  className="px-2 text-xs text-muted-foreground underline-offset-4 hover:underline"
                  onClick={() => {
                    setStatuses([]);
                    setAmountMin("");
                    setAmountMax("");
                    setStartDate("");
                    setEndDate("");
                    setCategoryIds([]);
                    setWarrantyStatus("");
                  }}
                >
                  清除篩選
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-[1.5rem] border bg-card shadow-[0_14px_35px_-26px_rgba(20,63,56,0.3)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
          <div>
            <h2 className="font-semibold">
              {mode === "recycle" ? "已刪除的物品" : "物品清單"}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {visibleItems.length} 筆結果{search && " · 本機即時搜尋"}
            </p>
          </div>
          <div className="flex gap-2">
            {mode === "active" && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-lg"
                  onClick={printInsuranceReport}
                  disabled={!visibleItems.length}
                >
                  <FileText className="mr-1.5 h-3.5 w-3.5" />
                  PDF 報表
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-lg"
                  onClick={exportCsv}
                  disabled={!visibleItems.length}
                >
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                  匯出
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-lg"
                  onClick={() => setImportDialogOpen(true)}
                >
                  <Upload className="mr-1.5 h-3.5 w-3.5" />
                  匯入
                </Button>
              </>
            )}
          </div>
        </div>
        {selectedItems.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b bg-muted/50 px-4 py-2.5 text-sm">
            <span className="mr-1 font-medium">
              已選取 {selectedItems.length} 筆
            </span>
            {mode === "active" ? (
              <>
                <Select value={bulkCategory} onValueChange={setBulkCategory}>
                  <SelectTrigger className="h-8 w-32 bg-background text-xs">
                    <SelectValue placeholder="改分類" />
                  </SelectTrigger>
                  <SelectContent>
                    {categories.map(category => (
                      <SelectItem key={category.id} value={String(category.id)}>
                        {category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={bulkStatus} onValueChange={setBulkStatus}>
                  <SelectTrigger className="h-8 w-32 bg-background text-xs">
                    <SelectValue placeholder="改狀態" />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(statusLabels) as Status[]).map(status => (
                      <SelectItem key={status} value={status}>
                        {statusLabels[status]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  className="h-8 rounded-lg"
                  onClick={() => void applyBulkUpdate()}
                  disabled={
                    (!bulkCategory && !bulkStatus) || bulkUpdate.isPending
                  }
                >
                  套用
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 text-destructive hover:text-destructive"
                  onClick={() => void removeItems(selectedItems)}
                >
                  <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                  移至回收桶
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                className="h-8 rounded-lg"
                onClick={() => void restoreItems(selectedItems)}
              >
                <ArchiveRestore className="mr-1.5 h-3.5 w-3.5" />
                還原
              </Button>
            )}
            <button
              className="ml-auto text-xs text-muted-foreground hover:underline"
              onClick={() => setSelected([])}
            >
              取消
            </button>
          </div>
        )}
        {itemsQuery.isLoading && isOnline ? (
          <div className="flex min-h-72 items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-[#166458]" />
          </div>
        ) : visibleItems.length === 0 ? (
          <EmptyState mode={mode} onCreate={openCreate} />
        ) : (
          <div ref={parentRef} className="h-[min(59vh,660px)] overflow-auto">
            <div
              style={{
                height: virtualizer.getTotalSize(),
                position: "relative",
              }}
            >
              {virtualizer.getVirtualItems().map(virtualRow => {
                const item = visibleItems[virtualRow.index];
                const checked = selectedItems.includes(item.id);
                return (
                  <div
                    key={item.id}
                    className="absolute left-0 top-0 w-full px-3 sm:px-4"
                    style={{
                      height: virtualRow.size,
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                  >
                    <div className="grid h-full grid-cols-[auto_1fr_auto] items-center gap-3 border-b py-3">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() =>
                          setSelected(current =>
                            checked
                              ? current.filter(id => id !== item.id)
                              : [...current, item.id]
                          )
                        }
                        aria-label={`選取 ${item.name}`}
                      />
                      <button
                        className="min-w-0 text-left"
                        onClick={() => openEdit(item)}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate font-medium">
                            {item.name}
                          </span>
                          {item.id < 0 && (
                            <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              待同步
                            </span>
                          )}
                          <span
                            className={`hidden rounded-full px-2 py-0.5 text-[10px] font-medium sm:inline ${statusStyles[item.status]}`}
                          >
                            {statusLabels[item.status]}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                          <span>{item.categoryName}</span>
                          <span>購入 {formatDate(item.purchaseDate)}</span>
                          {Object.keys(item.customFields ?? {}).length > 0 && (
                            <span>{Object.keys(item.customFields ?? {}).length} 個自訂欄位</span>
                          )}
                          {mode === "active" && item.status === "owned" && (
                            <span>持有 {daysHeld(item.purchaseDate)} 天</span>
                          )}
                        </div>
                      </button>
                      <div className="flex items-center gap-1.5">
                        <p className="hidden text-right text-sm font-semibold sm:block">
                          {formatMoney(item.purchaseAmount, item.currency)}
                        </p>
                        {mode === "active" ? (
                          <>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 rounded-lg"
                              onClick={() => openEdit(item)}
                              aria-label={`編輯 ${item.name}`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            {item.receiptDocumentId && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 rounded-lg text-[#8d661f] hover:text-[#6b4e17] dark:text-amber-300"
                                onClick={() => setReceiptProofItemId(item.id)}
                                aria-label={`查看 ${item.name} 的購買憑證`}
                              >
                                <ShieldCheck className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 rounded-lg text-destructive hover:text-destructive"
                              onClick={() => void removeItems([item.id])}
                              aria-label={`刪除 ${item.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="rounded-lg text-[#166458]"
                            onClick={() => void restoreItems([item.id])}
                          >
                            <ArchiveRestore className="mr-1.5 h-3.5 w-3.5" />
                            還原
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      <ItemDialog
        open={itemDialogOpen}
        onOpenChange={setItemDialogOpen}
        draft={draft}
        setDraft={setDraft}
        categories={categories}
        editingItem={editingItem}
        photo={photo}
        setPhoto={setPhoto}
        isAnalyzing={analyzePhoto.isPending}
        isAnalyzingReceipt={analyzeReceipt.isPending}
        receiptReviewFields={receiptReviewFields}
        onReceiptFieldReviewed={field => setReceiptReviewFields(current => current.filter(value => value !== field))}
        receiptSelected={!editingItem && Boolean(receipt)}
        saveReceiptHistory={saveReceiptHistory}
        setSaveReceiptHistory={setSaveReceiptHistory}
        receiptAnalysisId={receiptAnalysisId}
        receiptLineCount={receiptLines.length}
        saveReceipt={saveReceipt}
        setSaveReceipt={setSaveReceipt}
        removeExistingPhoto={removeExistingPhoto}
        setRemoveExistingPhoto={setRemoveExistingPhoto}
        onPhotoChange={onPhotoChange}
        onReceiptChange={onReceiptChange}
        onReviewReceiptItems={() => setReceiptPreviewOpen(true)}
        receiptHistory={(receiptHistoryQuery.data ?? []) as ReceiptHistoryEntry[]}
        isLoadingReceiptHistory={receiptHistoryQuery.isLoading}
        onReanalyzeSavedReceipt={() => void onReanalyzeSavedReceipt()}
        isReanalyzingSavedReceipt={reanalyzeReceipt.isPending}
        onSubmit={saveItem}
        isSubmitting={
          createItem.isPending ||
          updateItem.isPending ||
          createItemsFromReceipt.isPending
        }
      />
      <ReceiptSplitDialog
        open={receiptPreviewOpen}
        onOpenChange={open => {
          setReceiptPreviewOpen(open);
          if (!open) setItemDialogOpen(true);
        }}
        lines={receiptLines}
        setLines={setReceiptLines}
        categories={categories}
        receiptSelected={Boolean(receipt)}
        saveReceipt={saveReceipt}
        setSaveReceipt={setSaveReceipt}
        onCreate={() => void saveReceiptLines()}
        isCreating={createItemsFromReceipt.isPending}
      />
      <ReceiptProofDialog
        open={receiptProofItemId !== null}
        onOpenChange={open => {
          if (!open) setReceiptProofItemId(null);
        }}
        proof={receiptProofQuery.data}
        isLoading={receiptProofQuery.isLoading}
        onRemove={async () => {
          if (receiptProofItemId === null) return;
          try {
            await removeReceiptProof.mutateAsync({ itemId: receiptProofItemId });
            await utils.ledger.items.list.invalidate();
            setReceiptProofItemId(null);
            toast.success("已移除購買憑證的帳本關聯");
          } catch (error) {
            toast.error(
              error instanceof Error ? error.message : "無法移除購買憑證。"
            );
          }
        }}
        isRemoving={removeReceiptProof.isPending}
      />
      <ReceiptHistoryDialog
        open={receiptHistoryOpen}
        onOpenChange={setReceiptHistoryOpen}
        entries={(recentReceiptHistoryQuery.data ?? []) as ReceiptHistoryEntry[]}
        isLoading={recentReceiptHistoryQuery.isLoading}
      />
      <CategoryDialog
        open={categoryDialogOpen}
        onOpenChange={setCategoryDialogOpen}
        categories={categories}
        categoryName={categoryName}
        setCategoryName={setCategoryName}
        onCreate={async () => {
          if (!categoryName.trim()) return;
          try {
            await createCategory.mutateAsync({ name: categoryName.trim() });
            setCategoryName("");
            await utils.ledger.categories.invalidate();
            toast.success("已新增自訂分類");
          } catch {
            toast.error("分類名稱已存在或無法新增。");
          }
        }}
        onDelete={async id => {
          try {
            await deleteCategory.mutateAsync({ id });
            await utils.ledger.categories.invalidate();
            toast.success("已刪除自訂分類");
          } catch (error) {
            toast.error(
              error instanceof Error ? error.message : "無法刪除分類"
            );
          }
        }}
      />
      <ImportDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        headers={importHeaders}
        mapping={importMapping}
        setMapping={setImportMapping}
        preview={importPreview}
        onFile={onImportFile}
        onCommit={() => void commitImport()}
        isImporting={importItems.isPending}
      />
      <PreferencesDialog
        open={preferencesOpen}
        onOpenChange={setPreferencesOpen}
        preferences={dashboard?.preferences}
        isSaving={updatePreferences.isPending}
        onSave={async values => {
          await updatePreferences.mutateAsync(values);
          await utils.ledger.items.dashboard.invalidate();
          setPreferencesOpen(false);
          toast.success("帳本偏好設定已更新");
        }}
      />
      {mode === "active" && (
        <PrintableInsuranceReport items={visibleItems} dashboard={dashboard} />
      )}
    </div>
  );
}

function TotalCard({
  eyebrow,
  label,
  totals,
  fallback,
  tone,
}: {
  eyebrow: string;
  label: string;
  totals: { currency: string; amount: number; count: number }[];
  fallback: string;
  tone: "emerald" | "sand";
}) {
  const accent =
    tone === "emerald"
      ? "bg-[#e8f2ef] text-[#165c51] dark:bg-emerald-950/40 dark:text-emerald-200"
      : "bg-[#f5eedc] text-[#765c25] dark:bg-amber-950/30 dark:text-amber-200";
  return (
    <article className={`rounded-[1.35rem] p-5 ${accent}`}>
      <p className="text-xs font-semibold tracking-[0.14em] opacity-70">
        {eyebrow}
      </p>
      <h2 className="mt-1 text-sm opacity-80">{label}</h2>
      {totals.length ? (
        <div className="mt-4 space-y-1">
          {totals.map(total => (
            <div
              key={total.currency}
              className="flex items-baseline justify-between gap-3"
            >
              <span className="text-2xl font-semibold tracking-tight sm:text-3xl">
                {formatMoney(total.amount, total.currency)}
              </span>
              <span className="text-xs opacity-70">{total.count} 件</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-4 text-sm opacity-70">{fallback}</p>
      )}
    </article>
  );
}

const chartColors = [
  "#166458",
  "#c69a4b",
  "#4f8fa4",
  "#a86a5b",
  "#7b6aa8",
  "#62865a",
];

function ConvertedTotalCard({
  dashboard,
}: {
  dashboard: DashboardData | undefined;
}) {
  const converted = dashboard?.converted;
  const rateDate = converted?.rates
    .map(rate => rate.rateDate)
    .sort()
    .at(-1);
  return (
    <article className="rounded-[1.35rem] bg-[#0c332e] p-5 text-[#f8f4e9]">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-semibold tracking-[0.14em] text-[#d8c58f]">
            合併估值
          </p>
          <h2 className="mt-1 text-sm text-[#e8e1cd]/80">
            依基準幣別換算的持有資產
          </h2>
        </div>
        <CircleDollarSign className="h-5 w-5 text-[#d8c58f]" />
      </div>
      {converted ? (
        <>
          <p className="mt-4 text-3xl font-semibold tracking-tight">
            {formatMoney(converted.total, converted.baseCurrency)}
          </p>
          <p className="mt-2 text-xs leading-5 text-[#e8e1cd]/75">
            參考匯率：{rateDate ?? "尚無匯率"}
            {converted.rates.some(rate => rate.isStale) ? "（暫用快取）" : ""}
          </p>
          {converted.unavailableCurrencies.length > 0 && (
            <p className="mt-1 text-xs text-amber-200">
              未納入：{converted.unavailableCurrencies.join("、")}
            </p>
          )}
        </>
      ) : (
        <p className="mt-4 text-sm text-[#e8e1cd]/75">
          正在整理您的匯率與合併估值…
        </p>
      )}
    </article>
  );
}

function AssetInsights({
  dashboard,
}: {
  dashboard: DashboardData | undefined;
}) {
  const categories = dashboard?.converted.categories ?? [];
  const alerts = [
    ...(dashboard?.warranty.overdue ?? []),
    ...(dashboard?.warranty.upcoming ?? []),
  ];
  return (
    <section className="grid gap-4 lg:grid-cols-[1.15fr_0.85fr]">
      <article className="rounded-[1.5rem] border bg-card p-5 shadow-[0_14px_35px_-26px_rgba(20,63,56,0.28)]">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold tracking-[0.14em] text-[#166458] dark:text-emerald-300">
              ASSET MIX
            </p>
            <h2 className="mt-1 font-semibold">分類資產分布</h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              以 {dashboard?.converted.baseCurrency ?? "TWD"}{" "}
              換算，僅計入目前持有物品。
            </p>
          </div>
          <ChartPie className="h-5 w-5 text-muted-foreground" />
        </div>
        {categories.length ? (
          <div className="mt-3 grid items-center gap-3 sm:grid-cols-[180px_1fr]">
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={categories}
                    dataKey="total"
                    nameKey="name"
                    innerRadius={47}
                    outerRadius={70}
                    paddingAngle={3}
                  >
                    {categories.map((category, index) => (
                      <Cell
                        key={category.categoryId}
                        fill={chartColors[index % chartColors.length]}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(value: number) =>
                      formatMoney(value, dashboard?.converted.baseCurrency)
                    }
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-2">
              {categories.slice(0, 5).map((category, index) => (
                <div
                  key={category.categoryId}
                  className="flex items-center justify-between gap-3 text-sm"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <i
                      className="h-2.5 w-2.5 rounded-full"
                      style={{
                        background: chartColors[index % chartColors.length],
                      }}
                    />
                    <span className="truncate">{category.name}</span>
                  </span>
                  <span className="shrink-0 font-medium">
                    {formatMoney(
                      category.total,
                      dashboard?.converted.baseCurrency
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="mt-4 rounded-xl bg-muted/60 p-4 text-sm text-muted-foreground">
            新增第一件物品後，這裡會呈現分類資產分布。
          </div>
        )}
      </article>
      <article className="rounded-[1.5rem] border bg-card p-5 shadow-[0_14px_35px_-26px_rgba(20,63,56,0.28)]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-[0.14em] text-[#b2772f] dark:text-amber-300">
              WARRANTY WATCH
            </p>
            <h2 className="mt-1 font-semibold">保固提醒</h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              提示到期前 {dashboard?.preferences.warrantyReminderDays ?? 30}{" "}
              天與已到期的持有物品。
            </p>
          </div>
          <ShieldCheck className="h-5 w-5 text-muted-foreground" />
        </div>
        {alerts.length ? (
          <div className="mt-3 space-y-2">
            {alerts.slice(0, 4).map(item => (
              <div
                key={item.id}
                className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-sm ${item.daysRemaining < 0 ? "bg-rose-500/10" : "bg-amber-500/10"}`}
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">{item.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {item.categoryName} · 到期{" "}
                    {formatDate(item.warrantyExpiryDate)}
                  </p>
                </div>
                <span
                  className={`shrink-0 text-xs font-semibold ${item.daysRemaining < 0 ? "text-rose-700 dark:text-rose-300" : "text-amber-700 dark:text-amber-300"}`}
                >
                  {item.daysRemaining < 0
                    ? `逾期 ${Math.abs(item.daysRemaining)} 天`
                    : item.daysRemaining === 0
                      ? "今日到期"
                      : `${item.daysRemaining} 天後`}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-4 rounded-xl bg-[#e8f2ef] p-4 text-sm text-[#165c51] dark:bg-emerald-950/40 dark:text-emerald-200">
            <CalendarClock className="mr-2 inline h-4 w-4" />
            目前沒有近期到期的保固。可在新增或編輯物品時填入保固到期日。
          </div>
        )}
      </article>
    </section>
  );
}

function PreferencesDialog({
  open,
  onOpenChange,
  preferences,
  onSave,
  isSaving,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preferences: DashboardData["preferences"] | undefined;
  onSave: (values: {
    preferredCurrency: string;
    warrantyReminderDays: number;
  }) => Promise<void>;
  isSaving: boolean;
}) {
  const [currency, setCurrency] = useState("TWD");
  const [days, setDays] = useState("30");
  useEffect(() => {
    if (open && preferences) {
      setCurrency(preferences.preferredCurrency);
      setDays(String(preferences.warrantyReminderDays));
    }
  }, [open, preferences]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>帳本偏好設定</DialogTitle>
          <DialogDescription>
            基準幣別用於合併估值；保固提醒只會在您開啟帳本時顯示。
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-2">
          <Field label="基準幣別">
            <Input
              maxLength={3}
              value={currency}
              onChange={event => setCurrency(event.target.value.toUpperCase())}
              placeholder="TWD"
            />
          </Field>
          <Field label="保固提醒天數">
            <Input
              type="number"
              min="1"
              max="365"
              value={days}
              onChange={event => setDays(event.target.value)}
            />
          </Field>
          <p className="rounded-xl bg-muted p-3 text-xs leading-5 text-muted-foreground">
            匯率採 Frankfurter 提供的中央銀行／官方參考資料，快取最長 24
            小時；不代表實際換匯成交價。
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            className="rounded-xl bg-[#166458] hover:bg-[#104c43]"
            disabled={
              isSaving ||
              !/^[A-Z]{3}$/.test(currency) ||
              Number(days) < 1 ||
              Number(days) > 365
            }
            onClick={() =>
              void onSave({
                preferredCurrency: currency,
                warrantyReminderDays: Number(days),
              })
            }
          >
            {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            儲存設定
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PrintableInsuranceReport({
  items,
  dashboard,
}: {
  items: LedgerItem[];
  dashboard: DashboardData | undefined;
}) {
  const generatedAt = new Intl.DateTimeFormat("zh-TW", {
    dateStyle: "long",
    timeStyle: "short",
  }).format(new Date());
  const rows = toInsuranceReportRows(items);
  return (
    <section className="insurance-report print-only" aria-hidden="true">
      <header className="insurance-report__header">
        <div>
          <p className="insurance-report__eyebrow">
            CHERISH LEDGER · INSURANCE INVENTORY
          </p>
          <h1>個人貴重物品資產報表</h1>
          <p>產生時間：{generatedAt}</p>
        </div>
        <div className="insurance-report__total">
          <span>持有資產參考總額</span>
          <strong>
            {dashboard
              ? formatMoney(
                  dashboard.converted.total,
                  dashboard.converted.baseCurrency
                )
              : "資料載入中"}
          </strong>
          <small>匯率僅供參考估值，不代表保險理賠或實際成交價格。</small>
        </div>
      </header>
      <section className="insurance-report__meta">
        <div>
          <span>物品筆數</span>
          <strong>{rows.length} 件</strong>
        </div>
        <div>
          <span>基準幣別</span>
          <strong>{dashboard?.converted.baseCurrency ?? "TWD"}</strong>
        </div>
        <div>
          <span>涵蓋分類</span>
          <strong>
            {new Set(rows.map(item => item.categoryName)).size} 類
          </strong>
        </div>
      </section>
      <table className="insurance-report__table">
        <thead>
          <tr>
            <th>物品</th>
            <th>購入／保固</th>
            <th>分類與狀態</th>
            <th>購入金額</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(item => (
            <tr key={item.id}>
              <td>
                <div className="insurance-report__item">
                  {item.imageUrl ? (
                    <img src={item.imageUrl} alt="" />
                  ) : (
                    <span className="insurance-report__photo-placeholder">
                      無照片
                    </span>
                  )}
                  <div>
                    <strong>{item.name}</strong>
                    {item.note ? <p>{item.note}</p> : null}
                  </div>
                </div>
              </td>
              <td>
                <span>購入：{formatDate(item.purchaseDate)}</span>
                <span>
                  保固：
                  {item.warrantyExpiryDate
                    ? formatDate(item.warrantyExpiryDate)
                    : "未登錄"}
                </span>
              </td>
              <td>
                <span>{item.categoryName}</span>
                <span>{statusLabels[item.status as Status]}</span>
              </td>
              <td>
                <strong>
                  {formatMoney(item.purchaseAmount, item.currency)}
                </strong>
                <small>{item.currency}</small>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <footer className="insurance-report__footer">
        <p>
          本報表為使用者自行維護之物品清單與購入金額紀錄，請保險公司依其審核程序確認承保範圍、估值與所需佐證。
        </p>
        <p>珍藏帳本</p>
      </footer>
    </section>
  );
}

function Field({
  label,
  children,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">
      <span>{label}</span>
      {children}
    </label>
  );
}

function ReviewFieldLabel({ label, needsReview }: { label: string; needsReview: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      {label}
      {needsReview && (
        <span className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold text-white">
          低信心，請核對
        </span>
      )}
    </span>
  );
}

function EmptyState({ mode, onCreate }: { mode: Mode; onCreate: () => void }) {
  return (
    <div className="flex min-h-72 flex-col items-center justify-center px-5 text-center">
      <div className="rounded-2xl bg-[#e8f2ef] p-3 text-[#166458] dark:bg-emerald-950/40">
        <PackageOpen className="h-6 w-6" />
      </div>
      <h3 className="mt-4 font-semibold">
        {mode === "recycle" ? "回收桶目前是空的" : "從第一件珍藏開始"}
      </h3>
      <p className="mt-1 max-w-sm text-sm leading-6 text-muted-foreground">
        {mode === "recycle"
          ? "刪除的物品會出現在這裡，直到您選擇還原。"
          : "記下名稱、價格與購入日期，就能隨時掌握擁有的價值。"}
      </p>
      {mode === "active" && (
        <Button
          onClick={onCreate}
          className="mt-4 rounded-xl bg-[#166458] hover:bg-[#104c43]"
        >
          <Plus className="mr-2 h-4 w-4" />
          加入第一件物品
        </Button>
      )}
    </div>
  );
}

export function ItemDialog({
  open,
  onOpenChange,
  draft,
  setDraft,
  categories,
  editingItem,
  photo,
  setPhoto,
  isAnalyzing,
  isAnalyzingReceipt,
  receiptReviewFields = [],
  onReceiptFieldReviewed = () => undefined,
  receiptSelected = false,
  saveReceiptHistory = false,
  setSaveReceiptHistory,
  receiptAnalysisId,
  receiptLineCount = 0,
  saveReceipt = false,
  setSaveReceipt,
  removeExistingPhoto,
  setRemoveExistingPhoto,
  onPhotoChange,
  onReceiptChange,
  onReviewReceiptItems,
  receiptHistory = [],
  isLoadingReceiptHistory = false,
  onReanalyzeSavedReceipt = () => undefined,
  isReanalyzingSavedReceipt = false,
  onSubmit,
  isSubmitting,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: ItemDraft;
  setDraft: React.Dispatch<React.SetStateAction<ItemDraft>>;
  categories: { id: number; name: string }[];
  editingItem: LedgerItem | null;
  photo: { dataUrl: string } | null;
  setPhoto: (photo: null) => void;
  isAnalyzing: boolean;
  isAnalyzingReceipt: boolean;
  receiptReviewFields?: ReceiptReviewField[];
  onReceiptFieldReviewed?: (field: ReceiptReviewField) => void;
  receiptSelected?: boolean;
  saveReceiptHistory?: boolean;
  setSaveReceiptHistory?: (value: boolean) => void;
  receiptAnalysisId?: number | null;
  receiptLineCount?: number;
  saveReceipt?: boolean;
  setSaveReceipt?: (value: boolean) => void;
  removeExistingPhoto: boolean;
  setRemoveExistingPhoto: (value: boolean) => void;
  onPhotoChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onReceiptChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onReviewReceiptItems?: () => void;
  receiptHistory?: ReceiptHistoryEntry[];
  isLoadingReceiptHistory?: boolean;
  onReanalyzeSavedReceipt?: () => void;
  isReanalyzingSavedReceipt?: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  isSubmitting: boolean;
}) {
  const photoUrl =
    photo?.dataUrl ?? (!removeExistingPhoto ? editingItem?.imageUrl : null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editingItem ? "編輯物品" : "新增物品"}</DialogTitle>
          <DialogDescription>
            必填欄位會在儲存前再次驗證。拍照後系統只會預填辨識建議，仍由您核對並決定是否儲存。
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4 py-2" onSubmit={onSubmit}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="物品名稱">
              <Input
                required
                maxLength={100}
                value={draft.name}
                onChange={event =>
                  setDraft(current => ({
                    ...current,
                    name: event.target.value,
                  }))
                }
                placeholder="例如：旅行手錶"
              />
            </Field>
            <Field label={<ReviewFieldLabel label="商家名稱（選填）" needsReview={receiptReviewFields.includes("merchantName")} />}>
              <Input
                maxLength={120}
                value={draft.merchantName}
                className={receiptReviewFields.includes("merchantName") ? "border-amber-500 bg-amber-50/70 dark:bg-amber-950/20" : ""}
                onChange={event => {
                  setDraft(current => ({ ...current, merchantName: event.target.value }));
                  onReceiptFieldReviewed("merchantName");
                }}
                placeholder="例如：範例商店"
              />
            </Field>
            <Field label={<ReviewFieldLabel label="購買金額" needsReview={receiptReviewFields.includes("purchaseAmount")} />}>
              <Input
                required
                type="number"
                min="0.01"
                step="0.01"
                inputMode="decimal"
                value={draft.purchaseAmount}
                className={receiptReviewFields.includes("purchaseAmount") ? "border-amber-500 bg-amber-50/70 dark:bg-amber-950/20" : ""}
                onChange={event => {
                  setDraft(current => ({ ...current, purchaseAmount: event.target.value }));
                  onReceiptFieldReviewed("purchaseAmount");
                }}
                placeholder="0.00"
              />
            </Field>
            <Field label={<ReviewFieldLabel label="購買日期" needsReview={receiptReviewFields.includes("purchaseDate")} />}>
              <Input
                required
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                value={draft.purchaseDate}
                className={receiptReviewFields.includes("purchaseDate") ? "border-amber-500 bg-amber-50/70 dark:bg-amber-950/20" : ""}
                onChange={event => {
                  setDraft(current => ({ ...current, purchaseDate: event.target.value }));
                  onReceiptFieldReviewed("purchaseDate");
                }}
              />
            </Field>
            <Field label="保固到期日（選填）">
              <Input
                type="date"
                min={draft.purchaseDate}
                value={draft.warrantyExpiryDate}
                onChange={event =>
                  setDraft(current => ({
                    ...current,
                    warrantyExpiryDate: event.target.value,
                  }))
                }
              />
            </Field>
            <Field label="分類">
              <Select
                value={draft.categoryId}
                onValueChange={value =>
                  setDraft(current => ({ ...current, categoryId: value }))
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="選擇分類" />
                </SelectTrigger>
                <SelectContent>
                  {categories.map(category => (
                    <SelectItem key={category.id} value={String(category.id)}>
                      {category.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label={<ReviewFieldLabel label="幣別" needsReview={receiptReviewFields.includes("currency")} />}>
              <Input
                required
                maxLength={3}
                value={draft.currency}
                className={receiptReviewFields.includes("currency") ? "border-amber-500 bg-amber-50/70 dark:bg-amber-950/20" : ""}
                onChange={event => {
                  setDraft(current => ({ ...current, currency: event.target.value.toUpperCase() }));
                  onReceiptFieldReviewed("currency");
                }}
                placeholder="TWD"
              />
            </Field>
            <Field label="狀態">
              <Select
                value={draft.status}
                onValueChange={value =>
                  setDraft(current => ({ ...current, status: value as Status }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(statusLabels) as Status[]).map(status => (
                    <SelectItem key={status} value={status}>
                      {statusLabels[status]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field label="備註">
            <Textarea
              value={draft.note}
              maxLength={4000}
              onChange={event =>
                setDraft(current => ({ ...current, note: event.target.value }))
              }
              placeholder="保固、購買地點或值得記下的細節"
              className="min-h-22 resize-y"
            />
          </Field>
          <fieldset className="rounded-2xl border border-dashed border-[#9abfb7] bg-[#f8fcfa] p-3 dark:border-emerald-800 dark:bg-emerald-950/15">
            <div className="flex items-start justify-between gap-3">
              <div>
                <legend className="text-sm font-semibold">自訂欄位</legend>
                <p className="mt-0.5 text-xs leading-5 text-muted-foreground">可記錄序號、保險單號、存放位置等專屬資訊；每件最多 12 項。</p>
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">{Object.keys(draft.customFields ?? {}).length}/12</span>
            </div>
            {Object.entries(draft.customFields ?? {}).length > 0 && (
              <div className="mt-3 space-y-2">
                {Object.entries(draft.customFields ?? {}).map(([key, value], index) => (
                  <div key={index} className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_auto] gap-2">
                    <Input
                      aria-label="自訂欄位名稱"
                      maxLength={40}
                      value={key}
                      placeholder="例如：序號"
                      onChange={event => setDraft(current => {
                        const fields = { ...(current.customFields ?? {}) };
                        delete fields[key];
                        const nextKey = event.target.value.slice(0, 40);
                        fields[nextKey] = value;
                        return { ...current, customFields: fields };
                      })}
                    />
                    <Input
                      aria-label={`${key} 的內容`}
                      maxLength={240}
                      value={value}
                      placeholder="輸入內容"
                      onChange={event => setDraft(current => ({
                        ...current,
                        customFields: { ...(current.customFields ?? {}), [key]: event.target.value.slice(0, 240) },
                      }))}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-10 w-10 text-muted-foreground hover:text-destructive"
                      aria-label={`移除自訂欄位 ${key}`}
                      onClick={() => setDraft(current => {
                        const fields = { ...(current.customFields ?? {}) };
                        delete fields[key];
                        return { ...current, customFields: fields };
                      })}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-3 rounded-lg border-[#9abfb7]"
              disabled={Object.keys(draft.customFields ?? {}).length >= 12}
              onClick={() => setDraft(current => {
                const fields = { ...(current.customFields ?? {}) };
                let index = 1;
                while (fields[`欄位 ${index}`]) index += 1;
                fields[`欄位 ${index}`] = "";
                return { ...current, customFields: fields };
              })}
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" />新增自訂欄位
            </Button>
          </fieldset>
          <div>
            <Label className="text-xs text-muted-foreground">
              物品照片（選填，單張）
            </Label>
            {photoUrl ? (
              <div className="mt-2 flex items-center gap-3">
                <img
                  src={photoUrl}
                  alt="物品預覽"
                  className="h-16 w-16 rounded-xl object-cover"
                />
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">
                    上傳時會壓縮為 WebP，最大 5 MB；辨識建議已填入上方欄位。
                  </p>
                  <button
                    type="button"
                    className="text-xs text-destructive hover:underline"
                    onClick={() => {
                      setPhoto(null);
                      setRemoveExistingPhoto(true);
                    }}
                  >
                    移除照片
                  </button>
                </div>
              </div>
            ) : (
              <label className="mt-2 flex h-20 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed text-sm text-muted-foreground hover:border-[#166458] hover:text-[#166458]">
                <ImagePlus className="h-4 w-4" />
                拍照或選擇物品照片並預填資料
                <input
                  className="sr-only"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,.heic,.heif,.avif"
                  capture="environment"
                  onChange={onPhotoChange}
                />
              </label>
            )}
            {isAnalyzing && (
              <div className="mt-2 flex items-center gap-2 rounded-xl bg-[#e8f2ef] px-3 py-2 text-xs text-[#165c51] dark:bg-emerald-950/40 dark:text-emerald-200">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                正在辨識照片內容並準備預填建議…
              </div>
            )}
            <div className="mt-4">
              <Label className="text-xs text-muted-foreground">
                收據（選填，可預填或拆分品項）
              </Label>
              {!editingItem && setSaveReceiptHistory && (
                <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-xl border border-dashed border-[#9abfb7] bg-[#f8fcfa] px-3 py-2.5 text-xs text-[#165c51] dark:border-emerald-800 dark:bg-emerald-950/15 dark:text-emerald-100">
                  <Checkbox
                    checked={saveReceiptHistory}
                    onCheckedChange={value => setSaveReceiptHistory(Boolean(value))}
                    aria-label="保存收據辨識文字歷程"
                  />
                  <span>
                    <strong>保存此次辨識的文字歷程</strong>
                    <br />只保存建議、信心與時間，不保存收據影像；未勾選時，分析結果只留在本次表單。
                  </span>
                </label>
              )}
              <label className="mt-2 flex h-16 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed text-sm text-muted-foreground hover:border-[#b2772f] hover:text-[#8d661f]">
                <FileText className="h-4 w-4" />
                拍攝或選擇收據，擷取商家、總額與明細品項
                <input
                  className="sr-only"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,.heic,.heif,.avif"
                  capture="environment"
                  onChange={onReceiptChange}
                />
              </label>
              {isAnalyzingReceipt && (
                <div className="mt-2 flex items-center gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  正在讀取收據的商家、總額與明細品項…
                </div>
              )}
              {receiptSelected && !editingItem && setSaveReceipt && (
                <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-xl border border-[#d7c39c] bg-amber-50/70 px-3 py-2.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/20 dark:text-amber-100">
                  <Checkbox
                    checked={saveReceipt}
                    onCheckedChange={value => setSaveReceipt(Boolean(value))}
                    aria-label="私密保存收據作為購買憑證"
                  />
                  <span>
                    <strong>私密保存這張收據作為購買憑證</strong>
                    <br />僅您本人可在關聯物品中讀取；未勾選時，收據只用於本次預填。
                  </span>
                </label>
              )}
              {receiptSelected && !isAnalyzingReceipt && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2.5 text-xs text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-100" role="status" aria-live="polite">
                  <div>
                    <span><strong>已預填收據資料。</strong>請核對上方商家、金額、幣別與購買日期。</span>
                    {receiptReviewFields.length > 0 && <p className="mt-1 font-medium text-amber-800 dark:text-amber-200">低信心：{receiptReviewFields.map(field => receiptReviewLabels[field]).join("、")}。</p>}
                    {receiptAnalysisId && <p className="mt-1 font-medium text-[#166458] dark:text-emerald-200">此筆文字建議已存入辨識歷程（#{receiptAnalysisId}）；收據影像仍未保存。</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {receiptReviewFields.length > 0 && <Button type="button" size="sm" variant="outline" className="h-8 rounded-lg border-amber-400 bg-background text-amber-800 hover:bg-amber-100 dark:text-amber-200" onClick={() => receiptReviewFields.forEach(onReceiptFieldReviewed)}>已逐欄核對</Button>}
                    {receiptLineCount > 0 && onReviewReceiptItems && (
                      <Button type="button" size="sm" variant="outline" className="h-8 rounded-lg border-emerald-300 bg-background text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700 dark:text-emerald-200" onClick={onReviewReceiptItems}>
                        檢視並拆分 {receiptLineCount} 個品項
                      </Button>
                    )}
                  </div>
                </div>
              )}
              <p className="mt-2 text-[11px] leading-4 text-muted-foreground">
                辨識到多個品項時，下一步可逐項確認並拆分建立；無法清楚讀取的欄位會保持原值。
              </p>
            </div>
            {editingItem?.receiptDocumentId && (
              <section className="mt-4 rounded-2xl border border-[#d7c39c] bg-amber-50/50 p-3 dark:border-amber-800 dark:bg-amber-950/15" aria-label="收據辨識歷程">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-950 dark:text-amber-100"><History className="h-4 w-4" />收據辨識歷程</p>
                    <p className="mt-0.5 text-xs leading-5 text-amber-900/75 dark:text-amber-100/75">歷程只記錄本憑證的辨識建議與信心，不會自動覆寫此物品。</p>
                  </div>
                  <Button type="button" size="sm" variant="outline" className="rounded-lg border-amber-400 bg-background text-amber-900 hover:bg-amber-100 dark:text-amber-200" onClick={onReanalyzeSavedReceipt} disabled={isReanalyzingSavedReceipt}>
                    {isReanalyzingSavedReceipt ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}重新分析
                  </Button>
                </div>
                {isLoadingReceiptHistory ? (
                  <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />正在讀取辨識歷程…</div>
                ) : receiptHistory.length > 0 ? (
                  <div className="mt-3 max-h-40 space-y-2 overflow-y-auto pr-1">
                    {receiptHistory.map(entry => (
                      <div key={entry.id} className="rounded-xl bg-background/80 px-3 py-2 text-xs shadow-sm">
                        <div className="flex items-center justify-between gap-2"><span className="font-medium">{entry.source === "saved_proof" ? "私密憑證重新分析" : "建立時的收據分析"}</span><span className={entry.confidence === "low" ? "font-semibold text-amber-700 dark:text-amber-300" : "text-muted-foreground"}>{entry.confidence === "high" ? "較高信心" : entry.confidence === "medium" ? "中等信心" : "低信心"}</span></div>
                        <p className="mt-1 truncate text-muted-foreground">{[entry.merchantName, entry.purchaseAmount && `${entry.currency ?? ""} ${entry.purchaseAmount}`, entry.purchaseDate ? formatDate(entry.purchaseDate) : null].filter(Boolean).join(" · ") || "未擷取到可用欄位"}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 rounded-xl bg-background/65 px-3 py-2 text-xs text-muted-foreground">尚無可顯示的已保存憑證分析紀錄。按「重新分析」即可新增一筆可追溯建議。</p>
                )}
              </section>
            )}
            <p className="mt-2 text-[11px] leading-4 text-muted-foreground">
              開始辨識時，壓縮後照片會傳送至受保護的分析服務；看不清的欄位不會自動編造。
            </p>
          </div>
          <DialogFooter className="mt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              className="rounded-xl bg-[#166458] hover:bg-[#104c43]"
              disabled={isSubmitting || isAnalyzing || isAnalyzingReceipt}
            >
              {isSubmitting && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              {editingItem ? "儲存變更" : "加入帳本"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ReceiptSplitDialog({
  open,
  onOpenChange,
  lines,
  setLines,
  categories,
  receiptSelected,
  saveReceipt,
  setSaveReceipt,
  onCreate,
  isCreating,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lines: ReceiptLineDraft[];
  setLines: React.Dispatch<React.SetStateAction<ReceiptLineDraft[]>>;
  categories: { id: number; name: string }[];
  receiptSelected: boolean;
  saveReceipt: boolean;
  setSaveReceipt: (value: boolean) => void;
  onCreate: () => void;
  isCreating: boolean;
}) {
  const selectedLines = lines.filter(line => line.selected);
  const invalidCount = selectedLines.filter(
    line =>
      !line.name.trim() ||
      !line.categoryId ||
      !Number.isFinite(Number(line.purchaseAmount)) ||
      Number(line.purchaseAmount) <= 0
  ).length;
  const updateLine = (clientId: string, patch: Partial<ReceiptLineDraft>) => {
    setLines(current => current.map(line => (line.clientId === clientId ? { ...line, ...patch } : line)));
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>確認收據明細</DialogTitle>
          <DialogDescription>
            請選擇要建立的品項並核對名稱、金額與分類。系統只會建立已選取且資料有效的物品。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          {lines.map((line, index) => (
            <article key={line.clientId} className={`rounded-2xl border p-3 ${line.selected ? "border-[#8db8ae] bg-[#f5faf8] dark:border-emerald-800 dark:bg-emerald-950/20" : "opacity-60"}`}>
              <div className="flex items-start gap-3">
                <Checkbox
                  checked={line.selected}
                  onCheckedChange={value => updateLine(line.clientId, { selected: Boolean(value) })}
                  aria-label={`選擇第 ${index + 1} 個收據品項`}
                />
                <div className="min-w-0 flex-1 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-muted-foreground">品項 {index + 1}</p>
                    {line.evidence.length > 0 && <p className="truncate text-[11px] text-muted-foreground">收據文字：{line.evidence.join("、")}</p>}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-[1fr_9rem_10rem]">
                    <Field label={<ReviewFieldLabel label="物品名稱" needsReview={line.fieldConfidence?.name === "low"} />}>
                      <Input disabled={!line.selected} className={line.fieldConfidence?.name === "low" ? "border-amber-500 bg-amber-50/70 dark:bg-amber-950/20" : ""} value={line.name} maxLength={100} onChange={event => updateLine(line.clientId, { name: event.target.value, fieldConfidence: { ...line.fieldConfidence, name: "medium" } })} />
                    </Field>
                    <Field label={<ReviewFieldLabel label="購買金額" needsReview={line.fieldConfidence?.purchaseAmount === "low"} />}>
                      <Input disabled={!line.selected} className={line.fieldConfidence?.purchaseAmount === "low" ? "border-amber-500 bg-amber-50/70 dark:bg-amber-950/20" : ""} value={line.purchaseAmount} type="number" min="0.01" step="0.01" inputMode="decimal" onChange={event => updateLine(line.clientId, { purchaseAmount: event.target.value, fieldConfidence: { ...line.fieldConfidence, purchaseAmount: "medium" } })} />
                    </Field>
                    <Field label="分類">
                      <Select disabled={!line.selected} value={line.categoryId || "__unset"} onValueChange={value => updateLine(line.clientId, { categoryId: value === "__unset" ? "" : value })}>
                        <SelectTrigger><SelectValue placeholder="選擇分類" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__unset">選擇分類</SelectItem>
                          {categories.map(category => <SelectItem key={category.id} value={String(category.id)}>{category.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </Field>
                  </div>
                </div>
              </div>
            </article>
          ))}
          {receiptSelected && (
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-[#d7c39c] bg-amber-50/70 px-3 py-3 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/20 dark:text-amber-100">
              <Checkbox checked={saveReceipt} onCheckedChange={value => setSaveReceipt(Boolean(value))} aria-label="私密保存收據作為購買憑證" />
              <span><strong>私密保存這張收據作為購買憑證</strong><br />關聯至本次建立的所有物品，且只有您可查看。</span>
            </label>
          )}
          <p className="text-xs text-muted-foreground">已選取 {selectedLines.length} / {lines.length} 項{invalidCount ? `；其中 ${invalidCount} 項尚未填妥` : ""}</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>返回單件表單</Button>
          <Button type="button" className="rounded-xl bg-[#166458] hover:bg-[#104c43]" onClick={onCreate} disabled={isCreating || selectedLines.length === 0 || invalidCount > 0}>
            {isCreating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}建立 {selectedLines.length} 件物品
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReceiptProofDialog({
  open,
  onOpenChange,
  proof,
  isLoading,
  onRemove,
  isRemoving,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  proof?: { id: number; contentType: string; url: string };
  isLoading: boolean;
  onRemove: () => void;
  isRemoving: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-[#8d661f]" />私密購買憑證</DialogTitle>
          <DialogDescription>這份收據只會透過您的帳戶簽發短效讀取連結，不會公開在資產清單中。</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <div className="flex h-64 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-[#8d661f]" /></div>
        ) : proof ? (
          <div className="space-y-3">
            <img src={proof.url} alt="私密購買憑證" className="max-h-[58vh] w-full rounded-xl border object-contain" />
            <a href={proof.url} target="_blank" rel="noreferrer" className="inline-flex text-sm font-medium text-[#166458] hover:underline">在新分頁開啟憑證</a>
          </div>
        ) : (
          <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">找不到這份購買憑證，可能已被移除。</p>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>關閉</Button>
          {proof && <Button type="button" variant="outline" className="border-destructive text-destructive hover:bg-destructive hover:text-destructive-foreground" disabled={isRemoving} onClick={onRemove}>{isRemoving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}移除憑證</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReceiptHistoryDialog({
  open,
  onOpenChange,
  entries,
  isLoading,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: ReceiptHistoryEntry[];
  isLoading: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><History className="h-5 w-5 text-[#8d661f]" />收據辨識歷程</DialogTitle>
          <DialogDescription>此處只顯示您明確選擇保存的文字建議、信心與時間；不會保存或顯示收據影像。</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <div className="flex h-40 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-[#8d661f]" /></div>
        ) : entries.length ? (
          <div className="space-y-3 py-2">
            {entries.map(entry => (
              <article key={entry.id} className="rounded-2xl border bg-muted/25 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">{entry.source === "saved_proof" ? "私密憑證重新分析" : "收據預填分析"}</p>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${entry.confidence === "low" ? "bg-amber-500/15 text-amber-800 dark:text-amber-200" : entry.confidence === "high" ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-200" : "bg-muted text-muted-foreground"}`}>{entry.confidence === "high" ? "較高信心" : entry.confidence === "medium" ? "中等信心" : "低信心"}</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{new Intl.DateTimeFormat("zh-TW", { dateStyle: "medium", timeStyle: "short" }).format(new Date(entry.createdAt))}</p>
                <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                  <div><dt className="text-muted-foreground">商家</dt><dd className="mt-0.5 font-medium">{entry.merchantName ?? "未擷取"}</dd></div>
                  <div><dt className="text-muted-foreground">總額</dt><dd className="mt-0.5 font-medium">{entry.purchaseAmount ? `${entry.currency ?? ""} ${entry.purchaseAmount}` : "未擷取"}</dd></div>
                  <div><dt className="text-muted-foreground">日期</dt><dd className="mt-0.5 font-medium">{entry.purchaseDate ? formatDate(entry.purchaseDate) : "未擷取"}</dd></div>
                  <div><dt className="text-muted-foreground">辨識證據</dt><dd className="mt-0.5 truncate font-medium">{entry.evidence.join("、") || "未提供"}</dd></div>
                </dl>
              </article>
            ))}
          </div>
        ) : (
          <div className="rounded-2xl bg-muted/60 p-5 text-sm leading-6 text-muted-foreground">目前尚無文字辨識歷程。新增物品時勾選「保存此次辨識的文字歷程」，即可在這裡回顧建議與信心，不會保存收據影像。</div>
        )}
        <DialogFooter><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>關閉</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CategoryDialog({
  open,
  onOpenChange,
  categories,
  categoryName,
  setCategoryName,
  onCreate,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categories: { id: number; name: string; isSystem: number }[];
  categoryName: string;
  setCategoryName: (value: string) => void;
  onCreate: () => Promise<void>;
  onDelete: (id: number) => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>管理分類</DialogTitle>
          <DialogDescription>
            系統分類供所有帳本使用；自訂分類只屬於您的帳戶。
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input
            maxLength={50}
            value={categoryName}
            onChange={event => setCategoryName(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter") {
                event.preventDefault();
                void onCreate();
              }
            }}
            placeholder="新增自訂分類"
          />
          <Button onClick={() => void onCreate()} className="rounded-xl">
            <Plus className="h-4 w-4" />
          </Button>
        </div>
        <div className="max-h-60 space-y-1 overflow-auto pt-1">
          {categories.map(category => (
            <div
              key={category.id}
              className="flex items-center justify-between rounded-xl px-3 py-2 text-sm hover:bg-muted"
            >
              <span>
                {category.name}
                {category.isSystem ? (
                  <span className="ml-2 text-xs text-muted-foreground">
                    系統
                  </span>
                ) : null}
              </span>
              {!category.isSystem && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-destructive"
                  onClick={() => void onDelete(category.id)}
                  aria-label={`刪除 ${category.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ImportDialog({
  open,
  onOpenChange,
  headers,
  mapping,
  setMapping,
  preview,
  onFile,
  onCommit,
  isImporting,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  headers: string[];
  mapping: ImportMapping;
  setMapping: React.Dispatch<React.SetStateAction<ImportMapping>>;
  preview: {
    rowIndex: number;
    name: string;
    errors: string[];
    categoryFallback: boolean;
  }[];
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onCommit: () => void;
  isImporting: boolean;
}) {
  const fields: {
    key: keyof ImportMapping;
    label: string;
    required?: boolean;
  }[] = [
    { key: "name", label: "物品名稱", required: true },
    { key: "purchaseAmount", label: "購買金額", required: true },
    { key: "purchaseDate", label: "購買日期", required: true },
    { key: "warrantyExpiryDate", label: "保固到期日" },
    { key: "category", label: "分類" },
    { key: "currency", label: "幣別" },
    { key: "status", label: "狀態" },
    { key: "note", label: "備註" },
  ];
  const invalid = preview.filter(row => row.errors.length).length;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>匯入 CSV</DialogTitle>
          <DialogDescription>
            先選擇 CSV，再確認欄位對應與資料預覽。最多一次匯入 250 筆。
          </DialogDescription>
        </DialogHeader>
        <label className="flex h-24 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed text-sm text-muted-foreground hover:border-[#166458] hover:text-[#166458]">
          <FileSpreadsheet className="h-5 w-5" />
          選擇 CSV 檔
          <input
            className="sr-only"
            type="file"
            accept=".csv,text/csv"
            onChange={onFile}
          />
        </label>
        {headers.length > 0 && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              {fields.map(field => (
                <Field
                  key={field.key}
                  label={`${field.label}${field.required ? "（必填）" : ""}`}
                >
                  <Select
                    value={mapping[field.key] || "__none"}
                    onValueChange={value =>
                      setMapping(current => ({
                        ...current,
                        [field.key]: value === "__none" ? "" : value,
                      }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="不匯入" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none">不匯入</SelectItem>
                      {headers.map(header => (
                        <SelectItem key={header} value={header}>
                          {header}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              ))}
            </div>
            <div className="rounded-xl border">
              <div className="flex items-center justify-between border-b px-3 py-2 text-xs">
                <span>預覽前 {Math.min(8, preview.length)} 筆</span>
                <span
                  className={invalid ? "text-destructive" : "text-emerald-600"}
                >
                  {invalid ? `${invalid} 筆需修正` : "資料格式有效"}
                </span>
              </div>
              <div className="max-h-48 overflow-auto">
                {preview.slice(0, 8).map(row => (
                  <div
                    key={row.rowIndex}
                    className="flex items-center justify-between gap-3 border-b px-3 py-2 text-xs last:border-0"
                  >
                    <span className="min-w-0 truncate">
                      第 {row.rowIndex} 列 · {row.name || "（無名稱）"}
                    </span>
                    <span
                      className={
                        row.errors.length
                          ? "text-destructive"
                          : "text-muted-foreground"
                      }
                    >
                      {row.errors.join("、") ||
                        (row.categoryFallback
                          ? "未知分類將歸入其他"
                          : "可匯入")}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                onClick={onCommit}
                className="rounded-xl bg-[#166458] hover:bg-[#104c43]"
                disabled={isImporting || invalid > 0}
              >
                {isImporting && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                匯入 {preview.length} 筆
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
