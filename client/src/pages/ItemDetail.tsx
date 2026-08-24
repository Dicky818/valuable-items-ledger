import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious } from "@/components/ui/carousel";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { trpc } from "@/lib/trpc";
import { getPhotoUploadLimit, MAX_ITEM_PHOTOS } from "@/lib/photoGallery";
import { ArrowLeft, CalendarClock, ImagePlus, Loader2, ShieldCheck, Trash2 } from "lucide-react";
import { ChangeEvent, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";

type UploadImage = { dataUrl: string; contentType: "image/webp" };

function formatMoney(value: number | string, currency = "TWD") {
  try { return new Intl.NumberFormat("zh-TW", { style: "currency", currency, maximumFractionDigits: 2 }).format(Number(value)); }
  catch { return `${currency} ${Number(value).toLocaleString("zh-TW")}`; }
}

function formatDate(value: Date | string) {
  return new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "long", day: "numeric" }).format(new Date(value));
}

async function compressImage(file: File): Promise<UploadImage> {
  if (!file.type.startsWith("image/")) throw new Error("請選擇圖片檔案。");
  const bitmap = await createImageBitmap(file);
  const ratio = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("無法處理圖片。");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.84));
  if (!blob || blob.size > 5 * 1024 * 1024) throw new Error("壓縮後照片須小於 5 MB。");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ dataUrl: String(reader.result), contentType: "image/webp" });
    reader.onerror = () => reject(new Error("無法讀取圖片。"));
    reader.readAsDataURL(blob);
  });
}

