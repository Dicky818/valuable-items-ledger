export type InsuranceReportSource = {
  id: number;
  name: string;
  categoryName: string;
  purchaseDate: Date;
  warrantyExpiryDate: Date | null;
  status: string;
  purchaseAmount: string;
  currency: string;
  note: string | null;
  imageUrl: string | null;
};

export function toInsuranceReportRows(items: InsuranceReportSource[]) {
  return items.map(item => ({
    id: item.id,
    name: item.name,
    categoryName: item.categoryName,
    purchaseDate: item.purchaseDate,
    warrantyExpiryDate: item.warrantyExpiryDate,
    status: item.status,
    purchaseAmount: item.purchaseAmount,
    currency: item.currency,
    note: item.note,
    imageUrl: item.imageUrl,
  }));
}
