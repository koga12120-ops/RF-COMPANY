import React, { useState, useEffect, useMemo, useRef } from 'react';
import { collection, getDocs, where, addDoc, updateDoc, doc, setDoc, onSnapshot, query, orderBy, deleteDoc, getDoc } from 'firebase/firestore';
import { db, auth } from '../../lib/firebase';
import { handleFirestoreError, OperationType } from '../../lib/firestoreErrors';
import { Order, OrderItem, Item, Role, Market, Transaction, CashvanSale } from '../../types';
import { ShoppingCart, Plus, Printer, CheckCircle, Search, X, DollarSign, CreditCard, Trash2, Edit2, User, Calendar, FileText, CheckCircle2, Truck, Send, ArrowRight, Package, Phone, MapPin, Store, Clock, Receipt, Check, Gift, Lock } from 'lucide-react';
import { format, startOfDay, endOfDay, subDays, isSameDay } from 'date-fns';
import ConfirmModal from '../common/ConfirmModal';
import SimpleMarketDebtPayModal from '../common/SimpleMarketDebtPayModal';
import MarketDailyScheduleCard from '../common/MarketDailyScheduleCard';
import { printDailyRepReceiptPopup, generateStatementHtml, printPaymentReceiptPopup, printMarketDebtReceiptPopup, renderReceiptHeaderHtml, printHtml, mergeReceiptItemsWithGifts } from '../../lib/statementPrinter';
import { getNextInvoiceNumber } from '../../lib/invoiceSequence';
import { getStoredSession } from '../../lib/authService';
import { getCompanySettings } from '../../lib/companySettings';
import {
  deductWarehouseStock,
  restoreWarehouseStock,
  restoreCashvanSaleInventory,
  syncCashvanSaleInventoryEdit,
  deleteCashvanSaleTransactions,
  mergeCashvanInventoryItems,
  deductFromMergedCashvanInventory
} from '../../lib/invoiceSync';
import { normalizeKurdishArabicText } from '../../lib/similaritySearch';

interface ActivityItem {
  id: string;
  type: 'order' | 'cashvan_sale' | 'debt_collection';
  marketName: string;
  repName: string;
  amount: number;
  paymentType?: 'cash' | 'debt';
  status?: string;
  timestamp: number;
  items?: { name: string; quantity: number; unit?: string; price?: number }[];
  rawOrder?: Order;
  rawSale?: CashvanSale;
  rawTransaction?: Transaction;
}