export default function ItemDetail() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const id = Number(location.pathname.split("/").pop());
  const utils = trpc.useUtils();
  const itemQuery = trpc.ledger.items.detail.useQuery({ id }, { enabled: !!user && Number.isInteger(id) && id > 0 });
  const addPhotos = trpc.ledger.items.addPhotos.useMutation();
  const removePhoto = trpc.ledger.items.removePhoto.useMutation();
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const item = itemQuery.data;
  const photoCount = item?.photos.length ?? 0;
  const remainingSlots = Math.max(0, MAX_ITEM_PHOTOS - photoCount);
  const warrantyLabel = useMemo(() => {
    if (!item?.warrantyExpiryDate) return "未登錄保固";
    const days = Math.ceil((new Date(item.warrantyExpiryDate).getTime() - Date.now()) / 86_400_000);
    return days < 0 ? `已到期 ${Math.abs(days)} 天` : days === 0 ? "今日到期" : `尚有 ${days} 天`;
  }, [item?.warrantyExpiryDate]);

  async function handlePhotoUpload(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []).slice(0, getPhotoUploadLimit(photoCount, event.target.files?.length ?? 0));
    event.target.value = "";
    if (!files.length) return;
    try {
      const images = await Promise.all(files.map(compressImage));
      await addPhotos.mutateAsync({ id, images });
      await utils.ledger.items.detail.invalidate({ id });
      await utils.ledger.items.list.invalidate();
      toast.success(`已新增 ${images.length} 張照片`);
    } catch (error) { toast.error(error instanceof Error ? error.message : "照片上傳失敗"); }
  }

  async function handleRemovePhoto(photoId: number) {
    if (!confirm("確定要從此物品移除這張照片嗎？")) return;
    try {
      await removePhoto.mutateAsync({ itemId: id, photoId });
      await utils.ledger.items.detail.invalidate({ id });
      await utils.ledger.items.list.invalidate();
      toast.success("照片已從物品移除");
    } catch (error) { toast.error(error instanceof Error ? error.message : "無法移除照片"); }
  }

  if (itemQuery.isLoading) return <div className="flex min-h-[60vh] items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[#166458]" /></div>;
  if (!item) return <div className="mx-auto max-w-2xl rounded-2xl border bg-card p-8 text-center"><h1 className="text-xl font-semibold">找不到此物品</h1><Button variant="outline" className="mt-4 rounded-xl" onClick={() => navigate("/")}><ArrowLeft className="mr-2 h-4 w-4" />返回帳本</Button></div>;

  return <div className="mx-auto max-w-6xl space-y-5 pb-10">
    <header className="flex flex-col gap-4 rounded-[1.75rem] bg-[#0c332e] px-5 py-6 text-[#f8f4e9] shadow-[0_24px_60px_-32px_rgba(12,51,46,0.65)] sm:flex-row sm:items-center sm:justify-between sm:px-7">
      <div><button className="mb-3 inline-flex items-center gap-1.5 text-xs text-[#d8c58f] hover:text-white" onClick={() => navigate("/")}><ArrowLeft className="h-3.5 w-3.5" />返回我的帳本</button><p className="text-xs font-semibold tracking-[0.18em] text-[#d8c58f]">ITEM DETAIL</p><h1 className="mt-1 font-serif text-3xl tracking-tight">{item.name}</h1></div>
      <div className="rounded-2xl bg-white/10 px-4 py-3"><p className="text-xs text-[#e8e1cd]/75">購入金額</p><p className="mt-1 text-xl font-semibold">{formatMoney(item.purchaseAmount, item.currency)}</p></div>
    </header>
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(18rem,.65fr)]">
      <section className="rounded-[1.5rem] border bg-card p-4 shadow-[0_14px_35px_-26px_rgba(20,63,56,0.3)] sm:p-5">
        <div className="mb-4 flex items-start justify-between gap-3"><div><p className="text-xs font-semibold tracking-[0.14em] text-[#166458] dark:text-emerald-300">PRIVATE GALLERY</p><h2 className="mt-1 text-lg font-semibold">物品照片</h2><p className="mt-1 text-xs text-muted-foreground">已安全保存 {photoCount}／{MAX_ITEM_PHOTOS} 張。可用滑動、方向鍵或箭頭查看。</p></div>{remainingSlots > 0 && <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#166458] px-3 py-2 text-sm font-medium text-white hover:bg-[#104c43]"><ImagePlus className="h-4 w-4" />新增照片<input className="sr-only" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={handlePhotoUpload} disabled={addPhotos.isPending} /></label>}</div>
        {item.photos.length ? <><Carousel opts={{ loop: item.photos.length > 1 }} className="mx-auto max-w-[calc(100%-4rem)]"><CarouselContent>{item.photos.map((photo, index) => <CarouselItem key={photo.id || photo.imageKey}><button className="group relative block aspect-[4/3] w-full overflow-hidden rounded-2xl bg-muted" onClick={() => setLightboxUrl(photo.imageUrl)} aria-label={`放大查看第 ${index + 1} 張照片`}><img src={photo.imageUrl} alt={`${item.name} 的照片 ${index + 1}`} className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]" /></button></CarouselItem>)}</CarouselContent>{item.photos.length > 1 && <><CarouselPrevious className="left-3 border-0 bg-background/90 shadow-sm hover:bg-background" /><CarouselNext className="right-3 border-0 bg-background/90 shadow-sm hover:bg-background" /></>}</Carousel><div className="mt-3 flex gap-2 overflow-x-auto pb-1">{item.photos.map((photo, index) => <div key={`${photo.id}-thumb`} className="group relative h-16 w-16 shrink-0 overflow-hidden rounded-lg"><img src={photo.imageUrl} alt="" className="h-full w-full object-cover" />{photo.id > 0 && <button className="absolute inset-0 flex items-center justify-center bg-black/0 text-white opacity-0 transition group-hover:bg-black/45 group-hover:opacity-100" onClick={() => void handleRemovePhoto(photo.id)} aria-label={`移除第 ${index + 1} 張照片`}><Trash2 className="h-4 w-4" /></button>}</div>)}</div></> : <div className="flex min-h-72 flex-col items-center justify-center rounded-2xl bg-muted/50 text-center"><ImagePlus className="h-8 w-8 text-[#166458]" /><p className="mt-3 font-medium">尚未新增照片</p><p className="mt-1 max-w-sm text-sm text-muted-foreground">可加入多角度與保卡等照片，讓日後盤點與保險查核更完整。</p></div>}
      </section>
      <aside className="space-y-4"><section className="rounded-[1.5rem] border bg-card p-5 shadow-[0_14px_35px_-26px_rgba(20,63,56,0.3)]"><p className="text-xs font-semibold tracking-[0.14em] text-[#166458] dark:text-emerald-300">ITEM RECORD</p><dl className="mt-4 space-y-4 text-sm"><DetailRow label="分類" value={item.categoryName} /><DetailRow label="持有狀態" value={item.status === "owned" ? "持有中" : item.status === "sold" ? "已售出" : item.status === "gifted" ? "已贈與" : "已遺失"} /><DetailRow label="購入日期" value={formatDate(item.purchaseDate)} /><DetailRow label="持有天數" value={`${Math.max(0, Math.floor((Date.now() - new Date(item.purchaseDate).getTime()) / 86_400_000))} 天`} /></dl></section><section className="rounded-[1.5rem] border bg-[#e8f2ef] p-5 text-[#165c51] dark:bg-emerald-950/40 dark:text-emerald-100"><div className="flex items-center gap-2"><ShieldCheck className="h-4 w-4" /><p className="text-xs font-semibold tracking-[0.14em]">WARRANTY</p></div><p className="mt-3 text-lg font-semibold">{warrantyLabel}</p><p className="mt-1 text-sm opacity-80">{item.warrantyExpiryDate ? `保固至 ${formatDate(item.warrantyExpiryDate)}` : "可從編輯物品補上保固到期日。"}</p></section>{item.note && <section className="rounded-[1.5rem] border bg-card p-5"><div className="flex items-center gap-2"><CalendarClock className="h-4 w-4 text-[#166458]" /><h2 className="font-semibold">備註</h2></div><p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-muted-foreground">{item.note}</p></section>}</aside>
    </div>
    <Dialog open={!!lightboxUrl} onOpenChange={open => { if (!open) setLightboxUrl(null); }}><DialogContent className="max-w-5xl border-0 bg-black/95 p-2 text-white sm:rounded-2xl"><DialogHeader className="sr-only"><DialogTitle>{item.name} 照片</DialogTitle></DialogHeader>{lightboxUrl && <img src={lightboxUrl} alt={`${item.name} 放大照片`} className="max-h-[82vh] w-full rounded-xl object-contain" />}</DialogContent></Dialog>
  </div>;
}

function DetailRow({ label, value }: { label: string; value: string }) { return <div className="flex items-center justify-between gap-3 border-b pb-3 last:border-0 last:pb-0"><dt className="text-muted-foreground">{label}</dt><dd className="text-right font-medium">{value}</dd></div>; }
