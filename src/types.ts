export type Role = 'admin' | 'warehouse' | 'sales_rep' | 'cashvan' | null;

export interface UserState {
  role: Role;
  isAuthenticated: boolean;
}

export interface Item {
  id: string;
  name: string;
  barcode?: string;
  quantity: number; // بڕی بەردەست لە کۆگا (بە کارتۆن یان پاکەت)
  unitType?: 'carton' | 'packet' | 'both'; // یەکەی سەرەکی
  supplier?: string;
  invoiceNo?: string; // ژمارەی وەسڵ یان دەفتەر وەسڵی کۆمپانیا
  createdAt?: number;
  
  costPrice: number; // تێچووی سەرەکی
  sellingPrice: number; // نرخی فرۆشتنی سەرەکی
  wholesalePrice?: number; // نرخی کۆگا
  
  packetCostPrice?: number;
  packetSellingPrice?: number;
  packetWholesalePrice?: number;
  packetQuantity?: number;

  cartonCostPrice?: number;
  cartonSellingPrice?: number;
  cartonWholesalePrice?: number;
  cartonQuantity?: number;
  cartonPurchasedQuantity?: number; // بڕی کڕدراوی کارتۆن
  cartonBonusQuantity?: number; // بڕی دیاری / هەدیەی کارتۆن (تێچوو 0)
  cartonPurchaseCost?: number; // تێچووی کڕینی سەرەکی بەبێ دیاری

  packetBonusQuantity?: number; // بڕی دیاری / هەدیەی پاکەت (تێچوو 0)
  packetPurchasedQuantity?: number; // بڕی کڕدراوی پاکەت
  packetPurchaseCost?: number; // تێچووی کڕینی سەرەکی پاکەت بەبێ دیاری

  // Backward compatibility fields
  ratio?: number;
  packetRatio?: number;
  price?: number;
  cartonPrice?: number;
  packetPrice?: number;
  pieceSellingPrice?: number;
  [key: string]: any;
}

export interface Market {
  id: string;
  name: string;
  location: string;
  phone: string;
  type?: 'market' | 'warehouse'; // مارکێت یان کۆگا
  createdAt: number;
}

export interface StockHistory {
  id: string;
  itemId: string;
  itemName: string;
  quantityAdded: number;
  purchasedQuantity?: number;
  bonusQuantity?: number; // بڕی دیاری / هەدیە
  cartonBonus?: number;
  packetBonus?: number;
  unit?: 'carton' | 'packet';
  date: number;
  invoiceNo?: string; // ژمارەی سەر وەسڵ
  supplier?: string;
  notes?: string;
}

export interface Transaction {
  id: string;
  type: 'income' | 'expense' | 'debt' | 'cash' | 'paid_debt' | 'company_debt' | 'company_cash' | 'company_paid_debt' | 'return_expense' | 'market_debt' | 'market_paid_debt' | 'cashvan_return';
  amount: number;
  date: number; // timestamp
  description: string;
  category?: string; // پۆلێنی خەرجی (بەنزین، کرێ، نان، هتد)
  relatedEntityId?: string; // e.g. market name or person name
  profitReversal?: number;
  invoiceNo?: string; // ژمارەی دەفتەر وەسڵ
  collectorName?: string; // مەندووب، کاشڤان، یان کەسی وەرگر
  repName?: string;
  cashvanName?: string;
  receivedBy?: string;
  itemId?: string;
  saleId?: string;
  orderId?: string;
  withoutReceipt?: boolean;
  receiptMode?: 'with_receipt' | 'without_receipt';
}