export default function OrdersView({
  role,
  initialTab = 'schedule',
  onTabChange,
  isWarehouseMode = false
}: {
  role: Role;
  initialTab?: 'schedule' | 'info';
  onTabChange?: (tab: 'schedule' | 'info') => void;
  isWarehouseMode?: boolean;
}) {
  const isA4Mode = Boolean(isWarehouseMode || role === 'admin' || role === 'warehouse');
  const [orders, setOrders] = useState<Order[]>([]);
  const [cashvanSales, setCashvanSales] = useState<CashvanSale[]>([]);
  const [vanInventory, setVanInventory] = useState<any[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [reps, setReps] = useState<any[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingOrder, setDeletingOrder] = useState<Order | null>(null);
  const [deletingSale, setDeletingSale] = useState<CashvanSale | null>(null);
  const [editingSale, setEditingSale] = useState<CashvanSale | null>(null);
  const [editSaleMarketName, setEditSaleMarketName] = useState('');
  const [editSalePaymentType, setEditSalePaymentType] = useState<'cash' | 'debt'>('cash');
  const [editSaleInvoiceNo, setEditSaleInvoiceNo] = useState('');
  const [editSaleItems, setEditSaleItems] = useState<{
    itemId: string;
    name: string;
    quantity: number;
    unit?: 'carton' | 'packet';
    price: number;
    barcode?: string;
    isGift?: boolean;
    totalPrice?: number;
  }[]>([]);
  const [editSaleSearchTerm, setEditSaleSearchTerm] = useState('');
  const [isEditSaleProcessing, setIsEditSaleProcessing] = useState(false);

  const [deletingDebtColl, setDeletingDebtColl] = useState<Transaction | null>(null);
  const [editingDebtColl, setEditingDebtColl] = useState<Transaction | null>(null);
  const [editDebtCollAmount, setEditDebtCollAmount] = useState('');
  const [editDebtCollNotes, setEditDebtCollNotes] = useState('');

  // Active user / rep name
  const [repName, setRepName] = useState(() => {
    const session = getStoredSession();
    return session?.name || session?.username || sessionStorage.getItem('active_rep_name') || '';
  });

  // User role permissions for Rep vs Cashvan locking
  const storedSession = getStoredSession();
  const rawUserType = storedSession?.userType;
  const userType: 'both' | 'rep' | 'cashvan' = rawUserType
    ? rawUserType
    : (storedSession ? (storedSession.isRep && storedSession.isCashvan ? 'both' : (storedSession.isCashvan ? 'cashvan' : 'rep')) : 'both');
  const isRepAllowed = role === 'admin' || role === 'warehouse' || isWarehouseMode || userType === 'both' || userType === 'rep';
  const isCashvanAllowed = role === 'admin' || role === 'warehouse' || isWarehouseMode || userType === 'both' || userType === 'cashvan';

  // Main Tabs
  const [activeMainTab, setActiveMainTab] = useState<'schedule' | 'info'>(initialTab);

  useEffect(() => {
    if (initialTab) {
      setActiveMainTab(initialTab);
    }
  }, [initialTab]);

  const handleTabSelect = (tab: 'schedule' | 'info') => {
    setActiveMainTab(tab);
    if (onTabChange) onTabChange(tab);
  };

  // Dedicated Page-Level Navigation View:
  // 'main' -> Main Dashboard (Schedule / Info Tabs)
  // 'market_actions' -> Full separate page for the selected market's actions
  // 'order_form' -> Full separate page for Order / Pre-order (تەڵەبییە)
  // 'cashvan_form' -> Full separate page for Cashvan Direct Sale (کاشڤان ڕاستەوخۆ)
  const [currentView, setCurrentView] = useState<'main' | 'market_actions' | 'order_form' | 'cashvan_form'>('main');
  const [activeActionMarket, setActiveActionMarket] = useState<{ market: Market; debt: number; isVisited: boolean } | null>(null);

  // Forms State
  const [activeFormMode, setActiveFormMode] = useState<'none' | 'order' | 'cashvan'>('none');
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);

  // Order Form State (تەڵەبییە)
  const [orderMarketName, setOrderMarketName] = useState('');
  const [orderLocation, setOrderLocation] = useState('');
  const [orderPaymentType, setOrderPaymentType] = useState<'cash' | 'debt'>('debt');
  const [orderSelectedItems, setOrderSelectedItems] = useState<{ item: Item; quantity: number; giftQuantity?: number; unit: 'carton' | 'packet' }[]>([]);
  const [orderItemSearch, setOrderItemSearch] = useState('');
  const [isOrderGiftMode, setIsOrderGiftMode] = useState(false);

  // Cashvan Direct Sale Form State (کاشڤان ڕاستەوخۆ)
  const [vanMarketName, setVanMarketName] = useState('');
  const [vanPaymentType, setVanPaymentType] = useState<'cash' | 'debt'>('cash');
  const [vanCart, setVanCart] = useState<any[]>([]);
  const [vanItemSearch, setVanItemSearch] = useState('');
  const [isVanGiftMode, setIsVanGiftMode] = useState(false);
  const [isSubmittingVanSale, setIsSubmittingVanSale] = useState(false);

  // Simple Debt Pay Modal state
  const [isSimpleDebtModalOpen, setIsSimpleDebtModalOpen] = useState(false);
  const [debtTargetMarket, setDebtTargetMarket] = useState('');
  const [debtTargetMarketObj, setDebtTargetMarketObj] = useState<Market | null>(null);
  const [debtTargetAmount, setDebtTargetAmount] = useState(0);

  // Dedicated Edit Order Modal State
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [editOrderItems, setEditOrderItems] = useState<{
    itemId: string;
    name: string;
    quantity: number;
    giftQuantity?: number;
    unit: 'carton' | 'packet';
    price: number;
    totalPrice: number;
    isGift?: boolean;
  }[]>([]);
  const [editOrderMarketName, setEditOrderMarketName] = useState('');
  const [editOrderRepName, setEditOrderRepName] = useState('');
  const [editOrderPaymentType, setEditOrderPaymentType] = useState<'cash' | 'debt'>('debt');
  const [editOrderSearchTerm, setEditOrderSearchTerm] = useState('');
  const [isEditProcessing, setIsEditProcessing] = useState(false);

  // Date Filtering State for the bottom Activity History
  const [dateFilter, setDateFilter] = useState<'today' | 'yesterday' | 'custom' | 'all'>('today');
  const [customDate, setCustomDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [activityTypeFilter, setActivityTypeFilter] = useState<'all' | 'order' | 'cashvan_sale' | 'debt_collection'>('all');
  const [historySearchTerm, setHistorySearchTerm] = useState('');

  // Admin Settlement state
  const [settlingOrder, setSettlingOrder] = useState<Order | null>(null);

  const formSectionRef = useRef<HTMLDivElement | null>(null);

  // Auto-fill rep name and sync live with stored session & reps collection
  useEffect(() => {
    if (isWarehouseMode || role === 'warehouse') return;

    const session = getStoredSession();
    const currentName = session?.name || session?.username || sessionStorage.getItem('active_rep_name') || '';
    if (currentName) {
      setRepName(currentName);
    }

    const sessionRepId = session?.repId || session?.id || sessionStorage.getItem('active_rep_id');
    if (sessionRepId) {
      const unsubRep = onSnapshot(
        doc(db, 'reps', sessionRepId),
        (docSnap) => {
          if (docSnap.exists() && docSnap.data().name) {
            setRepName(docSnap.data().name);
          }
        },
        (error) => handleFirestoreError(error, OperationType.GET, 'reps')
      );
      return () => unsubRep();
    }
  }, [isWarehouseMode, role]);

  // When reps are loaded in warehouse mode, auto-select the first rep if not selected yet
  useEffect(() => {
    if ((isWarehouseMode || role === 'warehouse') && !repName && reps.length > 0) {
      setRepName(reps[0].name);
    }
  }, [reps, isWarehouseMode, role, repName]);

  // Listeners for Firestore Collections
  useEffect(() => {
    const qOrders = query(collection(db, 'orders'), orderBy('timestamp', 'desc'));
    const unsubOrders = onSnapshot(
      qOrders,
      (snapshot) => {
        const ordersData: Order[] = [];
        snapshot.forEach((doc) => {
          ordersData.push({ id: doc.id, ...doc.data() } as Order);
        });
        setOrders(ordersData.filter(o => o.status !== 'deleted'));
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'orders')
    );

    const qSales = query(collection(db, 'cashvan_sales'), orderBy('date', 'desc'));
    const unsubSales = onSnapshot(
      qSales,
      (snapshot) => {
        const salesData: CashvanSale[] = [];
        snapshot.forEach((doc) => {
          salesData.push({ id: doc.id, ...doc.data() } as CashvanSale);
        });
        setCashvanSales(salesData.filter(s => s.status !== 'deleted'));
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'cashvan_sales')
    );

    const qItems = query(collection(db, 'items'));
    const unsubItems = onSnapshot(
      qItems,
      (snapshot) => {
        const itemsData: Item[] = [];
        snapshot.forEach((doc) => {
          itemsData.push({ id: doc.id, ...doc.data() } as Item);
        });
        setItems(itemsData);
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'items')
    );

    const qMarkets = query(collection(db, 'markets'));
    const unsubMarkets = onSnapshot(
      qMarkets,
      (snapshot) => {
        const marketsData: Market[] = [];
        snapshot.forEach((doc) => {
          marketsData.push({ id: doc.id, ...doc.data() } as Market);
        });
        setMarkets(marketsData);
        setLoading(false);
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'markets')
    );

    const qReps = query(collection(db, 'reps'));
    const unsubReps = onSnapshot(
      qReps,
      (snapshot) => {
        const repsData: any[] = [];
        snapshot.forEach(doc => repsData.push({ id: doc.id, ...doc.data() }));
        setReps(prev => {
          const cvs = prev.filter(p => p.isCashvan);
          return [...cvs, ...repsData];
        });
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'reps')
    );

    const qCVs = query(collection(db, 'cashvans'));
    const unsubCVs = onSnapshot(
      qCVs,
      (snapshot) => {
        const cvData: any[] = [];
        snapshot.forEach(doc => cvData.push({ id: doc.id, ...doc.data(), isCashvan: true }));
        setReps(prev => {
          const directReps = prev.filter(p => !p.isCashvan);
          return [...directReps, ...cvData];
        });
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'cashvans')
    );

    const qTrans = query(collection(db, 'transactions'), orderBy('date', 'desc'));
    const unsubTrans = onSnapshot(
      qTrans,
      (snapshot) => {
        const transData: Transaction[] = [];
        snapshot.forEach(doc => transData.push({ id: doc.id, ...doc.data() } as Transaction));
        setTransactions(transData);
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'transactions')
    );

    return () => {
      unsubOrders();
      unsubSales();
      unsubItems();
      unsubMarkets();
      unsubReps();
      unsubCVs();
      unsubTrans();
    };
  }, []);

  // Listen to cashvan_inventory for the current active rep / cashvan
  useEffect(() => {
    const cleanRep = (repName || '').trim().toLowerCase();
    if (!cleanRep) return;
    const qInv = query(collection(db, 'cashvan_inventory'));
    const unsubInv = onSnapshot(
      qInv,
      (snapshot) => {
        const data: any[] = [];
        snapshot.forEach(docSnap => {
          const invData = docSnap.data();
          const invVan = (invData.cashvanName || '').trim().toLowerCase();
          if (invVan === cleanRep) {
            data.push({ id: docSnap.id, ...invData });
          }
        });
        const merged = mergeCashvanInventoryItems(data).sort(
          (a, b) => (Number(b.quantity || 0) > 0 ? 1 : 0) - (Number(a.quantity || 0) > 0 ? 1 : 0)
        );
        setVanInventory(merged);
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'cashvan_inventory')
    );
    return () => unsubInv();
  }, [repName]);

  // Compute live market debt map
  const marketDebtMap = useMemo(() => {
    const map = new Map<string, number>();
    const debtsMap = new Map<string, number>();
    const paidsMap = new Map<string, number>();

    transactions.forEach(t => {
      const entity = t.relatedEntityId?.trim();
      if (!entity) return;
      let key = entity;
      for (const m of markets) {
        if (m.name?.trim().toLowerCase() === entity.toLowerCase()) {
          key = m.name;
          break;
        }
      }
      const amt = t.amount || 0;
      if (t.type === 'debt' || t.type === 'market_debt') {
        debtsMap.set(key, (debtsMap.get(key) || 0) + amt);
      } else if (t.type === 'paid_debt' || t.type === 'market_paid_debt') {
        paidsMap.set(key, (paidsMap.get(key) || 0) + amt);
      }
    });

    debtsMap.forEach((totalDebt, key) => {
      const totalPaid = paidsMap.get(key) || 0;
      map.set(key, Math.max(0, totalDebt - totalPaid));
    });

    markets.forEach(m => {
      if (!map.has(m.name)) {
        const totalDebt = debtsMap.get(m.name) || 0;
        const totalPaid = paidsMap.get(m.name) || 0;
        map.set(m.name, Math.max(0, totalDebt - totalPaid));
      }
    });

    return map;
  }, [transactions, markets]);

  // Aggregated Warehouse Items grouped by product name (like Warehouse Audit / جەردی کۆگا)
  const aggregatedWarehouseItems = useMemo(() => {
    const map = new Map<string, any>();
    items.forEach(item => {
      const rawName = (item.name || '').trim();
      if (!rawName) return;
      const normKey = normalizeKurdishArabicText(rawName).toLowerCase();

      const cTotal = item.cartonQuantity !== undefined ? item.cartonQuantity : (item.unitType === 'carton' ? (item.quantity || 0) : 0);
      const cBonus = item.cartonBonusQuantity || (item.unitType === 'carton' ? (item.bonusQuantity || 0) : 0) || 0;
      const pTotal = item.packetQuantity !== undefined ? item.packetQuantity : (item.unitType === 'packet' ? (item.quantity || 0) : 0);
      const pBonus = item.packetBonusQuantity || (item.unitType === 'packet' ? (item.bonusQuantity || 0) : 0) || 0;

      const cSell = item.cartonSellingPrice || item.sellingPrice || 0;
      const pSell = item.packetSellingPrice || 0;
      const cCost = item.cartonCostPrice || item.cartonPurchaseCost || item.costPrice || 0;
      const pCost = item.packetCostPrice || item.packetPurchaseCost || 0;
      const cWholesale = item.cartonWholesalePrice || item.wholesalePrice || 0;
      const pWholesale = item.packetWholesalePrice || 0;

      if (!map.has(normKey)) {
        map.set(normKey, {
          id: item.id,
          key: normKey,
          name: rawName,
          totalCartons: cTotal,
          totalCartonBonus: cBonus,
          totalPackets: pTotal,
          totalPacketBonus: pBonus,
          quantity: cTotal > 0 ? cTotal : pTotal,
          cartonSellingPrice: cSell,
          packetSellingPrice: pSell,
          cartonCostPrice: cCost,
          packetCostPrice: pCost,
          cartonWholesalePrice: cWholesale,
          packetWholesalePrice: pWholesale,
          sellingPrice: cSell || pSell,
          costPrice: cCost || pCost,
          wholesalePrice: cWholesale || pWholesale,
          suppliers: item.supplier ? [item.supplier] : [],
          invoicesCount: 1,
          items: [item]
        });
      } else {
        const ag = map.get(normKey)!;
        ag.totalCartons += cTotal;
        ag.totalCartonBonus += cBonus;
        ag.totalPackets += pTotal;
        ag.totalPacketBonus += pBonus;
        ag.quantity = ag.totalCartons > 0 ? ag.totalCartons : ag.totalPackets;
        ag.invoicesCount += 1;
        ag.items.push(item);
        if (cSell > 0) ag.cartonSellingPrice = cSell;
        if (pSell > 0) ag.packetSellingPrice = pSell;
        if (cCost > 0) ag.cartonCostPrice = cCost;
        if (pCost > 0) ag.packetCostPrice = pCost;
        if (cWholesale > 0) ag.cartonWholesalePrice = cWholesale;
        if (pWholesale > 0) ag.packetWholesalePrice = pWholesale;
      }
    });

    return Array.from(map.values()).sort(
      (a, b) => ((b.totalCartons > 0 || b.totalPackets > 0) ? 1 : 0) - ((a.totalCartons > 0 || a.totalPackets > 0) ? 1 : 0)
    );
  }, [items]);

  const filteredWarehouseItems = useMemo(() => {
    if (!orderItemSearch.trim()) return aggregatedWarehouseItems;
    const q = normalizeKurdishArabicText(orderItemSearch.trim()).toLowerCase();
    return aggregatedWarehouseItems.filter(it =>
      normalizeKurdishArabicText(it.name).toLowerCase().includes(q)
    );
  }, [aggregatedWarehouseItems, orderItemSearch]);

  // Price calculations
  const calcPrice = (item: any, unit: 'carton' | 'packet', currentMarketName?: string) => {
    if (!item) return 0;
    const targetM = currentMarketName || orderMarketName || vanMarketName;
    const isWholesale = markets.find(m => m.name === targetM)?.type === 'warehouse';

    const cartonPrice = Number(item.cartonSellingPrice) || Number(item.cartonPrice) || Number(item.sellingPrice) || Number(item.price) || Number(item.pieceSellingPrice) || 0;
    const packetPrice = Number(item.packetSellingPrice) || Number(item.packetPrice) || Number(item.pieceSellingPrice) || Number(item.sellingPrice) || Number(item.price) || 0;
    const cartonWS = Number(item.cartonWholesalePrice) || Number(item.wholesalePrice) || cartonPrice;
    const packetWS = Number(item.packetWholesalePrice) || Number(item.wholesalePrice) || packetPrice;

    if (isWholesale) {
      if (unit === 'packet') return packetWS || packetPrice || cartonPrice;
      return cartonWS || cartonPrice || packetPrice;
    } else {
      if (unit === 'packet') return packetPrice || cartonPrice;
      return cartonPrice || packetPrice;
    }
  };

  // Helper for computing weekId for visit toggles
  const getWeekId = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    const day = d.getDay();
    const diff = day === 6 ? 0 : day + 1;
    d.setDate(d.getDate() - diff);
    return `week_${d.toISOString().split('T')[0]}`;
  };

  // --- Handlers for Dedicated Page-Level Navigation ---
  const handleOpenMarketActions = (market: Market, debt: number, isVisited: boolean) => {
    setActiveActionMarket({ market, debt, isVisited });
    setCurrentView('market_actions');
  };

  const handleSelectMarketForOrder = (market: Market) => {
    if (!isRepAllowed) {
      alert('بەشی تەڵەبیەی مەندووب قوفڵکراوە!\nهەژماری تۆ تەنها وەک «کاشڤان» تۆمارکراوە و بەشی تەڵەبیەت بۆ قوفڵە.\nبۆ کاراکردنی ئەم بەشە داوا لە بەڕێوەبەر بکە لە لیستی مەندووب و کاشڤانەکان هەژمارەکەت بگۆڕێت بۆ «مەندووب و کاشڤان».');
      return;
    }
    setOrderMarketName(market.name);
    setOrderLocation(market.location || '');
    setOrderSelectedItems([]);
    setEditingOrderId(null);
    setOrderItemSearch('');
    setActiveFormMode('order');
    setCurrentView('order_form');
  };

  const handleSelectMarketForCashvan = (market: Market) => {
    if (!isCashvanAllowed) {
      alert('بەشی فرۆشتنی کاشڤان قوفڵکراوە!\nهەژماری تۆ تەنها وەک «مەندووب» تۆمارکراوە و بەشی کاشڤانت بۆ قوفڵە.\nبۆ کاراکردنی ئەم بەشە داوا لە بەڕێوەبەر بکە لە لیستی مەندووب و کاشڤانەکان هەژمارەکەت بگۆڕێت بۆ «مەندووب و کاشڤان».');
      return;
    }
    setVanMarketName(market.name);
    setVanCart([]);
    setVanItemSearch('');
    setActiveFormMode('cashvan');
    setCurrentView('cashvan_form');
  };

  const handleSelectMarketForDebtPay = (market: Market, debt: number) => {
    setDebtTargetMarket(market.name);
    setDebtTargetMarketObj(market);
    setDebtTargetAmount(debt);
    setIsSimpleDebtModalOpen(true);
  };

  const handleToggleMarketVisit = async (marketId: string, currentStatus: boolean) => {
    const session = getStoredSession();
    const activeId = session?.repId || repName || session?.username || session?.id || '';
    const activeName = repName || session?.name || session?.username || '';
    if (!activeId) return;
    const weekId = getWeekId();
    const visitId = `${activeId}_${weekId}_${marketId}`;
    try {
      if (currentStatus) {
        await setDoc(
          doc(db, 'schedule_visits', visitId),
          { repId: activeId, repName: activeName, weekId, marketId, visitedAt: null, unvisited: true },
          { merge: true }
        );
        if (activeActionMarket) {
          setActiveActionMarket({ ...activeActionMarket, isVisited: false });
        }
      } else {
        await setDoc(
          doc(db, 'schedule_visits', visitId),
          { repId: activeId, repName: activeName, weekId, marketId, visitedAt: Date.now(), unvisited: false },
          { merge: true }
        );
        if (activeActionMarket) {
          setActiveActionMarket({ ...activeActionMarket, isVisited: true });
        }
      }
    } catch (err) {
      console.error('Error toggling visit status:', err);
    }
  };

  const handlePrintMarketStatement = (marketName: string) => {
    const marketTrans = transactions.filter(t => {
      const rel = t.relatedEntityId?.trim().toLowerCase();
      return rel === marketName.trim().toLowerCase();
    });
    const html = generateStatementHtml(marketName, marketTrans, { roleTitle: 'مارکێت', isThermal: !isA4Mode });
    printHtml(html, { isThermal: !isA4Mode });
  };

  // --- ORDER FORM HANDLERS ---
  const handleAddItemToOrder = (item: Item | any, initialQty: number = 1) => {
    const exists = orderSelectedItems.find(si => si.item.id === item.id);
    const defaultUnit: 'carton' | 'packet' = (item.packetSellingPrice && !item.cartonSellingPrice) ? 'packet' : 'carton';
    const stock = defaultUnit === 'packet'
      ? (item.totalPackets !== undefined ? item.totalPackets : (item.quantity || 0))
      : (item.totalCartons !== undefined ? item.totalCartons : (item.quantity || 0));

    if (isOrderGiftMode) {
      if (exists) {
        const newGiftQty = Math.round(((exists.giftQuantity || 0) + initialQty) * 100) / 100;
        if ((exists.quantity || 0) + newGiftQty > stock) {
          alert(`بڕی داواکراو لە کۆگا بەردەست نییە. تەنها ${stock} بەردەستە.`);
          return;
        }
        setOrderSelectedItems(orderSelectedItems.map(si => 
          si.item.id === item.id ? { ...si, giftQuantity: newGiftQty } : si
        ));
      } else {
        if (stock < initialQty) {
          alert(`بڕی داواکراو لە کۆگا بەردەست نییە (تەنها ${stock} بەردەستە)`);
          return;
        }
        setOrderSelectedItems([...orderSelectedItems, { item, quantity: 0, giftQuantity: initialQty, unit: defaultUnit }]);
      }
    } else {
      if (exists) {
        const newQty = Math.round(((exists.quantity || 0) + initialQty) * 100) / 100;
        if (newQty + (exists.giftQuantity || 0) > stock) {
          alert(`بڕی داواکراو لە کۆگا بەردەست نییە. تەنها ${stock} بەردەستە.`);
          return;
        }
        setOrderSelectedItems(orderSelectedItems.map(si => 
          si.item.id === item.id ? { ...si, quantity: newQty } : si
        ));
      } else {
        if (stock < initialQty) {
          alert(`بڕی داواکراو لە کۆگا بەردەست نییە (تەنها ${stock} بەردەستە)`);
          return;
        }
        setOrderSelectedItems([...orderSelectedItems, { item, quantity: initialQty, giftQuantity: 0, unit: defaultUnit }]);
      }
    }
  };

  const handleUpdateOrderItemQty = (id: string, qty: number, unit?: 'carton' | 'packet', isGiftUpdate = false) => {
    const itemObj = orderSelectedItems.find(si => si.item.id === id);
    if (!itemObj) return;

    const currentUnit = unit || itemObj.unit;
    const stock = currentUnit === 'packet'
      ? ((itemObj.item as any).totalPackets !== undefined ? (itemObj.item as any).totalPackets : (itemObj.item.quantity || 0))
      : ((itemObj.item as any).totalCartons !== undefined ? (itemObj.item as any).totalCartons : (itemObj.item.quantity || 0));

    if (isGiftUpdate || isOrderGiftMode) {
      const newGiftQty = Math.max(0, Math.round(qty * 100) / 100);
      if ((itemObj.quantity || 0) + newGiftQty > stock) {
        alert(`بڕی داواکراو لە کۆگا بەردەست نییە. تەنها ${stock} بەردەستە.`);
        return;
      }
      if ((itemObj.quantity || 0) <= 0 && newGiftQty <= 0) {
        setOrderSelectedItems(orderSelectedItems.filter(si => si.item.id !== id));
      } else {
        setOrderSelectedItems(orderSelectedItems.map(si => 
          si.item.id === id ? { ...si, giftQuantity: newGiftQty, unit: currentUnit } : si
        ));
      }
    } else {
      const newQty = Math.max(0, Math.round(qty * 100) / 100);
      if (newQty + (itemObj.giftQuantity || 0) > stock) {
        alert(`بڕی داواکراو لە کۆگا بەردەست نییە. تەنها ${stock} بەردەستە.`);
        return;
      }
      if (newQty <= 0 && (itemObj.giftQuantity || 0) <= 0) {
        setOrderSelectedItems(orderSelectedItems.filter(si => si.item.id !== id));
      } else {
        setOrderSelectedItems(orderSelectedItems.map(si => 
          si.item.id === id ? { ...si, quantity: newQty, unit: currentUnit } : si
        ));
      }
    }
  };

  const submitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repName.trim()) {
      alert('تکایە ناوی مەندووب دیاری بکە');
      return;
    }
    if (!orderMarketName.trim()) {
      alert('تکایە ناوی مارکێت دیاری بکە');
      return;
    }
    if (orderSelectedItems.length === 0) {
      alert('هیچ کاڵایەک بۆ داواکارییەکە هەڵنەبژێردراوە');
      return;
    }

    const totalAmount = orderSelectedItems.reduce((acc, curr) => {
      const price = calcPrice(curr.item, curr.unit, orderMarketName);
      return acc + (price * (curr.quantity || 0));
    }, 0);

    const totalCost = orderSelectedItems.reduce((acc, curr) => {
      const cost = curr.unit === 'packet'
        ? (curr.item.packetCostPrice || curr.item.costPrice || 0)
        : (curr.item.cartonCostPrice || curr.item.costPrice || 0);
      const totalCount = (curr.quantity || 0) + (curr.giftQuantity || 0);
      return acc + (cost * totalCount);
    }, 0);

    const totalProfit = totalAmount - totalCost;

    const orderItems: OrderItem[] = [];
    orderSelectedItems.forEach(si => {
      if ((si.quantity || 0) > 0) {
        orderItems.push({
          itemId: si.item.id,
          name: si.item.name,
          price: calcPrice(si.item, si.unit, orderMarketName),
          quantity: si.quantity,
          unit: si.unit,
          isGift: false
        });
      }
      if ((si.giftQuantity || 0) > 0) {
        orderItems.push({
          itemId: si.item.id,
          name: `${si.item.name} (هەدیە)`,
          price: 0,
          quantity: si.giftQuantity || 0,
          unit: si.unit,
          isGift: true
        });
      }
    });

    try {
      if (orderMarketName && !markets.find(m => m.name === orderMarketName.trim())) {
        await addDoc(collection(db, 'markets'), { 
          name: orderMarketName.trim(), 
          phone: '', 
          location: orderLocation.trim() || '', 
          type: 'market', 
          createdAt: Date.now() 
        });
      }

      if (editingOrderId) {
        const existingOrder = orders.find(o => o.id === editingOrderId);
        if (existingOrder?.items) {
          await restoreWarehouseStock(existingOrder.items as any);
        }
        await deductWarehouseStock(orderItems);

        await updateDoc(doc(db, 'orders', editingOrderId), {
          repName: repName.trim(),
          marketName: orderMarketName.trim(),
          location: orderLocation.trim(),
          totalAmount,
          totalProfit,
          items: orderItems,
          status: 'completed',
          paymentStatus: orderPaymentType,
          stockDeducted: true,
          timestamp: Date.now()
        });

        // Sync corresponding transaction in accounts
        const invKey = existingOrder?.invoiceId || existingOrder?.invoiceNo || editingOrderId;
        const qT = query(collection(db, 'transactions'), where('invoiceNo', '==', invKey));
        const snapT = await getDocs(qT);
        if (!snapT.empty) {
          await updateDoc(doc(db, 'transactions', snapT.docs[0].id), {
            type: orderPaymentType === 'cash' ? 'cash' : 'debt',
            amount: totalAmount,
            description: orderPaymentType === 'cash' 
              ? `نەقدی داواکاری مەندووب (${repName.trim()}) بۆ (${orderMarketName.trim()})` 
              : `قەرزی داواکاری مەندووب (${repName.trim()}) بۆ (${orderMarketName.trim()})`,
            relatedEntityId: orderMarketName.trim(),
            repName: repName.trim()
          });
        } else {
          await addDoc(collection(db, 'transactions'), {
            type: orderPaymentType === 'cash' ? 'cash' : 'debt',
            invoiceNo: invKey,
            amount: totalAmount,
            date: Date.now(),
            description: orderPaymentType === 'cash' 
              ? `نەقدی داواکاری مەندووب (${repName.trim()}) بۆ (${orderMarketName.trim()})` 
              : `قەرزی داواکاری مەندووب (${repName.trim()}) بۆ (${orderMarketName.trim()})`,
            relatedEntityId: orderMarketName.trim(),
            repName: repName.trim()
          });
        }
        setEditingOrderId(null);
      } else {
        await deductWarehouseStock(orderItems);
        const nextInvoiceNo = await getNextInvoiceNumber();
        const isFromWarehouse = isWarehouseMode || role === 'warehouse' || role === 'admin';

        const newOrderData = {
          invoiceId: nextInvoiceNo,
          invoiceNo: nextInvoiceNo,
          repName: repName.trim(),
          marketName: orderMarketName.trim(),
          location: orderLocation.trim(),
          totalAmount,
          totalProfit,
          items: orderItems,
          status: isFromWarehouse ? ('completed' as const) : ('pending' as const),
          acceptedByWarehouse: isFromWarehouse,
          paymentStatus: orderPaymentType,
          paymentType: orderPaymentType,
          stockDeducted: true,
          timestamp: Date.now()
        };
        const orderRef = await addDoc(collection(db, 'orders'), newOrderData);

        // ONLY post to accounts (transactions collection) immediately if created directly by warehouse!
        // When sent by sales rep, it stays pending and will be posted to accounts when warehouse employee accepts/fulfills it!
        if (isFromWarehouse) {
          await addDoc(collection(db, 'transactions'), {
            type: orderPaymentType === 'cash' ? 'cash' : 'debt',
            invoiceNo: nextInvoiceNo,
            amount: totalAmount,
            date: Date.now(),
            description: orderPaymentType === 'cash' 
              ? `نەقدی داواکاری مەندووب (${repName.trim()}) بۆ (${orderMarketName.trim()})` 
              : `قەرزی داواکاری مەندووب (${repName.trim()}) بۆ (${orderMarketName.trim()})`,
            relatedEntityId: orderMarketName.trim(),
            repName: repName.trim(),
            orderId: orderRef.id
          });

          // Update Rep's totalSales and totalProfit directly
          const repSnap = await getDocs(query(collection(db, 'reps'), where('name', '==', repName.trim())));
          if (!repSnap.empty) {
            const rDoc = repSnap.docs[0];
            await updateDoc(doc(db, 'reps', rDoc.id), {
              totalSales: (rDoc.data().totalSales || 0) + totalAmount,
              totalProfit: (rDoc.data().totalProfit || 0) + totalProfit
            });
          }
        }

        printOrderReceipt({ ...newOrderData, id: orderRef.id }, nextInvoiceNo);

        if (isFromWarehouse) {
          alert('داواکارییەکە لەلایەن کۆگاوە تۆمارکرا و خرایە نێو بەشەکانی حیسابات (' + (orderPaymentType === 'cash' ? 'نەقد' : 'قەرز') + ')');
        } else {
          alert('قائیمەی داواکاری (تەڵەبیە) بە سەرکەوتوویی نێردرا بۆ کۆگا. لە دوای قبوڵکردنی کۆگا، ڕاستەوخۆ دەچێتە بەشەکانی حیسابات.');
        }
      }
      
      setActiveFormMode('none');
      setCurrentView('main');
      setOrderMarketName('');
      setOrderLocation('');
      setOrderSelectedItems([]);
      setIsOrderGiftMode(false);
    } catch (error) {
      console.error(error);
      alert('هەڵەیەک ڕوویدا لە ناردنی داواکاری');
    }
  };

  // --- EDIT ORDER MODAL HANDLERS ---
  const handleStartEditOrder = (order: Order) => {
    const isCompletedOrAccepted = order.status === 'completed' || (order as any).acceptedByWarehouse;
    const isWarehouseOrAdmin = role === 'admin' || role === 'warehouse' || isWarehouseMode;
    if (!isWarehouseOrAdmin && isCompletedOrAccepted) {
      alert('ئەم داواکارییە لەلایەن کۆگاوە وەرگیراوە و بارکراوە. ناتوانرێت دەستکاری بکرێت. تەنها کۆگا دەتوانێت دەستکاری بکات.');
      return;
    }

    setEditingOrder(order);
    setEditOrderMarketName(order.marketName || '');
    setEditOrderRepName(order.repName || '');
    setEditOrderPaymentType(order.paymentStatus || order.paymentType || 'debt');
    const mergedEditItems = mergeReceiptItemsWithGifts(order.items || [], items);
    setEditOrderItems(
      mergedEditItems.map((it) => ({
        itemId: it.itemId,
        name: it.name,
        quantity: it.soldQuantity,
        giftQuantity: it.giftQuantity,
        unit: it.unit,
        price: it.price,
        totalPrice: it.lineTotal,
        isGift: it.soldQuantity <= 0 && it.giftQuantity > 0
      }))
    );
    setEditOrderSearchTerm('');
  };

  const handleAddItemToEditOrder = (item: Item) => {
    const defaultUnit = item.packetSellingPrice && !item.cartonSellingPrice ? 'packet' : 'carton';
    const defaultPrice = defaultUnit === 'packet'
      ? (item.packetSellingPrice || item.sellingPrice || 0)
      : (item.cartonSellingPrice || item.sellingPrice || 0);

    const existingIdx = editOrderItems.findIndex((it) => it.itemId === item.id && it.unit === defaultUnit);
    if (existingIdx >= 0) {
      setEditOrderItems((prev) =>
        prev.map((it, idx) => {
          if (idx === existingIdx) {
            const nextQty = it.quantity + 1;
            return {
              ...it,
              quantity: nextQty,
              totalPrice: nextQty * (it.price || 0)
            };
          }
          return it;
        })
      );
    } else {
      setEditOrderItems((prev) => [
        ...prev,
        {
          itemId: item.id,
          name: item.name,
          quantity: 1,
          giftQuantity: 0,
          unit: defaultUnit,
          price: defaultPrice,
          totalPrice: defaultPrice,
          isGift: false
        }
      ]);
    }
  };

  const handleUpdateEditOrderItemQty = (index: number, delta: number) => {
    setEditOrderItems((prev) =>
      prev
        .map((it, idx) => {
          if (idx === index) {
            const nextQty = Math.round((it.quantity + delta) * 100) / 100;
            if (nextQty <= 0) return null;
            return {
              ...it,
              quantity: nextQty,
              totalPrice: nextQty * (it.price || 0)
            };
          }
          return it;
        })
        .filter(Boolean) as any[]
    );
  };

  const handleUpdateEditOrderItemUnit = (index: number, newUnit: 'carton' | 'packet') => {
    setEditOrderItems((prev) =>
      prev.map((it, idx) => {
        if (idx === index) {
          const matchingItem = items.find((w) => w.id === it.itemId);
          let newPrice = it.price;
          if (matchingItem) {
            newPrice = newUnit === 'packet'
              ? (matchingItem.packetSellingPrice || matchingItem.sellingPrice || 0)
              : (matchingItem.cartonSellingPrice || matchingItem.sellingPrice || 0);
          }
          return {
            ...it,
            unit: newUnit,
            price: newPrice,
            totalPrice: it.quantity * newPrice
          };
        }
        return it;
      })
    );
  };

  const handleUpdateEditOrderItemPrice = (index: number, newPrice: number) => {
    setEditOrderItems((prev) =>
      prev.map((it, idx) => {
        if (idx === index) {
          return {
            ...it,
            price: newPrice,
            totalPrice: it.quantity * newPrice
          };
        }
        return it;
      })
    );
  };

  const handleUpdateEditOrderItemGiftQty = (index: number, giftQty: number) => {
    setEditOrderItems((prev) =>
      prev.map((it, idx) => {
        if (idx === index) {
          const safeGift = Math.max(0, giftQty);
          return {
            ...it,
            giftQuantity: safeGift,
            isGift: (it.quantity || 0) <= 0 && safeGift > 0
          };
        }
        return it;
      })
    );
  };

  const handleRemoveEditOrderItem = (index: number) => {
    setEditOrderItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSaveEditedOrder = async () => {
    if (!editingOrder) return;
    if (editOrderItems.length === 0) {
      alert('تکایە بەلایەنی کەم یەک کاڵا لە داواکارییەکە دابنێ');
      return;
    }

    setIsEditProcessing(true);
    try {
      let totalAmount = 0;
      let totalProfit = 0;

      const orderItems = editOrderItems.map((it) => {
        const itemObj = items.find((i) => i.id === it.itemId || i.name === it.name);
        const itemCost = it.unit === 'packet'
          ? (itemObj?.packetCostPrice || itemObj?.costPrice || 0)
          : (itemObj?.cartonCostPrice || itemObj?.costPrice || 0);
        const qty = Number(it.quantity) || 0;
        const giftQty = Number(it.giftQuantity) || 0;
        const unitPrice = qty > 0 ? (Number(it.price) || 0) : 0;
        const lineTotal = qty * unitPrice;
        const lineProfit = lineTotal - (qty + giftQty) * itemCost;

        totalAmount += lineTotal;
        totalProfit += lineProfit;

        return {
          itemId: it.itemId,
          name: it.name,
          quantity: qty,
          giftQuantity: giftQty,
          unit: it.unit,
          price: unitPrice,
          totalPrice: lineTotal,
          isGift: qty <= 0 && giftQty > 0
        };
      });

      const payload: any = {
        items: orderItems,
        totalAmount,
        totalProfit,
        paymentStatus: editOrderPaymentType,
        paymentType: editOrderPaymentType,
        stockDeducted: true,
        lastEditedAt: Date.now(),
        lastEditedBy: isWarehouseMode ? 'warehouse' : (role || 'sales_rep')
      };

      if (editingOrder.items && (editingOrder as any).stockDeducted !== false) {
        await restoreWarehouseStock(editingOrder.items as any);
      }
      await deductWarehouseStock(orderItems);

      await updateDoc(doc(db, 'orders', editingOrder.id), payload);

      // Keep transaction in sync with edited order
      const invKey = editingOrder.invoiceId || editingOrder.invoiceNo || editingOrder.id;
      const qT = query(collection(db, 'transactions'), where('invoiceNo', '==', invKey));
      const snapT = await getDocs(qT);
      if (!snapT.empty) {
        await updateDoc(doc(db, 'transactions', snapT.docs[0].id), {
          type: editOrderPaymentType === 'cash' ? 'cash' : 'debt',
          amount: totalAmount,
          description: editOrderPaymentType === 'cash' 
            ? `نەقدی داواکاری مەندووب (${editingOrder.repName}) بۆ (${editingOrder.marketName})` 
            : `قەرزی داواکاری مەندووب (${editingOrder.repName}) بۆ (${editingOrder.marketName})`,
          relatedEntityId: editingOrder.marketName
        });
      }

      setEditingOrder(null);
      alert('دەستکاریکردنی تەڵەبیە بە سەرکەوتوویی پاشەکەوت کرا و حیساباتی نوێکرایەوە');
    } catch (err) {
      console.error(err);
      alert('هەڵەیەک ڕوویدا لە پاشەکەوتکردنی دەستکارییەکان');
    } finally {
      setIsEditProcessing(false);
    }
  };

  // --- CASHVAN SALE EDIT & DELETE HANDLERS ---
  const getAvailableStockForEditSaleItem = (itemId: string, itemName: string) => {
    const cleanName = normalizeKurdishArabicText((itemName || '').replace(/\(هەدیە\)/g, '').trim()).toLowerCase();
    const matchItem = (candidateId?: string, candidateName?: string) => {
      if (itemId && candidateId && (candidateId === itemId || candidateId.endsWith(`_${itemId}`) || itemId.endsWith(`_${candidateId}`))) {
        return true;
      }
      const candClean = normalizeKurdishArabicText((candidateName || '').replace(/\(هەدیە\)/g, '').trim()).toLowerCase();
      return !!cleanName && candClean === cleanName;
    };

    const vItem = vanInventory.find(v => matchItem(v.itemId || v.id, v.name));
    const curVanQty = vItem ? (vItem.quantity || 0) : 0;
    const origQty = (editingSale?.items || [])
      .filter((it: any) => matchItem(it.itemId || it.id, it.name))
      .reduce((acc: number, it: any) => acc + (Number(it.quantity) || 0) + (Number(it.giftQuantity) || 0), 0);
    return {
      vanStock: curVanQty,
      origQty: origQty,
      maxAllowed: Math.round((curVanQty + origQty) * 100) / 100
    };
  };

  const handleConfirmDeleteSale = async () => {
    if (!deletingSale) return;
    try {
      const saleRef = doc(db, 'cashvan_sales', deletingSale.id);
      const freshSnap = await getDoc(saleRef);
      if (!freshSnap.exists() || freshSnap.data().status === 'deleted') {
        setDeletingSale(null);
        return;
      }

      const freshData = freshSnap.data();
      const targetVanName = (freshData.cashvanName || deletingSale.cashvanName || repName || '').trim();
      const saleItems = freshData.items || deletingSale.items || [];

      // Return items (sold + gift) back into van inventory first
      if (targetVanName && saleItems.length > 0) {
        await restoreCashvanSaleInventory(targetVanName, saleItems, items);
      }

      await updateDoc(saleRef, {
        status: 'deleted',
        deletedAt: Date.now(),
        deletedBy: repName || 'کاشڤان'
      });

      await deleteCashvanSaleTransactions(
        deletingSale.id,
        freshData.invoiceNo || deletingSale.invoiceNo,
        freshData.invoiceId || deletingSale.invoiceId
      );

      setDeletingSale(null);
      alert('فرۆشتنی کاشڤان سڕایەوە و کاڵاکان بە سەرکەوتوویی گەڕێنرانەوە بۆ ناو ڤان');
    } catch (e: any) {
      console.error(e);
      alert('هەڵەیەک ڕوویدا لە کاتی سڕینەوە: ' + e.message);
    }
  };

  const handleStartEditSale = (sale: CashvanSale) => {
    setEditingSale(sale);
    setEditSaleMarketName(sale.marketName || '');
    setEditSalePaymentType((sale.paymentType as 'cash' | 'debt') || 'cash');
    setEditSaleInvoiceNo(sale.invoiceNo || sale.invoiceId || '');
    setEditSaleSearchTerm('');
    setEditSaleItems((sale.items || []).map(it => ({
      itemId: it.itemId || (it as any).id || '',
      name: it.name || '',
      quantity: it.quantity || 1,
      unit: it.unit || 'carton',
      price: it.price || 0,
      barcode: it.barcode || '',
      isGift: !!it.isGift,
      totalPrice: it.isGift ? 0 : ((it.quantity || 1) * (it.price || 0))
    })));
  };

  const handleUpdateEditSaleItemQty = (index: number, delta: number) => {
    setEditSaleItems(prev => {
      const target = prev[index];
      if (!target) return prev;
      const { maxAllowed } = getAvailableStockForEditSaleItem(target.itemId, target.name);
      const newQty = Math.max(0.5, Math.round(((target.quantity || 0) + delta) * 100) / 100);
      if (delta > 0 && newQty > maxAllowed) {
        alert(`بڕی زیاتر لەناو ڤاندا بەردەست نییە. مەوجودی ڤان تەنها ڕێگە دەدات تا ${maxAllowed} دابنێیت.`);
        return prev;
      }
      return prev.map((item, idx) => {
        if (idx !== index) return item;
        return {
          ...item,
          quantity: newQty,
          totalPrice: item.isGift ? 0 : (newQty * (item.price || 0))
        };
      });
    });
  };

  const handleUpdateEditSaleItemDirectQty = (index: number, val: number) => {
    setEditSaleItems(prev => {
      const target = prev[index];
      if (!target) return prev;
      const { maxAllowed } = getAvailableStockForEditSaleItem(target.itemId, target.name);
      let cleanQty = Math.max(0, val);
      if (cleanQty > maxAllowed) {
        alert(`بڕی بەردەست لەناو ڤاندا بەش ناکات. تەنها ڕێگەپێدراوە تا ${maxAllowed} دابنێیت.`);
        cleanQty = maxAllowed;
      }
      return prev.map((item, idx) => {
        if (idx !== index) return item;
        return {
          ...item,
          quantity: cleanQty,
          totalPrice: item.isGift ? 0 : (cleanQty * (item.price || 0))
        };
      });
    });
  };

  const handleUpdateEditSaleItemUnit = (index: number, newUnit: 'carton' | 'packet') => {
    setEditSaleItems(prev => prev.map((item, idx) => {
      if (idx !== index) return item;
      const catItem = items.find(i => i.id === item.itemId || i.name === item.name);
      let newPrice = item.price;
      if (catItem) {
        newPrice = newUnit === 'packet'
          ? (catItem.packetSellingPrice || catItem.sellingPrice || item.price)
          : (catItem.cartonSellingPrice || catItem.sellingPrice || item.price);
      }
      return {
        ...item,
        unit: newUnit,
        price: newPrice,
        totalPrice: item.isGift ? 0 : ((item.quantity || 0) * newPrice)
      };
    }));
  };

  const handleUpdateEditSaleItemPrice = (index: number, newPrice: number) => {
    setEditSaleItems(prev => prev.map((item, idx) => {
      if (idx !== index) return item;
      return {
        ...item,
        price: Math.max(0, newPrice),
        totalPrice: item.isGift ? 0 : ((item.quantity || 0) * Math.max(0, newPrice))
      };
    }));
  };

  const handleToggleEditSaleItemGift = (index: number) => {
    setEditSaleItems(prev => prev.map((item, idx) => {
      if (idx !== index) return item;
      const isNowGift = !item.isGift;
      return {
        ...item,
        isGift: isNowGift,
        totalPrice: isNowGift ? 0 : ((item.quantity || 0) * (item.price || 0))
      };
    }));
  };

  const handleRemoveEditSaleItem = (index: number) => {
    setEditSaleItems(prev => prev.filter((_, idx) => idx !== index));
  };

  const handleAddItemToEditSale = (prod: Item | any) => {
    const pId = prod.id || prod.itemId;
    const { maxAllowed, vanStock } = getAvailableStockForEditSaleItem(pId, prod.name);
    
    // Check if user already has this item in editSaleItems
    const existing = editSaleItems.find(p => p.itemId === pId || p.name === prod.name);
    const curAdded = existing ? (existing.quantity || 0) : 0;
    if (curAdded + 1 > maxAllowed) {
      alert(`ناتوانیت ئەم کاڵایە زیاد بکەیت! مەوجودی بەردەست لەناو ڤان بەش ناکات (لەناو ڤان: ${vanStock}، ماوەی ڕێگەپێدراو: ${maxAllowed}).`);
      return;
    }

    setEditSaleItems(prev => {
      const existingIdx = prev.findIndex(p => p.itemId === pId || p.name === prod.name);
      if (existingIdx >= 0) {
        return prev.map((p, idx) => {
          if (idx !== existingIdx) return p;
          const newQty = (p.quantity || 0) + 1;
          return {
            ...p,
            quantity: newQty,
            totalPrice: p.isGift ? 0 : (newQty * (p.price || 0))
          };
        });
      }
      const unitPrice = prod.cartonSellingPrice || prod.sellingPrice || 0;
      return [
        ...prev,
        {
          itemId: pId,
          name: prod.name,
          quantity: 1,
          unit: 'carton',
          price: unitPrice,
          barcode: prod.barcode || '',
          isGift: false,
          totalPrice: unitPrice
        }
      ];
    });
  };

  const handleSaveEditSale = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!editingSale) return;
    if (editSaleItems.length === 0) {
      alert('تکایە بەلایەنی کەم یەک کاڵا لە وەسڵەکەدا دابنێ');
      return;
    }
    setIsEditSaleProcessing(true);
    try {
      let totalAmount = 0;
      let totalProfit = 0;

      const sanitizedItems = editSaleItems.map(it => {
        const itemObj = items.find(i => i.id === it.itemId || i.name === it.name);
        const itemCost = it.unit === 'packet'
          ? (itemObj?.packetCostPrice || itemObj?.costPrice || 0)
          : (itemObj?.cartonCostPrice || itemObj?.costPrice || 0);

        const lineTotal = it.isGift ? 0 : ((it.quantity || 0) * (it.price || 0));
        const lineProfit = lineTotal - ((it.quantity || 0) * itemCost);

        totalAmount += lineTotal;
        totalProfit += lineProfit;

        return {
          itemId: it.itemId,
          name: it.name,
          quantity: it.quantity,
          unit: it.unit || 'carton',
          price: it.isGift ? 0 : it.price,
          barcode: it.barcode || '',
          isGift: !!it.isGift
        };
      });

      // Synchronize Van Inventory! (Return reduced quantities or deduct increased quantities, aggregating paid + gift)
      const targetVanName = (editingSale.cashvanName || repName || '').trim();
      if (targetVanName && editingSale.status !== 'deleted') {
        await syncCashvanSaleInventoryEdit(targetVanName, editingSale.items || [], sanitizedItems, items);
      }

      const nextInvTrimmed = editSaleInvoiceNo.trim();
      const nextIsWithReceipt = nextInvTrimmed !== ''
        ? true
        : (editingSale.withReceipt === false || editingSale.receiptMode === 'without_receipt' ? false : undefined);
      const nextReceiptMode = nextIsWithReceipt === false ? 'without_receipt' : (nextInvTrimmed !== '' ? 'with_receipt' : editingSale.receiptMode);

      await updateDoc(doc(db, 'cashvan_sales', editingSale.id), {
        marketName: editSaleMarketName.trim(),
        totalAmount,
        totalProfit,
        paymentType: editSalePaymentType,
        invoiceNo: nextInvTrimmed,
        invoiceId: nextInvTrimmed,
        ...(nextIsWithReceipt !== undefined ? { withReceipt: nextIsWithReceipt } : {}),
        ...(nextReceiptMode ? { receiptMode: nextReceiptMode } : {}),
        items: sanitizedItems,
        lastEditedAt: Date.now(),
        lastEditedBy: repName || 'کاشڤان'
      });

      const inv = editingSale.invoiceNo || editingSale.invoiceId;
      const seenTxIds = new Set<string>();
      const txDocsToUpdate: Array<{ id: string }> = [];

      if (inv) {
        const qTr = query(collection(db, 'transactions'), where('invoiceNo', '==', inv));
        const snapTr = await getDocs(qTr);
        snapTr.docs.forEach(d => {
          if (!seenTxIds.has(d.id)) {
            seenTxIds.add(d.id);
            txDocsToUpdate.push({ id: d.id });
          }
        });
      }

      const qBySaleId = query(collection(db, 'transactions'), where('saleId', '==', editingSale.id));
      const snapBySaleId = await getDocs(qBySaleId);
      snapBySaleId.docs.forEach(d => {
        if (!seenTxIds.has(d.id)) {
          seenTxIds.add(d.id);
          txDocsToUpdate.push({ id: d.id });
        }
      });

      const withoutReceiptTag = nextReceiptMode === 'without_receipt' ? ' (بێ وەسڵ)' : '';
      for (const d of txDocsToUpdate) {
        await updateDoc(doc(db, 'transactions', d.id), {
          amount: totalAmount,
          relatedEntityId: editSaleMarketName.trim(),
          type: editSalePaymentType === 'cash' ? 'cash' : 'debt',
          invoiceNo: nextInvTrimmed,
          withoutReceipt: nextReceiptMode === 'without_receipt',
          ...(nextReceiptMode ? { receiptMode: nextReceiptMode } : {}),
          description: (editSalePaymentType === 'cash'
            ? `نەقدی فرۆشتنی کاشڤان (${editingSale.cashvanName}) بۆ (${editSaleMarketName.trim()})`
            : `قەرزی فرۆشتنی کاشڤان (${editingSale.cashvanName}) بۆ (${editSaleMarketName.trim()})`) + withoutReceiptTag
        });
      }

      setEditingSale(null);
      alert('گۆڕانکاری و کاڵاکانی فرۆشتنی کاشڤان بە سەرکەوتوویی پاشەکەوت کران و مەوجودی ناو ڤان ڕێکخرایەوە');
    } catch (e: any) {
      console.error(e);
      alert('هەڵەیەک ڕوویدا لە دەستکاری: ' + e.message);
    } finally {
      setIsEditSaleProcessing(false);
    }
  };

  // --- DEBT COLLECTION EDIT & DELETE HANDLERS ---
  const handleStartEditDebtColl = (tr: Transaction) => {
    setEditingDebtColl(tr);
    setEditDebtCollAmount((tr.amount || 0).toString());
    setEditDebtCollNotes(tr.description || '');
  };

  const handleSaveEditDebtColl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDebtColl) return;
    try {
      const newAmount = Number(editDebtCollAmount) || 0;
      const mName = (editingDebtColl.relatedEntityId || (editingDebtColl as any).marketName || '').trim();
      
      let pDebt = (editingDebtColl as any).previousDebt;
      if (pDebt === undefined || pDebt === 0) {
        const curMarketDebt = marketDebtMap.get(mName) || 0;
        pDebt = curMarketDebt + (editingDebtColl.amount || 0);
      }
      const rDebt = Math.max(0, pDebt - newAmount);

      await updateDoc(doc(db, 'transactions', editingDebtColl.id), {
        amount: newAmount,
        description: editDebtCollNotes,
        previousDebt: pDebt,
        remainingDebt: rDebt,
        lastEditedAt: Date.now()
      });

      // Also sync to paid_debts if matching invoiceNo
      const inv = editingDebtColl.invoiceNo;
      if (inv) {
        const qP = query(collection(db, 'paid_debts'), where('invoiceNo', '==', inv));
        const snapP = await getDocs(qP);
        for (const d of snapP.docs) {
          await updateDoc(doc(db, 'paid_debts', d.id), {
            amount: newAmount,
            notes: editDebtCollNotes,
            previousDebt: pDebt,
            remainingDebt: rDebt,
            lastEditedAt: Date.now()
          });
        }
      }

      setEditingDebtColl(null);
      alert('گۆڕانکارییەکانی واسڵکردن بە سەرکەوتوویی پاشەکەوت کران و قەرزی پێشوو و ماوە نوێکرانەوە');
    } catch (e: any) {
      console.error(e);
      alert('هەڵەیەک ڕوویدا: ' + e.message);
    }
  };

  const handleConfirmDeleteDebtColl = async () => {
    if (!deletingDebtColl) return;
    try {
      await deleteDoc(doc(db, 'transactions', deletingDebtColl.id));
      setDeletingDebtColl(null);
      alert('واسڵکردنەکە بە سەرکەوتوویی سڕایەوە');
    } catch (e: any) {
      console.error(e);
      alert('هەڵەیەک ڕوویدا: ' + e.message);
    }
  };

  // --- CASHVAN SALE HANDLERS ---
  const addToVanCart = (item: any, initialQty: number = 1) => {
    setVanCart(prev => {
      const existing = prev.find(p => p.id === item.id);
      const unit = item.unit || (item.packetSellingPrice && !item.cartonSellingPrice ? 'packet' : 'carton');
      const stock = item.quantity || 0;

      if (isVanGiftMode) {
        if (existing) {
          const newGiftQty = Math.round(((existing.giftQty || 0) + initialQty) * 100) / 100;
          if ((existing.cartQty || 0) + newGiftQty > stock) {
            alert(`بڕی زیاتر لەناو ڤاندا بەردەست نییە. تەنها ${stock} بەردەستە.`);
            return prev;
          }
          return prev.map(p => p.id === item.id ? { ...p, giftQty: newGiftQty } : p);
        }
        if (stock < initialQty) {
          alert(`بڕی بەردەست لەناو ڤان نەماوە (تەنها ${stock} بەردەستە)`);
          return prev;
        }
        return [...prev, { ...item, cartQty: 0, giftQty: initialQty, finalPrice: calcPrice(item, unit, vanMarketName), unit }];
      } else {
        if (existing) {
          const newCartQty = Math.round(((existing.cartQty || 0) + initialQty) * 100) / 100;
          if (newCartQty + (existing.giftQty || 0) > stock) {
            alert(`بڕی زیاتر لەناو ڤاندا بەردەست نییە. تەنها ${stock} بەردەستە.`);
            return prev;
          }
          return prev.map(p => p.id === item.id ? { ...p, cartQty: newCartQty } : p);
        }
        if (stock < initialQty) {
          alert(`بڕی بەردەست لەناو ڤان نەماوە (تەنها ${stock} بەردەستە)`);
          return prev;
        }
        return [...prev, { ...item, cartQty: initialQty, giftQty: 0, finalPrice: calcPrice(item, unit, vanMarketName), unit }];
      }
    });
  };

  const updateVanCartQty = (id: string, qty: number, unit?: 'carton' | 'packet', isGiftUpdate = false) => {
    const item = vanInventory.find(i => i.id === id);
    if (!item) return;
    const stock = item.quantity || 0;
    
    setVanCart(prev => {
      const cartItem = prev.find(p => p.id === id);
      if (!cartItem) return prev;
      
      const newUnit = unit || cartItem.unit || 'carton';
      const price = calcPrice(item, newUnit, vanMarketName);

      if (isGiftUpdate || isVanGiftMode) {
        const newGiftQty = Math.max(0, Math.round(qty * 100) / 100);
        if ((cartItem.cartQty || 0) + newGiftQty > stock) {
          alert(`تەنها ${stock} لەناو ڤاندا بەردەستە`);
          return prev;
        }
        if ((cartItem.cartQty || 0) <= 0 && newGiftQty <= 0) {
          return prev.filter(p => p.id !== id);
        }
        return prev.map(p => p.id === id ? { ...p, giftQty: newGiftQty, unit: newUnit, finalPrice: price } : p);
      } else {
        const newCartQty = Math.max(0, Math.round(qty * 100) / 100);
        if (newCartQty + (cartItem.giftQty || 0) > stock) {
          alert(`تەنها ${stock} لەناو ڤاندا بەردەستە`);
          return prev;
        }
        if (newCartQty <= 0 && (cartItem.giftQty || 0) <= 0) {
          return prev.filter(p => p.id !== id);
        }
        return prev.map(p => p.id === id ? { ...p, cartQty: newCartQty, unit: newUnit, finalPrice: price } : p);
      }
    });
  };

  const submitCashvanSale = async (receiptMode: 'with_receipt' | 'without_receipt' = 'with_receipt') => {
    if (isSubmittingVanSale) return;
    if (!vanMarketName || vanCart.length === 0) {
      alert('تکایە مارکێت و لانیکەم یەک کاڵا دیاری بکە');
      return;
    }

    const isWithReceipt = receiptMode === 'with_receipt';
    setIsSubmittingVanSale(true);

    try {
      if (vanMarketName && !markets.find(m => m.name === vanMarketName)) {
        await addDoc(collection(db, 'markets'), { 
          name: vanMarketName, 
          location: '', 
          phone: '', 
          type: 'market', 
          createdAt: Date.now() 
        });
      }
      
      const totalAmount = vanCart.reduce((acc, curr) => acc + ((curr.finalPrice || 0) * (curr.cartQty || 0)), 0);
      const totalCost = vanCart.reduce((acc, curr) => { 
        const cost = curr.unit === "packet" ? (curr.packetCostPrice || curr.costPrice || 0) : (curr.cartonCostPrice || curr.costPrice || 0); 
        const totalCount = (curr.cartQty || 0) + (curr.giftQty || 0);
        return acc + (cost * totalCount); 
      }, 0);
      const totalProfit = totalAmount - totalCost;
      
      const nextInvoiceNo = isWithReceipt ? await getNextInvoiceNumber() : '';

      const saleItems: any[] = [];
      vanCart.forEach(c => {
        if ((c.cartQty || 0) > 0) {
          saleItems.push({
            itemId: c.itemId || c.id,
            name: c.name,
            quantity: c.cartQty,
            price: c.finalPrice,
            unit: c.unit || 'carton',
            barcode: c.barcode || '-',
            isGift: false
          });
        }
        if ((c.giftQty || 0) > 0) {
          saleItems.push({
            itemId: c.itemId || c.id,
            name: `${c.name} (هەدیە)`,
            quantity: c.giftQty,
            price: 0,
            unit: c.unit || 'carton',
            barcode: c.barcode || '-',
            isGift: true
          });
        }
      });

      const repObj = reps.find(r => r.name === (repName || 'کاشڤان'));
      const cashvanPhone = repObj?.phone || (getStoredSession() as any)?.phone || '';

      const saleData: Omit<CashvanSale, 'id'> = {
        invoiceNo: nextInvoiceNo,
        invoiceId: nextInvoiceNo,
        withReceipt: isWithReceipt,
        receiptMode,
        cashvanName: repName || 'کاشڤان',
        cashvanPhone,
        marketName: vanMarketName,
        items: saleItems,
        totalAmount,
        totalProfit,
        date: Date.now(),
        status: 'accounted',
        paymentType: vanPaymentType
      };

      const docRef = await addDoc(collection(db, 'cashvan_sales'), saleData);

      // Deduct from isolated cashvan_inventory across merged docs (regular + gift, never deleting 0)
      for (const cartItem of vanCart) {
        const totalDeduct = (cartItem.cartQty || 0) + (cartItem.giftQty || 0);
        if (totalDeduct > 0) {
          await deductFromMergedCashvanInventory(cartItem, totalDeduct);
        }
      }

      // Add transaction for debt or cash directly to accounts
      const receiptSuffix = isWithReceipt ? '' : ' (بێ وەسڵ)';
      await addDoc(collection(db, 'transactions'), {
        type: vanPaymentType === 'cash' ? 'cash' : 'debt',
        invoiceNo: nextInvoiceNo,
        amount: totalAmount,
        date: Date.now(),
        description: vanPaymentType === 'cash' 
          ? `فرۆشتنی نەقدی کاشڤان (${repName || 'کاشڤان'}) بۆ (${vanMarketName})${receiptSuffix}` 
          : `فرۆشتنی قەرزی کاشڤان (${repName || 'کاشڤان'}) بۆ (${vanMarketName})${receiptSuffix}`,
        relatedEntityId: vanMarketName,
        cashvanName: repName || 'کاشڤان',
        marketName: vanMarketName,
        saleId: docRef.id,
        withoutReceipt: !isWithReceipt,
        receiptMode
      });

      // Update cashvan sales stats directly
      const cvSnap = await getDocs(query(collection(db, 'cashvans'), where('name', '==', (repName || 'کاشڤان').trim())));
      if (!cvSnap.empty) {
        const cvDoc = cvSnap.docs[0];
        await updateDoc(doc(db, 'cashvans', cvDoc.id), {
          totalSales: (cvDoc.data().totalSales || 0) + totalAmount,
          totalProfit: (cvDoc.data().totalProfit || 0) + totalProfit
        });
      }

      setVanCart([]);
      setIsVanGiftMode(false);
      setActiveFormMode('none');
      setCurrentView('main');
      if (isWithReceipt) {
        printCashvanReceipt({ ...saleData, id: docRef.id }, nextInvoiceNo);
        alert('فرۆشتنی کاشڤان بە وەسڵ (بە فاتورە) بە سەرکەوتوویی تۆمارکرا');
      } else {
        alert('فرۆشتنی کاشڤان بێ وەسڵ (بێ فاتورە) بە سەرکەوتوویی تۆمارکرا');
      }
    } catch (e: any) {
      console.error(e);
      alert('هەڵەیەک ڕوویدا: ' + e.message);
    } finally {
      setIsSubmittingVanSale(false);
    }
  };

  // --- PRINTING UTILITIES ---
  const handlePrintSalesInfo = () => {
    const formattedSales: any[] = [];
    const formattedCollections: any[] = [];
    const formattedGifts: any[] = [];

    filteredActivities.forEach(act => {
      if (act.type === 'order' || act.type === 'cashvan_sale') {
        const isWithoutReceipt = act.type === 'cashvan_sale' && (
          act.rawSale?.withReceipt === false ||
          act.rawSale?.receiptMode === 'without_receipt' ||
          (!act.rawSale?.invoiceNo && !act.rawSale?.invoiceId)
        );
        const inv = isWithoutReceipt
          ? 'بێ وەسڵ'
          : (act.rawOrder?.invoiceId || act.rawOrder?.invoiceNo || act.rawSale?.invoiceNo || act.rawSale?.invoiceId || act.id.slice(-6));
        formattedSales.push({
          id: act.id,
          marketName: act.marketName,
          invoiceNo: inv,
          amount: act.amount || 0,
          paymentType: act.paymentType === 'cash' ? 'نەقد' : 'قەرز',
          itemsSummary: act.items ? act.items.map(i => `${i.name} (${i.quantity} ${i.unit === 'packet' ? 'پاکەت' : 'کارتۆن'})`).join('، ') : undefined
        });

        (act.items || []).forEach(it => {
          const isGift = (it as any).isGift || it.price === 0 || (it.name && it.name.includes('(هەدیە)'));
          if (isGift && (it.quantity || 0) > 0) {
            formattedGifts.push({
              marketName: act.marketName,
              invoiceNo: inv,
              name: it.name.replace('(هەدیە)', '').trim(),
              quantity: it.quantity,
              unit: it.unit
            });
          }
        });
      } else if (act.type === 'debt_collection') {
        formattedCollections.push({
          id: act.id,
          marketName: act.marketName,
          invoiceNo: act.rawTransaction?.invoiceNo,
          amount: act.amount || 0,
          notes: act.rawTransaction?.description || 'وەرگرتنەوەی قەرز'
        });
      }
    });

    const activeRoleLabel = isCashvanAllowed && isRepAllowed ? 'مەندووب و کاشڤان' : (isCashvanAllowed ? 'کاشڤان' : 'مەندووب');

    printDailyRepReceiptPopup({
      repName: repName || (getStoredSession() as any)?.name || 'مەندووب / کاشڤان',
      repPhone: (getStoredSession() as any)?.phone || '',
      roleTitle: activeRoleLabel,
      date: dateFilter === 'yesterday' ? Date.now() - 86400000 : (dateFilter === 'custom' && customDate ? new Date(customDate).getTime() : Date.now()),
      sales: formattedSales,
      collections: formattedCollections,
      gifts: formattedGifts,
      isA4: isA4Mode
    });
  };

  const printCashvanReceipt = async (sale: any, invoiceIdParam?: string) => {
    const isWithoutReceipt =
      invoiceIdParam === 'بێ وەسڵ' ||
      sale.withReceipt === false ||
      sale.receiptMode === 'without_receipt' ||
      (!invoiceIdParam && !sale.invoiceNo && !sale.invoiceId);
    const invoiceId = isWithoutReceipt
      ? 'بێ وەسڵ'
      : (invoiceIdParam || sale.invoiceNo || sale.invoiceId || sale.id?.slice(-6) || '---');
    const invoiceLabel = isWithoutReceipt ? 'بێ وەسڵ (بێ فاتورە)' : `#${invoiceId}`;

    const repObj = reps.find(r => r.name === sale.cashvanName || r.name === repName);
    const cashvanPhone = sale.cashvanPhone || repObj?.phone || (getStoredSession() as any)?.phone || '0750 000 0000';
    const isDebtSale = sale.paymentType === 'debt' || sale.paymentStatus === 'debt';

    let oldDebt = 0;
    const cleanMarket = (sale.marketName || '').trim();
    try {
      const q = query(
        collection(db, 'transactions'),
        where('relatedEntityId', '==', cleanMarket)
      );
      const snapshot = await getDocs(q);
      snapshot.forEach(doc => {
        const data = doc.data();
        const isSameSale =
          (data.invoiceNo && (data.invoiceNo === invoiceId || data.invoiceNo === sale.invoiceNo || data.invoiceNo === sale.invoiceId)) ||
          (data.saleId && data.saleId === sale.id);
        if (!isSameSale) {
          if (data.type === 'debt' || data.type === 'market_debt') {
            oldDebt += data.amount || 0;
          } else if (data.type === 'paid_debt' || data.type === 'market_paid_debt') {
            oldDebt -= data.amount || 0;
          }
        }
      });
      oldDebt = Math.max(0, oldDebt);
    } catch (e) {
      console.error(e);
    }

    if (oldDebt === 0) {
      let liveDebt = marketDebtMap.get(cleanMarket) || 0;
      if (liveDebt === 0) {
        for (const [mKey, dVal] of marketDebtMap.entries()) {
          if (mKey.trim().toLowerCase() === cleanMarket.toLowerCase()) {
            liveDebt = dVal;
            break;
          }
        }
      }
      if (liveDebt > 0) {
        oldDebt = isDebtSale ? Math.max(0, liveDebt - (sale.totalAmount || 0)) : liveDebt;
      }
    }

    const mergedItems = mergeReceiptItemsWithGifts(sale.items || [], items);
    const totalCartonCount = mergedItems.filter(i => i.unit === 'carton').reduce((s, i) => s + i.soldQuantity, 0);
    const totalCartonGifts = mergedItems.filter(i => i.unit === 'carton').reduce((s, i) => s + i.giftQuantity, 0);
    const totalPacketCount = mergedItems.filter(i => i.unit === 'packet').reduce((s, i) => s + i.soldQuantity, 0);
    const totalPacketGifts = mergedItems.filter(i => i.unit === 'packet').reduce((s, i) => s + i.giftQuantity, 0);
    const computedSaleTotal = mergedItems.reduce((s, i) => s + i.lineTotal, 0);
    const finalSaleTotal = computedSaleTotal > 0 ? computedSaleTotal : (Number(sale.totalAmount) || 0);
    const totalMarketDebt = isDebtSale ? (oldDebt + finalSaleTotal) : oldDebt;

    if (isA4Mode) {
      const a4ItemsHtml = mergedItems.map((item, idx) => {
        const unitLabel = item.unit === 'packet' ? 'پاکەت' : 'کارتۆن';
        return `
          <tr>
            <td style="text-align: center; color: #000; font-weight: 800;">${idx + 1}</td>
            <td style="text-align: right; font-weight: 900; color: #000;">${item.name}</td>
            <td style="text-align: center; font-weight: 900; white-space: nowrap; color: #000;">${item.soldQuantity} ${unitLabel}</td>
            <td style="text-align: center; font-weight: 900; white-space: nowrap; color: #92400e;">${item.giftQuantity > 0 ? item.giftQuantity + ' 🎁' : '-'}</td>
            <td style="text-align: center; font-weight: 900; white-space: nowrap; color: #1e3a8a; font-family: monospace;" dir="ltr">${item.soldQuantity > 0 ? item.price.toLocaleString() : '0'}</td>
            <td style="text-align: left; font-weight: 900; white-space: nowrap; color: #000; font-family: monospace;" dir="ltr">${item.lineTotal.toLocaleString()}</td>
          </tr>
        `;
      }).join('');

      const a4Html = `
        <!DOCTYPE html>
        <html dir="rtl" lang="ckb">
          <head>
            <meta charset="utf-8">
            <title>فاتورەی فرۆشتن ${invoiceLabel}</title>
            <style>
              * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
              @page { size: A4 portrait; margin: 12mm; }
              @media print { body { padding: 0; } .no-print { display: none !important; } }
              body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; direction: rtl; text-align: right; padding: 16px; color: #000; background: #fff; font-size: 13px; font-weight: 700; }
              .info-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 16px; background: #fff; border: 2px solid #1e3a8a; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; font-size: 13px; }
              .info-row { display: flex; justify-content: space-between; border-bottom: 1px dashed #1e3a8a; padding-bottom: 4px; }
              .info-row .label { color: #1e3a8a; font-weight: 900; }
              .info-row .val { font-weight: 900; color: #000; }
              table { width: 100%; border-collapse: collapse; margin-bottom: 16px; font-size: 13px; }
              th { background: #1e3a8a; color: #fff; padding: 10px 8px; border: 1.5px solid #1e3a8a; font-weight: 900; }
              td { padding: 9px 8px; border: 1.5px solid #1e3a8a; color: #000; font-weight: 800; }
              .summary { border: 2px solid #1e3a8a; border-radius: 8px; padding: 14px 16px; background: #fff; }
              .summary-row { display: flex; justify-content: space-between; font-size: 14px; font-weight: 900; margin-bottom: 6px; color: #000; }
              .summary-row.main { background: #1e3a8a; color: #fff; padding: 10px 14px; border-radius: 6px; font-size: 16px; font-weight: 900; margin-bottom: 10px; }
              .summary-row.total-debt { border-top: 2px dashed #1e3a8a; padding-top: 8px; margin-top: 6px; font-size: 15px; color: #9f1239; font-weight: 900; }
              .signatures { display: flex; justify-content: space-between; margin-top: 40px; padding: 0 30px; font-size: 14px; font-weight: 900; text-align: center; color: #000; }
              .sig-line { margin-top: 40px; border-top: 1.5px solid #000; width: 170px; }
              .footer-note { text-align: center; margin-top: 24px; border-top: 1.5px solid #1e3a8a; padding-top: 8px; font-size: 12px; font-weight: 800; color: #000; }
            </style>
          </head>
          <body>
            ${renderReceiptHeaderHtml({
              isSale: true,
              repName: sale.cashvanName,
              repPhone: cashvanPhone,
              invoiceNo: invoiceId,
              customerName: sale.marketName,
              date: sale.date || Date.now(),
              isThermal: false
            })}
            <div class="info-grid">
              <div class="info-row"><span class="label">ژمارەی وەسڵ:</span><span class="val" dir="${isWithoutReceipt ? 'rtl' : 'ltr'}" style="font-family: monospace;">${invoiceLabel}</span></div>
              <div class="info-row"><span class="label">ناوی کڕیار / مارکێت:</span><span class="val">${sale.marketName}</span></div>
              <div class="info-row"><span class="label">کاشڤان:</span><span class="val">${sale.cashvanName}</span></div>
              <div class="info-row"><span class="label">شێوازی پارەدان:</span><span class="val" style="color: ${!isDebtSale ? '#14532d' : '#92400e'};">${!isDebtSale ? 'نەقد (کاش)' : 'قەرز'}</span></div>
              <div class="info-row"><span class="label">بەروار و کات:</span><span class="val" dir="ltr">${format(sale.date || Date.now(), 'yyyy/MM/dd HH:mm')}</span></div>
            </div>
            <table>
              <thead>
                <tr>
                  <th style="width: 45px; text-align: center;">#</th>
                  <th style="text-align: right;">ناوی کاڵا</th>
                  <th style="width: 110px; text-align: center;">بڕ</th>
                  <th style="width: 90px; text-align: center;">هەدیە 🎁</th>
                  <th style="width: 110px; text-align: center;">نرخ</th>
                  <th style="width: 130px; text-align: left;">کۆی گشتی</th>
                </tr>
              </thead>
              <tbody>${a4ItemsHtml}</tbody>
            </table>
            <div class="summary">
              <div class="summary-row main">
                <span>کۆی ئەم وەسڵە (${!isDebtSale ? 'نەقد' : 'قەرز'}):</span>
                <span dir="ltr">${finalSaleTotal.toLocaleString()} د.ع</span>
              </div>
              <div style="text-align: center; margin: 10px 0; padding: 8px 12px; border: 2px solid #1e3a8a; border-radius: 6px; background: #fff;">
                <div style="font-size: 16px; font-weight: 900; color: #000;">
                  ژمارەی کارتۆن: <span dir="ltr" style="font-size: 18px; font-weight: 900; font-family: monospace; color: #1e3a8a;">${totalCartonCount} کارتۆن</span>
                  ${totalCartonGifts > 0 ? `<span style="font-size: 13px; font-weight: 900; color: #000;"> (+ ${totalCartonGifts} هەدیە)</span>` : ''}
                  ${totalPacketCount > 0 ? `<span style="font-size: 13px; font-weight: 900; color: #000;"> (+ ${totalPacketCount} پاکەت)</span>` : ''}
                  ${totalPacketGifts > 0 ? `<span style="font-size: 13px; font-weight: 900; color: #000;"> (+ ${totalPacketGifts} پاکەت هەدیە)</span>` : ''}
                </div>
              </div>
              ${isDebtSale ? `
                ${oldDebt > 0 ? `<div class="summary-row"><span>قەرزی پێشووی مارکێت / کۆگا:</span><span dir="ltr">${oldDebt.toLocaleString()} د.ع</span></div>` : ''}
                <div class="summary-row total-debt"><span>کۆی گشتی قەرزی مارکێت / کۆگا:</span><span dir="ltr">${totalMarketDebt.toLocaleString()} د.ع</span></div>
              ` : `
                <div class="summary-row total-debt"><span>کۆی گشتی قەرزی مارکێت / کۆگا:</span><span dir="ltr">${totalMarketDebt.toLocaleString()} د.ع</span></div>
              `}
            </div>
            <div class="signatures">
              <div><div>واژووی مارکێت/کۆگا</div><div class="sig-line"></div></div>
              <div><div>واژووی شوفێر</div><div class="sig-line"></div></div>
            </div>
            <div class="footer-note">سوپاس بۆ مامەڵەکردنتان لەگەڵ کۆمپانیای RF</div>
          </body>
        </html>
      `;
      printHtml(a4Html, { isThermal: false });
      return;
    }

    const itemsHtml = mergedItems.map((item, idx) => {
      const unitLabel = item.unit === 'packet' ? 'پاکەت' : 'کارتۆن';
      return `
        <tr>
          <td style="text-align: center; color: #000; font-size: 12px; font-weight: 900; padding: 6px 2px;">${idx + 1}</td>
          <td style="text-align: right; font-weight: 900; font-size: 12.5px; padding: 6px 2px; word-break: break-word; color: #000;">${item.name}</td>
          <td style="text-align: center; font-weight: 900; font-size: 12.5px; padding: 6px 2px; white-space: nowrap; color: #000;">${item.soldQuantity} ${unitLabel}</td>
          <td style="text-align: center; font-weight: 900; font-size: 12.5px; padding: 6px 2px; white-space: nowrap; color: #000;">${item.giftQuantity > 0 ? item.giftQuantity : '-'}</td>
          <td style="text-align: center; font-weight: 900; font-size: 12.5px; padding: 6px 2px; white-space: nowrap; color: #000;" dir="ltr">${item.soldQuantity > 0 ? item.price.toLocaleString() : '0'}</td>
          <td style="text-align: left; font-weight: 900; font-size: 12.5px; padding: 6px 2px; white-space: nowrap; color: #000;" dir="ltr">${item.lineTotal.toLocaleString()}</td>
        </tr>
      `;
    }).join('');

    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ckb">
        <head>
          <meta charset="utf-8">
          <title>فاتورەی فرۆشتن ${invoiceLabel}</title>
          <style>
            * { box-sizing: border-box; margin: 0; padding: 0; color: #000 !important; }
            @page { size: auto; margin: 0; }
            @media print { 
              html, body { width: 100% !important; max-width: 100% !important; min-width: 0 !important; margin: 0 !important; padding: 0 !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; } 
              .receipt-container { width: 100% !important; max-width: 100% !important; min-width: 0 !important; margin: 0 auto !important; padding: 1mm 1.5mm !important; border: none !important; } 
              .no-print { display: none !important; }
            }
            body { 
              font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; 
              font-size: 13.5px; 
              font-weight: 800;
              direction: rtl; 
              text-align: right; 
              padding: 4px; 
              color: #000; 
              background: #fff; 
              line-height: 1.45;
              width: 100%;
              max-width: 80mm;
              margin: 0 auto;
              -webkit-font-smoothing: antialiased;
            }
            .receipt-container { width: 100%; max-width: 80mm; margin: 0 auto; }
            .thermal-box { border: 2px dashed #000; border-radius: 6px; padding: 7px 6px; color: #000; }
            .info-grid { border-bottom: 2px dashed #000; padding-bottom: 6px; font-size: 13.5px; font-weight: 800; margin-bottom: 8px; color: #000; }
            .info-row { display: flex; justify-content: space-between; padding: 2px 0; color: #000; }
            .info-row .label { color: #000; font-weight: 900; }
            .info-row .val { font-weight: 900; color: #000; }
            table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 6px; font-size: 12.5px; color: #000; }
            th { background: #fff; color: #000; padding: 5px 2px; border-top: 2px solid #000; border-bottom: 2px solid #000; font-weight: 900; font-size: 12px; }
            td { padding: 6px 2px; border-bottom: 1.5px dashed #000; font-size: 12.5px; font-weight: 900; color: #000; }
            .summary { margin-top: 8px; border-top: 2px dashed #000; padding-top: 6px; color: #000; }
            .summary-row { display: flex; justify-content: space-between; font-size: 13.5px; font-weight: 900; margin-bottom: 4px; color: #000; }
            .summary-row.main { font-size: 16px; font-weight: 900; color: #000; background: #fff; border: 2px solid #000; padding: 6px 7px; border-radius: 4px; margin-top: 5px; }
            .summary-row.total-debt { font-size: 15px; font-weight: 900; color: #000; border-top: 2px dashed #000; padding-top: 5px; margin-top: 5px; }
            .footer-note { text-align: center; margin-top: 12px; border-top: 1.5px dashed #000; padding-top: 6px; font-size: 12px; font-weight: 900; color: #000; }
          </style>
        </head>
        <body>
          <div class="receipt-container">
            <div class="thermal-box">
              ${renderReceiptHeaderHtml({
                isSale: true,
                repName: sale.cashvanName,
                repPhone: cashvanPhone,
                invoiceNo: invoiceId,
                customerName: sale.marketName,
                date: sale.date || Date.now(),
                isThermal: true
              })}

              <div class="info-grid">
                <div class="info-row">
                  <span class="label">ژمارەی وەسڵ:</span>
                  <span class="val" dir="${isWithoutReceipt ? 'rtl' : 'ltr'}" style="font-family: monospace; color: #000;">${invoiceLabel}</span>
                </div>
                <div class="info-row">
                  <span class="label">ناوی کڕیار / مارکێت:</span>
                  <span class="val" style="color: #000;">${sale.marketName}</span>
                </div>
                <div class="info-row">
                  <span class="label">کاشڤان:</span>
                  <span class="val" style="color: #000;">${sale.cashvanName}</span>
                </div>
                <div class="info-row">
                  <span class="label">شێوازی پارەدان:</span>
                  <strong style="color: #000; font-weight: 900;">
                    ${!isDebtSale ? 'نەقد (کاش) 💵' : 'قەرز 💳'}
                  </strong>
                </div>
                <div class="info-row">
                  <span class="label">بەروار و کات:</span>
                  <span class="val" dir="ltr" style="color: #000;">${format(sale.date || Date.now(), 'yyyy/MM/dd HH:mm')}</span>
                </div>
              </div>

              <table>
                <thead>
                  <tr>
                    <th style="width: 7%; text-align: center;">#</th>
                    <th style="width: 34%; text-align: right;">ناوی کاڵا</th>
                    <th style="width: 14%; text-align: center;">بڕ</th>
                    <th style="width: 11%; text-align: center;">هەدیە</th>
                    <th style="width: 16%; text-align: center;">نرخ</th>
                    <th style="width: 18%; text-align: left;">کۆ</th>
                  </tr>
                </thead>
                <tbody>
                  ${itemsHtml}
                </tbody>
              </table>

              <div class="summary">
                <div class="summary-row main">
                  <span>کۆی ئەم وەسڵە (${!isDebtSale ? 'نەقد' : 'قەرز'}):</span>
                  <span dir="ltr">${finalSaleTotal.toLocaleString()} د.ع</span>
                </div>

                <div style="text-align: center; margin: 8px 0; padding: 6px 8px; border: 2px solid #000; border-radius: 4px; background: #fff;">
                  <div style="font-size: 16px; font-weight: 900; color: #000;">
                    ژمارەی کارتۆن: <span dir="ltr" style="font-size: 18px; font-weight: 900; font-family: monospace;">${totalCartonCount} کارتۆن</span>
                    ${totalCartonGifts > 0 ? `<span style="font-size: 13px; font-weight: 900;"> (+ ${totalCartonGifts} هەدیە)</span>` : ''}
                    ${totalPacketCount > 0 ? `<span style="font-size: 13px; font-weight: 900;"> (+ ${totalPacketCount} پاکەت)</span>` : ''}
                    ${totalPacketGifts > 0 ? `<span style="font-size: 13px; font-weight: 900;"> (+ ${totalPacketGifts} پاکەت هەدیە)</span>` : ''}
                  </div>
                </div>

                ${isDebtSale ? `
                  ${oldDebt > 0 ? `
                    <div class="summary-row" style="margin-top: 5px; font-weight: 900; color: #000;">
                      <span>قەرزی پێشووی مارکێت / کۆگا:</span>
                      <span dir="ltr">${oldDebt.toLocaleString()} د.ع</span>
                    </div>
                  ` : ''}
                  <div class="summary-row total-debt">
                    <span>کۆی گشتی قەرزی مارکێت / کۆگا:</span>
                    <span dir="ltr">${totalMarketDebt.toLocaleString()} د.ع</span>
                  </div>
                ` : `
                  <div class="summary-row total-debt" style="margin-top: 5px;">
                    <span>کۆی گشتی قەرزی مارکێت / کۆگا:</span>
                    <span dir="ltr">${totalMarketDebt.toLocaleString()} د.ع</span>
                  </div>
                `}
              </div>

              <div class="footer-note">
                سوپاس بۆ مامەڵەکردنتان لەگەڵ کۆمپانیای RF
              </div>
            </div>
          </div>
        </body>
      </html>
    `;
    printHtml(html, { isThermal: true });
  };

  const printOrderReceipt = async (order: Order, invoiceIdParam?: string) => {
    const invoiceId = invoiceIdParam || order.invoiceId || order.invoiceNo || order.id.slice(-6);

    const repObj = reps.find(r => r.name === order.repName || r.name === repName);
    const repPhone = (order as any).repPhone || repObj?.phone || (getStoredSession() as any)?.phone || '-';
    const isDebtOrder = order.paymentStatus === 'debt' || (order as any).paymentType === 'debt';

    let oldDebt = 0;
    const cleanMarket = (order.marketName || '').trim();
    try {
      const q = query(
        collection(db, 'transactions'),
        where('relatedEntityId', '==', cleanMarket)
      );
      const snapshot = await getDocs(q);
      snapshot.forEach(doc => {
        const data = doc.data();
        const isSameOrder =
          (data.invoiceNo && (data.invoiceNo === invoiceId || data.invoiceNo === order.invoiceNo || data.invoiceNo === order.invoiceId)) ||
          (data.orderId && data.orderId === order.id);
        if (!isSameOrder) {
          if (data.type === 'debt' || data.type === 'market_debt') {
            oldDebt += data.amount || 0;
          } else if (data.type === 'paid_debt' || data.type === 'market_paid_debt') {
            oldDebt -= data.amount || 0;
          }
        }
      });
      oldDebt = Math.max(0, oldDebt);
    } catch (e) {
      console.error(e);
    }

    if (oldDebt === 0) {
      let liveDebt = marketDebtMap.get(cleanMarket) || 0;
      if (liveDebt === 0) {
        for (const [mKey, dVal] of marketDebtMap.entries()) {
          if (mKey.trim().toLowerCase() === cleanMarket.toLowerCase()) {
            liveDebt = dVal;
            break;
          }
        }
      }
      if (liveDebt > 0) {
        oldDebt = isDebtOrder ? Math.max(0, liveDebt - (order.totalAmount || 0)) : liveDebt;
      }
    }

    const mergedItems = mergeReceiptItemsWithGifts(order.items || [], items);
    const totalOrderCartons = mergedItems
      .filter(i => i.unit !== 'packet')
      .reduce((acc, i) => acc + i.soldQuantity, 0);
    const totalOrderCartonGifts = mergedItems
      .filter(i => i.unit !== 'packet')
      .reduce((acc, i) => acc + i.giftQuantity, 0);
    const computedOrderTotal = mergedItems.reduce((acc, i) => acc + i.lineTotal, 0);
    const finalOrderTotal = computedOrderTotal > 0 ? computedOrderTotal : (Number(order.totalAmount) || 0);
    const totalMarketDebt = isDebtOrder ? (oldDebt + finalOrderTotal) : oldDebt;

    if (isA4Mode) {
      const a4ItemsHtml = mergedItems.map((item, idx) => {
        const unitLabel = item.unit === 'packet' ? 'پاکەت' : 'کارتۆن';
        return `
          <tr>
            <td style="text-align: center; color: #000; font-weight: 800;">${idx + 1}</td>
            <td style="text-align: right; font-weight: 900; color: #000;">${item.name}</td>
            <td style="text-align: center; font-weight: 900; white-space: nowrap; color: #000;">${item.soldQuantity} ${unitLabel}</td>
            <td style="text-align: center; font-weight: 900; white-space: nowrap; color: #92400e;">${item.giftQuantity > 0 ? item.giftQuantity + ' 🎁' : '-'}</td>
            <td style="text-align: center; font-weight: 900; white-space: nowrap; color: #1e3a8a; font-family: monospace;" dir="ltr">${item.soldQuantity > 0 ? item.price.toLocaleString() : '0'}</td>
            <td style="text-align: left; font-weight: 900; white-space: nowrap; color: #000; font-family: monospace;" dir="ltr">${item.lineTotal.toLocaleString()}</td>
          </tr>
        `;
      }).join('');

      const a4Html = `
        <!DOCTYPE html>
        <html dir="rtl" lang="ckb">
          <head>
            <meta charset="utf-8">
            <title>تەڵەبیەی مەندووب #${invoiceId}</title>
            <style>
              * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
              @page { size: A4 portrait; margin: 12mm; }
              @media print { body { padding: 0; } .no-print { display: none !important; } }
              body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; direction: rtl; text-align: right; padding: 16px; color: #000; background: #fff; font-size: 13px; font-weight: 700; }
              .invoice-badge { background: #1e3a8a; color: #fff; text-align: center; padding: 8px 14px; font-size: 16px; font-weight: 900; border-radius: 8px; margin-bottom: 14px; }
              .info-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 16px; background: #fff; border: 2px solid #1e3a8a; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; font-size: 13px; }
              .info-row { display: flex; justify-content: space-between; border-bottom: 1px dashed #1e3a8a; padding-bottom: 4px; }
              .info-row .label { color: #1e3a8a; font-weight: 900; }
              .info-row .val { color: #000; font-weight: 900; }
              table { width: 100%; border-collapse: collapse; margin-bottom: 16px; font-size: 13px; }
              th { background: #1e3a8a; color: #fff; padding: 10px 8px; border: 1.5px solid #1e3a8a; font-weight: 900; }
              td { padding: 9px 8px; border: 1.5px solid #1e3a8a; color: #000; font-weight: 800; }
              .summary { border: 2px solid #1e3a8a; border-radius: 8px; padding: 14px 16px; background: #fff; }
              .summary-row { display: flex; justify-content: space-between; font-size: 14px; font-weight: 900; margin-bottom: 6px; color: #000; }
              .summary-row.main { background: #1e3a8a; color: #fff; padding: 10px 14px; border-radius: 6px; font-size: 16px; font-weight: 900; margin-bottom: 10px; }
              .summary-row.total-debt { border-top: 2px dashed #1e3a8a; padding-top: 8px; margin-top: 6px; font-size: 15px; color: #9f1239; font-weight: 900; }
              .signatures { display: flex; justify-content: space-between; margin-top: 40px; padding: 0 30px; font-size: 13px; font-weight: 900; text-align: center; color: #000; }
              .sig-line { margin-top: 38px; border-top: 1.5px solid #000; width: 160px; }
              .footer-note { text-align: center; margin-top: 24px; border-top: 1.5px solid #1e3a8a; padding-top: 8px; font-size: 12px; font-weight: 800; color: #000; }
            </style>
          </head>
          <body>
            ${renderReceiptHeaderHtml({
              isSale: true,
              repName: order.repName,
              repPhone: repPhone,
              invoiceNo: invoiceId,
              customerName: order.marketName,
              date: order.timestamp,
              isThermal: false
            })}
            <div class="invoice-badge">تەڵەبیەی مەندووب</div>
            <div class="info-grid">
              <div class="info-row"><span class="label">ژمارەی وەسڵ:</span><span class="val" dir="ltr" style="font-family: monospace;">#${invoiceId}</span></div>
              <div class="info-row"><span class="label">ناوی کڕیار / مارکێت:</span><span class="val">${order.marketName}</span></div>
              <div class="info-row"><span class="label">مەندووب:</span><span class="val">${order.repName}</span></div>
              <div class="info-row"><span class="label">شێوازی پارەدان:</span><span class="val" style="color: ${!isDebtOrder ? '#14532d' : '#92400e'};">${!isDebtOrder ? 'نەقد' : 'قەرز'}</span></div>
              <div class="info-row"><span class="label">بەروار و کات:</span><span class="val" dir="ltr">${format(order.timestamp, 'yyyy/MM/dd HH:mm')}</span></div>
            </div>
            <table>
              <thead>
                <tr>
                  <th style="width: 45px; text-align: center;">#</th>
                  <th style="text-align: right;">ناوی کاڵا</th>
                  <th style="width: 110px; text-align: center;">بڕ</th>
                  <th style="width: 90px; text-align: center;">هەدیە 🎁</th>
                  <th style="width: 110px; text-align: center;">نرخ</th>
                  <th style="width: 130px; text-align: left;">کۆی گشتی</th>
                </tr>
              </thead>
              <tbody>${a4ItemsHtml}</tbody>
            </table>
            <div class="summary">
              <div class="summary-row main">
                <span>کۆی ئەم وەسڵە (${!isDebtOrder ? 'نەقد' : 'قەرز'}):</span>
                <span dir="ltr">${finalOrderTotal.toLocaleString()} د.ع</span>
              </div>
              <div style="text-align: center; margin: 10px 0; padding: 8px 12px; border: 2px solid #1e3a8a; border-radius: 6px; background: #fff;">
                <div style="font-size: 16px; font-weight: 900; color: #000;">کۆی ژمارەی کارتۆن: <span dir="ltr" style="font-size: 18px; color: #1e3a8a;">${totalOrderCartons} کارتۆن</span>${totalOrderCartonGifts > 0 ? ` <span style="font-size: 13px; color: #92400e;">(+ ${totalOrderCartonGifts} هەدیە)</span>` : ''}</div>
              </div>
              ${isDebtOrder ? `
                ${oldDebt > 0 ? `<div class="summary-row"><span>قەرزی پێشووی مارکێت / کۆگا:</span><span dir="ltr">${oldDebt.toLocaleString()} د.ع</span></div>` : ''}
                <div class="summary-row total-debt"><span>کۆی گشتی قەرزی مارکێت / کۆگا:</span><span dir="ltr">${totalMarketDebt.toLocaleString()} د.ع</span></div>
              ` : `
                <div class="summary-row total-debt"><span>کۆی گشتی قەرزی مارکێت / کۆگا:</span><span dir="ltr">${totalMarketDebt.toLocaleString()} د.ع</span></div>
              `}
            </div>
            <div class="signatures">
              <div><div>واژووی مارکێت/کۆگا</div><div class="sig-line"></div></div>
              <div><div>واژووی شوفێر</div><div class="sig-line"></div></div>
            </div>
            <div class="footer-note">سوپاس بۆ مامەڵەکردنتان لەگەڵ کۆمپانیای RF</div>
          </body>
        </html>
      `;
      printHtml(a4Html, { isThermal: false });
      return;
    }

    const itemsHtml = mergedItems.map((item, idx) => {
      const unitLabel = item.unit === 'packet' ? 'پاکەت' : 'کارتۆن';
      return `
        <tr>
          <td style="text-align: center; color: #000; font-size: 12px; font-weight: 900; padding: 6px 2px;">${idx + 1}</td>
          <td style="text-align: right; font-weight: 900; font-size: 12.5px; padding: 6px 2px; word-break: break-word; color: #000;">${item.name}</td>
          <td style="text-align: center; font-weight: 900; font-size: 12.5px; padding: 6px 2px; white-space: nowrap; color: #000;">${item.soldQuantity} ${unitLabel}</td>
          <td style="text-align: center; font-weight: 900; font-size: 12.5px; padding: 6px 2px; white-space: nowrap; color: #000;">${item.giftQuantity > 0 ? item.giftQuantity : '-'}</td>
          <td style="text-align: center; font-weight: 900; font-size: 12.5px; padding: 6px 2px; white-space: nowrap; color: #000;" dir="ltr">
            ${item.soldQuantity > 0 ? item.price.toLocaleString() : '0'}
          </td>
          <td style="text-align: left; font-weight: 900; font-size: 12.5px; padding: 6px 2px; white-space: nowrap; color: #000;" dir="ltr">
            ${item.lineTotal.toLocaleString()}
          </td>
        </tr>
      `;
    }).join('');

    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ckb">
        <head>
          <meta charset="utf-8">
          <title>تەڵەبیەی مەندووب #${invoiceId}</title>
          <style>
            * { box-sizing: border-box; margin: 0; padding: 0; color: #000 !important; }
            @page { size: auto; margin: 0; }
            @media print { 
              html, body { width: 100% !important; max-width: 100% !important; min-width: 0 !important; margin: 0 !important; padding: 0 !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; } 
              .receipt-container { width: 100% !important; max-width: 100% !important; min-width: 0 !important; margin: 0 auto !important; padding: 1mm 1.5mm !important; border: none !important; } 
              .no-print { display: none !important; }
            }
            body { 
              font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; 
              font-size: 13.5px; 
              font-weight: 800;
              direction: rtl; 
              text-align: right; 
              padding: 4px; 
              color: #000; 
              background: #fff; 
              line-height: 1.45;
              width: 100%;
              max-width: 80mm;
              margin: 0 auto;
              -webkit-font-smoothing: antialiased;
            }
            .receipt-container { width: 100%; max-width: 80mm; margin: 0 auto; }
            .thermal-box { border: 2px dashed #000; border-radius: 6px; padding: 7px 6px; color: #000; }
            .invoice-badge-box { text-align: center; font-weight: 900; font-size: 15px; margin-bottom: 8px; border: 2px solid #000; background: #000; color: #fff !important; padding: 5px 8px; border-radius: 4px; }
            .info-grid { border-bottom: 2px dashed #000; padding-bottom: 6px; font-size: 13.5px; font-weight: 800; margin-bottom: 8px; color: #000; }
            .info-row { display: flex; justify-content: space-between; padding: 2px 0; color: #000; }
            .info-row .label { color: #000; font-weight: 900; }
            .info-row .val { font-weight: 900; color: #000; }
            table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 6px; font-size: 12.5px; color: #000; }
            th { background: #fff; color: #000; padding: 5px 2px; border-top: 2px solid #000; border-bottom: 2px solid #000; font-weight: 900; font-size: 12px; }
            td { padding: 6px 2px; border-bottom: 1.5px dashed #000; font-size: 12.5px; font-weight: 900; color: #000; }
            .summary { margin-top: 8px; border-top: 2px dashed #000; padding-top: 6px; color: #000; }
            .summary-row { display: flex; justify-content: space-between; font-size: 13.5px; font-weight: 900; margin-bottom: 4px; color: #000; }
            .summary-row.main { font-size: 16px; font-weight: 900; color: #000; background: #fff; border: 2px solid #000; padding: 6px 7px; border-radius: 4px; margin-top: 5px; }
            .summary-row.total-debt { font-size: 15px; font-weight: 900; color: #000; border-top: 2px dashed #000; padding-top: 5px; margin-top: 5px; }
            .signatures { display: flex; justify-content: space-between; margin-top: 18px; padding-top: 5px; font-size: 12.5px; font-weight: 900; text-align: center; color: #000; }
            .sig-line { margin-top: 20px; border-top: 2px dashed #000; width: 95px; }
            .footer-note { text-align: center; margin-top: 12px; border-top: 1.5px dashed #000; padding-top: 6px; font-size: 12px; font-weight: 900; color: #000; }
          </style>
        </head>
        <body>
          <div class="receipt-container">
            <div class="thermal-box">
              ${renderReceiptHeaderHtml({
                isSale: true,
                repName: order.repName,
                repPhone: repPhone,
                invoiceNo: invoiceId,
                customerName: order.marketName,
                date: order.timestamp,
                isThermal: true
              })}

              <div class="invoice-badge-box">
                تەڵەبیەی مەندووب
              </div>

              <div class="info-grid">
                <div class="info-row">
                  <span class="label">ژمارەی وەسڵ:</span>
                  <span class="val" dir="ltr" style="font-family: monospace; color: #000;">#${invoiceId}</span>
                </div>
                <div class="info-row">
                  <span class="label">ناوی کڕیار / مارکێت:</span>
                  <span class="val" style="color: #000;">${order.marketName}</span>
                </div>
                <div class="info-row">
                  <span class="label">مەندووب:</span>
                  <span class="val" style="color: #000;">${order.repName}</span>
                </div>
                <div class="info-row">
                  <span class="label">شێوازی پارەدان:</span>
                  <strong style="color: #000; font-weight: 900;">
                    ${!isDebtOrder ? 'نەقد 💵' : 'قەرز 💳'}
                  </strong>
                </div>
                <div class="info-row">
                  <span class="label">بەروار و کات:</span>
                  <span class="val" dir="ltr" style="color: #000;">${format(order.timestamp, 'yyyy/MM/dd HH:mm')}</span>
                </div>
              </div>

              <table>
                <thead>
                  <tr>
                    <th style="width: 7%; text-align: center;">#</th>
                    <th style="width: 34%; text-align: right;">ناوی کاڵا</th>
                    <th style="width: 14%; text-align: center;">بڕ</th>
                    <th style="width: 11%; text-align: center;">هەدیە</th>
                    <th style="width: 16%; text-align: center;">نرخ</th>
                    <th style="width: 18%; text-align: left;">کۆی</th>
                  </tr>
                </thead>
                <tbody>
                  ${itemsHtml}
                </tbody>
              </table>

              <div class="summary">
                <div class="summary-row main">
                  <span>کۆی ئەم وەسڵە (${!isDebtOrder ? 'نەقد' : 'قەرز'}):</span>
                  <span dir="ltr">${finalOrderTotal.toLocaleString()} د.ع</span>
                </div>
                <div style="text-align: center; margin: 8px 0; padding: 6px 8px; border: 2px solid #000; border-radius: 4px; background: #fff;">
                  <span style="font-size: 16px; font-weight: 900;">کۆی ژمارەی کارتۆن: </span>
                  <span dir="ltr" style="font-size: 18px; font-weight: 900; font-family: monospace;">${totalOrderCartons} کارتۆن</span>
                  ${totalOrderCartonGifts > 0 ? `<span style="font-size: 13px; font-weight: 900;"> (+ ${totalOrderCartonGifts} هەدیە)</span>` : ''}
                </div>
                ${isDebtOrder ? `
                  ${oldDebt > 0 ? `
                    <div class="summary-row" style="margin-top: 5px; font-weight: 900; color: #000;">
                      <span>قەرزی پێشووی مارکێت / کۆگا:</span>
                      <span dir="ltr">${oldDebt.toLocaleString()} د.ع</span>
                    </div>
                  ` : ''}
                  <div class="summary-row total-debt">
                    <span>کۆی گشتی قەرزی مارکێت / کۆگا:</span>
                    <span dir="ltr">${totalMarketDebt.toLocaleString()} د.ع</span>
                  </div>
                ` : `
                  <div class="summary-row total-debt" style="margin-top: 5px;">
                    <span>کۆی گشتی قەرزی مارکێت / کۆگا:</span>
                    <span dir="ltr">${totalMarketDebt.toLocaleString()} د.ع</span>
                  </div>
                `}
              </div>

              <div class="signatures">
                <div>
                  <div>واژووی مەندووب</div>
                  <div class="sig-line"></div>
                </div>
                <div>
                  <div>واژووی مارکێت/کۆگا</div>
                  <div class="sig-line"></div>
                </div>
              </div>

              <div class="footer-note">
                سوپاس بۆ مامەڵەکردنتان لەگەڵ کۆمپانیای RF
              </div>
            </div>
          </div>
        </body>
      </html>
    `;
    printHtml(html, { isThermal: true });
  };

  // --- UNIFIED ACTIVITIES FOR BOTTOM HISTORY ---
  const allActivities = useMemo<ActivityItem[]>(() => {
    const list: ActivityItem[] = [];
    const activeRep = repName?.trim();
    const isStaff = role === 'sales_rep' || role === 'cashvan';

    // 1. Orders
    orders.forEach(o => {
      if (isStaff && activeRep) {
        const match = o.repName?.trim().toLowerCase() === activeRep.toLowerCase();
        if (!match) return;
      }
      list.push({
        id: o.id,
        type: 'order',
        marketName: o.marketName,
        repName: o.repName,
        amount: o.totalAmount,
        paymentType: o.paymentStatus || 'debt',
        status: o.status,
        timestamp: o.timestamp,
        items: (o.items || []).map(i => ({ name: i.name, quantity: i.quantity, unit: i.unit === 'packet' ? 'پاکەت' : 'کارتۆن', price: i.price })),
        rawOrder: o
      });
    });

    // 2. Cashvan Sales
    cashvanSales.forEach(s => {
      if (isStaff && activeRep) {
        const match = s.cashvanName?.trim().toLowerCase() === activeRep.toLowerCase();
        if (!match) return;
      }
      list.push({
        id: s.id,
        type: 'cashvan_sale',
        marketName: s.marketName,
        repName: s.cashvanName,
        amount: s.totalAmount,
        paymentType: s.paymentType || 'cash',
        status: s.status,
        timestamp: s.date,
        items: (s.items || []).map(i => ({ name: i.name, quantity: i.quantity, unit: i.unit === 'packet' ? 'پاکەت' : 'کارتۆن', price: i.price })),
        rawSale: s
      });
    });

    // 3. Debt Collections (Paid debts)
    transactions.forEach(t => {
      const isPaid = t.type === 'paid_debt' || t.type === 'market_paid_debt';
      if (!isPaid) return;
      if (isStaff && activeRep) {
        const cName = (t.collectorName || t.repName || t.cashvanName || '').trim().toLowerCase();
        const aRep = activeRep.toLowerCase();
        const matchesRep = cName === aRep || (t.description && t.description.toLowerCase().includes(aRep));
        if (!matchesRep) return;
      }
      list.push({
        id: t.id,
        type: 'debt_collection',
        marketName: t.relatedEntityId || 'مارکێت',
        repName: t.collectorName || t.repName || 'مەندووب',
        amount: t.amount,
        paymentType: 'cash',
        timestamp: t.date,
        rawTransaction: t
      });
    });

    return list.sort((a, b) => b.timestamp - a.timestamp);
  }, [orders, cashvanSales, transactions, repName, role]);

  // Filter activities by Date & Type
  const filteredActivities = useMemo(() => {
    const today = new Date();
    const yesterday = subDays(today, 1);

    return allActivities.filter(act => {
      // Date filter
      if (dateFilter === 'today') {
        if (!isSameDay(new Date(act.timestamp), today)) return false;
      } else if (dateFilter === 'yesterday') {
        if (!isSameDay(new Date(act.timestamp), yesterday)) return false;
      } else if (dateFilter === 'custom') {
        if (!customDate) return true;
        const target = new Date(customDate);
        if (!isSameDay(new Date(act.timestamp), target)) return false;
      }

      // Type filter
      if (activityTypeFilter !== 'all' && act.type !== activityTypeFilter) {
        return false;
      }

      // Search filter
      if (historySearchTerm.trim()) {
        const term = historySearchTerm.toLowerCase();
        const mMatch = act.marketName?.toLowerCase().includes(term);
        const rMatch = act.repName?.toLowerCase().includes(term);
        const invNo = act.rawOrder?.invoiceId || act.rawOrder?.invoiceNo || act.rawSale?.invoiceNo || act.rawTransaction?.invoiceNo || '';
        const isSaleWithoutReceipt = act.type === 'cashvan_sale' && (
          act.rawSale?.withReceipt === false ||
          act.rawSale?.receiptMode === 'without_receipt' ||
          (!act.rawSale?.invoiceNo && !act.rawSale?.invoiceId)
        );
        const receiptText = isSaleWithoutReceipt ? 'بێ وەسڵ بێ فاتورە' : 'بە وەسڵ بە فاتورە';
        const invMatch = invNo.toLowerCase().includes(term) || receiptText.toLowerCase().includes(term);
        if (!mMatch && !rMatch && !invMatch) return false;
      }

      return true;
    });
  }, [allActivities, dateFilter, customDate, activityTypeFilter, historySearchTerm]);

  // Statistics for sales activities: ONLY Total Cartons and Total Sales Money (as strictly requested)
  const salesStats = useMemo(() => {
    let totalCartons = 0;
    let totalPackets = 0;
    let totalUnits = 0;
    let totalSalesMoney = 0;
    let orderCount = 0;
    let vanSaleCount = 0;
    let debtCollectCount = 0;
    let debtCollectTotal = 0;

    filteredActivities.forEach(a => {
      if (a.type === 'order' || a.type === 'cashvan_sale') {
        totalSalesMoney += (a.amount || 0);
        if (a.type === 'order') orderCount++;
        if (a.type === 'cashvan_sale') vanSaleCount++;

        if (a.items && Array.isArray(a.items)) {
          a.items.forEach(item => {
            const qty = Number(item.quantity) || 0;
            if (item.unit === 'packet' || item.unit === 'پاکەت') {
              totalPackets += qty;
            } else {
              totalCartons += qty;
            }
            totalUnits += qty;
          });
        }
      } else if (a.type === 'debt_collection') {
        debtCollectCount++;
        debtCollectTotal += (a.amount || 0);
      }
    });

    return {
      totalCartons,
      totalPackets,
      totalUnits,
      totalSalesMoney,
      totalSalesCount: orderCount + vanSaleCount,
      orderCount,
      vanSaleCount,
      debtCollectCount,
      debtCollectTotal
    };
  }, [filteredActivities]);

  // Render Dedicated Page: Market Action Menu Page
  if (currentView === 'market_actions' && activeActionMarket) {
    const { market, debt, isVisited } = activeActionMarket;
    return (
      <div className="space-y-5 animate-in fade-in zoom-in-98 duration-200">
        {/* Top Navigation Bar */}
        <div className="flex items-center justify-between bg-white p-3.5 rounded-2xl shadow-xs border border-slate-200">
          <div className="text-xs sm:text-sm font-bold text-slate-800 flex items-center gap-2">
            <Store size={18} className="text-indigo-600" />
            <span>مێنیوی کارەکان: <span className="text-indigo-600">{market.name}</span></span>
          </div>
          <button
            type="button"
            onClick={() => setCurrentView('main')}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-xs transition active:scale-95"
          >
            <ArrowRight size={15} />
            <span>گەڕانەوە</span>
          </button>
        </div>

        {/* Compact Action Choice Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {/* 1. Pre-Order (تەڵەبیە) */}
          <div
            onClick={() => handleSelectMarketForOrder(market)}
            className={`p-3.5 rounded-2xl transition-all duration-150 shadow-2xs flex items-center gap-3 relative overflow-hidden ${
              !isRepAllowed
                ? 'bg-slate-50/90 border border-dashed border-red-200 opacity-65 cursor-not-allowed'
                : 'bg-white hover:bg-indigo-50/50 border border-slate-200 hover:border-indigo-500 cursor-pointer hover:shadow-xs group'
            }`}
          >
            <div className={`p-2.5 rounded-xl transition shrink-0 ${
              !isRepAllowed ? 'bg-slate-200 text-slate-500' : 'bg-indigo-100 text-indigo-700 group-hover:scale-105'
            }`}>
              {!isRepAllowed ? <Lock size={20} className="text-red-500" /> : <ShoppingCart size={20} />}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between">
                <h3 className={`text-xs sm:text-sm font-bold ${!isRepAllowed ? 'text-slate-500' : 'text-slate-800 group-hover:text-indigo-700'}`}>
                  ١. تەڵەبیە
                </h3>
                <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold flex items-center gap-1 ${
                  !isRepAllowed ? 'bg-red-100 text-red-700 border border-red-200' : 'bg-indigo-100 text-indigo-700'
                }`}>
                  {!isRepAllowed && <Lock size={10} />}
                  <span>{!isRepAllowed ? 'قوفڵکراوە' : 'داواکاری نوێ'}</span>
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                {!isRepAllowed ? 'هەژمارەکەت تەنها وەک کاشڤانە و ئەم بەشە قوفڵە' : 'تۆمارکردنی داواکاری کاڵاکانی کۆگا بە نرخ و داشکاندن'}
              </p>
            </div>
          </div>

          {/* 2. Direct Cashvan Sale */}
          <div
            onClick={() => handleSelectMarketForCashvan(market)}
            className={`p-3.5 rounded-2xl transition-all duration-150 shadow-2xs flex items-center gap-3 relative overflow-hidden ${
              !isCashvanAllowed
                ? 'bg-slate-50/90 border border-dashed border-red-200 opacity-65 cursor-not-allowed'
                : 'bg-white hover:bg-amber-50/50 border border-slate-200 hover:border-amber-500 cursor-pointer hover:shadow-xs group'
            }`}
          >
            <div className={`p-2.5 rounded-xl transition shrink-0 ${
              !isCashvanAllowed ? 'bg-slate-200 text-slate-500' : 'bg-amber-100 text-amber-800 group-hover:scale-105'
            }`}>
              {!isCashvanAllowed ? <Lock size={20} className="text-red-500" /> : <Truck size={20} />}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between">
                <h3 className={`text-xs sm:text-sm font-bold ${!isCashvanAllowed ? 'text-slate-500' : 'text-slate-800 group-hover:text-amber-800'}`}>
                  ٢. کاشڤان
                </h3>
                <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold flex items-center gap-1 ${
                  !isCashvanAllowed ? 'bg-red-100 text-red-700 border border-red-200' : 'bg-amber-100 text-amber-800'
                }`}>
                  {!isCashvanAllowed && <Lock size={10} />}
                  <span>{!isCashvanAllowed ? 'قوفڵکراوە' : 'فرۆشتن لە ڤان'}</span>
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                {!isCashvanAllowed ? 'هەژمارەکەت تەنها وەک مەندووبە و ئەم بەشە قوفڵە' : 'فرۆشتنی دەستبەجێ لە کاڵاکانی ڤان و چاپکردنی وەسڵ'}
              </p>
            </div>
          </div>

          {/* 3. Pay Debt */}
          <div
            onClick={() => handleSelectMarketForDebtPay(market, debt)}
            className="p-3.5 bg-white hover:bg-emerald-50/50 border border-slate-200 hover:border-emerald-500 rounded-2xl cursor-pointer transition-all duration-150 shadow-2xs hover:shadow-xs group flex items-center gap-3"
          >
            <div className="p-2.5 bg-emerald-100 text-emerald-700 rounded-xl group-hover:scale-105 transition shrink-0">
              <CreditCard size={20} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between">
                <h3 className="text-xs sm:text-sm font-bold text-slate-800 group-hover:text-emerald-700">
                  ٣. دانەوەی قەرزی مارکێت
                </h3>
                <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-emerald-100 text-emerald-700">
                  وەرگرتنی پارە
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                وەرگرتنی بڕی پارەی قەرز و تۆمارکردن لە حیسابات
              </p>
            </div>
          </div>

          {/* 4. Toggle Visit Status */}
          <div
            onClick={() => handleToggleMarketVisit(market.id, isVisited)}
            className={`p-3.5 border rounded-2xl cursor-pointer transition-all duration-150 shadow-2xs hover:shadow-xs group flex items-center gap-3 ${
              isVisited
                ? 'bg-emerald-50/70 border-emerald-300 hover:border-emerald-500'
                : 'bg-white hover:bg-slate-50 border-slate-200 hover:border-slate-400'
            }`}
          >
            <div className={`p-2.5 rounded-xl group-hover:scale-105 transition shrink-0 ${
              isVisited ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'
            }`}>
              <CheckCircle2 size={20} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between">
                <h3 className="text-xs sm:text-sm font-bold text-slate-800">
                  ٤. دۆخی سەردانیکردنی ئەمڕۆ
                </h3>
                <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                  isVisited ? 'bg-emerald-200 text-emerald-900' : 'bg-slate-200 text-slate-700'
                }`}>
                  {isVisited ? 'سەردانیکراوە' : 'سەردان نەکراوە'}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                {isVisited ? 'کرتە بکە بۆ هەڵوەشاندنەوە' : 'کرتە بکە بۆ نیشانکردن وەک سەردانیکراو'}
              </p>
            </div>
          </div>
        </div>

        {/* Simple Market Debt Payment Modal for Rep / Staff */}
        <SimpleMarketDebtPayModal
          isOpen={isSimpleDebtModalOpen}
          onClose={() => {
            setIsSimpleDebtModalOpen(false);
            setDebtTargetMarket('');
            setDebtTargetMarketObj(null);
            setDebtTargetAmount(0);
          }}
          marketName={debtTargetMarket}
          market={debtTargetMarketObj}
          currentDebt={debtTargetAmount || (marketDebtMap.get(debtTargetMarket) || 0)}
          collectorName={repName || (role === 'sales_rep' ? 'مەندووب' : 'کارمەند')}
          repId={getStoredSession()?.repId || getStoredSession()?.id || repName || ''}
        />
      </div>
    );
  }

  // Render Dedicated Page: Rep Order (تەڵەبییە) Page with INLINE + / - Steppers on Warehouse Items
  if (currentView === 'order_form') {
    if (!isRepAllowed) {
      return (
        <div className="max-w-md mx-auto my-12 p-8 bg-white rounded-3xl border-2 border-red-200 shadow-sm text-center space-y-4" dir="rtl">
          <div className="w-14 h-14 bg-red-100 text-red-600 rounded-2xl flex items-center justify-center mx-auto shadow-inner">
            <Lock size={28} />
          </div>
          <h2 className="text-lg font-black text-slate-900">بەشی تەڵەبیە قوفڵکراوە</h2>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            هەژماری تۆ تەنها وەک <strong className="text-amber-700">کاشڤان</strong> دیاریکراوە. بەشی تەڵەبیەی مەندووب لەلایەن بەڕێوەبەرەوە بۆ ئەم هەژمارە قوفڵکراوە.
          </p>
          <div className="text-[11px] text-slate-500 bg-slate-50 p-3 rounded-xl border border-slate-200 text-right">
            💡 گەر دەتەوێت وەک مەندووبیش کار بکەیت، پێویستە لە بەڕێوەبەرایەتی هەژمارەکەت بکرێتە <strong>«مەندووب و کاشڤان»</strong>.
          </div>
          <button
            type="button"
            onClick={() => setCurrentView('main')}
            className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl transition shadow-xs"
          >
            گەڕانەوە بۆ پەڕەی سەرەکی
          </button>
        </div>
      );
    }
    const totalAmount = orderSelectedItems.reduce((acc, curr) => {
      const price = calcPrice(curr.item, curr.unit, orderMarketName);
      return acc + (price * (curr.quantity || 0));
    }, 0);
    const totalRegularCount = orderSelectedItems.reduce((acc, curr) => acc + (curr.quantity || 0), 0);
    const totalGiftCount = orderSelectedItems.reduce((acc, curr) => acc + (curr.giftQuantity || 0), 0);

    return (
      <div className="space-y-4 animate-in fade-in zoom-in-98 duration-200 pb-28">
        {/* Compact Integrated Header Bar */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white p-3 sm:p-4 rounded-2xl shadow-xs border border-slate-200">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setCurrentView(activeActionMarket ? 'market_actions' : 'main')}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-xs transition active:scale-95 shrink-0"
            >
              <ArrowRight size={15} />
              <span>گەڕانەوە</span>
            </button>
            <div className="flex items-center gap-2">
              <ShoppingCart size={18} className="text-indigo-600 shrink-0" />
              <h2 className="text-sm sm:text-base font-bold text-slate-800 truncate">
                تەڵەبیە بۆ: <strong className="text-indigo-600">{orderMarketName}</strong>
              </h2>
            </div>

            {/* Rep Selector Badge in Order Form */}
            <div className="flex items-center gap-1.5 bg-indigo-50 border border-indigo-200 px-3 py-1 rounded-xl">
              <User size={14} className="text-indigo-600 shrink-0" />
              <span className="text-xs font-bold text-indigo-900">مەندووب:</span>
              {(isWarehouseMode || role === 'warehouse' || role === 'admin') ? (
                <select
                  value={repName}
                  onChange={(e) => setRepName(e.target.value)}
                  className="bg-white border border-indigo-300 rounded-lg text-xs font-bold text-indigo-950 px-2 py-0.5 outline-none cursor-pointer focus:ring-1 focus:ring-indigo-500"
                >
                  <option value="">-- دیاریکردنی مەندووب --</option>
                  {reps.map((r) => (
                    <option key={r.id} value={r.name}>
                      {r.name} {r.isCashvan ? '(کاشڤان)' : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-xs font-black text-indigo-700">{repName || 'مەندووب'}</span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Payment Type Selector (نەقد / قەرز) */}
            <div className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200">
              <button
                type="button"
                onClick={() => setOrderPaymentType('cash')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1 ${
                  orderPaymentType === 'cash'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                <DollarSign size={13} />
                <span>بە نەقد</span>
              </button>
              <button
                type="button"
                onClick={() => setOrderPaymentType('debt')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1 ${
                  orderPaymentType === 'debt'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                <CreditCard size={13} />
                <span>بە قەرز</span>
              </button>
            </div>

            {/* Yellow Gift Mode Button */}
            <button
              type="button"
              onClick={() => setIsOrderGiftMode(!isOrderGiftMode)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 border shadow-xs shrink-0 ${
                isOrderGiftMode
                  ? 'bg-yellow-400 text-yellow-950 border-yellow-500 ring-2 ring-yellow-400 font-extrabold shadow-sm'
                  : 'bg-yellow-100 hover:bg-yellow-200 text-yellow-900 border-yellow-300'
              }`}
            >
              <Gift size={16} className={isOrderGiftMode ? 'fill-yellow-950' : ''} />
              <span>هەدیە {isOrderGiftMode ? '(چالاکە)' : ''}</span>
            </button>
          </div>
        </div>

        {/* Search Bar for Order Form Items */}
        <div className="relative">
          <input
            type="text"
            placeholder="گەڕان لەناو کاڵاکانی کۆگا بەپێی ناو..."
            value={orderItemSearch}
            onChange={(e) => setOrderItemSearch(e.target.value)}
            className="w-full pr-9 pl-3 py-2.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-indigo-500 outline-none shadow-2xs"
          />
          <Search className="absolute right-3 top-3 text-slate-400" size={16} />
          {orderItemSearch && (
            <button
              type="button"
              onClick={() => setOrderItemSearch('')}
              className="absolute left-3 top-2.5 text-slate-400 hover:text-slate-600 text-xs cursor-pointer"
            >
              <X size={15} />
            </button>
          )}
        </div>

        {/* Gift Mode Active Notice Banner */}
        {isOrderGiftMode && (
          <div className="p-3 bg-yellow-50 border-2 border-yellow-400 rounded-2xl flex items-center justify-between gap-2 text-xs font-bold text-yellow-950 animate-in fade-in">
            <div className="flex items-center gap-2">
              <div className="p-1 bg-yellow-400 text-yellow-950 rounded-lg shrink-0">
                <Gift size={16} className="fill-yellow-950" />
              </div>
              <span>دۆخی هەدیە چالاکە: هەر کاڵایەک دابگریت بە نرخی ٠ وەک هەدیە دادەنرێت. بۆ گەڕانەوە بۆ فرۆشتنی ئاسایی دوگمەی هەدیە دابگرەوە.</span>
            </div>
            <button
              type="button"
              onClick={() => setIsOrderGiftMode(false)}
              className="px-2.5 py-1 bg-yellow-400 hover:bg-yellow-500 text-yellow-950 rounded-lg text-xs font-bold shrink-0 transition"
            >
              کوژاندنەوە
            </button>
          </div>
        )}

        {/* Catalog of Warehouse Items with Direct Inline + / - Steppers */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredWarehouseItems.map(item => {
            const selectedItem = orderSelectedItems.find(si => si.item.id === item.id);
            const currentQty = selectedItem ? (selectedItem.quantity || 0) : 0;
            const currentGiftQty = selectedItem ? (selectedItem.giftQuantity || 0) : 0;
            const totalItemCount = currentQty + currentGiftQty;
            const currentUnit = selectedItem ? selectedItem.unit : (item.packetSellingPrice && !item.cartonSellingPrice ? 'packet' : 'carton');
            const unitPrice = calcPrice(item, currentUnit, orderMarketName);
            const subtotal = currentQty * unitPrice;
            const hasMultipleUnits = item.packetSellingPrice && item.cartonSellingPrice;

            return (
              <div
                key={item.id}
                className={`p-4 rounded-2xl transition-all duration-200 flex flex-col justify-between ${
                  totalItemCount > 0
                    ? isOrderGiftMode
                      ? 'bg-yellow-50/60 border-2 border-yellow-400 shadow-xs'
                      : 'bg-indigo-50/70 border-2 border-indigo-500 shadow-xs'
                    : 'bg-white border border-slate-200 hover:border-slate-300 shadow-2xs'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <h4 className="text-xs sm:text-sm font-bold text-slate-800 line-clamp-1">{item.name}</h4>
                      <div className="text-[11px] text-slate-500 mt-1 flex flex-wrap items-center gap-1.5">
                        {item.totalCartons <= 0 && item.totalPackets <= 0 ? (
                          <span className="bg-rose-50 text-rose-700 border border-rose-200 px-2 py-0.5 rounded-md font-mono font-bold text-[11px]">
                            کۆگا: 0 (تەواوبووە)
                          </span>
                        ) : (
                          <span className="bg-emerald-50 text-emerald-800 border border-emerald-200 px-2 py-0.5 rounded-md font-mono font-bold text-[11px]">
                            کۆگا: {item.totalCartons > 0 ? `${item.totalCartons} کارتۆن` : ''} {item.totalPackets > 0 ? `${item.totalPackets} پاکەت` : ''}
                          </span>
                        )}
                        {item.invoicesCount > 1 && (
                          <span className="bg-indigo-50 text-indigo-700 border border-indigo-100 px-1.5 py-0.5 rounded font-bold text-[10px]">
                            {item.invoicesCount} وەسڵ
                          </span>
                        )}
                        {currentGiftQty > 0 && (
                          <span className="bg-yellow-200 text-yellow-900 px-1.5 py-0.5 rounded-md font-black text-[10px]">
                            {currentGiftQty} هەدیە
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-left shrink-0">
                      <div className="text-xs sm:text-sm font-bold font-mono text-indigo-700" dir="ltr">
                        {unitPrice.toLocaleString()} IQD
                      </div>
                      <div className="text-[10px] text-slate-400 font-bold text-right">
                        نرخی یەکە
                      </div>
                    </div>
                  </div>

                  {/* Unit Selector (if product supports both carton & packet) */}
                  {hasMultipleUnits && (
                    <div className="flex items-center gap-1.5 mt-2.5 pt-2 border-t border-slate-100">
                      <span className="text-[10px] font-bold text-slate-500">یەکە:</span>
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedItem) {
                            handleUpdateOrderItemQty(item.id, currentQty, 'carton', false);
                          } else {
                            setOrderSelectedItems([...orderSelectedItems, { item, quantity: isOrderGiftMode ? 0 : 1, giftQuantity: isOrderGiftMode ? 1 : 0, unit: 'carton' }]);
                          }
                        }}
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-bold transition ${
                          currentUnit === 'carton'
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        کارتۆن
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedItem) {
                            handleUpdateOrderItemQty(item.id, currentQty, 'packet', false);
                          } else {
                            setOrderSelectedItems([...orderSelectedItems, { item, quantity: isOrderGiftMode ? 0 : 1, giftQuantity: isOrderGiftMode ? 1 : 0, unit: 'packet' }]);
                          }
                        }}
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-bold transition ${
                          currentUnit === 'packet'
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        پاکەت
                      </button>
                    </div>
                  )}
                </div>

                {/* INLINE + / - STEPPER CONTROLS */}
                <div className="mt-3.5 pt-2.5 border-t border-slate-100/80 space-y-2">
                  {totalItemCount === 0 ? (
                    <button
                      type="button"
                      disabled={item.totalCartons <= 0 && item.totalPackets <= 0}
                      onClick={() => handleAddItemToOrder(item)}
                      className={`w-full py-2 font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition active:scale-98 border disabled:opacity-45 disabled:cursor-not-allowed ${
                        isOrderGiftMode
                          ? 'bg-yellow-400 hover:bg-yellow-500 text-yellow-950 border-yellow-500 shadow-xs'
                          : 'bg-indigo-50 hover:bg-indigo-600 hover:text-white text-indigo-700 border-indigo-200 hover:border-indigo-600'
                      }`}
                    >
                      {isOrderGiftMode ? <Gift size={15} /> : <Plus size={15} />}
                      <span>
                        {item.totalCartons <= 0 && item.totalPackets <= 0
                          ? 'لە کۆگا نەماوە (0)'
                          : isOrderGiftMode
                          ? 'زیادکردن وەک هەدیە'
                          : 'زیادکردن'}
                      </span>
                    </button>
                  ) : (
                    <div>
                      {/* Active Mode Stepper */}
                      {isOrderGiftMode ? (
                        <div className="space-y-1">
                          <div className="text-[10px] font-black text-yellow-900 flex items-center justify-between">
                            <span className="flex items-center gap-1"><Gift size={12} /> بڕی هەدیە (نرخ: ٠):</span>
                            <span>{currentGiftQty} دانە</span>
                          </div>
                          <div className="flex items-center justify-between gap-1 bg-yellow-100/70 border border-yellow-400 rounded-xl p-1 shadow-2xs">
                            <button
                              type="button"
                              onClick={() => handleUpdateOrderItemQty(item.id, Math.max(0, currentGiftQty - 1), currentUnit, true)}
                              className="w-7 h-7 rounded-lg bg-yellow-200 hover:bg-yellow-300 text-yellow-950 flex items-center justify-center font-bold text-xs transition active:scale-95"
                              title="کەمکردنەوەی ١"
                            >
                              -1
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUpdateOrderItemQty(item.id, Math.max(0, Math.round((currentGiftQty - 0.5) * 10) / 10), currentUnit, true)}
                              className="px-1.5 h-7 rounded-lg bg-yellow-200/80 hover:bg-yellow-300 text-yellow-950 flex items-center justify-center font-bold text-[11px] transition active:scale-95"
                              title="کەمکردنەوەی نیو (٠.٥)"
                            >
                              -½
                            </button>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              max={item.quantity || 999}
                              value={currentGiftQty}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                if (!isNaN(val)) {
                                  handleUpdateOrderItemQty(item.id, val, currentUnit, true);
                                }
                              }}
                              className="w-12 h-7 text-center font-mono font-bold text-xs text-yellow-950 outline-none bg-transparent"
                            />
                            <button
                              type="button"
                              onClick={() => handleUpdateOrderItemQty(item.id, Math.round((currentGiftQty + 0.5) * 10) / 10, currentUnit, true)}
                              className="px-1.5 h-7 rounded-lg bg-yellow-400/90 hover:bg-yellow-500 text-yellow-950 flex items-center justify-center font-bold text-[11px] transition active:scale-95"
                              title="زیادکردنی نیو (٠.٥)"
                            >
                              +½
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUpdateOrderItemQty(item.id, currentGiftQty + 1, currentUnit, true)}
                              className="w-7 h-7 rounded-lg bg-yellow-400 hover:bg-yellow-500 text-yellow-950 flex items-center justify-center font-bold text-xs transition active:scale-95"
                              title="زیادکردنی ١"
                            >
                              +1
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-1 bg-white border border-indigo-300 rounded-xl p-1 shadow-2xs">
                            <button
                              type="button"
                              onClick={() => handleUpdateOrderItemQty(item.id, Math.max(0, currentQty - 1), currentUnit, false)}
                              className="w-7 h-7 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-xs transition active:scale-95"
                              title="کەمکردنەوەی ١"
                            >
                              -1
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUpdateOrderItemQty(item.id, Math.max(0, Math.round((currentQty - 0.5) * 10) / 10), currentUnit, false)}
                              className="px-1.5 h-7 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-[11px] transition active:scale-95"
                              title="کەمکردنەوەی نیو (٠.٥)"
                            >
                              -½
                            </button>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              max={item.quantity || 999}
                              value={currentQty}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                if (!isNaN(val)) {
                                  handleUpdateOrderItemQty(item.id, val, currentUnit, false);
                                }
                              }}
                              className="w-12 h-7 text-center font-mono font-bold text-xs text-slate-800 outline-none bg-transparent"
                            />
                            <button
                              type="button"
                              onClick={() => handleUpdateOrderItemQty(item.id, Math.round((currentQty + 0.5) * 10) / 10, currentUnit, false)}
                              className="px-1.5 h-7 rounded-lg bg-indigo-100 hover:bg-indigo-200 text-indigo-800 flex items-center justify-center font-bold text-[11px] transition active:scale-95"
                              title="زیادکردنی نیو (٠.٥)"
                            >
                              +½
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUpdateOrderItemQty(item.id, currentQty + 1, currentUnit, false)}
                              className="w-7 h-7 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center font-bold text-xs transition active:scale-95"
                              title="زیادکردنی ١"
                            >
                              +1
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Summary Breakdown */}
                      <div className="flex items-center justify-between text-[11px] font-bold text-indigo-900 mt-1.5 px-1">
                        <span>کۆی کاڵا:</span>
                        <div className="flex items-center gap-1.5">
                          {currentGiftQty > 0 && (
                            <span className="text-yellow-700 text-[10px]">({currentGiftQty} هەدیە)</span>
                          )}
                          <span className="font-mono text-indigo-700" dir="ltr">{subtotal.toLocaleString()} د.ع</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {filteredWarehouseItems.length === 0 && (
            <div className="col-span-full py-16 text-center text-slate-400 text-xs font-bold bg-white rounded-3xl border border-slate-200">
              هیچ کاڵایەک نەدۆزرایەوە لە کۆگا
            </div>
          )}
        </div>

        {/* Sticky Bottom Checkout Bar */}
        <div className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 p-4 shadow-lg">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-4">
              <div>
                <div className="text-[11px] text-slate-400 font-bold">کۆی گشتی داواکاری:</div>
                <div className="text-lg sm:text-xl font-bold font-mono text-indigo-600" dir="ltr">
                  {totalAmount.toLocaleString()} د.ع
                </div>
              </div>
              <div className="h-8 w-px bg-slate-200"></div>
              <div className="text-xs font-bold text-slate-600">
                <span>{orderSelectedItems.length} جۆر کاڵا</span>
                <span className="text-slate-400 mr-1">({totalRegularCount} فرۆشتن {totalGiftCount > 0 ? `+ ${totalGiftCount} هەدیە` : ''})</span>
              </div>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setCurrentView(activeActionMarket ? 'market_actions' : 'main')}
                className="flex-1 sm:flex-none px-4 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition"
              >
                پاشگەزبوونەوە
              </button>
              <button
                type="button"
                onClick={submitOrder}
                disabled={orderSelectedItems.length === 0}
                className="flex-2 sm:flex-none px-6 py-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-xs sm:text-sm font-bold shadow-sm flex items-center justify-center gap-2 transition active:scale-95"
              >
                <Send size={16} />
                <span>ناردنی داواکاری بۆ کۆگا</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Render Dedicated Page: Cashvan Direct Sale (کاشڤان ڕاستەوخۆ) Page with INLINE + / - Steppers on Van Inventory
  if (currentView === 'cashvan_form') {
    if (!isCashvanAllowed) {
      return (
        <div className="max-w-md mx-auto my-12 p-8 bg-white rounded-3xl border-2 border-red-200 shadow-sm text-center space-y-4" dir="rtl">
          <div className="w-14 h-14 bg-red-100 text-red-600 rounded-2xl flex items-center justify-center mx-auto shadow-inner">
            <Lock size={28} />
          </div>
          <h2 className="text-lg font-black text-slate-900">بەشی فرۆشتنی کاشڤان قوفڵکراوە</h2>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            هەژماری تۆ تەنها وەک <strong className="text-indigo-700">مەندووب</strong> دیاریکراوە. بەشی فرۆشتنی کاشڤان لەلایەن بەڕێوەبەرەوە بۆ ئەم هەژمارە قوفڵکراوە.
          </p>
          <div className="text-[11px] text-slate-500 bg-slate-50 p-3 rounded-xl border border-slate-200 text-right">
            💡 گەر دەتەوێت وەک کاشڤانیش کار بکەیت، پێویستە لە بەڕێوەبەرایەتی هەژمارەکەت بکرێتە <strong>«مەندووب و کاشڤان»</strong>.
          </div>
          <button
            type="button"
            onClick={() => setCurrentView('main')}
            className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl transition shadow-xs"
          >
            گەڕانەوە بۆ پەڕەی سەرەکی
          </button>
        </div>
      );
    }
    const totalAmount = vanCart.reduce((acc, curr) => acc + ((curr.cartQty || 0) * (curr.finalPrice || 0)), 0);
    const totalRegularCount = vanCart.reduce((acc, curr) => acc + (curr.cartQty || 0), 0);
    const totalGiftCount = vanCart.reduce((acc, curr) => acc + (curr.giftQty || 0), 0);
    const totalCartonCount = vanCart.filter(c => (c.unit || 'carton') === 'carton').reduce((acc, curr) => acc + (curr.cartQty || 0), 0);
    const totalCartonGifts = vanCart.filter(c => (c.unit || 'carton') === 'carton').reduce((acc, curr) => acc + (curr.giftQty || 0), 0);
    const totalPacketCount = vanCart.filter(c => c.unit === 'packet').reduce((acc, curr) => acc + (curr.cartQty || 0), 0);
    const totalPacketGifts = vanCart.filter(c => c.unit === 'packet').reduce((acc, curr) => acc + (curr.giftQty || 0), 0);

    const filteredVanItems = vanInventory;

    return (
      <div className="space-y-4 animate-in fade-in zoom-in-98 duration-200 pb-28">
        {/* Compact Integrated Header Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3 sm:p-4 rounded-2xl shadow-xs border border-slate-200">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setCurrentView(activeActionMarket ? 'market_actions' : 'main')}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-xs transition active:scale-95 shrink-0"
            >
              <ArrowRight size={15} />
              <span>گەڕانەوە</span>
            </button>
            <div className="flex items-center gap-2">
              <Truck size={18} className="text-amber-800 shrink-0" />
              <h2 className="text-sm sm:text-base font-bold text-slate-800 truncate">
                کاشڤان: <strong className="text-amber-900">{vanMarketName}</strong>
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Yellow Gift Mode Button */}
            <button
              type="button"
              onClick={() => setIsVanGiftMode(!isVanGiftMode)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 border shadow-xs shrink-0 ${
                isVanGiftMode
                  ? 'bg-yellow-400 text-yellow-950 border-yellow-500 ring-2 ring-yellow-400 font-extrabold shadow-sm'
                  : 'bg-yellow-100 hover:bg-yellow-200 text-yellow-900 border-yellow-300'
              }`}
            >
              <Gift size={16} className={isVanGiftMode ? 'fill-yellow-950' : ''} />
              <span>هەدیە {isVanGiftMode ? '(چالاکە)' : ''}</span>
            </button>
          </div>
        </div>

        {/* Gift Mode Active Notice Banner */}
        {isVanGiftMode && (
          <div className="p-3 bg-yellow-50 border-2 border-yellow-400 rounded-2xl flex items-center justify-between gap-2 text-xs font-bold text-yellow-950 animate-in fade-in">
            <div className="flex items-center gap-2">
              <div className="p-1 bg-yellow-400 text-yellow-950 rounded-lg shrink-0">
                <Gift size={16} className="fill-yellow-950" />
              </div>
              <span>دۆخی هەدیە چالاکە: هەر کاڵایەک دابگریت لەمەودوا بە نرخی ٠ وەک هەدیە دادەنرێت. بۆ گەڕانەوە بۆ فرۆشتنی ئاسایی دوگمەی هەدیە دابگرەوە.</span>
            </div>
            <button
              type="button"
              onClick={() => setIsVanGiftMode(false)}
              className="px-2.5 py-1 bg-yellow-400 hover:bg-yellow-500 text-yellow-950 rounded-lg text-xs font-bold shrink-0 transition"
            >
              کوژاندنەوە
            </button>
          </div>
        )}

        {/* Debt notice if debt exists */}
        {(marketDebtMap.get(vanMarketName) || 0) > 0 && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between text-xs text-amber-900 font-bold">
            <div className="flex items-center gap-2">
              <CreditCard size={15} className="text-amber-700" />
              <span>قەرزی پێشووی ئەم مارکێتە:</span>
            </div>
            <span className="font-mono text-sm text-amber-900" dir="ltr">
              {(marketDebtMap.get(vanMarketName) || 0).toLocaleString()} IQD
            </span>
          </div>
        )}

        {/* Catalog of Van Inventory Items with Direct Inline + / - Steppers */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredVanItems.map(item => {
            const cartItem = vanCart.find(c => c.id === item.id);
            const currentQty = cartItem ? (cartItem.cartQty || 0) : 0;
            const currentGiftQty = cartItem ? (cartItem.giftQty || 0) : 0;
            const totalItemCount = currentQty + currentGiftQty;
            const unitLabel = item.unit === 'packet' ? 'پاکەت' : 'کارتۆن';
            const unitPrice = calcPrice(item, item.unit || 'carton', vanMarketName);
            const subtotal = currentQty * unitPrice;

            return (
              <div
                key={item.id}
                className={`p-4 rounded-2xl transition-all duration-200 flex flex-col justify-between ${
                  totalItemCount > 0
                    ? isVanGiftMode
                      ? 'bg-yellow-50/60 border-2 border-yellow-400 shadow-xs'
                      : 'bg-amber-50/70 border-2 border-amber-500 shadow-xs'
                    : 'bg-white border border-slate-200 hover:border-slate-300 shadow-2xs'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <h4 className="text-xs sm:text-sm font-bold text-slate-800 line-clamp-1">{item.name}</h4>
                      <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                        <span>
                          لە ڤان:{' '}
                          <strong className={`font-mono font-bold ${(item.quantity || 0) <= 0 ? 'text-rose-600' : 'text-slate-700'}`}>
                            {item.quantity || 0} {unitLabel} {(item.quantity || 0) <= 0 ? '(تەواوبووە)' : ''}
                          </strong>
                        </span>
                        {currentGiftQty > 0 && (
                          <span className="bg-yellow-200 text-yellow-900 px-1.5 py-0.5 rounded-md font-black text-[10px]">
                            {currentGiftQty} هەدیە
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-left shrink-0">
                      <div className="text-xs sm:text-sm font-bold font-mono text-emerald-700" dir="ltr">
                        {unitPrice.toLocaleString()} IQD
                      </div>
                      <div className="text-[10px] text-slate-400 font-bold text-right">
                        نرخی یەکە
                      </div>
                    </div>
                  </div>
                </div>

                {/* INLINE + / - STEPPER CONTROLS */}
                <div className="mt-3.5 pt-2.5 border-t border-slate-100/80 space-y-2">
                  {totalItemCount === 0 ? (
                    <button
                      type="button"
                      disabled={(item.quantity || 0) <= 0}
                      onClick={() => addToVanCart(item)}
                      className={`w-full py-2 font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition active:scale-98 border disabled:opacity-45 disabled:cursor-not-allowed ${
                        isVanGiftMode
                          ? 'bg-yellow-400 hover:bg-yellow-500 text-yellow-950 border-yellow-500 shadow-xs'
                          : 'bg-amber-50 hover:bg-amber-600 hover:text-white text-amber-900 border-amber-200 hover:border-amber-600'
                      }`}
                    >
                      {isVanGiftMode ? <Gift size={15} /> : <Plus size={15} />}
                      <span>
                        {(item.quantity || 0) <= 0
                          ? 'لە ڤان نەماوە (0)'
                          : isVanGiftMode
                          ? 'زیادکردن وەک هەدیە'
                          : 'زیادکردن'}
                      </span>
                    </button>
                  ) : (
                    <div>
                      {/* Active Mode Stepper */}
                      {isVanGiftMode ? (
                        <div className="space-y-1">
                          <div className="text-[10px] font-black text-yellow-900 flex items-center justify-between">
                            <span className="flex items-center gap-1"><Gift size={12} /> بڕی هەدیە (نرخ: ٠):</span>
                            <span>{currentGiftQty} دانە</span>
                          </div>
                          <div className="flex items-center justify-between gap-1 bg-yellow-100/70 border border-yellow-400 rounded-xl p-1 shadow-2xs">
                            <button
                              type="button"
                              onClick={() => updateVanCartQty(item.id, Math.max(0, currentGiftQty - 1), item.unit, true)}
                              className="w-7 h-7 rounded-lg bg-yellow-200 hover:bg-yellow-300 text-yellow-950 flex items-center justify-center font-bold text-xs transition active:scale-95"
                              title="کەمکردنەوەی ١"
                            >
                              -1
                            </button>
                            <button
                              type="button"
                              onClick={() => updateVanCartQty(item.id, Math.max(0, Math.round((currentGiftQty - 0.5) * 10) / 10), item.unit, true)}
                              className="px-1.5 h-7 rounded-lg bg-yellow-200/80 hover:bg-yellow-300 text-yellow-950 flex items-center justify-center font-bold text-[11px] transition active:scale-95"
                              title="کەمکردنەوەی نیو (٠.٥)"
                            >
                              -½
                            </button>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              max={item.quantity || 999}
                              value={currentGiftQty}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                if (!isNaN(val)) {
                                  updateVanCartQty(item.id, val, item.unit, true);
                                }
                              }}
                              className="w-12 h-7 text-center font-mono font-bold text-xs text-yellow-950 outline-none bg-transparent"
                            />
                            <button
                              type="button"
                              onClick={() => updateVanCartQty(item.id, Math.round((currentGiftQty + 0.5) * 10) / 10, item.unit, true)}
                              className="px-1.5 h-7 rounded-lg bg-yellow-400/90 hover:bg-yellow-500 text-yellow-950 flex items-center justify-center font-bold text-[11px] transition active:scale-95"
                              title="زیادکردنی نیو (٠.٥)"
                            >
                              +½
                            </button>
                            <button
                              type="button"
                              onClick={() => updateVanCartQty(item.id, currentGiftQty + 1, item.unit, true)}
                              className="w-7 h-7 rounded-lg bg-yellow-400 hover:bg-yellow-500 text-yellow-950 flex items-center justify-center font-bold text-xs transition active:scale-95"
                              title="زیادکردنی ١"
                            >
                              +1
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-1 bg-white border border-amber-300 rounded-xl p-1 shadow-2xs">
                            <button
                              type="button"
                              onClick={() => updateVanCartQty(item.id, Math.max(0, currentQty - 1), item.unit, false)}
                              className="w-7 h-7 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 flex items-center justify-center font-bold text-xs transition active:scale-95"
                              title="کەمکردنەوەی ١"
                            >
                              -1
                            </button>
                            <button
                              type="button"
                              onClick={() => updateVanCartQty(item.id, Math.max(0, Math.round((currentQty - 0.5) * 10) / 10), item.unit, false)}
                              className="px-1.5 h-7 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 flex items-center justify-center font-bold text-[11px] transition active:scale-95"
                              title="کەمکردنەوەی نیو (٠.٥)"
                            >
                              -½
                            </button>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              max={item.quantity || 999}
                              value={currentQty}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                if (!isNaN(val)) {
                                  updateVanCartQty(item.id, val, item.unit, false);
                                }
                              }}
                              className="w-12 h-7 text-center font-mono font-bold text-xs text-slate-800 outline-none bg-transparent"
                            />
                            <button
                              type="button"
                              onClick={() => updateVanCartQty(item.id, Math.round((currentQty + 0.5) * 10) / 10, item.unit, false)}
                              className="px-1.5 h-7 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 flex items-center justify-center font-bold text-[11px] transition active:scale-95"
                              title="زیادکردنی نیو (٠.٥)"
                            >
                              +½
                            </button>
                            <button
                              type="button"
                              onClick={() => updateVanCartQty(item.id, currentQty + 1, item.unit, false)}
                              className="w-7 h-7 rounded-lg bg-amber-600 hover:bg-amber-700 text-white flex items-center justify-center font-bold text-xs transition active:scale-95"
                              title="زیادکردنی ١"
                            >
                              +1
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Summary Breakdown */}
                      <div className="flex items-center justify-between text-[11px] font-bold text-amber-950 mt-1.5 px-1">
                        <span>کۆی کاڵا:</span>
                        <div className="flex items-center gap-1.5">
                          {currentGiftQty > 0 && (
                            <span className="text-yellow-700 text-[10px]">({currentGiftQty} هەدیە)</span>
                          )}
                          <span className="font-mono text-emerald-700" dir="ltr">{subtotal.toLocaleString()} د.ع</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {filteredVanItems.length === 0 && (
            <div className="col-span-full py-16 text-center text-slate-400 text-xs font-bold bg-white rounded-3xl border border-slate-200">
              هیچ کاڵایەک لەناو ڤاندا بارنەکراوە یان بەردەست نییە
            </div>
          )}
        </div>

        {/* Payment Type Selection (قەرز و نەقد) - لە خوارەوەی لیستەکە بەپێی داواکاری */}
        <div className="bg-white p-4 sm:p-5 rounded-2xl border-2 border-indigo-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="text-sm sm:text-base font-black text-slate-900 flex items-center gap-2">
              <CreditCard size={18} className="text-indigo-600 shrink-0" />
              <span>شێوازی پارەدانی ئەم وەسڵە:</span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              دیاریبکە ئەم فرۆشتنە بۆ مارکێتی <strong className="text-indigo-900">({vanMarketName})</strong> بە نەقدە یان دەچێتە سەر حسابی قەرز
            </p>
          </div>

          <div className="flex items-center gap-2 bg-slate-100 p-1.5 rounded-2xl border border-slate-200 w-full md:w-auto">
            <button
              type="button"
              onClick={() => setVanPaymentType('cash')}
              className={`flex-1 md:flex-none px-6 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition flex items-center justify-center gap-2 ${
                vanPaymentType === 'cash'
                  ? 'bg-emerald-600 text-white shadow-md ring-2 ring-emerald-400'
                  : 'text-slate-700 hover:bg-slate-200'
              }`}
            >
              <DollarSign size={16} />
              <span>بە نەقد (کاش) 💵</span>
            </button>
            <button
              type="button"
              onClick={() => setVanPaymentType('debt')}
              className={`flex-1 md:flex-none px-6 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition flex items-center justify-center gap-2 ${
                vanPaymentType === 'debt'
                  ? 'bg-amber-600 text-white shadow-md ring-2 ring-amber-400'
                  : 'text-slate-700 hover:bg-slate-200'
              }`}
            >
              <CreditCard size={16} />
              <span>بە قەرز 💳</span>
            </button>
          </div>
        </div>

        {/* Sticky Bottom Checkout Bar */}
        <div className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 p-3 sm:p-4 shadow-lg">
          <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 w-full md:w-auto justify-between md:justify-start">
              <div>
                <div className="text-[11px] text-slate-400 font-bold">کۆی گشتی فرۆشتن:</div>
                <div className="text-lg sm:text-xl font-bold font-mono text-emerald-700" dir="ltr">
                  {totalAmount.toLocaleString()} د.ع
                </div>
              </div>
              <div className="hidden sm:block h-8 w-px bg-slate-200"></div>

              {/* Carton quantity badge */}
              <div className="bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-xl flex items-center gap-1.5 text-xs font-bold text-amber-900">
                <Package size={15} className="text-amber-700 shrink-0" />
                <span>ژمارەی کارتۆن:</span>
                <span className="font-mono text-sm font-black text-amber-950">
                  {totalCartonCount}
                </span>
                <span>کارتۆن</span>
                {totalCartonGifts > 0 && (
                  <span className="text-amber-700 font-semibold">(+{totalCartonGifts} هەدیە)</span>
                )}
                {totalPacketCount > 0 && (
                  <span className="text-slate-600 font-normal mr-1">، {totalPacketCount} پاکەت</span>
                )}
              </div>

              <div className="text-xs font-bold text-slate-600 hidden lg:block">
                <span>{vanCart.length} جۆر کاڵا</span>
                <span className="text-slate-400 mr-1">({totalRegularCount} فرۆشتن {totalGiftCount > 0 ? `+ ${totalGiftCount} هەدیە` : ''})</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
              {/* Payment Mode Indicator */}
              <div className={`px-3 py-2 rounded-xl text-xs font-bold hidden sm:flex items-center gap-1.5 ${
                vanPaymentType === 'cash' ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-amber-100 text-amber-800 border border-amber-200'
              }`}>
                <span>شێواز:</span>
                <span>{vanPaymentType === 'cash' ? 'نەقد 💵' : 'قەرز 💳'}</span>
              </div>

              <button
                type="button"
                onClick={() => setCurrentView(activeActionMarket ? 'market_actions' : 'main')}
                className="px-3.5 py-2.5 sm:py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition"
              >
                پاشگەزبوونەوە
              </button>
              <button
                type="button"
                onClick={() => submitCashvanSale('with_receipt')}
                disabled={vanCart.length === 0 || isSubmittingVanSale}
                className="flex-1 md:flex-none px-4 sm:px-5 py-2.5 sm:py-3 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-xs sm:text-sm font-bold shadow-sm flex items-center justify-center gap-1.5 transition active:scale-95"
              >
                <Printer size={16} />
                <span>کاشکردن بە وەسڵ (بە فاتورە)</span>
              </button>
              <button
                type="button"
                onClick={() => submitCashvanSale('without_receipt')}
                disabled={vanCart.length === 0 || isSubmittingVanSale}
                className="flex-1 md:flex-none px-4 sm:px-5 py-2.5 sm:py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-xs sm:text-sm font-bold shadow-sm flex items-center justify-center gap-1.5 transition active:scale-95"
              >
                <CheckCircle2 size={16} />
                <span>کاشکردن بێ وەسڵ (بێ فاتورە)</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {activeMainTab === 'schedule' && (
        <>
          {(isWarehouseMode || role === 'warehouse' || role === 'admin') && (
            <div className="bg-white border-2 border-indigo-200 rounded-2xl p-4 sm:p-5 shadow-xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 bg-indigo-600 text-white rounded-2xl flex items-center justify-center shadow-xs shrink-0">
                  <User size={24} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm sm:text-base font-bold text-slate-800">
                      تۆمارکردنی تەڵەبییە لەژێر ناوی مەندووب
                    </h3>
                    <span className="bg-indigo-100 text-indigo-800 text-[11px] px-2.5 py-0.5 rounded-full font-bold border border-indigo-200">
                      کۆگا
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    مەندووبێک دیاری بکە بۆ ئەوەی خشتەی سەردان، وەسڵ و حساباتی داواکارییەکە لەسەر حسابی ئەو مەندووبە تۆمار بکرێت
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 min-w-[260px] sm:min-w-[320px]">
                <div className="w-full">
                  <label className="block text-[11px] font-bold text-indigo-900 mb-1">
                    هەڵبژاردنی مەندووب / کاشڤان:
                  </label>
                  <select
                    value={repName}
                    onChange={(e) => setRepName(e.target.value)}
                    className="w-full bg-slate-50 hover:bg-slate-100 border-2 border-indigo-300 text-slate-800 font-bold text-xs sm:text-sm py-2.5 px-3.5 rounded-xl outline-none focus:border-indigo-600 transition shadow-2xs cursor-pointer"
                  >
                    <option value="">-- مەندووب هەڵبژێرە --</option>
                    {reps.map((r) => (
                      <option key={r.id} value={r.name}>
                        {r.name} {r.isCashvan ? '(کاشڤان)' : '(مەندووب)'} {r.phone ? `(${r.phone})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          <MarketDailyScheduleCard
            role={role}
            activeRepName={repName}
            activeCashvanName={repName}
            onSelectForOrder={handleSelectMarketForOrder}
            onSelectForCashvan={handleSelectMarketForCashvan}
            onSelectForDebtPay={handleSelectMarketForDebtPay}
            onOpenMarketActions={handleOpenMarketActions}
            marketDebtMap={marketDebtMap}
            isRepAllowed={isRepAllowed}
            isCashvanAllowed={isCashvanAllowed}
          />
        </>
      )}

      {/* 3. BOTTOM SECTION: MY DAILY ACTIVITIES & HISTORY (FILTER BY DATE: TODAY, YESTERDAY, CUSTOM) */}
      {activeMainTab === 'info' && (
      <section className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-slate-100 pb-3">
          {/* Quick Date Filters */}
          <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1.5 rounded-xl border border-slate-200 text-xs">
            <button
              type="button"
              onClick={() => setDateFilter('today')}
              className={`px-3 py-1.5 rounded-lg font-bold transition ${
                dateFilter === 'today'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-slate-200'
              }`}
            >
              ئەمڕۆ
            </button>
            <button
              type="button"
              onClick={() => setDateFilter('yesterday')}
              className={`px-3 py-1.5 rounded-lg font-bold transition ${
                dateFilter === 'yesterday'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-slate-200'
              }`}
            >
              دوێنێ
            </button>
            <button
              type="button"
              onClick={() => setDateFilter('custom')}
              className={`px-3 py-1.5 rounded-lg font-bold transition ${
                dateFilter === 'custom'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-slate-200'
              }`}
            >
              دیاریکردنی بەروار
            </button>
            <button
              type="button"
              onClick={() => setDateFilter('all')}
              className={`px-3 py-1.5 rounded-lg font-bold transition ${
                dateFilter === 'all'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-slate-200'
              }`}
            >
              هەمووی
            </button>

            {dateFilter === 'custom' && (
              <input
                type="date"
                value={customDate}
                onChange={(e) => setCustomDate(e.target.value)}
                className="px-2.5 py-1 border border-slate-300 rounded-lg text-xs bg-white font-mono"
              />
            )}
          </div>

          {/* Print Button for Sales Information (80mm Thermal Printer) */}
          <button
            type="button"
            onClick={handlePrintSalesInfo}
            className="px-4 py-2 bg-gradient-to-r from-indigo-700 to-indigo-900 hover:from-indigo-800 hover:to-indigo-950 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-2 transition active:scale-95 border border-indigo-900/20"
            title="چاپکردنی زانیاری فرۆشەکان بە قیاسی ٨٠ملم بۆ چاپکەری گەرمی"
          >
            <Printer size={16} className="text-indigo-200" />
            <span>چاپکردنی زانیاری فرۆشەکان (٨٠مم)</span>
          </button>
        </div>

        {/* Activity Search & Quick Filter */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setActivityTypeFilter('all')}
              className={`px-3 py-1.5 rounded-lg font-bold transition border ${
                activityTypeFilter === 'all'
                  ? 'bg-slate-800 text-white border-slate-800'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              هەموو فرۆشەکان ({salesStats.totalSalesCount})
            </button>
            <button
              type="button"
              onClick={() => setActivityTypeFilter('order')}
              className={`px-3 py-1.5 rounded-lg font-bold transition border flex items-center gap-1.5 ${
                activityTypeFilter === 'order'
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-white text-indigo-700 border-slate-200 hover:bg-indigo-50'
              }`}
            >
              <ShoppingCart size={13} />
              <span>تەڵەبیە ({salesStats.orderCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setActivityTypeFilter('cashvan_sale')}
              className={`px-3 py-1.5 rounded-lg font-bold transition border flex items-center gap-1.5 ${
                activityTypeFilter === 'cashvan_sale'
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-white text-amber-800 border-slate-200 hover:bg-amber-50'
              }`}
            >
              <Truck size={13} />
              <span>کاشڤان ({salesStats.vanSaleCount})</span>
            </button>
          </div>

          <div className="relative w-full sm:w-64">
            <input
              type="text"
              placeholder="گەڕان لە وەصڵ و مارکێتەکاندا..."
              className="w-full pl-3 pr-8 py-1.5 border border-slate-200 rounded-xl text-xs outline-none bg-slate-50 focus:bg-white focus:border-indigo-500 transition"
              value={historySearchTerm}
              onChange={(e) => setHistorySearchTerm(e.target.value)}
            />
            <Search className="absolute right-2.5 top-2 text-slate-400" size={14} />
          </div>
        </div>

        {/* Daily Summary Cards: STRICTLY ONLY TWO CARDS (کۆی فرۆش بە کارتۆن & بڕی فرۆشتن بە پارە) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {/* Card 1: کۆی فرۆش بە کارتۆن */}
          <div className="p-4 sm:p-5 bg-indigo-50/70 border-2 border-indigo-200 rounded-2xl flex items-center justify-between shadow-2xs">
            <div className="space-y-1">
              <div className="text-xs text-indigo-800 font-bold flex items-center gap-1.5">
                <Package size={17} />
                <span>کۆی فرۆش بە کارتۆن</span>
              </div>
              <div className="text-2xl sm:text-3xl font-black text-indigo-950 font-mono" dir="ltr">
                {salesStats.totalCartons.toLocaleString()} <span className="text-sm font-bold text-indigo-700">کارتۆن</span>
              </div>
              {salesStats.totalPackets > 0 && (
                <div className="text-xs text-indigo-600 font-bold font-mono">
                  + {salesStats.totalPackets.toLocaleString()} پاکەت
                </div>
              )}
            </div>
            <div className="p-3 bg-indigo-600 text-white rounded-2xl shadow-xs shrink-0">
              <Package size={26} />
            </div>
          </div>

          {/* Card 2: بڕی فرۆشتن بە پارە */}
          <div className="p-4 sm:p-5 bg-emerald-50/70 border-2 border-emerald-200 rounded-2xl flex items-center justify-between shadow-2xs">
            <div className="space-y-1">
              <div className="text-xs text-emerald-800 font-bold flex items-center gap-1.5">
                <DollarSign size={17} />
                <span>بڕی فرۆشتن بە پارە</span>
              </div>
              <div className="text-2xl sm:text-3xl font-black text-emerald-950 font-mono" dir="ltr">
                {salesStats.totalSalesMoney.toLocaleString()} <span className="text-sm font-bold text-emerald-700">د.ع</span>
              </div>
              <div className="text-xs text-emerald-700 font-bold">
                لە کۆی {salesStats.totalSalesCount} وەسڵی فرۆشتن
              </div>
            </div>
            <div className="p-3 bg-emerald-600 text-white rounded-2xl shadow-xs shrink-0">
              <DollarSign size={26} />
            </div>
          </div>
        </div>

        {/* Activities List */}
        <div className="space-y-2.5 pt-2">
          {loading ? (
            <div className="text-center py-12 text-slate-400 text-xs">خەریکی هێنانە...</div>
          ) : filteredActivities.length === 0 ? (
            <div className="text-center py-12 text-slate-400 text-xs bg-slate-50 rounded-xl border border-slate-200">
              هیچ چالاکییەک لەم بەروارەدا تۆمار نەکراوە
            </div>
          ) : (
            filteredActivities.map((act) => {
              const isOrder = act.type === 'order';
              const isSale = act.type === 'cashvan_sale';
              const isDebtPay = act.type === 'debt_collection';

              return (
                <div
                  key={`${act.type}-${act.id}`}
                  className="p-3.5 bg-white border border-slate-200 hover:border-slate-300 rounded-xl shadow-2xs transition flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-3">
                    <div className={`p-2.5 rounded-xl shrink-0 ${
                      isOrder ? 'bg-indigo-100 text-indigo-700' :
                      isSale ? 'bg-amber-100 text-amber-800' :
                      'bg-emerald-100 text-emerald-700'
                    }`}>
                      {isOrder ? <ShoppingCart size={16} /> : isSale ? <Truck size={16} /> : <CreditCard size={16} />}
                    </div>

                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-xs text-slate-900">{act.marketName}</span>
                        {isSale && (act.rawSale?.withReceipt === false || act.rawSale?.receiptMode === 'without_receipt' || (!act.rawSale?.invoiceNo && !act.rawSale?.invoiceId)) ? (
                          <span className="font-bold text-slate-700 bg-slate-100 border border-slate-300 px-2 py-0.5 rounded-md text-[11px]">
                            بێ وەسڵ (بێ فاتورە)
                          </span>
                        ) : (
                          <span className="font-mono font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md text-xs" dir="ltr">
                            #{act.rawOrder?.invoiceId || act.rawOrder?.invoiceNo || act.rawSale?.invoiceNo || act.rawSale?.invoiceId || act.rawTransaction?.invoiceNo || act.id.slice(-6)}
                          </span>
                        )}
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          isOrder ? 'bg-indigo-50 text-indigo-700 border border-indigo-200' :
                          isSale ? 'bg-amber-50 text-amber-800 border border-amber-200' :
                          'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        }`}>
                          {isOrder ? 'تەڵەبییە' : isSale ? 'کاشڤان' : 'قەرزی وەرگیراو'}
                        </span>
                        {act.paymentType && (
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            act.paymentType === 'cash' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                          }`}>
                            {act.paymentType === 'cash' ? 'نەقد' : 'قەرز'}
                          </span>
                        )}
                        {isOrder && (act.rawOrder?.status === 'completed' || (act.rawOrder as any)?.acceptedByWarehouse) && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-300 flex items-center gap-1">
                            <CheckCircle2 size={11} className="text-emerald-600" />
                            وەرگیراوە لە کۆگا
                          </span>
                        )}
                      </div>

                      <div className="text-[11px] text-slate-500 mt-1 flex flex-wrap items-center gap-3">
                        <span>مەندووب: <strong>{act.repName}</strong></span>
                        <span>کات: <span dir="ltr" className="font-mono">{format(act.timestamp, 'yyyy/MM/dd - HH:mm')}</span></span>
                        {act.items && act.items.length > 0 && (
                          <span className="text-slate-600">
                            کاڵاکان: {act.items.map(i => `${i.name} (${i.quantity} ${i.unit || ''})`).join('، ')}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between md:justify-end gap-3 pt-2 md:pt-0 border-t md:border-t-0 border-slate-100">
                    <div className="text-left">
                      <div className="text-[10px] text-slate-400">بڕی پارە</div>
                      <div className="text-xs font-black font-mono text-slate-900" dir="ltr">
                        {(act.amount || 0).toLocaleString()} د.ع
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {isOrder && act.rawOrder && (
                        <>
                          <button
                            type="button"
                            onClick={() => printOrderReceipt(act.rawOrder!, act.rawOrder!.invoiceId || act.rawOrder!.invoiceNo || act.rawOrder!.id.slice(-6))}
                            className="p-1.5 bg-indigo-50 text-indigo-600 hover:bg-indigo-100 rounded-lg transition"
                            title="چاپکردنی وەسڵ"
                          >
                            <Printer size={15} />
                          </button>

                          {(role === 'admin' || role === 'warehouse' || isWarehouseMode || (act.rawOrder.status !== 'completed' && !(act.rawOrder as any).acceptedByWarehouse)) ? (
                            <>
                              <button
                                type="button"
                                onClick={() => handleStartEditOrder(act.rawOrder!)}
                                className="p-1.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 rounded-lg transition"
                                title="دەستکاریکردنی تەڵەبیە"
                              >
                                <Edit2 size={15} />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeletingOrder(act.rawOrder!)}
                                className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition"
                                title="سڕینەوە"
                              >
                                <Trash2 size={15} />
                              </button>
                            </>
                          ) : (
                            <span
                              className="px-2 py-1 bg-slate-100 text-slate-500 rounded-lg text-[10px] font-bold flex items-center gap-1 cursor-not-allowed select-none"
                              title="ئەم تەڵەبیەیە لەلایەن کۆگاوە وەرگیراوە و بارکراوە، تەنها لە کۆگاوە دەستکاری یان دەسڕدرێتەوە"
                            >
                              <Lock size={12} className="text-slate-400" />
                              <span>قوفڵە</span>
                            </span>
                          )}
                        </>
                      )}

                      {isSale && act.rawSale && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              const isWithout = act.rawSale!.withReceipt === false || act.rawSale!.receiptMode === 'without_receipt' || (!act.rawSale!.invoiceNo && !act.rawSale!.invoiceId);
                              printCashvanReceipt(act.rawSale!, isWithout ? 'بێ وەسڵ' : (act.rawSale!.invoiceNo || act.rawSale!.invoiceId || act.rawSale!.id.slice(-6)));
                            }}
                            className="p-1.5 bg-amber-50 text-amber-800 hover:bg-amber-100 rounded-lg transition"
                            title="چاپکردنی وەسڵ"
                          >
                            <Printer size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStartEditSale(act.rawSale!)}
                            className="p-1.5 bg-amber-50 text-amber-700 hover:bg-amber-100 rounded-lg transition"
                            title="دەستکاریکردنی فرۆشتنی کاشڤان"
                          >
                            <Edit2 size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingSale(act.rawSale!)}
                            className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition"
                            title="سڕینەوەی فرۆشتن"
                          >
                            <Trash2 size={15} />
                          </button>
                        </>
                      )}

                      {isDebtPay && act.rawTransaction && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              const tr = act.rawTransaction!;
                              const mName = (tr.relatedEntityId || (tr as any).marketName || act.marketName || '').trim();
                              let pDebt = (tr as any).previousDebt;
                              let rDebt = (tr as any).remainingDebt;

                              if (pDebt === undefined || pDebt === 0) {
                                const curMarketDebt = marketDebtMap.get(mName) || 0;
                                pDebt = curMarketDebt + (tr.amount || 0);
                                rDebt = curMarketDebt;
                              } else if (rDebt === undefined) {
                                rDebt = Math.max(0, pDebt - (tr.amount || 0));
                              }

                              printMarketDebtReceiptPopup({
                                marketName: mName,
                                amount: tr.amount || 0,
                                collectorName: tr.collectorName || tr.repName || repName || 'مەندووب / کاشڤان',
                                date: tr.date || Date.now(),
                                receiptNo: tr.invoiceNo,
                                notes: tr.description,
                                previousDebt: pDebt,
                                remainingDebt: rDebt,
                                isA4: isA4Mode
                              });
                            }}
                            className="p-1.5 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 rounded-lg transition"
                            title="چاپکردنی پسوڵەی واسڵکردن"
                          >
                            <Printer size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStartEditDebtColl(act.rawTransaction!)}
                            className="p-1.5 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg transition"
                            title="دەستکاریکردنی واسڵکردن"
                          >
                            <Edit2 size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingDebtColl(act.rawTransaction!)}
                            className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition"
                            title="سڕینەوەی واسڵکردن"
                          >
                            <Trash2 size={15} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
      )}

      {/* ========================================================
          MODAL: EDIT ORDER (دەستکاریکردنی تەڵەبیە)
      ======================================================== */}
      {editingOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-4xl overflow-hidden shadow-2xl border border-slate-200 max-h-[92vh] flex flex-col animate-in fade-in zoom-in-95">
            <div className="p-5 bg-gradient-to-r from-indigo-900 via-slate-900 to-indigo-950 text-white flex justify-between items-center">
              <div>
                <h3 className="text-base font-bold flex items-center gap-2">
                  <Edit2 size={18} className="text-indigo-400" />
                  دەستکاریکردنی تەڵەبیەی: {editOrderMarketName}
                </h3>
                <div className="text-xs text-slate-300 mt-1 flex items-center gap-3">
                  <span>مەندووب: <strong>{editOrderRepName || 'دیارینەکراو'}</strong></span>
                  {editingOrder.invoiceNo && (
                    <span className="font-mono bg-white/10 px-2 py-0.5 rounded">#{editingOrder.invoiceNo}</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="p-1.5 text-slate-400 hover:text-white rounded-xl bg-white/5 hover:bg-white/10 transition"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-5 flex-1 text-xs">
              {/* Market Name & Payment Type Controls */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">ناوی مارکێت / کڕیار:</label>
                  <input
                    type="text"
                    required
                    value={editOrderMarketName}
                    onChange={(e) => setEditOrderMarketName(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-bold text-xs outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">جۆری وەسڵ / پارەدان:</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setEditOrderPaymentType('debt')}
                      className={`py-2 px-3 rounded-xl font-bold transition flex items-center justify-center gap-1 ${
                        editOrderPaymentType === 'debt'
                          ? 'bg-rose-600 text-white shadow-xs'
                          : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-200'
                      }`}
                    >
                      <span>بە قەرز 💳</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditOrderPaymentType('cash')}
                      className={`py-2 px-3 rounded-xl font-bold transition flex items-center justify-center gap-1 ${
                        editOrderPaymentType === 'cash'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-200'
                      }`}
                    >
                      <span>بە نەقد (کاش) 💵</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Order Items Table */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white">
                <div className="p-3 bg-slate-100 border-b border-slate-200 flex justify-between items-center font-bold text-slate-700">
                  <span>کاڵاکانی ناو داواکاری ({editOrderItems.length})</span>
                  <span>کۆی عەدەد: {editOrderItems.reduce((s, i) => s + i.quantity, 0)}</span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 font-bold">
                      <tr>
                        <th className="p-2.5">#</th>
                        <th className="p-2.5 min-w-[140px]">ناوی کاڵا</th>
                        <th className="p-2.5 text-center">یەکە</th>
                        <th className="p-2.5 text-center min-w-[120px]">عەدەد</th>
                        <th className="p-2.5 text-center min-w-[90px]">هەدیە 🎁</th>
                        <th className="p-2.5 text-center min-w-[110px]">نرخی یەکە</th>
                        <th className="p-2.5 text-left min-w-[100px]">کۆی نرخ</th>
                        <th className="p-2.5 text-center">سڕینەوە</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {editOrderItems.map((item, idx) => (
                        <tr key={`${item.itemId}-${idx}`} className="hover:bg-slate-50/80">
                          <td className="p-2.5 text-slate-400 font-mono">{idx + 1}</td>
                          <td className="p-2.5 font-bold text-slate-800">{item.name}</td>
                          <td className="p-2.5 text-center">
                            <select
                              value={item.unit}
                              onChange={(e) => handleUpdateEditOrderItemUnit(idx, e.target.value as any)}
                              className="px-2 py-1 bg-slate-100 border border-slate-200 rounded-lg text-xs font-bold text-slate-700 outline-none"
                            >
                              <option value="carton">کارتۆن</option>
                              <option value="packet">پاکەت</option>
                            </select>
                          </td>
                          <td className="p-2.5 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleUpdateEditOrderItemQty(idx, -1)}
                                className="w-6 h-6 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md font-bold text-[11px] flex items-center justify-center"
                                title="-1"
                              >
                                -1
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUpdateEditOrderItemQty(idx, -0.5)}
                                className="px-1 h-6 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md font-bold text-[10px] flex items-center justify-center"
                                title="-0.5"
                              >
                                -½
                              </button>
                              <input
                                type="number"
                                step="any"
                                min="0"
                                value={item.quantity}
                                onChange={(e) => {
                                  const val = parseFloat(e.target.value);
                                  if (!isNaN(val)) {
                                    setEditOrderItems(prev => prev.map((it, i) => i === idx ? {
                                      ...it,
                                      quantity: Math.max(0, val),
                                      totalPrice: Math.max(0, val) * (it.price || 0)
                                    } : it));
                                  }
                                }}
                                className="w-12 text-center font-bold font-mono py-1 border border-slate-200 rounded-lg text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => handleUpdateEditOrderItemQty(idx, 0.5)}
                                className="px-1 h-6 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-md font-bold text-[10px] flex items-center justify-center"
                                title="+0.5"
                              >
                                +½
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUpdateEditOrderItemQty(idx, 1)}
                                className="w-6 h-6 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-md font-bold text-[11px] flex items-center justify-center"
                                title="+1"
                              >
                                +1
                              </button>
                            </div>
                          </td>
                          <td className="p-2.5 text-center">
                            <input
                              type="number"
                              step="any"
                              min="0"
                              value={item.giftQuantity || 0}
                              onChange={(e) => handleUpdateEditOrderItemGiftQty(idx, parseFloat(e.target.value) || 0)}
                              className="w-14 text-center font-bold font-mono py-1 border border-yellow-300 bg-yellow-50/50 rounded-lg text-xs"
                            />
                          </td>
                          <td className="p-2.5 text-center">
                            <input
                              type="number"
                              min="0"
                              value={item.price || 0}
                              onChange={(e) => handleUpdateEditOrderItemPrice(idx, parseFloat(e.target.value) || 0)}
                              className="w-24 text-center font-bold font-mono py-1 border border-slate-200 rounded-lg text-xs"
                              dir="ltr"
                            />
                          </td>
                          <td className="p-2.5 text-left font-mono font-bold text-emerald-700" dir="ltr">
                            {((item.quantity || 0) * (item.price || 0)).toLocaleString()} IQD
                          </td>
                          <td className="p-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemoveEditOrderItem(idx)}
                              className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition"
                              title="سڕینەوەی کاڵا لە داواکاری"
                            >
                              <Trash2 size={15} />
                            </button>
                          </td>
                        </tr>
                      ))}
                      {editOrderItems.length === 0 && (
                        <tr>
                          <td colSpan={8} className="p-8 text-center text-slate-400 font-bold">
                            هیچ کاڵایەک لەم داواکارییەدا نەماوە. تکایە لە خوارەوە کاڵا زیاد بکە.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Add Item From Catalog */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
                <h4 className="font-bold text-slate-800 flex items-center gap-2">
                  <Plus size={16} className="text-indigo-600" />
                  زیادکردنی کاڵای نوێ بۆ ئەم داواکارییە
                </h4>

                <div className="relative">
                  <Search className="absolute right-3 top-2.5 text-slate-400" size={16} />
                  <input
                    type="text"
                    placeholder="گەڕان بەپێی ناوی کاڵا..."
                    className="w-full pl-3 pr-9 py-2 border border-slate-200 rounded-xl bg-white outline-none text-xs"
                    value={editOrderSearchTerm}
                    onChange={(e) => setEditOrderSearchTerm(e.target.value)}
                  />
                </div>

                <div className="max-h-44 overflow-y-auto divide-y divide-slate-200 border border-slate-200 rounded-xl bg-white">
                  {items
                    .filter((item) => {
                      if (!editOrderSearchTerm.trim()) return true;
                      const term = editOrderSearchTerm.toLowerCase();
                      return (item.name || '').toLowerCase().includes(term);
                    })
                    .slice(0, 30)
                    .map((catItem) => {
                      const cPrice = catItem.cartonSellingPrice || catItem.sellingPrice || 0;
                      const pPrice = catItem.packetSellingPrice || catItem.sellingPrice || 0;
                      return (
                        <div
                          key={catItem.id}
                          className="p-2.5 flex items-center justify-between hover:bg-indigo-50/50 transition gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-bold text-slate-800 truncate">{catItem.name}</div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-2">
                              <span>کارتۆن: <strong className="font-mono text-emerald-700">{cPrice.toLocaleString()} IQD</strong></span>
                              <span>•</span>
                              <span>پاکەت: <strong className="font-mono text-emerald-700">{pPrice.toLocaleString()} IQD</strong></span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleAddItemToEditOrder(catItem)}
                            className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold text-xs flex items-center gap-1 transition shrink-0 active:scale-95 shadow-2xs"
                          >
                            <Plus size={14} />
                            <span>زیادکردن</span>
                          </button>
                        </div>
                      );
                    })}
                </div>
              </div>

              {/* Total Calculation summary */}
              <div className="bg-emerald-50 p-4 rounded-2xl border border-emerald-200 flex justify-between items-center text-sm font-bold">
                <span className="text-emerald-900">کۆی گشتی نوێکراوەی داواکاری:</span>
                <span className="text-emerald-700 font-mono text-lg font-black" dir="ltr">
                  {editOrderItems
                    .reduce((sum, it) => sum + (it.totalPrice || (it.quantity * (it.price || 0))), 0)
                    .toLocaleString()}{' '}
                  IQD
                </span>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end items-center gap-2">
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="px-5 py-2.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-xl text-xs font-bold transition"
              >
                پاشگەزبوونەوە
              </button>
              <button
                type="button"
                onClick={handleSaveEditedOrder}
                disabled={isEditProcessing || editOrderItems.length === 0}
                className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition active:scale-95"
              >
                <Check size={16} />
                <span>{isEditProcessing ? 'خەریکی پاشەکەوتکردنە...' : 'پاشەکەوتکردنی دەستکارییەکان'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Order Confirm Modal */}
      <ConfirmModal
        isOpen={!!deletingOrder}
        onClose={() => setDeletingOrder(null)}
        onConfirm={async () => {
          if (!deletingOrder) return;
          try {
            if (deletingOrder.items && (deletingOrder as any).stockDeducted !== false) {
              await restoreWarehouseStock(deletingOrder.items as any);
            }
            await updateDoc(doc(db, 'orders', deletingOrder.id), { status: 'deleted' });

            const invKey = deletingOrder.invoiceId || deletingOrder.invoiceNo || deletingOrder.id;
            const qTr = query(collection(db, 'transactions'), where('invoiceNo', '==', invKey));
            const snapTr = await getDocs(qTr);
            for (const d of snapTr.docs) {
              await deleteDoc(doc(db, 'transactions', d.id));
            }

            setDeletingOrder(null);
          } catch (e) {
            console.error(e);
          }
        }}
        title="سڕینەوەی داواکاری"
        message="ئایا دڵنیایت لە سڕینەوەی ئەم داواکارییە؟"
        details={deletingOrder ? [
          { label: 'مارکێت', value: deletingOrder.marketName || '-' },
          { label: 'کۆی گشتی', value: `${(deletingOrder.totalAmount || 0).toLocaleString()} د.ع` }
        ] : []}
      />

      {/* Delete Sale Confirm Modal */}
      <ConfirmModal
        isOpen={!!deletingSale}
        onClose={() => setDeletingSale(null)}
        onConfirm={handleConfirmDeleteSale}
        title="سڕینەوەی فرۆشتنی کاشڤان"
        message="ئایا دڵنیایت لە سڕینەوەی ئەم فرۆشتنەی کاشڤان لە سیستەمدا؟"
        details={deletingSale ? [
          { label: 'ژمارەی وەسڵ', value: (deletingSale.withReceipt === false || deletingSale.receiptMode === 'without_receipt' || (!deletingSale.invoiceNo && !deletingSale.invoiceId)) ? 'بێ وەسڵ (بێ فاتورە)' : (deletingSale.invoiceNo || deletingSale.invoiceId || '-') },
          { label: 'مارکێت', value: deletingSale.marketName || '-' },
          { label: 'کۆی گشتی', value: `${(deletingSale.totalAmount || 0).toLocaleString()} د.ع` },
          { label: 'شێوازی پارەدان', value: deletingSale.paymentType === 'cash' ? 'نەقد' : 'قەرز' }
        ] : []}
      />

      {/* Edit Sale Modal (Full Item Editing) */}
      {editingSale && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-4xl overflow-hidden shadow-2xl border border-slate-200 max-h-[92vh] flex flex-col animate-in fade-in zoom-in-95">
            <div className="p-5 bg-gradient-to-r from-amber-700 via-amber-800 to-amber-950 text-white flex justify-between items-center">
              <div>
                <h3 className="text-base font-bold flex items-center gap-2">
                  <Edit2 size={18} className="text-amber-300" />
                  دەستکاریکردنی فرۆشتنی کاشڤان: {editSaleMarketName}
                </h3>
                <div className="text-xs text-amber-200 mt-1 flex items-center gap-3">
                  <span>کاشڤان: <strong>{editingSale.cashvanName || repName}</strong></span>
                  {editSaleInvoiceNo && (
                    <span className="font-mono bg-white/10 px-2 py-0.5 rounded">#{editSaleInvoiceNo}</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingSale(null)}
                className="p-1.5 text-amber-200 hover:text-white rounded-xl bg-white/5 hover:bg-white/10 transition"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-5 flex-1 text-xs">
              {/* Market Name, Invoice No & Payment Type Controls */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">ناوی مارکێت / کڕیار:</label>
                  <input
                    type="text"
                    required
                    value={editSaleMarketName}
                    onChange={(e) => setEditSaleMarketName(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-bold text-xs outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">ژمارەی وەسڵ:</label>
                  <input
                    type="text"
                    value={editSaleInvoiceNo}
                    onChange={(e) => setEditSaleInvoiceNo(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-xs outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                    dir="ltr"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">شێوازی پارەدان:</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setEditSalePaymentType('cash')}
                      className={`py-2 px-3 rounded-xl font-bold transition flex items-center justify-center gap-1 ${
                        editSalePaymentType === 'cash'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      <span>نەقد 💵</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditSalePaymentType('debt')}
                      className={`py-2 px-3 rounded-xl font-bold transition flex items-center justify-center gap-1 ${
                        editSalePaymentType === 'debt'
                          ? 'bg-rose-600 text-white shadow-xs'
                          : 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      <span>قەرز 💳</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Items Table */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white">
                <div className="p-3 bg-slate-100 border-b border-slate-200 flex justify-between items-center font-bold text-slate-700">
                  <span>کاڵاکانی ناو وەسڵی فرۆشتن ({editSaleItems.length})</span>
                  <span>کۆی عەدەد: {editSaleItems.reduce((s, i) => s + (i.quantity || 0), 0)}</span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 font-bold">
                      <tr>
                        <th className="p-2.5">#</th>
                        <th className="p-2.5 min-w-[140px]">ناوی کاڵا</th>
                        <th className="p-2.5 text-center">یەکە</th>
                        <th className="p-2.5 text-center min-w-[120px]">عەدەد / بڕ</th>
                        <th className="p-2.5 text-center min-w-[80px]">هەدیە 🎁</th>
                        <th className="p-2.5 text-center min-w-[110px]">نرخی تاک</th>
                        <th className="p-2.5 text-left min-w-[100px]">کۆی نرخ</th>
                        <th className="p-2.5 text-center">سڕینەوە</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {editSaleItems.map((item, idx) => (
                        <tr key={`${item.itemId}-${idx}`} className="hover:bg-slate-50/80">
                          <td className="p-2.5 text-slate-400 font-mono">{idx + 1}</td>
                          <td className="p-2.5 font-bold text-slate-800">{item.name}</td>
                          <td className="p-2.5 text-center">
                            <select
                              value={item.unit || 'carton'}
                              onChange={(e) => handleUpdateEditSaleItemUnit(idx, e.target.value as any)}
                              className="px-2 py-1 bg-slate-100 border border-slate-200 rounded-lg text-xs font-bold text-slate-700 outline-none"
                            >
                              <option value="carton">کارتۆن</option>
                              <option value="packet">پاکەت</option>
                            </select>
                          </td>
                          <td className="p-2.5 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleUpdateEditSaleItemQty(idx, -1)}
                                className="w-6 h-6 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md font-bold text-[11px] flex items-center justify-center"
                                title="-1"
                              >
                                -1
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUpdateEditSaleItemQty(idx, -0.5)}
                                className="px-1 h-6 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md font-bold text-[10px] flex items-center justify-center"
                                title="-0.5"
                              >
                                -½
                              </button>
                              <input
                                type="number"
                                step="any"
                                min="0"
                                value={item.quantity}
                                onChange={(e) => handleUpdateEditSaleItemDirectQty(idx, parseFloat(e.target.value) || 0)}
                                className="w-12 text-center font-bold font-mono py-1 border border-slate-200 rounded-lg text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => handleUpdateEditSaleItemQty(idx, 0.5)}
                                className="px-1 h-6 bg-amber-50 hover:bg-amber-100 text-amber-700 rounded-md font-bold text-[10px] flex items-center justify-center"
                                title="+0.5"
                              >
                                +½
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUpdateEditSaleItemQty(idx, 1)}
                                className="w-6 h-6 bg-amber-50 hover:bg-amber-100 text-amber-700 rounded-md font-bold text-[11px] flex items-center justify-center"
                                title="+1"
                              >
                                +1
                              </button>
                            </div>
                          </td>
                          <td className="p-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleToggleEditSaleItemGift(idx)}
                              className={`px-2 py-1 rounded-md text-[11px] font-bold border transition ${
                                item.isGift
                                  ? 'bg-yellow-400 text-yellow-950 border-yellow-500 shadow-2xs'
                                  : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100'
                              }`}
                            >
                              {item.isGift ? '🎁 هەدیە' : 'ئاسایی'}
                            </button>
                          </td>
                          <td className="p-2.5 text-center">
                            <input
                              type="number"
                              min="0"
                              disabled={item.isGift}
                              value={item.isGift ? 0 : (item.price || 0)}
                              onChange={(e) => handleUpdateEditSaleItemPrice(idx, parseFloat(e.target.value) || 0)}
                              className="w-24 text-center font-bold font-mono py-1 border border-slate-200 rounded-lg text-xs disabled:opacity-50"
                              dir="ltr"
                            />
                          </td>
                          <td className="p-2.5 text-left font-mono font-bold text-amber-700" dir="ltr">
                            {(item.isGift ? 0 : ((item.quantity || 0) * (item.price || 0))).toLocaleString()} IQD
                          </td>
                          <td className="p-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemoveEditSaleItem(idx)}
                              className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition"
                              title="سڕینەوەی کاڵا لە وەسڵ"
                            >
                              <Trash2 size={15} />
                            </button>
                          </td>
                        </tr>
                      ))}
                      {editSaleItems.length === 0 && (
                        <tr>
                          <td colSpan={8} className="p-8 text-center text-slate-400 font-bold">
                            هیچ کاڵایەک لەم وەسڵەدا نەماوە. تکایە لە خوارەوە کاڵا زیاد بکە.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Add Item From Catalog */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
                <h4 className="font-bold text-slate-800 flex items-center gap-2">
                  <Plus size={16} className="text-amber-600" />
                  زیادکردنی کاڵای نوێ بۆ ئەم وەسڵەی فرۆشتن
                </h4>

                <div className="relative">
                  <Search className="absolute right-3 top-2.5 text-slate-400" size={16} />
                  <input
                    type="text"
                    placeholder="گەڕان بەپێی ناوی کاڵا..."
                    className="w-full pl-3 pr-9 py-2 border border-slate-200 rounded-xl bg-white outline-none text-xs"
                    value={editSaleSearchTerm}
                    onChange={(e) => setEditSaleSearchTerm(e.target.value)}
                  />
                </div>

                <div className="max-h-48 overflow-y-auto divide-y divide-slate-200 border border-slate-200 rounded-xl bg-white">
                  {items
                    .filter((item) => {
                      if (!editSaleSearchTerm.trim()) return true;
                      const term = editSaleSearchTerm.toLowerCase();
                      return (item.name || '').toLowerCase().includes(term);
                    })
                    .slice(0, 30)
                    .map((catItem) => {
                      const cPrice = catItem.cartonSellingPrice || catItem.sellingPrice || 0;
                      const pPrice = catItem.packetSellingPrice || catItem.sellingPrice || 0;
                      const { vanStock, maxAllowed } = getAvailableStockForEditSaleItem(catItem.id, catItem.name);
                      const existingInCart = editSaleItems.find(p => p.itemId === catItem.id || p.name === catItem.name);
                      const curAdded = existingInCart ? (existingInCart.quantity || 0) : 0;
                      const canAdd = maxAllowed > curAdded;

                      return (
                        <div
                          key={catItem.id}
                          className="p-2.5 flex items-center justify-between hover:bg-amber-50/50 transition gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-bold text-slate-800 truncate flex items-center gap-2">
                              <span>{catItem.name}</span>
                              {vanStock > 0 ? (
                                <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                                  مەوجودی ڤان: {vanStock}
                                </span>
                              ) : (
                                <span className="text-[10px] font-bold text-rose-600 bg-rose-50 px-2 py-0.5 rounded-md border border-rose-200">
                                  لەناو ڤان نییە (٠)
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-0.5">
                              <span>کارتۆن: <strong className="font-mono text-emerald-700">{cPrice.toLocaleString()} IQD</strong></span>
                              <span>•</span>
                              <span>پاکەت: <strong className="font-mono text-emerald-700">{pPrice.toLocaleString()} IQD</strong></span>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={!canAdd}
                            onClick={() => handleAddItemToEditSale(catItem)}
                            className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white rounded-lg font-bold text-xs flex items-center gap-1 transition shrink-0 active:scale-95 shadow-2xs"
                          >
                            <Plus size={14} />
                            <span>{canAdd ? 'زیادکردن' : 'لە ڤان نییە'}</span>
                          </button>
                        </div>
                      );
                    })}
                </div>
              </div>

              {/* Total Calculation summary */}
              <div className="bg-amber-50 p-4 rounded-2xl border border-amber-200 flex justify-between items-center text-sm font-bold">
                <span className="text-amber-900">کۆی گشتی نوێکراوەی وەسڵی فرۆشتن:</span>
                <span className="text-amber-800 font-mono text-lg font-black" dir="ltr">
                  {editSaleItems
                    .reduce((sum, it) => sum + (it.isGift ? 0 : ((it.quantity || 0) * (it.price || 0))), 0)
                    .toLocaleString()}{' '}
                  IQD
                </span>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end items-center gap-2">
              <button
                type="button"
                onClick={() => setEditingSale(null)}
                className="px-5 py-2.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-xl text-xs font-bold transition"
              >
                پاشگەزبوونەوە
              </button>
              <button
                type="button"
                onClick={() => handleSaveEditSale()}
                disabled={isEditSaleProcessing || editSaleItems.length === 0}
                className="px-6 py-2.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition active:scale-95"
              >
                <Check size={16} />
                <span>{isEditSaleProcessing ? 'خەریکی پاشەکەوتکردنە...' : 'پاشەکەوتکردنی دەستکارییەکان'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Debt Collection Confirm Modal */}
      <ConfirmModal
        isOpen={!!deletingDebtColl}
        onClose={() => setDeletingDebtColl(null)}
        onConfirm={handleConfirmDeleteDebtColl}
        title="سڕینەوەی واسڵکردنی قەرز"
        message="ئایا دڵنیایت لە سڕینەوەی ئەم واسڵکردنە؟"
        details={deletingDebtColl ? [
          { label: 'مارکێت', value: deletingDebtColl.relatedEntityId || '-' },
          { label: 'بڕی پارە', value: `${(deletingDebtColl.amount || 0).toLocaleString()} د.ع` },
          { label: 'ژمارەی وەسڵ', value: deletingDebtColl.invoiceNo || '-' }
        ] : []}
      />

      {/* Edit Debt Collection Modal */}
      {editingDebtColl && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="bg-gradient-to-r from-emerald-600 to-emerald-700 px-6 py-4 flex items-center justify-between text-white">
              <div className="flex items-center gap-2">
                <Edit2 size={20} />
                <h3 className="font-bold text-lg">دەستکاریکردنی واسڵکردنی پارە</h3>
              </div>
              <button
                onClick={() => setEditingDebtColl(null)}
                className="text-white/80 hover:text-white transition p-1 hover:bg-white/10 rounded-lg"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveEditDebtColl} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">مارکێت / کڕیار</label>
                <input
                  type="text"
                  disabled
                  value={editingDebtColl.relatedEntityId || '-'}
                  className="w-full px-3 py-2 bg-slate-100 border border-slate-200 rounded-xl text-sm font-bold text-slate-500 cursor-not-allowed"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">بڕی پارەی واسڵکراو (د.ع)</label>
                <input
                  type="number"
                  required
                  min="0"
                  step="any"
                  value={editDebtCollAmount}
                  onChange={(e) => setEditDebtCollAmount(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none text-sm font-bold font-mono"
                  dir="ltr"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">تێبینی</label>
                <textarea
                  rows={2}
                  value={editDebtCollNotes}
                  onChange={(e) => setEditDebtCollNotes(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none text-sm"
                />
              </div>

              <div className="flex gap-3 pt-3">
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-md shadow-emerald-600/20 transition active:scale-[0.98]"
                >
                  پاشەکەوتکردنی گۆڕانکاری
                </button>
                <button
                  type="button"
                  onClick={() => setEditingDebtColl(null)}
                  className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl transition"
                >
                  پاشگەزبوونەوە
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Simple Market Debt Payment Modal for Rep / Staff */}
      <SimpleMarketDebtPayModal
        isOpen={isSimpleDebtModalOpen}
        onClose={() => {
          setIsSimpleDebtModalOpen(false);
          setDebtTargetMarket('');
          setDebtTargetMarketObj(null);
          setDebtTargetAmount(0);
        }}
        marketName={debtTargetMarket}
        market={debtTargetMarketObj}
        currentDebt={debtTargetAmount || (marketDebtMap.get(debtTargetMarket) || 0)}
        collectorName={repName || (role === 'sales_rep' ? 'مەندووب' : 'کارمەند')}
        repId={getStoredSession()?.repId || getStoredSession()?.id || repName || ''}
      />
    </div>
  );
}
