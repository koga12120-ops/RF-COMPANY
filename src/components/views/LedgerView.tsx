import React, { useState, useEffect, useMemo } from 'react';
import { collection, addDoc, onSnapshot, query, orderBy, deleteDoc, doc, getDoc, getDocs, where, updateDoc } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { handleFirestoreError, OperationType } from '../../lib/firestoreErrors';
import { Transaction } from '../../types';
import { format, startOfDay, endOfDay, startOfWeek, endOfWeek, startOfMonth, endOfMonth, isWithinInterval } from 'date-fns';
import { 
  Plus, TrendingUp, TrendingDown, DollarSign, Trash2, Calendar, Archive, Clock, 
  ShoppingBag, Printer, FileText, PackagePlus, PackageMinus, Receipt, Building2, 
  Store, CreditCard, Edit2, X, Search, CheckCircle, Tag, Wallet, Sparkles,
  ChevronDown, ChevronUp, Layers, Boxes, Gift
} from 'lucide-react';
import ConfirmModal from '../common/ConfirmModal';
import { printStatementPopup, renderReceiptHeaderHtml, printExpenseVoucherPopup, printExpensesListReportPopup, printHtml } from '../../lib/statementPrinter';
import { getCompanySettings } from '../../lib/companySettings';
import { normalizeKurdishArabicText } from '../../lib/similaritySearch';
import { restoreWarehouseStock, restoreCashvanSaleInventory, deleteCashvanSaleTransactions } from '../../lib/invoiceSync';

export const PRESET_EXPENSE_CATEGORIES = [
  'بەنزین و سووتەمەنی',
  'خواردن و میوانداری',
  'کرێی شوێن و کۆگا',
  'چاککردنەوە و سێرڤیس',
  'مووچە و دەستکەوت',
  'پێداویستی و پاککەرەوە',
  'گواستنەوە و بارکردن',
  'جۆراوجۆر'
];