export interface SalesRep {
  id: string;
  name: string;
  username?: string; // ناوی بەکارهێنەر بۆ چوونەژوورەوە
  password?: string; // تێپەڕەوشە / پاسوۆرد
  phone: string;
  email?: string;
  uid?: string;
  accessCode?: string; // کۆدی ئەمنی تایبەت یان پاسوۆرد
  status?: 'active' | 'pending' | 'disabled' | 'deleted' | 'archived';
  userType?: 'both' | 'rep' | 'cashvan';
  isRep?: boolean;
  isCashvan?: boolean;
  totalSales: number;
  totalProfit: number;
  createdAt?: number;
  isDeleted?: boolean;
  deletedAt?: number;
}

export interface CashvanAccount {
  id: string;
  name: string;
  username?: string;
  password?: string;
  accessCode?: string;
  phone?: string;
  status?: 'active' | 'pending' | 'disabled' | 'deleted' | 'archived';
  totalSales?: number;
  totalProfit?: number;
  createdAt?: number;
  isDeleted?: boolean;
  deletedAt?: number;
}


export interface OrderItem {
  itemId: string;
  name: string;
  quantity: number;
  giftQuantity?: number;
  unit?: 'carton' | 'packet';
  price: number;
  totalPrice?: number;
  isGift?: boolean;
}

export interface Order {
  id: string;
  invoiceId?: string;
  invoiceNo?: string; // ژمارەی ڕیزبەندی وەسڵ (00001, 00002...)
  repName: string;
  repId?: string;
  marketName: string;
  location: string;
  totalAmount: number;
  totalProfit?: number;
  items: OrderItem[];
  status: 'pending' | 'printed' | 'completed' | 'deleted';
  paymentStatus?: 'cash' | 'debt';
  paymentType?: 'cash' | 'debt';
  timestamp: number;
  fulfilledAt?: number;
  deletedBy?: string;
  deletedAt?: number;
}

export interface Company {
  id: string;
  name: string;
  location: string;
  phone: string;
  createdAt: number;
}

export interface CashvanRequisitionItem {
  itemId: string;
  name: string;
  quantity: number;
  unit: 'carton' | 'packet';
  price?: number;
}

export interface CashvanRequisition {
  id: string;
  requisitionNo?: string;
  cashvanName: string;
  cashvanId?: string;
  items: CashvanRequisitionItem[];
  notes?: string;
  status: 'pending' | 'preparing' | 'ready' | 'completed' | 'cancelled';
  createdAt: number;
  completedAt?: number;
  preparedBy?: string;
}

export interface CashvanTransferItem {
  itemId: string;
  name: string;
  quantity: number;
  unit?: 'carton' | 'packet';
  price: number;
  barcode?: string;
}

export interface CashvanTransfer {
  id: string;
  transferNo?: string;
  cashvanName: string;
  cashvanId?: string;
  items: CashvanTransferItem[];
  totalValue: number;
  date: number;
  notes?: string;
  requisitionId?: string;
}

export interface CashvanSale {
  id: string;
  invoiceNo?: string; // ژمارەی ڕیزبەندی وەسڵ (00001, 00002...)
  invoiceId?: string;
  withReceipt?: boolean;
  receiptMode?: 'with_receipt' | 'without_receipt';
  paymentType?: 'cash' | 'debt';
  cashvanName: string;
  cashvanId?: string;
  cashvanPhone?: string;
  marketName: string;
  items: {
    itemId: string;
    name: string;
    quantity: number;
    unit?: 'carton' | 'packet';
    price: number;
    barcode?: string;
    isGift?: boolean;
  }[];
  totalAmount: number;
  totalProfit?: number;
  status: 'pending_accounting' | 'accounted' | 'deleted';
  date: number;
  deletedBy?: string;
  deletedAt?: number;
}

export interface CashvanReturnItem {
  itemId: string;
  name: string;
  quantity: number;
  unit?: 'carton' | 'packet';
  price: number;
  barcode?: string;
}

export interface CashvanReturn {
  id: string;
  returnNo?: string;
  cashvanName: string;
  cashvanId?: string;
  items: CashvanReturnItem[];
  totalValue: number;
  date: number;
  notes?: string;
  receivedBy?: string;
  lastEditedAt?: number;
}