export default function LedgerView() {
  const [activeTab, setActiveTab] = useState<'current' | 'expenses' | 'archive'>('current');
  const [timeFilter, setTimeFilter] = useState<'all' | 'day' | 'week' | 'month'>('all');
  
  const [archiveYear, setArchiveYear] = useState(new Date().getFullYear().toString());
  const [archiveMonth, setArchiveMonth] = useState((new Date().getMonth() + 1).toString());
  const [archiveDay, setArchiveDay] = useState('all');

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [cashvanSales, setCashvanSales] = useState<any[]>([]);
  const [cashvanReturns, setCashvanReturns] = useState<any[]>([]);
  const [deletingDeal, setDeletingDeal] = useState<any | null>(null);
  const [editingDeal, setEditingDeal] = useState<any | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editEntityName, setEditEntityName] = useState('');
  const [editInvoiceNo, setEditInvoiceNo] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editReceivedBy, setEditReceivedBy] = useState('');
  
  const [loading, setLoading] = useState(true);
  
  // Expenses Tab specific state
  const [expenseFilterTime, setExpenseFilterTime] = useState<'day' | 'week' | 'month' | 'custom' | 'all'>('day');
  const [expenseCustomDate, setExpenseCustomDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [expenseSearch, setExpenseSearch] = useState('');

  // Expense entry form state
  const [expenseAmount, setExpenseAmount] = useState('');
  const [expenseDescription, setExpenseDescription] = useState('');
  const [expenseDate, setExpenseDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [isSubmittingExpense, setIsSubmittingExpense] = useState(false);
  const [expenseSuccessMsg, setExpenseSuccessMsg] = useState('');

  const [dealFilterType, setDealFilterType] = useState<'all' | 'cash' | 'debt' | 'company' | 'market' | 'warehouse' | 'expense' | 'cashvan_return'>('all');
  const [dealFilterName, setDealFilterName] = useState('all');
  const [dealFilterRep, setDealFilterRep] = useState('all');
  const [searchDealTerm, setSearchDealTerm] = useState('');

  // Mode: 'grouped' (بەپێی وەسڵ) or 'single' (مامەڵە بە مامەڵە)
  const [displayMode, setDisplayMode] = useState<'grouped' | 'single'>('grouped');
  const [expandedInvoices, setExpandedInvoices] = useState<Record<string, boolean>>({});

  const toggleInvoiceExpand = (groupKey: string) => {
    setExpandedInvoices(prev => ({ ...prev, [groupKey]: !prev[groupKey] }));
  };

  useEffect(() => {
    const qTrans = query(collection(db, 'transactions'), orderBy('date', 'desc'));
    const unsubTrans = onSnapshot(
      qTrans,
      (snapshot) => {
        const transData: Transaction[] = [];
        snapshot.forEach((doc) => {
          transData.push({ id: doc.id, ...doc.data() } as Transaction);
        });
        setTransactions(transData);
        setLoading(false);
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'transactions');
      }
    );
    
    const unsubOrders = onSnapshot(
      collection(db, 'orders'),
      (snapshot) => {
        const ords: any[] = [];
        snapshot.forEach(doc => {
          ords.push({ id: doc.id, ...doc.data() });
        });
        setOrders(ords);
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'orders');
      }
    );
    
    const unsubCashvan = onSnapshot(
      collection(db, 'cashvan_sales'),
      (snapshot) => {
        const cvs: any[] = [];
        snapshot.forEach(doc => {
          cvs.push({ id: doc.id, ...doc.data() });
        });
        setCashvanSales(cvs);
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'cashvan_sales');
      }
    );

    const unsubReturns = onSnapshot(
      collection(db, 'cashvan_returns'),
      (snapshot) => {
        const rets: any[] = [];
        snapshot.forEach(doc => {
          rets.push({ id: doc.id, ...doc.data() });
        });
        setCashvanReturns(rets);
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'cashvan_returns');
      }
    );

    return () => {
      unsubTrans();
      unsubOrders();
      unsubCashvan();
      unsubReturns();
    };
  }, []);

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(expenseAmount);
    if (!expenseAmount || isNaN(num) || num <= 0) {
      alert('تکایە بڕێکی دروست بۆ خەرجی بنووسە');
      return;
    }
    if (!expenseDescription.trim()) {
      alert('تکایە هۆکاری خەرجی بنووسە');
      return;
    }

    try {
      setIsSubmittingExpense(true);
      let targetTimestamp = Date.now();
      if (expenseDate) {
        const [y, m, d] = expenseDate.split('-').map(Number);
        const now = new Date();
        const customD = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds());
        targetTimestamp = customD.getTime();
      }

      await addDoc(collection(db, 'transactions'), {
        type: 'expense',
        amount: num,
        description: expenseDescription.trim(),
        date: targetTimestamp,
        createdAt: Date.now()
      });

      setExpenseAmount('');
      setExpenseDescription('');
      setExpenseSuccessMsg('خەرجییەکە بە سەرکەوتوویی تۆمارکرا و یەکسەر چووە نێو دەفتەری سەرەکی');
      setTimeout(() => setExpenseSuccessMsg(''), 4000);
    } catch (error: any) {
      console.error(error);
      alert('هەڵەیەک ڕوویدا لە کاتی تۆمارکردنی خەرجی: ' + error.message);
    } finally {
      setIsSubmittingExpense(false);
    }
  };

  const expenseTransactions = useMemo(() => {
    return transactions.filter(t => t.type === 'expense');
  }, [transactions]);

  const filteredExpenses = useMemo(() => {
    const now = new Date();
    let list = expenseTransactions;

    if (expenseFilterTime === 'day') {
      const start = startOfDay(now).getTime();
      const end = endOfDay(now).getTime();
      list = list.filter(t => t.date >= start && t.date <= end);
    } else if (expenseFilterTime === 'week') {
      const start = startOfWeek(now, { weekStartsOn: 6 }).getTime();
      const end = endOfWeek(now, { weekStartsOn: 6 }).getTime();
      list = list.filter(t => t.date >= start && t.date <= end);
    } else if (expenseFilterTime === 'month') {
      const start = startOfMonth(now).getTime();
      const end = endOfMonth(now).getTime();
      list = list.filter(t => t.date >= start && t.date <= end);
    } else if (expenseFilterTime === 'custom' && expenseCustomDate) {
      const targetDate = new Date(expenseCustomDate);
      const start = startOfDay(targetDate).getTime();
      const end = endOfDay(targetDate).getTime();
      list = list.filter(t => t.date >= start && t.date <= end);
    }

    if (expenseSearch.trim()) {
      const q = expenseSearch.trim().toLowerCase();
      list = list.filter(t => 
        (t.description && t.description.toLowerCase().includes(q)) ||
        (t.amount && t.amount.toString().includes(q))
      );
    }

    return list.sort((a, b) => b.date - a.date);
  }, [expenseTransactions, expenseFilterTime, expenseCustomDate, expenseSearch]);

  const totalFilteredExpenseAmount = useMemo(() => {
    return filteredExpenses.reduce((sum, item) => sum + (item.amount || 0), 0);
  }, [filteredExpenses]);

  const expensePeriodLabel = useMemo(() => {
    if (expenseFilterTime === 'day') return `ئەمڕۆ (${format(new Date(), 'yyyy/MM/dd')})`;
    if (expenseFilterTime === 'week') return 'ئەم هەفتەیە';
    if (expenseFilterTime === 'month') return `ئەم مانگە (${format(new Date(), 'yyyy/MM')})`;
    if (expenseFilterTime === 'custom') return `بەرواری ${expenseCustomDate}`;
    return 'هەموو کاتەکان';
  }, [expenseFilterTime, expenseCustomDate]);

  const filteredData = useMemo(() => {
    const now = new Date();
    let start: Date;
    let end: Date;
    let isAll = false;

    if (activeTab === 'current' || activeTab === 'expenses') {
      if (timeFilter === 'all') {
        isAll = true;
      } else if (timeFilter === 'day') {
        start = startOfDay(now);
        end = endOfDay(now);
      } else if (timeFilter === 'week') {
        start = startOfWeek(now, { weekStartsOn: 6 });
        end = endOfWeek(now, { weekStartsOn: 6 });
      } else {
        start = startOfMonth(now);
        end = endOfMonth(now);
      }
    } else {
      const y = parseInt(archiveYear);
      const m = parseInt(archiveMonth) - 1;
      if (archiveDay === 'all') {
        start = startOfMonth(new Date(y, m, 1));
        end = endOfMonth(new Date(y, m, 1));
      } else {
        const d = parseInt(archiveDay);
        start = startOfDay(new Date(y, m, d));
        end = endOfDay(new Date(y, m, d));
      }
    }

    const t = transactions.filter(tr => isAll ? true : isWithinInterval(tr.date, { start: start!, end: end! }));
    const o = orders.filter(ord => (ord.status === 'completed' || ord.status === 'deleted') && (isAll ? true : isWithinInterval(ord.timestamp, { start: start!, end: end! })));
    const c = cashvanSales.filter(cv => (cv.status === 'accounted' || cv.status === 'deleted') && (isAll ? true : isWithinInterval(cv.date || cv.timestamp, { start: start!, end: end! })));
    const r = cashvanReturns.filter(ret => isAll ? true : isWithinInterval(ret.date || Date.now(), { start: start!, end: end! }));

    return { t, o, c, r };
  }, [activeTab, timeFilter, archiveYear, archiveMonth, archiveDay, transactions, orders, cashvanSales, cashvanReturns]);

  const { t: fTrans, o: fOrders, c: fCashvan, r: fCashvanReturns } = filteredData;

  const getItemGiftCount = (item: any): number => {
    if (!item) return 0;
    const qty = Number(item.quantity) || 0;
    const explicitGift = Number(item.giftQuantity ?? item.giftQty ?? 0) || 0;
    const isGiftLine = Boolean(
      item.isGift ||
      (item.name && String(item.name).includes('(هەدیە)')) ||
      Number(item.price) === 0
    );
    if (isGiftLine) {
      return qty > 0 ? qty : explicitGift;
    }
    return explicitGift;
  };

  const extractGiftDetails = (itemList: any[] | undefined) => {
    const gifts: { name: string; quantity: number; unit?: string }[] = [];
    (itemList || []).forEach(it => {
      const count = getItemGiftCount(it);
      if (count > 0) {
        gifts.push({
          name: String(it.name || '').replace(' (هەدیە)', '').trim(),
          quantity: count,
          unit: it.unit
        });
      }
    });
    return gifts;
  };

  const deals = useMemo(() => {
    let list: any[] = [];
    const seenInvoices = new Set<string>();
    const seenSaleIds = new Set<string>();

    // 1. Orders (Rep sales)
    fOrders.forEach(o => {
      const inv = o.invoiceId || o.invoiceNo;
      const invKey = inv ? String(inv).trim() : null;
      if (invKey) seenInvoices.add(invKey);

      const gifts = extractGiftDetails(o.items);
      const giftCount = gifts.reduce((acc, g) => acc + g.quantity, 0);
      const isDebt = o.paymentStatus === 'debt' || o.paymentType === 'debt' || o.paymentMethod === 'debt' || (o.type && String(o.type).includes('debt'));
      list.push({
        id: o.id,
        sourceCollection: 'orders',
        rawItem: o,
        type: isDebt ? 'قەرز' : 'نەقد',
        dealCategory: isDebt ? 'debt' : 'cash',
        channel: 'مەندووب',
        entityType: 'market',
        entityName: o.marketName || 'مارکێت',
        personName: o.repName || 'مەندووب',
        amount: o.totalAmount || 0,
        date: o.timestamp,
        invoiceNumber: inv ? `#${inv}` : ('ORD-' + o.id.slice(-4).toUpperCase()),
        invoiceNo: inv,
        isDeleted: o.status === 'deleted',
        deletedBy: o.deletedBy || '',
        gifts,
        giftCount
      });
    });

    // 2. Cashvan Sales
    fCashvan.forEach(c => {
      const inv = c.invoiceNo || c.invoiceId;
      const invKey = inv ? String(inv).trim() : null;
      if (invKey && seenInvoices.has(invKey)) return;
      if (invKey) seenInvoices.add(invKey);
      seenSaleIds.add(c.id);

      const gifts = extractGiftDetails(c.items);
      const giftCount = gifts.reduce((acc, g) => acc + g.quantity, 0);
      const isWithoutReceipt = c.withReceipt === false || c.receiptMode === 'without_receipt' || (!c.invoiceNo && !c.invoiceId);
      const isDebt = c.paymentType === 'debt' || c.paymentStatus === 'debt' || c.paymentMethod === 'debt' || (c.type && String(c.type).includes('debt'));
      list.push({
        id: c.id,
        sourceCollection: 'cashvan_sales',
        rawItem: c,
        type: isDebt ? 'قەرز' : 'نەقد',
        dealCategory: isDebt ? 'debt' : 'cash',
        channel: 'کاشڤان',
        entityType: 'market',
        entityName: c.marketName || 'مارکێت',
        personName: c.cashvanName || 'کاشڤان',
        amount: c.totalAmount || 0,
        date: c.date || c.timestamp,
        invoiceNumber: inv ? `#${inv}` : (isWithoutReceipt ? 'بێ وەسڵ (بێ فاتورە)' : ('CASH-' + c.id.slice(-4).toUpperCase())),
        invoiceNo: inv,
        isDeleted: c.status === 'deleted',
        deletedBy: c.deletedBy || '',
        gifts,
        giftCount
      });
    });

    // 3. Transactions (Standalone transactions, expenses, company transactions)
    fTrans.forEach(t => {
      const inv = t.invoiceNo;
      const invKey = inv ? String(inv).trim() : null;
      const linkedSaleId = (t as any).saleId;

      if (linkedSaleId && seenSaleIds.has(linkedSaleId)) {
        return; // Skip duplicate transaction for an already processed Cashvan sale (including without-receipt sales)
      }

      // Only deduplicate market sales that were already added by orders or cashvan_sales
      const isMarketSaleTr = ['market_cash', 'market_debt', 'cash_sale', 'cash_in', 'debt', 'cash'].includes(t.type);
      if (isMarketSaleTr && invKey && seenInvoices.has(invKey)) {
        return; // Skip duplicate transaction for an already processed invoice
      }
      if (isMarketSaleTr && invKey) {
        seenInvoices.add(invKey);
      }

      const isExp = t.type === 'expense';
      const isCashvanReturn = t.type === 'cashvan_return';
      const isCompany = ['company_paid_debt', 'company_cash', 'company_debt'].includes(t.type);
      const isDebt = t.type === 'debt' || t.type === 'market_debt' || (t as any).paymentType === 'debt' || (t as any).paymentStatus === 'debt';

      let displayType = 'نەقد';
      let dealCategory = 'cash';
      if (isExp) {
        displayType = 'خەرجی';
        dealCategory = 'expense';
      } else if (isCashvanReturn) {
        displayType = 'گەڕاوەی کاشڤان';
        dealCategory = 'cashvan_return';
        if (invKey) seenInvoices.add(invKey);
      } else if (isCompany) {
        if (t.type === 'company_paid_debt') displayType = 'دانەوەی کۆمپانیا';
        else if (t.type === 'company_debt') displayType = 'قەرزی کۆمپانیا';
        else displayType = 'نەقدی کۆمپانیا';
        dealCategory = 'company';
      } else if (isDebt) {
        displayType = 'قەرز';
        dealCategory = 'debt';
      } else {
        displayType = 'نەقد';
        dealCategory = 'cash';
      }

      list.push({
        id: t.id,
        sourceCollection: 'transactions',
        rawItem: t,
        type: displayType,
        dealCategory: dealCategory,
        channel: (isCashvanReturn || t.cashvanName) ? 'کاشڤان' : ((t as any).repName ? 'مەندووب' : 'سەرەکی'),
        entityType: isExp ? 'expense' : (isCashvanReturn ? 'cashvan_return' : (isCompany ? 'company' : 'market')),
        entityName: isExp ? (t.description || t.category || 'خەرجی') : (t.relatedEntityId || t.cashvanName || t.description || 'مارکێت'),
        personName: isExp 
          ? (t.receivedBy || 'بەڕێوەبەر') 
          : (isCashvanReturn ? (t.receivedBy || 'بەڕێوەبەر') : (t.cashvanName || (t as any).repName || (isCompany ? 'کۆمپانیا' : 'بەڕێوەبەر'))),
        amount: t.amount || 0,
        date: t.date,
        invoiceNumber: t.invoiceNo ? `#${t.invoiceNo}` : (isExp ? `EXP-${t.id.slice(-4).toUpperCase()}` : (isCashvanReturn ? `RET-${t.id.slice(-4).toUpperCase()}` : ((isCompany ? 'COMP-' : 'TRN-') + t.id.slice(-4).toUpperCase()))),
        invoiceNo: t.invoiceNo,
        isDeleted: false,
        deletedBy: ''
      });
    });

    // 4. Historical Cashvan Returns (if not already present via transactions)
    fCashvanReturns.forEach(ret => {
      const retNo = ret.returnNo ? String(ret.returnNo).trim() : '';
      if (retNo && seenInvoices.has(retNo)) return;
      if (retNo) seenInvoices.add(retNo);

      const itemsSummary = (ret.items || [])
        .map((it: any) => `${it.name} (${it.quantity} ${it.unit === 'packet' ? 'پاکەت' : 'کارتۆن'})`)
        .join('، ');

      list.push({
        id: ret.id,
        sourceCollection: 'cashvan_returns',
        rawItem: {
          ...ret,
          description: `گەڕاندنەوەی کاڵا لە کاشڤانەوە بۆ کۆگا: ${itemsSummary}${ret.notes ? ` | تێبینی: ${ret.notes}` : ''}`
        },
        type: 'گەڕاوەی کاشڤان',
        dealCategory: 'cashvan_return',
        channel: 'کاشڤان',
        entityType: 'cashvan_return',
        entityName: ret.cashvanName || 'کاشڤان',
        personName: ret.receivedBy || 'بەڕێوەبەر',
        amount: ret.totalValue || 0,
        date: ret.date || Date.now(),
        invoiceNumber: retNo ? `#${retNo}` : (`RET-${ret.id.slice(-4).toUpperCase()}`),
        invoiceNo: retNo || undefined,
        isDeleted: false,
        deletedBy: ''
      });
    });
    
    // Filtering
    if (dealFilterType !== 'all') {
      if (dealFilterType === 'cash') {
        list = list.filter(d => d.dealCategory === 'cash' || d.type === 'نەقد');
      } else if (dealFilterType === 'debt') {
        list = list.filter(d => d.dealCategory === 'debt' || d.type === 'قەرز');
      } else if (dealFilterType === 'expense') {
        list = list.filter(d => d.entityType === 'expense' || d.dealCategory === 'expense');
      } else if (dealFilterType === 'cashvan_return') {
        list = list.filter(d => d.dealCategory === 'cashvan_return' || d.entityType === 'cashvan_return');
      } else if (dealFilterType === 'company') {
        list = list.filter(d => d.entityType === 'company' || d.dealCategory === 'company');
      } else if (dealFilterType === 'market') {
        list = list.filter(d => d.entityType === 'market');
      }
    }
    
    if (dealFilterName !== 'all' && dealFilterName.trim() !== '') {
       list = list.filter(d => d.entityName?.includes(dealFilterName));
    }

    if (dealFilterRep !== 'all' && dealFilterRep.trim() !== '') {
       list = list.filter(d => d.personName === dealFilterRep || d.entityName === dealFilterRep);
    }

    // Text search filter (ناوی کاڵا، وەسڵ، کۆمپانیا یان مارکێت)
    if (searchDealTerm.trim()) {
      const q = normalizeKurdishArabicText(searchDealTerm.trim().toLowerCase());
      list = list.filter(d => {
        const ent = normalizeKurdishArabicText(d.entityName || '').toLowerCase();
        const desc = normalizeKurdishArabicText(d.rawItem?.description || d.rawItem?.notes || '').toLowerCase();
        const inv = normalizeKurdishArabicText(d.invoiceNumber || '').toLowerCase();
        const person = normalizeKurdishArabicText(d.personName || '').toLowerCase();
        return ent.includes(q) || desc.includes(q) || inv.includes(q) || person.includes(q);
      });
    }

    list.sort((a, b) => b.date - a.date);
    return list;
  }, [fTrans, fOrders, fCashvan, fCashvanReturns, dealFilterType, dealFilterName, dealFilterRep, searchDealTerm]);

  const dealsTotalAmount = useMemo(() => {
    return deals
      .filter(d => !d.isDeleted && (dealFilterType === 'cashvan_return' || d.dealCategory !== 'cashvan_return'))
      .reduce((acc, d) => acc + (d.amount || 0), 0);
  }, [deals, dealFilterType]);

  // Group deals by invoice number so multiple items in the same invoice are cleanly unified
  const invoiceGroups = useMemo(() => {
    const map = new Map<string, {
      groupKey: string;
      invoiceNo: string;
      invoiceNumber: string;
      entityName: string;
      personName: string;
      channel: string;
      type: string;
      dealCategory: string;
      entityType: string;
      date: number;
      totalAmount: number;
      itemsCount: number;
      giftCount: number;
      gifts: { name: string; quantity: number; unit?: string }[];
      isDeleted: boolean;
      deletedBy: string;
      items: any[];
    }>();

    deals.forEach((d) => {
      const rawInv = d.invoiceNo ? String(d.invoiceNo).trim() : '';
      const rawEntity = d.entityName ? String(d.entityName).trim() : '';
      
      const isWithoutReceipt = d.rawItem?.withReceipt === false || d.rawItem?.receiptMode === 'without_receipt' || d.invoiceNumber?.startsWith('بێ وەسڵ');
      let key: string;
      if (isWithoutReceipt) {
        key = `DEAL_${d.id}`;
      } else if (rawInv) {
        key = `INV_${rawInv}__${rawEntity}`;
      } else if (d.invoiceNumber && !d.invoiceNumber.startsWith('TRN-') && !d.invoiceNumber.startsWith('EXP-')) {
        key = `INVNUM_${d.invoiceNumber}__${rawEntity}`;
      } else {
        key = `DEAL_${d.id}`;
      }

      const dGifts: { name: string; quantity: number; unit?: string }[] = Array.isArray(d.gifts) ? d.gifts : [];
      const dGiftCount = Number(d.giftCount) || 0;

      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          groupKey: key,
          invoiceNo: rawInv || (d.invoiceNumber ? d.invoiceNumber.replace(/^#/, '') : ''),
          invoiceNumber: d.invoiceNumber || (rawInv ? `#${rawInv}` : 'بێ ژمارە'),
          entityName: d.entityName,
          personName: d.personName,
          channel: d.channel,
          type: d.type,
          dealCategory: d.dealCategory,
          entityType: d.entityType,
          date: d.date,
          totalAmount: d.isDeleted ? 0 : (d.amount || 0),
          itemsCount: 1,
          giftCount: d.isDeleted ? 0 : dGiftCount,
          gifts: d.isDeleted ? [] : [...dGifts],
          isDeleted: d.isDeleted,
          deletedBy: d.deletedBy,
          items: [d]
        });
      } else {
        existing.items.push(d);
        existing.itemsCount += 1;
        if (!d.isDeleted) {
          existing.totalAmount += (d.amount || 0);
          existing.giftCount += dGiftCount;
          if (dGifts.length > 0) {
            existing.gifts.push(...dGifts);
          }
        }
        if (d.date > existing.date) {
          existing.date = d.date;
        }
        if (!d.isDeleted && existing.isDeleted) {
          existing.isDeleted = false;
        }
      }
    });

    const list = Array.from(map.values());
    list.sort((a, b) => b.date - a.date);
    return list;
  }, [deals]);
  
  // Get unique reps and cashvans for classification
  const uniqueReps = useMemo(() => {
    const repsSet = new Set<string>();
    fOrders.forEach(o => { if (o.repName) repsSet.add(o.repName.trim()); });
    fCashvan.forEach(c => { if (c.cashvanName) repsSet.add(c.cashvanName.trim()); });
    fTrans.forEach(t => { 
      if (t.cashvanName) repsSet.add(t.cashvanName.trim());
      if ((t as any).repName) repsSet.add((t as any).repName.trim());
    });
    return Array.from(repsSet).filter(Boolean).sort();
  }, [fOrders, fCashvan, fTrans]);

  // Get unique entities for the name dropdown
  const uniqueEntities = useMemo(() => {
    const entities = new Map<string, string>();
    fTrans.forEach(t => {
      const isCompany = ['company_paid_debt', 'company_cash', 'company_debt'].includes(t.type);
      const name = t.relatedEntityId || t.description;
      if (name) entities.set(name, isCompany ? 'company' : 'market');
    });
    fOrders.forEach(o => { if (o.marketName) entities.set(o.marketName, 'market'); });
    fCashvan.forEach(c => { if (c.marketName) entities.set(c.marketName, 'market'); });
    
    let list = Array.from(entities.entries()).map(([name, type]) => ({ name, type }));
    if (dealFilterType !== 'all') {
      list = list.filter(e => e.type === dealFilterType);
    }
    return list.map(e => e.name).filter(n => n && n.trim() !== '').sort();
  }, [fTrans, fOrders, fCashvan, dealFilterType]);


  const printStatement = async (entityName: string) => {
    if (!entityName || entityName === 'نەزانراو' || entityName === '') {
      alert('ناوی مارکێت یان کۆمپانیا دیاری نەکراوە بۆ چاپکردنی کەشف حیساب');
      return;
    }
    const q = query(collection(db, 'transactions'), where('relatedEntityId', '==', entityName));
    const snap = await getDocs(q);
    const allTrans: Transaction[] = [];
    snap.forEach(d => allTrans.push({ id: d.id, ...d.data() } as Transaction));
    printStatementPopup(entityName, allTrans);
  };

  const handleStartEditDeal = (deal: any) => {
    setEditingDeal(deal);
    setEditAmount((deal.amount || 0).toString());
    setEditEntityName(deal.entityName || '');
    setEditInvoiceNo(deal.invoiceNo || '');
    setEditDescription(deal.rawItem?.description || deal.rawItem?.notes || '');
    setEditCategory(deal.rawItem?.category || 'جۆراوجۆر');
    setEditReceivedBy(deal.rawItem?.receivedBy || deal.personName || '');
  };

  const handleSaveEditDeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDeal) return;
    try {
      const numAmount = Number(editAmount) || 0;
      const { id, sourceCollection, invoiceNo } = editingDeal;

      if (sourceCollection === 'orders') {
        await updateDoc(doc(db, 'orders', id), {
          totalAmount: numAmount,
          marketName: editEntityName,
          invoiceNo: editInvoiceNo,
          invoiceId: editInvoiceNo,
          notes: editDescription
        });
        if (invoiceNo) {
          const qTr = query(collection(db, 'transactions'), where('invoiceNo', '==', invoiceNo));
          const snapTr = await getDocs(qTr);
          for (const d of snapTr.docs) {
            await updateDoc(doc(db, 'transactions', d.id), {
              amount: numAmount,
              relatedEntityId: editEntityName,
              invoiceNo: editInvoiceNo
            });
          }
        }
      } else if (sourceCollection === 'cashvan_sales') {
        await updateDoc(doc(db, 'cashvan_sales', id), {
          totalAmount: numAmount,
          marketName: editEntityName,
          invoiceNo: editInvoiceNo,
          invoiceId: editInvoiceNo,
          notes: editDescription
        });
        const matchedTrIds = new Set<string>();
        const qBySaleId = query(collection(db, 'transactions'), where('saleId', '==', id));
        const snapBySaleId = await getDocs(qBySaleId);
        snapBySaleId.forEach(d => matchedTrIds.add(d.id));
        if (invoiceNo) {
          const qTr = query(collection(db, 'transactions'), where('invoiceNo', '==', invoiceNo));
          const snapTr = await getDocs(qTr);
          snapTr.forEach(d => matchedTrIds.add(d.id));
        }
        for (const trId of matchedTrIds) {
          await updateDoc(doc(db, 'transactions', trId), {
            amount: numAmount,
            relatedEntityId: editEntityName,
            invoiceNo: editInvoiceNo
          });
        }
      } else {
        await updateDoc(doc(db, 'transactions', id), {
          amount: numAmount,
          relatedEntityId: editEntityName,
          invoiceNo: editInvoiceNo,
          description: editDescription,
          category: editCategory || (editingDeal.rawItem?.category || 'جۆراوجۆر'),
          receivedBy: editReceivedBy || (editingDeal.rawItem?.receivedBy || 'بەڕێوەبەر')
        });
      }

      setEditingDeal(null);
      alert('مامەڵەکە بە سەرکەوتوویی نوێکرایەوە');
    } catch (err: any) {
      console.error(err);
      alert('هەڵەیەک ڕوویدا لە کاتی پاشەکەوتکردنی دەستکاری: ' + err.message);
    }
  };

  const confirmDeleteDeal = async () => {
    if (!deletingDeal) return;
    try {
      const { id, sourceCollection, invoiceNo } = deletingDeal;

      if (sourceCollection === 'orders') {
        const orderRef = doc(db, 'orders', id);
        const orderSnap = await getDoc(orderRef);
        if (orderSnap.exists()) {
          const orderData = orderSnap.data();
          if ((orderData.stockDeducted || orderData.status === 'completed') && orderData.status !== 'deleted') {
            await restoreWarehouseStock(orderData.items || []);
          }
          await deleteDoc(orderRef);
          const invKeys = Array.from(new Set([invoiceNo, orderData.invoiceNo, orderData.invoiceId].filter((v): v is string => !!v && String(v).trim() !== '')));
          for (const inv of invKeys) {
            const qTr = query(collection(db, 'transactions'), where('invoiceNo', '==', inv));
            const snapTr = await getDocs(qTr);
            for (const d of snapTr.docs) {
              await deleteDoc(doc(db, 'transactions', d.id));
            }
          }
          const qOrdTr = query(collection(db, 'transactions'), where('orderId', '==', id));
          const snapOrdTr = await getDocs(qOrdTr);
          for (const d of snapOrdTr.docs) {
            await deleteDoc(doc(db, 'transactions', d.id));
          }
        }
      } else if (sourceCollection === 'cashvan_sales') {
        const saleRef = doc(db, 'cashvan_sales', id);
        const saleSnap = await getDoc(saleRef);
        if (saleSnap.exists()) {
          const saleData = saleSnap.data();
          if (saleData.status !== 'deleted' && saleData.cashvanName && (saleData.items || []).length > 0) {
            await restoreCashvanSaleInventory(saleData.cashvanName, saleData.items || []);
          }
          await deleteDoc(saleRef);
          await deleteCashvanSaleTransactions(id, invoiceNo || saleData.invoiceNo, saleData.invoiceId);
        }
      } else {
        await deleteDoc(doc(db, 'transactions', id));
      }
      setDeletingDeal(null);
      alert('مامەڵەکە بە سەرکەوتوویی سڕایەوە');
    } catch (error: any) {
      console.error('Delete error in ledger:', error);
      alert('هەڵەیەک ڕوویدا لە کاتی سڕینەوەی مامەڵە: ' + error.message);
    }
  };

  const calculateTotal = (data: Transaction[], filterType: string[]) => {
    return data
      .filter(tr => filterType.includes(tr.type))
      .reduce((acc, curr) => acc + (curr.amount || 0), 0);
  };

  const totalIncome = calculateTotal(fTrans, ['income', 'cash', 'cash_sale', 'cash_in', 'paid_debt', 'market_paid_debt']);
  const manualExpenses = calculateTotal(fTrans, ['expense']);
  const returnProfitsLost = fTrans.filter(tr => tr.type === 'return_expense').reduce((acc, tr) => acc + (tr.profitReversal || 0), 0);

  const ordersProfit = fOrders.filter(o => o.status === 'completed').reduce((acc, ord) => acc + (ord.totalProfit || 0), 0);
  const ordersTotal = fOrders.filter(o => o.status === 'completed').reduce((acc, ord) => acc + (ord.totalAmount || 0), 0);
  const ordersCost = ordersTotal - ordersProfit;

  const cashvanProfit = fCashvan.filter(c => c.status === 'accounted').reduce((acc, cv) => acc + (cv.totalProfit || 0), 0);
  const cashvanTotal = fCashvan.filter(c => c.status === 'accounted').reduce((acc, cv) => acc + (cv.totalAmount || 0), 0);
  const cashvanCost = cashvanTotal - cashvanProfit;

  // 1. کۆی تێچوو: تێچووی کاڵای فرۆشراو لەڕێگەی مەندووب یان کاشڤانەوە
  const totalCost = ordersCost + cashvanCost;

  // 2. کۆی کڕین: کاتێک شتێک دەکڕم یان داخڵ دەکەم لە کۆگا
  const totalPurchases = calculateTotal(fTrans, ['company_cash', 'company_debt']);

  // 3. کۆی فرۆش: (کۆی قازانج + کۆی تێچوو)
  const totalSalesVolume = ordersTotal + cashvanTotal;

  // 4. کۆی خەرجی: تەنها بۆ خەرجییەکان بێت کە بەدەست دەینوسم لە زیاد کردنی تۆمار
  const totalExpense = manualExpenses;

  // 5. کۆی قەرزەکانم (ئەوانەی لە کۆمپانیاکان بەقەرز هێنراون)
  const totalCompanyDebt = calculateTotal(fTrans, ['company_debt']);
  const totalCompanyPaid = calculateTotal(fTrans, ['company_paid_debt']);
  const remainingCompanyDebt = Math.max(0, totalCompanyDebt - totalCompanyPaid);

  // 6. کۆی بە قەرز براوەکانم (ئەو مارکێت و کۆگایانەی بە قەرز شتیان بردووە)
  const totalMarketDebt = calculateTotal(fTrans, ['debt', 'market_debt']);
  const totalMarketPaid = calculateTotal(fTrans, ['paid_debt', 'market_paid_debt']);
  const remainingMarketDebt = Math.max(0, totalMarketDebt - totalMarketPaid);

  // 7. قازانجی سافی
  const netProfit = totalIncome - calculateTotal(fTrans, ['expense', 'company_cash', 'company_paid_debt', 'return_expense']);
  const realProfit = (ordersProfit + cashvanProfit) - manualExpenses - returnProfitsLost;

  // 8. کۆی دیاری / هەدیەی مەندووب و کاشڤان
  const totalGiftsRep = fOrders
    .filter(o => o.status !== 'deleted')
    .reduce((acc, o) => acc + (o.items || []).reduce((s: number, it: any) => s + getItemGiftCount(it), 0), 0);
  const totalGiftsCashvan = fCashvan
    .filter(c => c.status !== 'deleted')
    .reduce((acc, c) => acc + (c.items || []).reduce((s: number, it: any) => s + getItemGiftCount(it), 0), 0);
  const totalGiftsAll = totalGiftsRep + totalGiftsCashvan;

  // Generate years from 2024 to 2035
  const years = Array.from({ length: 12 }, (_, i) => 2024 + i);
  const months = Array.from({ length: 12 }, (_, i) => i + 1);


  const printDeal = (d: any) => {
    if (d.rawItem?.type === 'expense' || d.type === 'خەرجی' || d.type === 'خەرجی دەستی') {
      printExpenseVoucherPopup(d.rawItem);
      return;
    }

    const isCompany = d.entityType === 'company' || (d.type && d.type.includes('کۆمپانیا'));
    let marketDebt = 0;
    if (!isCompany && d.entityName) {
      const entityKey = (d.entityName || '').trim().toLowerCase();
      transactions.forEach(t => {
        if ((t.relatedEntityId || '').trim().toLowerCase() !== entityKey) return;
        if (t.type === 'debt' || t.type === 'market_debt') marketDebt += t.amount || 0;
        else if (t.type === 'paid_debt' || t.type === 'market_paid_debt') marketDebt -= t.amount || 0;
      });
      marketDebt = Math.max(0, marketDebt);
    }

    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ckb">
        <head>
          <meta charset="utf-8" />
          <title>پسوڵەی دەفتەر حسابات - ${d.invoiceNumber}</title>
          <style>
            * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            @page { size: A4 portrait; margin: 12mm; }
            body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; padding: 16px; color: #000; font-weight: 700; }
            .details { margin-bottom: 24px; border: 2px solid #1e3a8a; border-radius: 10px; padding: 14px 18px; background: #fff; }
            .row { display: flex; justify-content: space-between; margin-bottom: 10px; padding: 6px 0; border-bottom: 1.5px dashed #1e3a8a; font-size: 14px; color: #000; font-weight: 800; }
            .row:last-child { border-bottom: none; margin-bottom: 0; }
            .label { font-weight: 900; color: #1e3a8a; }
            .amount { font-size: 22px; font-weight: 900; text-align: center; margin: 24px 0 10px; padding: 16px; border: 2px solid #1e3a8a; border-radius: 10px; background: #1e3a8a; color: #fff; }
            .total-debt { display: flex; justify-content: space-between; font-size: 16px; font-weight: 900; padding: 12px 16px; border: 2px dashed #1e3a8a; border-radius: 10px; color: #9f1239; background: #fff; margin-bottom: 16px; }
            .footer { text-align: center; margin-top: 40px; font-size: 12px; color: #000; font-weight: 800; border-top: 1.5px solid #1e3a8a; padding-top: 10px; }
            @media print {
              body { padding: 0; }
              button { display: none; }
            }
          </style>
        </head>
        <body>
          ${renderReceiptHeaderHtml({
            isSale: !isCompany,
            customerName: d.entityName,
            repName: d.personName,
            invoiceNo: d.invoiceNumber,
            date: d.date
          })}
          
          <div class="details">
            <div class="row">
              <span class="label">جۆر:</span>
              <span>${d.isDeleted ? 'سڕاوەتەوە' : d.type}</span>
            </div>
            <div class="row">
              <span class="label">ناوی لایەن:</span>
              <span>${d.entityName}</span>
            </div>
            <div class="row">
              <span class="label">کەس:</span>
              <span>${d.personName}</span>
            </div>
            <div class="row">
              <span class="label">بەروار:</span>
              <span dir="ltr">${format(d.date, 'yyyy-MM-dd HH:mm')}</span>
            </div>
            <div class="row">
              <span class="label">ژمارەی فاتیرە:</span>
              <span dir="ltr" style="color: #1e3a8a; font-weight: 900;">${d.invoiceNumber}</span>
            </div>
          </div>
          
          <div class="amount" dir="ltr">
            ${(d.amount || 0).toLocaleString()} د.ع
          </div>

          ${!isCompany ? `
          <div class="total-debt">
            <span>کۆی گشتی قەرزی مارکێت / کۆگا:</span>
            <span dir="ltr" style="font-family: monospace;">${marketDebt.toLocaleString()} د.ع</span>
          </div>` : ''}
          
          <div style="display: flex; justify-content: space-between; margin-top: 50px; font-weight: 900; color: #000;">
            <div style="text-align: center;">
              <div>${isCompany ? 'واژووی نوێنەری کۆمپانیا' : 'واژووی شوفێر'}</div>
              <div style="margin-top: 35px; border-top: 1.5px solid #000; width: 150px;"></div>
            </div>
            <div style="text-align: center;">
              <div>${isCompany ? 'واژووی وەرگر / ژمێریار' : 'واژووی مارکێت/کۆگا'}</div>
              <div style="margin-top: 35px; border-top: 1.5px solid #000; width: 150px;"></div>
            </div>
          </div>
          
          <div class="footer">
            کات و بەرواری چاپ: <span dir="ltr">${format(new Date(), 'yyyy-MM-dd HH:mm:ss')}</span>
          </div>
          <script>
            window.onload = () => window.print();
          </script>
        </body>
      </html>
    `;
    printHtml(html, { isThermal: false });
  };

  const printInvoiceGroup = (group: any) => {
    if (group.itemsCount === 1) {
      printDeal(group.items[0]);
      return;
    }

    const isCompany = group.entityType === 'company' || (group.type && group.type.includes('کۆمپانیا'));
    let marketDebt = 0;
    if (!isCompany && group.entityName) {
      const entityKey = (group.entityName || '').trim().toLowerCase();
      transactions.forEach(t => {
        if ((t.relatedEntityId || '').trim().toLowerCase() !== entityKey) return;
        if (t.type === 'debt' || t.type === 'market_debt') marketDebt += t.amount || 0;
        else if (t.type === 'paid_debt' || t.type === 'market_paid_debt') marketDebt -= t.amount || 0;
      });
      marketDebt = Math.max(0, marketDebt);
    }

    const itemsRows = group.items.map((item: any, idx: number) => `
      <tr>
        <td style="padding: 10px 8px; text-align: center; color: #000; font-weight: 800; border: 1.5px solid #1e3a8a;">${idx + 1}</td>
        <td style="padding: 10px 8px; font-weight: 900; color: #000; border: 1.5px solid #1e3a8a;">${item.rawItem?.description || item.entityName || item.type}</td>
        <td style="padding: 10px 8px; text-align: center; font-weight: 900; color: #1e3a8a; border: 1.5px solid #1e3a8a;">${item.type}</td>
        <td style="padding: 10px 8px; text-align: left; font-family: monospace; font-weight: 900; color: #000; border: 1.5px solid #1e3a8a;" dir="ltr">${(item.amount || 0).toLocaleString()} د.ع</td>
      </tr>
    `).join('');

    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ckb">
        <head>
          <meta charset="utf-8" />
          <title>وەسڵی کۆکراوە - ${group.invoiceNumber}</title>
          <style>
            * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            @page { size: A4 portrait; margin: 12mm; }
            body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; padding: 16px; color: #000; font-weight: 700; }
            .details { margin-bottom: 20px; display: grid; grid-template-columns: 1fr 1fr; gap: 12px; background: #fff; padding: 14px 16px; border-radius: 10px; border: 2px solid #1e3a8a; }
            .row { display: flex; justify-content: space-between; padding: 4px 0; font-size: 13.5px; font-weight: 800; color: #000; }
            .label { font-weight: 900; color: #1e3a8a; }
            table { width: 100%; border-collapse: collapse; margin-top: 15px; font-size: 13px; }
            th { background: #1e3a8a; color: #fff; padding: 10px 8px; border: 1.5px solid #1e3a8a; font-weight: 900; }
            .amount-box { font-size: 20px; font-weight: 900; text-align: center; margin: 24px 0 10px; padding: 16px; border: 2px solid #1e3a8a; border-radius: 10px; background: #1e3a8a; color: #fff; }
            .total-debt { display: flex; justify-content: space-between; font-size: 16px; font-weight: 900; padding: 12px 16px; border: 2px dashed #1e3a8a; border-radius: 10px; color: #9f1239; background: #fff; margin-bottom: 16px; }
            .footer { text-align: center; margin-top: 40px; font-size: 12px; color: #000; font-weight: 800; border-top: 1.5px solid #1e3a8a; padding-top: 10px; }
            @media print {
              body { padding: 0; }
              button { display: none; }
            }
          </style>
        </head>
        <body>
          ${renderReceiptHeaderHtml({
            isSale: !isCompany,
            customerName: group.entityName,
            repName: group.personName,
            invoiceNo: group.invoiceNumber,
            date: group.date
          })}
          
          <div class="details">
            <div class="row">
              <span class="label">ناوی لایەن:</span>
              <span style="font-weight: 900; color: #000;">${group.entityName}</span>
            </div>
            <div class="row">
              <span class="label">تۆمارکار / کەس:</span>
              <span>${group.personName} (${group.channel})</span>
            </div>
            <div class="row">
              <span class="label">بەرواری وەسڵ:</span>
              <span dir="ltr">${format(group.date, 'yyyy-MM-dd HH:mm')}</span>
            </div>
            <div class="row">
              <span class="label">ژمارەی وەسڵ:</span>
              <span dir="ltr" style="font-weight: 900; color: #1e3a8a;">${group.invoiceNumber}</span>
            </div>
          </div>

          <table>
            <thead>
              <tr>
                <th style="width: 35px;">#</th>
                <th style="text-align: right;">بڕگە / ناوی کاڵا</th>
                <th style="width: 110px; text-align: center;">جۆری مامەڵە</th>
                <th style="width: 140px; text-align: left;">بڕی پارە</th>
              </tr>
            </thead>
            <tbody>
              ${itemsRows}
            </tbody>
          </table>
          
          <div class="amount-box" dir="ltr">
            کۆی گشتی ئەم وەسڵە: ${(group.totalAmount || 0).toLocaleString()} د.ع
          </div>

          ${!isCompany ? `
          <div class="total-debt">
            <span>کۆی گشتی قەرزی مارکێت / کۆگا:</span>
            <span dir="ltr" style="font-family: monospace;">${marketDebt.toLocaleString()} د.ع</span>
          </div>` : ''}
          
          <div style="display: flex; justify-content: space-between; margin-top: 50px; font-weight: 900; color: #000;">
            <div style="text-align: center;">
              <div>${isCompany ? 'واژووی نوێنەری کۆمپانیا' : 'واژووی شوفێر'}</div>
              <div style="margin-top: 35px; border-top: 1.5px solid #000; width: 150px;"></div>
            </div>
            <div style="text-align: center;">
              <div>${isCompany ? 'واژووی وەرگر / ژمێریار' : 'واژووی مارکێت/کۆگا'}</div>
              <div style="margin-top: 35px; border-top: 1.5px solid #000; width: 150px;"></div>
            </div>
          </div>
          
          <div class="footer">
            کات و بەرواری چاپ: <span dir="ltr">${format(new Date(), 'yyyy-MM-dd HH:mm:ss')}</span>
          </div>
          <script>
            window.onload = () => window.print();
          </script>
        </body>
      </html>
    `;
    printHtml(html, { isThermal: false });
  };
  return (
    <div className="space-y-6">
      {/* Tabs */}
      <div className="flex gap-2 border-b border-slate-200">
        <button
          onClick={() => setActiveTab('current')}
          className={`px-4 py-3 font-bold text-sm flex items-center gap-2 border-b-2 transition ${
            activeTab === 'current' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          <Clock size={18} />
          حساباتی هەنووکەیی
        </button>
        <button
          onClick={() => setActiveTab('expenses')}
          className={`px-4 py-3 font-bold text-sm flex items-center gap-2 border-b-2 transition ${
            activeTab === 'expenses' ? 'border-rose-600 text-rose-600 bg-rose-50/60 rounded-t-xl' : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          <Receipt size={18} />
          <span>خەرجییەکان</span>
          <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${activeTab === 'expenses' ? 'bg-rose-200 text-rose-800' : 'bg-slate-100 text-slate-600'}`}>
            {expenseTransactions.length}
          </span>
        </button>
        <button
          onClick={() => setActiveTab('archive')}
          className={`px-4 py-3 font-bold text-sm flex items-center gap-2 border-b-2 transition ${
            activeTab === 'archive' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          <Archive size={18} />
          حساباتی کۆن
        </button>
      </div>

      {/* Main Ledger Content (Current & Archive) */}
      {(activeTab === 'current' || activeTab === 'archive') && (
        <>
          {/* Filters */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row gap-4 items-center justify-between">
                {activeTab === 'current' ? (
          <div className="flex gap-2 w-full md:w-auto">
            <button
              onClick={() => setTimeFilter('all')}
              className={`px-4 py-2 rounded-lg font-bold text-sm flex-1 md:flex-none transition ${timeFilter === 'all' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
            >
              هەمووی
            </button>
            <button
              onClick={() => setTimeFilter('day')}
              className={`px-4 py-2 rounded-lg font-bold text-sm flex-1 md:flex-none transition ${timeFilter === 'day' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
            >
              ئەمڕۆ
            </button>
            <button
              onClick={() => setTimeFilter('week')}
              className={`px-4 py-2 rounded-lg font-bold text-sm flex-1 md:flex-none transition ${timeFilter === 'week' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
            >
              ئەم هەفتەیە
            </button>
            <button
              onClick={() => setTimeFilter('month')}
              className={`px-4 py-2 rounded-lg font-bold text-sm flex-1 md:flex-none transition ${timeFilter === 'month' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
            >
              ئەم مانگە
            </button>
          </div>
                ) : (
          <div className="flex gap-4 w-full md:w-auto">
            <div className="flex-1 md:flex-none">
              <label className="block text-xs text-slate-500 mb-1">ساڵ</label>
              <select
                className="w-full px-3 py-2 border border-slate-200 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                value={archiveYear}
                onChange={(e) => setArchiveYear(e.target.value)}
              >
                {years.map(y => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </div>
            <div className="flex-1 md:flex-none">
              <label className="block text-xs text-slate-500 mb-1">مانگ</label>
              <select
                className="w-full px-3 py-2 border border-slate-200 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                value={archiveMonth}
                onChange={(e) => setArchiveMonth(e.target.value)}
              >
                {months.map(m => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>
            <div className="flex-1 md:flex-none">
              <label className="block text-xs text-slate-500 mb-1">ڕۆژ</label>
              <select
                className="w-full px-3 py-2 border border-slate-200 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                value={archiveDay}
                onChange={(e) => setArchiveDay(e.target.value)}
              >
                <option value="all">هەمووی</option>
                {Array.from({ length: 31 }, (_, i) => i + 1).map(d => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* قازانجی سافی */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3 bg-indigo-100 text-indigo-600 rounded-xl shrink-0">
            <TrendingUp size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">قازانجی سافی</div>
            <div className="text-lg font-bold text-indigo-600 tracking-tight" dir="ltr">{realProfit.toLocaleString()}</div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">کۆی قازانج - خەرجی</div>
          </div>
        </div>

        {/* کۆی فرۆش */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3 bg-green-100 text-green-600 rounded-xl shrink-0">
            <ShoppingBag size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">کۆی فرۆش</div>
            <div className="text-lg font-bold text-green-700 tracking-tight" dir="ltr">{totalSalesVolume.toLocaleString()}</div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">قازانج + تێچوو</div>
          </div>
        </div>

        {/* کۆی تێچوو */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3 bg-amber-100 text-amber-600 rounded-xl shrink-0">
            <PackageMinus size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">کۆی تێچوو</div>
            <div className="text-lg font-bold text-amber-700 tracking-tight" dir="ltr">{totalCost.toLocaleString()}</div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">تێچووی فرۆشراو</div>
          </div>
        </div>

        {/* کۆی کڕین */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3 bg-sky-100 text-sky-600 rounded-xl shrink-0">
            <PackagePlus size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">کۆی کڕین</div>
            <div className="text-lg font-bold text-sky-700 tracking-tight" dir="ltr">{totalPurchases.toLocaleString()}</div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">داخڵکراو لە کۆگا</div>
          </div>
        </div>

        {/* کۆی خەرجی - Clickable to open Expenses tab */}
        <div 
          onClick={() => setActiveTab('expenses')}
          className="bg-white p-4 rounded-2xl border border-rose-200 shadow-sm flex items-center gap-3.5 hover:shadow-md transition cursor-pointer hover:border-rose-400 group"
          title="کرتە بکە بۆ چوونە سەر تابی خەرجییەکان"
        >
          <div className="p-3 bg-rose-100 text-rose-600 rounded-xl shrink-0 group-hover:scale-110 transition-transform">
            <Receipt size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate flex items-center justify-between">
              <span>کۆی خەرجی</span>
              <span className="text-[10px] text-rose-500 font-bold group-hover:underline">بینین &larr;</span>
            </div>
            <div className="text-lg font-bold text-rose-600 tracking-tight" dir="ltr">{totalExpense.toLocaleString()}</div>
            <div className="text-[11px] text-rose-500/80 mt-0.5 truncate font-medium">کرتە بکە بۆ بەڕێوەبردن</div>
          </div>
        </div>

        {/* کۆی قەرزەکانم (کۆمپانیاکان) */}
        <div className="bg-white p-4 rounded-2xl border border-orange-200/80 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3 bg-orange-100 text-orange-600 rounded-xl shrink-0">
            <Building2 size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">قەرزەکانم (کۆمپانیا)</div>
            <div className="text-lg font-bold text-orange-600 tracking-tight" dir="ltr">{totalCompanyDebt.toLocaleString()}</div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate" dir="ltr">ماوە: {remainingCompanyDebt.toLocaleString()}</div>
          </div>
        </div>

        {/* کۆی بە قەرز براوەکانم (مارکێت و کۆگاکان) */}
        <div className="bg-white p-4 rounded-2xl border border-purple-200/80 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3 bg-purple-100 text-purple-600 rounded-xl shrink-0">
            <Store size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">بە قەرز براوە (مارکێت)</div>
            <div className="text-lg font-bold text-purple-600 tracking-tight" dir="ltr">{totalMarketDebt.toLocaleString()}</div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate" dir="ltr">ماوە: {remainingMarketDebt.toLocaleString()}</div>
          </div>
        </div>

        {/* کۆی دیاری / هەدیە */}
        <div className="bg-yellow-50/80 p-4 rounded-2xl border border-yellow-300 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3 bg-yellow-200 text-yellow-800 rounded-xl shrink-0">
            <Gift size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-yellow-900 mb-0.5 font-bold truncate">کۆی دیاری / هەدیە</div>
            <div className="text-lg font-black text-yellow-800 tracking-tight" dir="ltr">
              {totalGiftsAll.toLocaleString()} <span className="text-xs font-bold">دانە</span>
            </div>
            <div className="text-[11px] text-yellow-700 mt-0.5 truncate">
              مەندووب: {totalGiftsRep} | کاشڤان: {totalGiftsCashvan}
            </div>
          </div>
        </div>
      </div>

      <div className="w-full">
        {/* Transactions List */}
        <section className="bg-white rounded-2xl shadow-sm border border-slate-200 flex flex-col overflow-hidden w-full">
          <div className="border-b border-slate-100 bg-slate-50 flex flex-col lg:flex-row justify-between items-start lg:items-center p-4 gap-4">
            <div className="flex items-center gap-3 flex-wrap">
              <h4 className="font-bold text-slate-800 flex items-center gap-2">
                <ShoppingBag size={18} className="text-indigo-600" />
                <span>مامەڵە و وەسڵەکان</span>
              </h4>

              {/* View Switcher: Grouped by Invoice (Default) vs Individual Deals */}
              <div className="flex items-center p-1 bg-slate-200/70 rounded-xl">
                <button
                  type="button"
                  onClick={() => setDisplayMode('grouped')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-1.5 transition ${
                    displayMode === 'grouped'
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Layers size={13} />
                  <span>بەپێی ژمارەی وەسڵ</span>
                  <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-indigo-50 text-indigo-700 font-mono font-bold">
                    {invoiceGroups.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setDisplayMode('single')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-1.5 transition ${
                    displayMode === 'single'
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ShoppingBag size={13} />
                  <span>مامەڵە بە مامەڵە</span>
                  <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-indigo-50 text-indigo-700 font-mono font-bold">
                    {deals.length}
                  </span>
                </button>
              </div>

              <span className="text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 px-3 py-1 rounded-xl">
                کۆی ئەم مامەڵانە: <strong className="font-mono text-sm" dir="ltr">{dealsTotalAmount.toLocaleString()}</strong> د.ع
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
              <div className="relative flex-1 sm:w-60">
                <input
                  type="text"
                  placeholder="گەڕان بەپێی کاڵا، وەسڵ، ناو..."
                  className="w-full pr-8 pl-3 py-1.5 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 text-xs bg-white"
                  value={searchDealTerm}
                  onChange={(e) => setSearchDealTerm(e.target.value)}
                />
                <Search size={14} className="absolute right-2.5 top-2.5 text-slate-400" />
              </div>
              <select
                className="px-3 py-1.5 border border-indigo-200 bg-indigo-50/40 font-bold text-indigo-900 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 text-xs flex-1 sm:flex-none cursor-pointer"
                value={dealFilterRep}
                onChange={(e) => setDealFilterRep(e.target.value)}
                title="پۆلێنکردن بەپێی مەندووب / کاشڤان"
              >
                <option value="all">هەموو مەندووبەکان</option>
                {uniqueReps.map(rep => (
                  <option key={rep} value={rep}>{rep}</option>
                ))}
              </select>
              <select
                className="px-3 py-1.5 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 text-xs flex-1 sm:flex-none font-bold bg-white cursor-pointer"
                value={dealFilterType}
                onChange={(e) => {
                  setDealFilterType(e.target.value as any);
                  setDealFilterName('all');
                }}
              >
                <option value="all">هەموو جۆرەکان</option>
                <option value="cash">نەقد</option>
                <option value="debt">قەرز</option>
                <option value="cashvan_return">گەڕاوەی کاشڤان</option>
                <option value="expense">خەرجییەکان</option>
                <option value="company">کۆمپانیاکان</option>
                <option value="market">مارکێت/کۆگا</option>
              </select>
              <select
                className="px-3 py-1.5 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 text-xs flex-1 sm:flex-none bg-white cursor-pointer"
                value={dealFilterName}
                onChange={(e) => setDealFilterName(e.target.value)}
              >
                <option value="all">هەموو ناوەکان</option>
                {uniqueEntities.map(name => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
            </div>
          </div>
          {loading ? (
            <div className="text-center py-10 text-slate-500">خەریکی هێنانە...</div>
          ) : displayMode === 'grouped' ? (
            /* Grouped by Invoice Table */
            <div className="flex-1 overflow-x-auto">
              <table className="w-full text-right">
                <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3 font-semibold">بەروار</th>
                    <th className="px-4 py-3 font-semibold">ژمارەی وەسڵ</th>
                    <th className="px-4 py-3 font-semibold">ناوی کۆمپانیا / مارکێت</th>
                    <th className="px-4 py-3 font-semibold">جۆر و کەناڵ</th>
                    <th className="px-4 py-3 font-semibold text-center">ژمارەی کاڵاکان</th>
                    <th className="px-4 py-3 font-semibold">کۆی گشتی وەسڵ</th>
                    <th className="px-4 py-3 font-semibold text-left">کردار</th>
                  </tr>
                </thead>
                <tbody className="text-sm divide-y divide-slate-100">
                  {invoiceGroups.map((group) => {
                    const isExpanded = !!expandedInvoices[group.groupKey];
                    const isExp = group.entityType === 'expense' || group.type === 'خەرجی';

                    return (
                      <React.Fragment key={group.groupKey}>
                        <tr 
                          onClick={() => toggleInvoiceExpand(group.groupKey)}
                          className={`hover:bg-slate-50/80 transition-colors cursor-pointer ${
                            isExpanded ? 'bg-indigo-50/30' : ''
                          }`}
                        >
                          {/* Date */}
                          <td className="px-4 py-4 text-slate-500 text-xs font-mono" dir="ltr">
                            {format(group.date, 'yyyy-MM-dd HH:mm')}
                          </td>

                          {/* Invoice Number Badge */}
                          <td className="px-4 py-4">
                            <span className="font-mono font-bold text-xs bg-slate-100 text-slate-800 px-2.5 py-1 rounded-lg border border-slate-200">
                              {group.invoiceNumber}
                            </span>
                          </td>

                          {/* Entity Name */}
                          <td className="px-4 py-4">
                            <div className="font-black text-slate-900">{group.entityName}</div>
                            <div className="text-[11px] text-slate-400 font-medium">
                              {group.personName} {group.channel ? `(${group.channel})` : ''}
                            </div>
                          </td>

                          {/* Type */}
                          <td className="px-4 py-4">
                            <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                              group.isDeleted ? 'bg-red-100 text-red-700' :
                              group.type === 'گەڕاوەی کاشڤان' ? 'bg-teal-100 text-teal-800 border border-teal-200' :
                              group.type === 'خەرجی' ? 'bg-rose-100 text-rose-800 border border-rose-200' :
                              group.type === 'نەقد' ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' :
                              group.type === 'قەرز' ? 'bg-blue-100 text-blue-800 border border-blue-200' :
                              group.type.includes('کۆمپانیا') ? 'bg-amber-100 text-amber-700' :
                              'bg-slate-100 text-slate-700'
                            }`}>
                              {group.isDeleted ? 'سڕاوەتەوە' : group.type}
                            </span>
                          </td>

                          {/* Items Count in Invoice */}
                          <td className="px-4 py-4 text-center">
                            <div className="flex flex-col items-center gap-1">
                              <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold ${
                                group.itemsCount > 1 
                                  ? 'bg-indigo-100 text-indigo-700 border border-indigo-200' 
                                  : 'bg-slate-100 text-slate-600'
                              }`}>
                                <Layers size={12} />
                                <span>{group.itemsCount} کاڵا</span>
                              </span>
                              {group.giftCount > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-black bg-amber-100 text-amber-800 border border-amber-300">
                                  <Gift size={11} />
                                  <span>{group.giftCount} دیاری</span>
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Grand Total Amount for Invoice */}
                          <td className="px-4 py-4" dir="ltr">
                            <div className={`font-mono font-black text-base ${
                              group.isDeleted ? 'text-slate-400 line-through' :
                              isExp ? 'text-rose-600' : 'text-emerald-700'
                            }`}>
                              {isExp ? `-${group.totalAmount.toLocaleString()}` : group.totalAmount.toLocaleString()}
                              <span className="text-xs font-normal text-slate-400 ml-1">د.ع</span>
                            </div>
                            {group.itemsCount > 1 && (
                              <div className="text-[10px] text-indigo-600 font-bold" dir="rtl">
                                کۆی هەموو کاڵاکانی ئەم وەسڵە
                              </div>
                            )}
                          </td>

                          {/* Actions */}
                          <td className="px-4 py-4 text-left">
                            <div className="flex items-center gap-1.5 justify-end" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                onClick={() => printInvoiceGroup(group)}
                                className="p-2 text-blue-600 hover:bg-blue-50 rounded-xl transition"
                                title="چاپکردنی وەسڵ"
                              >
                                <Printer size={16} />
                              </button>
                              {!isExp && (
                                <button
                                  type="button"
                                  onClick={() => printStatement(group.entityName)}
                                  className="p-2 text-indigo-600 hover:bg-indigo-50 rounded-xl transition"
                                  title="کەشف حیساب"
                                >
                                  <FileText size={16} />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => toggleInvoiceExpand(group.groupKey)}
                                className="p-2 text-slate-600 hover:bg-slate-100 rounded-xl transition flex items-center gap-1"
                                title={isExpanded ? 'داخستنی بڕگەکان' : 'بینینی بڕگەکانی ئەم وەسڵە'}
                              >
                                {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                              </button>
                            </div>
                          </td>
                        </tr>

                        {/* Expandable Accordion with all items belonging to this invoice */}
                        {isExpanded && (
                          <tr className="bg-slate-50/70">
                            <td colSpan={7} className="p-4 sm:p-5">
                              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3" dir="rtl">
                                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                                  <h5 className="text-xs font-black text-slate-800 flex items-center gap-2">
                                    <Layers size={14} className="text-indigo-600" />
                                    <span>کاڵا و بڕگەکانی نێو وەسڵی {group.invoiceNumber} ({group.items.length})</span>
                                  </h5>
                                  <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-lg">
                                    کۆی وەسڵەکە: {group.totalAmount.toLocaleString()} د.ع
                                  </span>
                                </div>

                                {group.giftCount > 0 && (
                                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs">
                                    <div className="font-black text-amber-900 flex items-center gap-1.5 mb-1.5">
                                      <Gift size={14} className="text-amber-700" />
                                      <span>دیارییەکانی ئەم وەسڵە ({group.giftCount} دانە):</span>
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                      {group.gifts.map((g, gi) => (
                                        <span
                                          key={`${g.name}-${gi}`}
                                          className="bg-white border border-amber-300 text-amber-900 font-bold px-2.5 py-1 rounded-lg"
                                        >
                                          {g.name}: {g.quantity} {g.unit === 'packet' ? 'پاکەت' : 'کارتۆن'}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                <div className="divide-y divide-slate-100">
                                  {group.items.map((item, idx) => (
                                    <div key={item.id + idx} className="py-2.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs">
                                      <div className="flex items-center gap-3">
                                        <span className="w-6 h-6 rounded-full bg-slate-100 text-slate-600 font-bold flex items-center justify-center text-[10px]">
                                          {idx + 1}
                                        </span>
                                        <div>
                                          <div className="font-bold text-slate-800">
                                            {item.rawItem?.description || item.entityName || item.type}
                                          </div>
                                          <div className="text-[11px] text-slate-400 mt-0.5">
                                            {format(item.date, 'yyyy-MM-dd HH:mm')} | جۆر: {item.type}
                                          </div>
                                        </div>
                                      </div>

                                      <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end">
                                        <div className="font-mono font-bold text-sm text-slate-900" dir="ltr">
                                          {(item.amount || 0).toLocaleString()} د.ع
                                        </div>

                                        <div className="flex items-center gap-1">
                                          <button
                                            type="button"
                                            onClick={() => printDeal(item)}
                                            className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-lg transition"
                                            title="چاپی تاکە وەسڵ"
                                          >
                                            <Printer size={14} />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleStartEditDeal(item)}
                                            className="p-1.5 text-amber-600 hover:bg-amber-50 rounded-lg transition"
                                            title="دەستکاری"
                                          >
                                            <Edit2 size={14} />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setDeletingDeal(item)}
                                            className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition"
                                            title="سڕینەوە"
                                          >
                                            <Trash2 size={14} />
                                          </button>
                                        </div>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                  {invoiceGroups.length === 0 && (
                    <tr>
                      <td colSpan={7} className="text-center py-8 text-slate-500 font-bold">
                        هیچ وەسڵێک نەدۆزرایەوە
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            /* Flat Individual Deals Table */
            <div className="flex-1 overflow-x-auto">
                <table className="w-full text-right">
                  <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                    <tr>
                      <th className="px-4 py-3 font-semibold">بەروار</th>
                      <th className="px-4 py-3 font-semibold">جۆر</th>
                      <th className="px-4 py-3 font-semibold">ژمارە</th>
                      <th className="px-4 py-3 font-semibold">ناوی کۆمپانیا/مارکێت</th>
                      <th className="px-4 py-3 font-semibold">ئەنجامدەر</th>
                      <th className="px-4 py-3 font-semibold">بڕی پارە</th>
                      <th className="px-4 py-3 font-semibold w-16"></th>
                    </tr>
                  </thead>
                  <tbody className="text-sm divide-y divide-slate-50">
                    {deals.map((d, i) => (
                      <tr key={d.id + i} className="hover:bg-slate-50/50 transition">
                        <td className="px-4 py-4 text-slate-500 text-xs font-mono" dir="ltr">{format(d.date, 'yyyy-MM-dd HH:mm')}</td>
                        <td className="px-4 py-4">
                          <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                            d.isDeleted ? 'bg-red-100 text-red-700' :
                            d.type === 'گەڕاوەی کاشڤان' ? 'bg-teal-100 text-teal-800 border border-teal-200' :
                            d.type === 'خەرجی' ? 'bg-rose-100 text-rose-800 border border-rose-200' :
                            d.type === 'نەقد' ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' :
                            d.type === 'قەرز' ? 'bg-blue-100 text-blue-800 border border-blue-200' :
                            d.type.includes('کۆمپانیا') ? 'bg-amber-100 text-amber-700' :
                            'bg-slate-100 text-slate-700'
                          }`}>
                            {d.isDeleted ? 'سڕاوەتەوە' : d.type}
                          </span>
                          {d.channel && (
                            <span className="text-[10px] text-slate-400 font-normal mr-1.5">
                              ({d.channel})
                            </span>
                          )}
                          {(d.giftCount || 0) > 0 && !d.isDeleted && (
                            <div className="mt-1">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-800 border border-amber-300">
                                <Gift size={10} />
                                <span>{d.giftCount} دیاری</span>
                              </span>
                            </div>
                          )}
                          {d.isDeleted && <div className="text-[10px] text-red-500 mt-1">لە لایەن: {d.deletedBy}</div>}
                        </td>
                        <td className={`px-4 py-4 font-mono text-xs ${d.isDeleted ? 'text-slate-400 line-through' : 'text-slate-500'}`}>{d.invoiceNumber}</td>
                        <td className={`px-4 py-4 font-bold ${d.isDeleted ? 'text-slate-400 line-through' : 'text-slate-800'}`}>{d.entityName}</td>
                        <td className={`px-4 py-4 ${d.isDeleted ? 'text-slate-400 line-through' : 'text-slate-600'}`}>{d.personName}</td>
                        <td className={`px-4 py-4 font-bold ${
                          d.isDeleted ? 'text-slate-400 line-through' : 
                          d.type.includes('خەرجی') ? 'text-rose-600' : 'text-emerald-600'
                        }`} dir="ltr">
                          {d.type.includes('خەرجی') ? `-${d.amount.toLocaleString()}` : d.amount.toLocaleString()}
                        </td>
                        <td className="px-4 py-4">
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => printDeal(d)}
                              className="text-blue-600 hover:bg-blue-50 p-1.5 rounded transition"
                              title="چاپکردنی وەسڵ"
                            >
                              <Printer size={16} />
                            </button>
                            {!d.type.includes('خەرجی') && (
                              <button
                                onClick={() => printStatement(d.entityName)}
                                className="text-indigo-600 hover:bg-indigo-50 p-1.5 rounded transition"
                                title="کەشف حیساب"
                              >
                                <FileText size={16} />
                              </button>
                            )}
                            <button
                              onClick={() => handleStartEditDeal(d)}
                              className="text-amber-600 hover:bg-amber-50 p-1.5 rounded transition"
                              title="دەستکاریکردنی مامەڵە"
                            >
                              <Edit2 size={16} />
                            </button>
                            <button
                              onClick={() => setDeletingDeal(d)}
                              className="text-red-600 hover:bg-red-50 p-1.5 rounded transition"
                              title="سڕینەوە"
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {deals.length === 0 && (
                      <tr>
                        <td colSpan={7} className="text-center py-8 text-slate-500">
                          هیچ مامەڵەیەک نییە
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
            </div>
          )}
        </section>
      </div>
    </>
  )}

      {/* Expenses Tab View */}
      {activeTab === 'expenses' && (
        <div className="space-y-6">
          {/* Expenses Stats Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Total Filtered Expense */}
            <div className="bg-white p-5 rounded-2xl border border-rose-200 shadow-sm flex items-center gap-4">
              <div className="p-3.5 bg-rose-100 text-rose-600 rounded-xl shrink-0">
                <Receipt size={24} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs text-slate-500 font-medium mb-1">کۆی خەرجی ({expensePeriodLabel})</div>
                <div className="text-xl font-bold text-rose-600 tracking-tight" dir="ltr">
                  {totalFilteredExpenseAmount.toLocaleString()} <span className="text-xs font-normal text-slate-500">دینار</span>
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5 font-medium">
                  {filteredExpenses.length} پسوولە / تۆمار
                </div>
              </div>
            </div>

            {/* All-time Total Expense */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-4">
              <div className="p-3.5 bg-slate-100 text-slate-600 rounded-xl shrink-0">
                <Wallet size={24} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs text-slate-500 font-medium mb-1">کۆی گشتی خەرجی (هەمووی)</div>
                <div className="text-xl font-bold text-slate-800 tracking-tight" dir="ltr">
                  {expenseTransactions.reduce((s, x) => s + (x.amount || 0), 0).toLocaleString()} <span className="text-xs font-normal text-slate-500">دینار</span>
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  کۆی گشتی {expenseTransactions.length} خەرجی تۆمارکراو
                </div>
              </div>
            </div>

            {/* Quick Actions / Print Report */}
            <div className="bg-gradient-to-br from-indigo-50 to-indigo-100/50 p-5 rounded-2xl border border-indigo-200 shadow-sm flex flex-col justify-between sm:col-span-2">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div>
                  <h4 className="font-bold text-indigo-950 text-sm flex items-center gap-2">
                    <Printer size={18} className="text-indigo-600" />
                    چاپکردنی ڕاپۆرتی خەرجییەکان
                  </h4>
                  <p className="text-xs text-indigo-700/80 mt-1">
                    چاپکردنی خشتەی ڕاپۆرتی خەرجییە فلتەرکراوەکان بەپێی بەروار
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    printExpensesListReportPopup(filteredExpenses, expensePeriodLabel);
                  }}
                  disabled={filteredExpenses.length === 0}
                  className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl font-bold text-xs flex items-center gap-2 transition shadow-sm cursor-pointer"
                >
                  <Printer size={16} />
                  <span>چاپکردنی ڕاپۆرت ({filteredExpenses.length})</span>
                </button>
              </div>
            </div>
          </div>

          {/* Expenses Two-Column Layout */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left Column: Add New Expense Form (4 cols) */}
            <div className="lg:col-span-4 space-y-4">
              <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-100 bg-gradient-to-r from-rose-50 to-white flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-rose-600 text-white flex items-center justify-center font-bold">
                      <Plus size={18} />
                    </div>
                    <div>
                      <h3 className="font-bold text-slate-800 text-sm">تۆمارکردنی خەرجی نوێ</h3>
                      <p className="text-[11px] text-slate-400">یەکسەر لە دەفتەر حساباتی سەرەکیش دەردەکەوێت</p>
                    </div>
                  </div>
                </div>

                {expenseSuccessMsg && (
                  <div className="m-4 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in">
                    <CheckCircle size={16} className="text-emerald-600 shrink-0" />
                    <span>{expenseSuccessMsg}</span>
                  </div>
                )}

                <form onSubmit={handleAddExpense} className="p-4 space-y-4">
                  {/* Amount */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      بڕی پارەی خەرجی (دینار) <span className="text-rose-600">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type="number"
                        required
                        min="1"
                        placeholder="نموونە: 25000"
                        className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-rose-500 focus:border-rose-500 outline-none text-base font-bold text-slate-800"
                        value={expenseAmount}
                        onChange={(e) => setExpenseAmount(e.target.value)}
                        dir="ltr"
                      />
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">IQD</span>
                    </div>
                  </div>

                  {/* Description / Reason */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      وردەکاری و هۆکاری خەرجی <span className="text-rose-600">*</span>
                    </label>
                    <textarea
                      required
                      rows={3}
                      placeholder="هۆکاری خەرجی بنووسە، وەک: کڕینی بەنزین بۆ ئۆتۆمبێل، کرێی بار، نانخواردن..."
                      className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-rose-500"
                      value={expenseDescription}
                      onChange={(e) => setExpenseDescription(e.target.value)}
                    />
                  </div>

                  {/* Date */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      بەرواری خەرجی
                    </label>
                    <input
                      type="date"
                      className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-rose-500"
                      value={expenseDate}
                      onChange={(e) => setExpenseDate(e.target.value)}
                    />
                  </div>

                  {/* Submit Button */}
                  <button
                    type="submit"
                    disabled={isSubmittingExpense}
                    className="w-full py-3 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold text-sm transition flex items-center justify-center gap-2 shadow-sm disabled:opacity-50 cursor-pointer"
                  >
                    <Plus size={18} />
                    <span>{isSubmittingExpense ? 'خەریکی تۆمارکردنە...' : 'پاشەکەوتکردنی خەرجی'}</span>
                  </button>
                </form>
              </div>
            </div>

            {/* Right Column: Expenses Table & Filters (8 cols) */}
            <div className="lg:col-span-8 space-y-4">
              <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden flex flex-col">
                {/* Header & Filter Controls */}
                <div className="p-4 border-b border-slate-100 bg-slate-50 space-y-3">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                    <h4 className="font-bold text-slate-800 flex items-center gap-2 text-sm">
                      <Receipt size={18} className="text-rose-600" />
                      <span>لیستی خەرجییەکان</span>
                      <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-xs font-bold">
                        {filteredExpenses.length}
                      </span>
                    </h4>
                    
                    {/* Time Filter Buttons: day / week / month / all / custom */}
                    <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
                      <button
                        type="button"
                        onClick={() => setExpenseFilterTime('all')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          expenseFilterTime === 'all'
                            ? 'bg-rose-600 text-white'
                            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        هەمووی
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpenseFilterTime('day')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          expenseFilterTime === 'day'
                            ? 'bg-rose-600 text-white'
                            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        ئەمڕۆ
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpenseFilterTime('week')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          expenseFilterTime === 'week'
                            ? 'bg-rose-600 text-white'
                            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        ئەم هەفتەیە
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpenseFilterTime('month')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          expenseFilterTime === 'month'
                            ? 'bg-rose-600 text-white'
                            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        ئەم مانگە
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpenseFilterTime('custom')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          expenseFilterTime === 'custom'
                            ? 'bg-rose-600 text-white'
                            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        بەرواری دیاریکراو
                      </button>
                    </div>
                  </div>

                  {/* Secondary Filters: Custom Date and Search */}
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    {expenseFilterTime === 'custom' && (
                      <div className="flex items-center gap-2">
                        <label className="text-xs text-slate-500 font-bold">بەروار:</label>
                        <input
                          type="date"
                          value={expenseCustomDate}
                          onChange={(e) => setExpenseCustomDate(e.target.value)}
                          className="px-3 py-1.5 border border-slate-200 bg-white rounded-lg text-xs font-bold outline-none focus:ring-2 focus:ring-rose-500"
                        />
                      </div>
                    )}

                    <div className="flex-1 min-w-[200px] relative">
                      <Search size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        placeholder="گەڕان لە خەرجی..."
                        value={expenseSearch}
                        onChange={(e) => setExpenseSearch(e.target.value)}
                        className="w-full pr-8 pl-3 py-1.5 border border-slate-200 bg-white rounded-lg text-xs outline-none focus:ring-2 focus:ring-rose-500"
                      />
                    </div>
                  </div>
                </div>

                {/* Expenses Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-right">
                    <thead className="bg-slate-50 text-slate-500 text-xs uppercase border-b border-slate-100">
                      <tr>
                        <th className="px-4 py-3 font-semibold">بەروار</th>
                        <th className="px-4 py-3 font-semibold">وردەکاری و هۆکاری خەرجی</th>
                        <th className="px-4 py-3 font-semibold">بڕی خەرجی</th>
                        <th className="px-4 py-3 font-semibold text-center w-24">کردەوەکان</th>
                      </tr>
                    </thead>
                    <tbody className="text-sm divide-y divide-slate-100">
                      {filteredExpenses.map((exp) => (
                        <tr key={exp.id} className="hover:bg-rose-50/30 transition">
                          <td className="px-4 py-3 text-slate-500 text-xs font-mono" dir="ltr">
                            {format(exp.date, 'yyyy-MM-dd HH:mm')}
                          </td>
                          <td className="px-4 py-3 font-medium text-slate-800 text-xs max-w-md">
                            {exp.description}
                          </td>
                          <td className="px-4 py-3 font-bold text-rose-600 text-sm" dir="ltr">
                            {exp.amount.toLocaleString()} <span className="text-[10px] font-normal text-slate-400">IQD</span>
                          </td>
                          <td className="px-4 py-3 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => printExpenseVoucherPopup(exp)}
                                className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-lg transition cursor-pointer"
                                title="چاپکردنی پسوولەی خەرجی"
                              >
                                <Printer size={16} />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setDeletingDeal({
                                    id: exp.id,
                                    type: 'خەرجی',
                                    entityName: exp.description || 'خەرجی',
                                    rawItem: { ...exp, type: 'expense' }
                                  });
                                }}
                                className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                                title="سڕینەوەی خەرجی"
                              >
                                <Trash2 size={16} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {filteredExpenses.length === 0 && (
                        <tr>
                          <td colSpan={4} className="text-center py-12 text-slate-400">
                            <div className="flex flex-col items-center justify-center gap-2">
                              <Receipt size={36} className="text-slate-300" />
                              <span className="text-sm font-medium">هیچ خەرجییەک لەم بەروار یان فلتەرەدا نەدۆزرایەوە</span>
                            </div>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Footer Totals */}
                <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-between">
                  <div className="text-xs text-slate-500 font-medium">
                    کۆی گشتی خەرجی لەم فلتەرەدا:
                  </div>
                  <div className="text-base font-bold text-rose-600" dir="ltr">
                    {totalFilteredExpenseAmount.toLocaleString()} <span className="text-xs text-slate-500 font-normal">دیناری عێراقی</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit Deal Modal */}
      {editingDeal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="bg-gradient-to-r from-amber-600 to-amber-700 px-6 py-4 flex items-center justify-between text-white">
              <div className="flex items-center gap-2">
                <Edit2 size={20} />
                <h3 className="font-bold text-lg">دەستکاریکردنی مامەڵە</h3>
              </div>
              <button
                onClick={() => setEditingDeal(null)}
                className="text-white/80 hover:text-white transition p-1 hover:bg-white/10 rounded-lg"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveEditDeal} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  ناوی لایەن / مارکێت / کۆمپانیا
                </label>
                <input
                  type="text"
                  required
                  value={editEntityName}
                  onChange={(e) => setEditEntityName(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none text-sm font-bold"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  ژمارەی وەسڵ (فاتورە)
                </label>
                <input
                  type="text"
                  value={editInvoiceNo}
                  onChange={(e) => setEditInvoiceNo(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none text-sm font-mono"
                  dir="ltr"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  بڕی پارە (د.ع)
                </label>
                <input
                  type="number"
                  required
                  min="0"
                  step="any"
                  value={editAmount}
                  onChange={(e) => setEditAmount(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none text-sm font-bold font-mono"
                  dir="ltr"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  تێبینی / ڕوونکردنەوە
                </label>
                <textarea
                  rows={2}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none text-sm"
                />
              </div>

              <div className="flex gap-3 pt-3">
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl shadow-md shadow-amber-600/20 transition active:scale-[0.98]"
                >
                  پاشەکەوتکردنی گۆڕانکاری
                </button>
                <button
                  type="button"
                  onClick={() => setEditingDeal(null)}
                  className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl transition"
                >
                  پاشگەزبوونەوە
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        isOpen={!!deletingDeal}
        onClose={() => setDeletingDeal(null)}
        onConfirm={confirmDeleteDeal}
        title="سڕینەوەی مامەڵە لە حسابات"
        message="ئایا دڵنیایت لە سڕینەوەی ئەم مامەڵەیە لە سیستەمدا؟"
        details={deletingDeal ? [
          { label: 'ژمارەی وەسڵ', value: deletingDeal.invoiceNumber || '-' },
          { label: 'لایەن / ناو', value: deletingDeal.entityName || '-' },
          { label: 'بڕی پارە', value: `${(deletingDeal.amount || 0).toLocaleString()} د.ع` },
          { label: 'جۆر', value: deletingDeal.typeName || '-' }
        ] : []}
      />
    </div>
  );
}
