import React, { useState, useEffect, useMemo } from 'react';
import { collection, addDoc, onSnapshot, query, where, updateDoc, doc, deleteDoc, getDocs } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { handleFirestoreError, OperationType } from '../../lib/firestoreErrors';
import { Transaction } from '../../types';
import { format, startOfDay, endOfDay, startOfWeek, endOfWeek, startOfMonth, endOfMonth, isWithinInterval } from 'date-fns';
import { Plus, Check, Trash2, Printer, FileText, X, Calendar, Search, CreditCard, CheckCircle2, TrendingDown, Clock, ArrowDownLeft, DollarSign, ChevronDown, ChevronUp, Layers, List, Package } from 'lucide-react';
import ConfirmModal from '../common/ConfirmModal';
import PayCompanyDebtModal from '../common/PayCompanyDebtModal';
import { printStatementPopup, renderReceiptHeaderHtml, printCompanyInvoiceDebtPopup, printHtml } from '../../lib/statementPrinter';

export interface ProcessedDebtItem {
  id: string;
  relatedEntityId: string;
  description: string;
  invoiceNo?: string;
  date: number;
  originalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  isPartiallyPaid: boolean;
  rawTransaction: Transaction;
}

export interface InvoiceDebtGroup {
  id: string;
  invoiceNo: string;
  relatedEntityId: string;
  date: number;
  originalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  isPartiallyPaid: boolean;
  items: ProcessedDebtItem[];
}

export default function DebtsView({ type = 'debt', targetName = 'مارکێت' }: { type?: 'debt' | 'company_debt', targetName?: string }) {
  const [debts, setDebts] = useState<Transaction[]>([]);
  const [paidDebts, setPaidDebts] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingDebt, setDeletingDebt] = useState<ProcessedDebtItem | null>(null);
  const [deletingInvoiceGroup, setDeletingInvoiceGroup] = useState<InvoiceDebtGroup | null>(null);

  // View Mode: default to 'by_invoice' for company debts as requested
  const [viewMode, setViewMode] = useState<'by_invoice' | 'by_item'>(type.includes('company') ? 'by_invoice' : 'by_item');
  const [expandedInvoices, setExpandedInvoices] = useState<Set<string>>(new Set());

  const toggleExpandInvoice = (key: string) => {
    setExpandedInvoices(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Pay Modal States
  const [isPayModalOpen, setIsPayModalOpen] = useState(false);
  const [payModalDebt, setPayModalDebt] = useState<Transaction | null>(null);
  const [payModalCompany, setPayModalCompany] = useState<string>('');

  // Filters
  const [filterPeriod, setFilterPeriod] = useState<'all' | 'today' | 'this_week' | 'this_month' | 'custom_day' | 'range'>('all');
  const [selectedDay, setSelectedDay] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [startDate, setStartDate] = useState(format(startOfMonth(new Date()), 'yyyy-MM-dd'));
  const [endDate, setEndDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [searchQuery, setSearchQuery] = useState('');

  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [relatedEntityId, setRelatedEntityId] = useState('');
  const [suggestions, setSuggestions] = useState<any[]>([]);

  const paidType = type === 'debt' ? 'paid_debt' : 'company_paid_debt';

  useEffect(() => {
    const isCompany = type.includes('company');
    // 1. Listen to Transactions and separate Debts and Paid Debts accurately
    const q = query(collection(db, 'transactions'));
    const unsubscribeDebts = onSnapshot(
      q,
      (snapshot) => {
        const debtsData: Transaction[] = [];
        const paidData: Transaction[] = [];

        snapshot.forEach((doc) => {
          const d = { id: doc.id, ...doc.data() } as Transaction;
          if (isCompany) {
            if (d.type === 'company_debt') {
              debtsData.push(d);
            } else if (d.type === 'company_paid_debt') {
              paidData.push(d);
            }
          } else {
            if (d.type === 'debt' || d.type === 'market_debt') {
              debtsData.push(d);
            } else if (d.type === 'paid_debt' || d.type === 'market_paid_debt') {
              paidData.push(d);
            }
          }
        });

        setDebts(debtsData.sort((a, b) => b.date - a.date));
        setPaidDebts(paidData.sort((a, b) => b.date - a.date));
        setLoading(false);
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'transactions');
      }
    );

    const collectionName = type.includes('company') ? 'companies' : 'markets';
    const qSuggestions = query(collection(db, collectionName));
    const unsubSuggestions = onSnapshot(
      qSuggestions,
      (snapshot) => {
        const data: any[] = [];
        snapshot.forEach(doc => data.push({ id: doc.id, ...doc.data() }));
        setSuggestions(data);
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, collectionName);
      }
    );

    return () => {
      unsubscribeDebts();
      unsubSuggestions();
    };
  }, [type]);

  // Calculate active debts with remaining unpaid balance per debt / invoice
  const processedDebts = useMemo(() => {
    // 1. Group debts and payments by entity
    const entityMap = new Map<string, { debts: Transaction[]; paids: Transaction[] }>();

    debts.forEach((d) => {
      const entity = (d.relatedEntityId || '').trim();
      if (!entityMap.has(entity)) {
        entityMap.set(entity, { debts: [], paids: [] });
      }
      entityMap.get(entity)!.debts.push(d);
    });

    paidDebts.forEach((p) => {
      const entity = (p.relatedEntityId || '').trim();
      if (!entityMap.has(entity)) {
        entityMap.set(entity, { debts: [], paids: [] });
      }
      entityMap.get(entity)!.paids.push(p);
    });

    const activeList: ProcessedDebtItem[] = [];

    entityMap.forEach(({ debts: entDebts, paids: entPaids }, entity) => {
      // Sort debts by date ascending for chronological FIFO allocation
      const sortedDebts = [...entDebts].sort((a, b) => a.date - b.date);
      const sortedPaids = [...entPaids].sort((a, b) => a.date - b.date);

      // Track paid amounts applied to each debt
      const debtPaidMap = new Map<string, number>();
      sortedDebts.forEach((d) => debtPaidMap.set(d.id, 0));

      // Track unallocated payments (payments without matching invoice)
      const remainingPayments: { id: string; availableAmount: number }[] = [];

      // Step 1: Allocate payments that have explicit matching invoiceNo
      sortedPaids.forEach((p) => {
        const cleanInv = p.invoiceNo?.trim();
        let matchedDebt = cleanInv
          ? sortedDebts.find((d) => d.invoiceNo?.trim() === cleanInv && (debtPaidMap.get(d.id) || 0) < (d.amount || 0))
          : null;

        if (matchedDebt) {
          const currentPaid = debtPaidMap.get(matchedDebt.id) || 0;
          const needed = (matchedDebt.amount || 0) - currentPaid;
          const payAmt = p.amount || 0;
          if (payAmt <= needed) {
            debtPaidMap.set(matchedDebt.id, currentPaid + payAmt);
          } else {
            debtPaidMap.set(matchedDebt.id, matchedDebt.amount || 0);
            remainingPayments.push({ id: p.id, availableAmount: payAmt - needed });
          }
        } else {
          remainingPayments.push({ id: p.id, availableAmount: p.amount || 0 });
        }
      });

      // Step 2: Allocate general / remaining payments FIFO to oldest unpaid debts
      remainingPayments.forEach((rp) => {
        let amt = rp.availableAmount;
        for (const d of sortedDebts) {
          if (amt <= 0) break;
          const currentPaid = debtPaidMap.get(d.id) || 0;
          const debtAmount = d.amount || 0;
          const unpaid = debtAmount - currentPaid;
          if (unpaid > 0) {
            const allocate = Math.min(amt, unpaid);
            debtPaidMap.set(d.id, currentPaid + allocate);
            amt -= allocate;
          }
        }
      });

      // Step 3: Build processed items and keep ONLY those with remainingAmount > 0
      sortedDebts.forEach((d) => {
        const originalAmount = d.amount || 0;
        const paidAmount = debtPaidMap.get(d.id) || 0;
        const remainingAmount = Math.max(0, originalAmount - paidAmount);

        // If completely paid (remaining <= 0), it is removed from active debts list!
        if (remainingAmount > 0) {
          activeList.push({
            id: d.id,
            relatedEntityId: d.relatedEntityId || entity || '',
            description: d.description || '',
            invoiceNo: d.invoiceNo,
            date: d.date,
            originalAmount,
            paidAmount,
            remainingAmount,
            isPartiallyPaid: paidAmount > 0,
            rawTransaction: d
          });
        }
      });
    });

    // Sort active debts by date descending
    activeList.sort((a, b) => b.date - a.date);
    return activeList;
  }, [debts, paidDebts]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!amount || !description) return;

    try {
      if (relatedEntityId && !suggestions.find(s => s.name === relatedEntityId)) {
        const collectionName = type.includes('company') ? 'companies' : 'markets';
        const docData: any = { name: relatedEntityId, location: '', phone: '', createdAt: Date.now() };
        if (collectionName === 'markets') docData.type = 'market';
        if (collectionName === 'companies') docData.type = 'warehouse';
        await addDoc(collection(db, collectionName), docData);
      }

      const trnData: any = {
        type,
        amount: Number(amount),
        description,
        relatedEntityId, // Name of the shop/person
        date: Date.now()
      };
      if (invoiceNo.trim()) {
        trnData.invoiceNo = invoiceNo.trim();
      }

      await addDoc(collection(db, 'transactions'), trnData);
      setAmount('');
      setDescription('');
      setInvoiceNo('');
      setRelatedEntityId('');
    } catch (error) {
      console.error(error);
    }
  };

  const confirmDeleteDebt = async () => {
    if (!deletingDebt) return;
    try {
      await deleteDoc(doc(db, 'transactions', deletingDebt.id));
      setDeletingDebt(null);
    } catch (error) {
      console.error(error);
      alert('هەڵەیەک ڕوویدا لە کاتی سڕینەوە');
    }
  };

  const confirmDeleteInvoiceGroup = async () => {
    if (!deletingInvoiceGroup) return;
    try {
      for (const it of deletingInvoiceGroup.items) {
        await deleteDoc(doc(db, 'transactions', it.id));
      }
      setDeletingInvoiceGroup(null);
    } catch (error) {
      console.error(error);
      alert('هەڵەیەک ڕوویدا لە کاتی سڕینەوە');
    }
  };


  const printTransaction = (transaction: Transaction) => {
    const isCompany = transaction.type.includes('company');
    const roleTitle = isCompany ? 'کۆمپانیا' : 'مارکێت / کۆگا';
    
    let typeLabel = '';
    if (transaction.type.includes('debt')) typeLabel = 'قەرز';
    if (transaction.type.includes('paid')) typeLabel = 'واسڵکراو';
    if (transaction.type === 'cash' || transaction.type === 'company_cash') typeLabel = 'نەقد';

    let marketDebt = 0;
    if (!isCompany && transaction.relatedEntityId) {
      const entityKey = transaction.relatedEntityId.trim().toLowerCase();
      debts.forEach(d => {
        if ((d.relatedEntityId || '').trim().toLowerCase() === entityKey) {
          marketDebt += d.amount || 0;
        }
      });
      paidDebts.forEach(p => {
        if ((p.relatedEntityId || '').trim().toLowerCase() === entityKey) {
          marketDebt -= p.amount || 0;
        }
      });
      marketDebt = Math.max(0, marketDebt);
    }

    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ckb">
        <head>
          <meta charset="utf-8" />
          <title>پسوڵەی پارە - ${transaction.relatedEntityId}</title>
          <style>
            * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            @page { size: A4 portrait; margin: 12mm; }
            body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; padding: 16px; color: #000; font-weight: 700; }
            .details { margin-bottom: 24px; border: 2px solid #1e3a8a; border-radius: 10px; padding: 14px 18px; background: #fff; }
            .row { display: flex; justify-content: space-between; margin-bottom: 10px; padding: 6px 0; border-bottom: 1.5px dashed #1e3a8a; font-size: 14px; font-weight: 800; color: #000; }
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
            customerName: transaction.relatedEntityId,
            invoiceNo: transaction.invoiceNo,
            date: transaction.date
          })}
          
          <div class="details">
            <div class="row">
              <span class="label">جۆری مامەڵە:</span>
              <span>${typeLabel}</span>
            </div>
            <div class="row">
              <span class="label">ناوی ${roleTitle}:</span>
              <span>${transaction.relatedEntityId}</span>
            </div>
            ${transaction.invoiceNo ? `
            <div class="row">
              <span class="label">ژمارەی سەر وەسڵ:</span>
              <span dir="ltr" style="color: #1e3a8a; font-weight: 900;">#${transaction.invoiceNo}</span>
            </div>` : ''}
            <div class="row">
              <span class="label">بەروار:</span>
              <span dir="ltr">${format(transaction.date, 'yyyy-MM-dd HH:mm')}</span>
            </div>
            <div class="row">
              <span class="label">وردەکاری:</span>
              <span>${transaction.description || 'بێ وردەکاری'}</span>
            </div>
          </div>
          
          <div class="amount" dir="ltr">
            ${(transaction.amount || 0).toLocaleString()} د.ع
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

  const printStatement = async (entityName: string) => {
    if (!entityName) return;
    const q = query(collection(db, 'transactions'), where('relatedEntityId', '==', entityName));
    const snap = await getDocs(q);
    const allTrans: Transaction[] = [];
    snap.forEach(d => allTrans.push({ id: d.id, ...d.data() } as Transaction));
    printStatementPopup(entityName, allTrans, { isCompany: type.includes('company'), roleTitle: targetName });
  };
  const isDateInFilter = (timestamp: number) => {
    if (filterPeriod === 'all') return true;
    const now = new Date();
    const date = new Date(timestamp);
    if (filterPeriod === 'today') {
      return isWithinInterval(date, { start: startOfDay(now), end: endOfDay(now) });
    }
    if (filterPeriod === 'this_week') {
      return isWithinInterval(date, { start: startOfWeek(now, { weekStartsOn: 6 }), end: endOfWeek(now, { weekStartsOn: 6 }) });
    }
    if (filterPeriod === 'this_month') {
      return isWithinInterval(date, { start: startOfMonth(now), end: endOfMonth(now) });
    }
    if (filterPeriod === 'custom_day') {
      if (!selectedDay) return true;
      const target = new Date(selectedDay);
      return isWithinInterval(date, { start: startOfDay(target), end: endOfDay(target) });
    }
    if (filterPeriod === 'range') {
      if (!startDate && !endDate) return true;
      const s = startDate ? startOfDay(new Date(startDate)) : new Date(0);
      const e = endDate ? endOfDay(new Date(endDate)) : new Date(8640000000000000);
      return isWithinInterval(date, { start: s, end: e });
    }
    return true;
  };

  const filteredDebts = useMemo(() => {
    return processedDebts.filter(d => {
      const matchDate = isDateInFilter(d.date);
      const matchSearch = !searchQuery.trim() || 
        (d.relatedEntityId && d.relatedEntityId.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (d.description && d.description.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (d.invoiceNo && d.invoiceNo.toLowerCase().includes(searchQuery.toLowerCase()));
      return matchDate && matchSearch;
    });
  }, [processedDebts, filterPeriod, selectedDay, startDate, endDate, searchQuery]);

  const filteredPaidDebts = useMemo(() => {
    return paidDebts.filter(p => {
      const matchDate = isDateInFilter(p.date);
      const matchSearch = !searchQuery.trim() || 
        (p.relatedEntityId && p.relatedEntityId.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (p.description && p.description.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (p.invoiceNo && p.invoiceNo.toLowerCase().includes(searchQuery.toLowerCase()));
      return matchDate && matchSearch;
    });
  }, [paidDebts, filterPeriod, selectedDay, startDate, endDate, searchQuery]);

  const totalFilteredRemainingDebt = useMemo(() => {
    return filteredDebts.reduce((sum, d) => sum + d.remainingAmount, 0);
  }, [filteredDebts]);

  const totalFilteredOriginalDebt = useMemo(() => {
    return filteredDebts.reduce((sum, d) => sum + d.originalAmount, 0);
  }, [filteredDebts]);

  const totalFilteredPaid = useMemo(() => {
    return filteredPaidDebts.reduce((sum, p) => sum + (p.amount || 0), 0);
  }, [filteredPaidDebts]);

  const invoiceDebtGroups = useMemo<InvoiceDebtGroup[]>(() => {
    const map = new Map<string, InvoiceDebtGroup>();

    filteredDebts.forEach((debt) => {
      const hasInv = Boolean(debt.invoiceNo && debt.invoiceNo.trim());
      const invNo = hasInv ? debt.invoiceNo!.trim() : 'بێ وەسڵ';
      const entity = debt.relatedEntityId && debt.relatedEntityId.trim() ? debt.relatedEntityId.trim() : 'نەزانراو';
      const key = hasInv ? `${invNo}___${entity}` : `NO_INV_${debt.id}`;

      if (!map.has(key)) {
        map.set(key, {
          id: key,
          invoiceNo: invNo,
          relatedEntityId: entity,
          date: debt.date,
          originalAmount: debt.originalAmount,
          paidAmount: debt.paidAmount,
          remainingAmount: debt.remainingAmount,
          isPartiallyPaid: debt.isPartiallyPaid,
          items: [debt]
        });
      } else {
        const grp = map.get(key)!;
        grp.items.push(debt);
        grp.originalAmount += debt.originalAmount;
        grp.paidAmount += debt.paidAmount;
        grp.remainingAmount += debt.remainingAmount;
        if (debt.isPartiallyPaid) grp.isPartiallyPaid = true;
        if (debt.date > grp.date) {
          grp.date = debt.date;
        }
      }
    });

    const list = Array.from(map.values());
    list.sort((a, b) => b.date - a.date);
    return list;
  }, [filteredDebts]);

  return (
    <div className="space-y-6">
      {/* Top Filter and Search Bar */}
      <section className="bg-white p-4 sm:p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Calendar className="text-indigo-600" size={20} />
            <span className="font-bold text-slate-800 text-sm">فلتەری بەروار و گەڕان</span>
          </div>
          
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full md:w-auto">
            <button
              onClick={() => {
                setPayModalDebt(null);
                setPayModalCompany('');
                setIsPayModalOpen(true);
              }}
              className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-sm"
            >
              <CheckCircle2 size={16} />
              <span>دانەوەی قەرز (بەپێی وەسڵ یان بڕی پارە)</span>
            </button>

            <div className="w-full sm:w-64 relative">
              <Search className="absolute right-3 top-2.5 text-slate-400" size={16} />
              <input
                type="text"
                placeholder={`گەڕان بەپێی ناوی ${targetName} یان وردەکاری...`}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-3 pr-9 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-indigo-500 focus:bg-white outline-none"
              />
              {searchQuery && (
                <button 
                  onClick={() => setSearchQuery('')}
                  className="absolute left-2.5 top-2.5 text-slate-400 hover:text-slate-600"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Quick Period Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setFilterPeriod('all')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'all'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            هەموو کات
          </button>
          <button
            onClick={() => setFilterPeriod('today')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'today'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            ئەمڕۆ
          </button>
          <button
            onClick={() => setFilterPeriod('this_week')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'this_week'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            ئەم هەفتەیە
          </button>
          <button
            onClick={() => setFilterPeriod('this_month')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'this_month'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            ئەم مانگە
          </button>
          <button
            onClick={() => setFilterPeriod('custom_day')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'custom_day'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            بەرواری دیاریکراو
          </button>
          <button
            onClick={() => setFilterPeriod('range')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'range'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            مەودای بەروار
          </button>
        </div>

        {/* Date Pickers for Custom Day or Range */}
        {filterPeriod === 'custom_day' && (
          <div className="flex items-center gap-3 bg-indigo-50/70 p-3 rounded-xl border border-indigo-100 text-xs">
            <span className="font-bold text-indigo-900">بەروار هەڵبژێرە:</span>
            <input
              type="date"
              value={selectedDay}
              onChange={(e) => setSelectedDay(e.target.value)}
              className="px-3 py-1.5 bg-white border border-indigo-200 rounded-lg outline-none font-mono text-indigo-900"
            />
          </div>
        )}

        {filterPeriod === 'range' && (
          <div className="flex flex-wrap items-center gap-3 bg-indigo-50/70 p-3 rounded-xl border border-indigo-100 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-bold text-indigo-900">لە بەرواری:</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-3 py-1.5 bg-white border border-indigo-200 rounded-lg outline-none font-mono text-indigo-900"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-indigo-900">تا بەرواری:</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-3 py-1.5 bg-white border border-indigo-200 rounded-lg outline-none font-mono text-indigo-900"
              />
            </div>
          </div>
        )}
      </section>

      {/* Summary Stats Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* 1. Remaining Active Debt */}
        <div className="bg-white p-4 rounded-2xl border border-amber-200/80 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3.5 bg-amber-100 text-amber-700 rounded-xl shrink-0">
            <CreditCard size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">
              کۆی قەرزی ماوە (نەدراوە)
            </div>
            <div className="text-xl font-bold text-amber-600 tracking-tight" dir="ltr">
              {totalFilteredRemainingDebt.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">د.ع</div>
          </div>
        </div>

        {/* 2. Total Paid Debt */}
        <div className="bg-white p-4 rounded-2xl border border-green-200/80 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3.5 bg-green-100 text-green-700 rounded-xl shrink-0">
            <CheckCircle2 size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">
              کۆی قەرزی دراوە (واسڵکراو)
            </div>
            <div className="text-xl font-bold text-green-600 tracking-tight" dir="ltr">
              {totalFilteredPaid.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">بەپێی بەروار</div>
          </div>
        </div>

        {/* 3. Original Debt Amount */}
        <div className="bg-white p-4 rounded-2xl border border-indigo-200/80 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3.5 bg-indigo-100 text-indigo-700 rounded-xl shrink-0">
            <TrendingDown size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">
              کۆی سەرەتایی قەرزە ماوەکان
            </div>
            <div className="text-xl font-bold text-indigo-700 tracking-tight" dir="ltr">
              {totalFilteredOriginalDebt.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">پێش کەمکردنەوە</div>
          </div>
        </div>

        {/* 4. Count of Active Debts */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3.5 bg-slate-100 text-slate-700 rounded-xl shrink-0">
            <Clock size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">
              ژمارەی قەرزە ماوەکان
            </div>
            <div className="text-xl font-bold text-slate-800 tracking-tight" dir="ltr">
              {filteredDebts.length}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">تۆماری قەرز</div>
          </div>
        </div>
      </div>

      {/* Add Debt Form */}
      <section className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200">
        <h3 className="text-lg font-bold mb-4 text-slate-800 border-b border-slate-100 pb-3 flex items-center gap-2">
          <Plus size={18} className="text-amber-600" />
          {`تۆمارکردنی قەرزی نوێ`}
        </h3>
        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-5 gap-4 items-end">
          <div>
            <label className="block text-sm text-slate-600 mb-1">{`ناوی ${targetName}`}</label>
            <input
              type="text"
              required
              list={`suggestions-${type}`}
              className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-sm"
              value={relatedEntityId}
              onChange={(e) => setRelatedEntityId(e.target.value)}
              placeholder={`ناوی ${targetName}...`}
            />
            <datalist id={`suggestions-${type}`}>
              {suggestions.map(s => <option key={s.id} value={s.name} />)}
            </datalist>
          </div>
          <div>
            <label className="block text-sm text-slate-600 mb-1">ژمارەی وەسڵ / دەفتەر</label>
            <input
              type="text"
              placeholder="دەفتەر وەسڵ..."
              className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-sm font-mono"
              value={invoiceNo}
              onChange={(e) => setInvoiceNo(e.target.value)}
              dir="ltr"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-sm text-slate-600 mb-1">وردەکاری (بۆ نموونە: بڕی کاڵاکان)</label>
            <input
              type="text"
              required
              className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-sm"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-sm text-slate-600 mb-1">بڕی پارە</label>
            <input
              type="number"
              required
              min="0"
              className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-sm"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              dir="ltr"
            />
          </div>
          <div className="md:col-span-5 flex justify-end">
            <button
              type="submit"
              className="px-6 py-2 bg-amber-600 text-white rounded-lg hover:bg-amber-700 transition flex items-center gap-2 font-medium text-sm h-10"
            >
              <Plus size={18} />
              <span>تۆمارکردنی قەرز</span>
            </button>
          </div>
        </form>
      </section>

      {/* Debts Table */}
      <section className="bg-white rounded-2xl shadow-sm border border-slate-200 flex flex-col overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col md:flex-row justify-between md:items-center gap-3">
          <div>
            <h4 className="font-bold text-slate-700 flex items-center gap-2">📝 لیستی قەرزە نەدراوەکان (ماوەی قەرز)</h4>
            <p className="text-xs text-slate-400 mt-0.5">
              تەنها ئەو قەرزانە پیشاندەدرێن کە ماون؛ بە دانەوەی بەشێک لە قەرز بڕەکەی کەم دەبێتەوە و بە تەواوبوونی لە لیست نامێنێت.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* View Mode Toggle: Default by invoice for company debts */}
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
              <button
                type="button"
                onClick={() => setViewMode('by_invoice')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  viewMode === 'by_invoice'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                }`}
              >
                <Layers size={14} />
                <span>بەپێی ژمارەی وەسڵ ({invoiceDebtGroups.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('by_item')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  viewMode === 'by_item'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                }`}
              >
                <List size={14} />
                <span>ئایتم بە ئایتم ({filteredDebts.length})</span>
              </button>
            </div>
          </div>
        </div>
        {loading ? (
          <div className="text-center py-10 text-slate-500">خەریکی هێنانە...</div>
        ) : (
          <div className="flex-1 overflow-x-auto">
            <table className="w-full text-right">
              <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                <tr>
                  <th className="px-4 py-3 font-semibold">ناو</th>
                  <th className="px-4 py-3 font-semibold">
                    {viewMode === 'by_invoice' ? 'ژمارەی وەسڵ و کاڵاکان' : 'وردەکاری و وەسڵ'}
                  </th>
                  <th className="px-4 py-3 font-semibold">بڕی ماوەی قەرز</th>
                  <th className="px-4 py-3 font-semibold">دۆخی پارەدان</th>
                  <th className="px-4 py-3 font-semibold">بەروار</th>
                  <th className="px-4 py-3 font-semibold text-center">کردارەکان</th>
                </tr>
              </thead>
              <tbody className="text-sm divide-y divide-slate-50">
                {viewMode === 'by_invoice' ? (
                  invoiceDebtGroups.map(group => {
                    const isExpanded = expandedInvoices.has(group.id);
                    return (
                      <React.Fragment key={group.id}>
                        <tr className={`hover:bg-slate-50/70 transition ${isExpanded ? 'bg-amber-50/20' : ''}`}>
                          <td className="px-4 py-4 font-bold text-slate-900">{group.relatedEntityId}</td>
                          <td className="px-4 py-4 text-slate-600">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-block text-xs font-mono font-bold bg-amber-100 text-amber-900 px-2 py-0.5 rounded-lg border border-amber-300" dir="ltr">
                                وەسڵ: #{group.invoiceNo}
                              </span>
                              <button
                                type="button"
                                onClick={() => toggleExpandInvoice(group.id)}
                                className="inline-flex items-center gap-1 text-xs text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2 py-0.5 rounded-lg transition font-medium border border-indigo-200 cursor-pointer"
                              >
                                <Package size={13} />
                                <span>{group.items.length} کاڵا</span>
                                {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                              </button>
                            </div>
                          </td>
                          <td className="px-4 py-4">
                            <div className="font-black text-amber-600 text-base" dir="ltr">
                              {group.remainingAmount.toLocaleString()} د.ع
                            </div>
                          </td>
                          <td className="px-4 py-4">
                            {group.isPartiallyPaid ? (
                              <div className="space-y-1 text-xs">
                                <span className="inline-flex items-center gap-1 bg-green-50 text-green-700 px-2 py-0.5 rounded-md font-medium border border-green-200">
                                  دراوە: {group.paidAmount.toLocaleString()} د.ع
                                </span>
                                <div className="text-[11px] text-slate-400" dir="ltr">
                                  سەرەتایی: {group.originalAmount.toLocaleString()}
                                </div>
                              </div>
                            ) : (
                              <span className="inline-block bg-slate-100 text-slate-600 px-2 py-0.5 rounded text-xs">
                                تەواوی بڕ ماوە
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-4 text-slate-500 text-xs font-mono" dir="ltr">
                            {format(group.date, 'yyyy-MM-dd HH:mm')}
                          </td>
                          <td className="px-4 py-4">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                onClick={() => {
                                  setPayModalDebt(group.items[0]?.rawTransaction || null);
                                  setPayModalCompany(group.relatedEntityId || '');
                                  setIsPayModalOpen(true);
                                }}
                                className="px-2.5 py-1.5 bg-green-50 text-green-700 hover:bg-green-100 rounded-lg text-xs font-bold transition flex items-center gap-1 border border-green-200 cursor-pointer"
                                title="دانەوەی ئەم وەسڵە"
                              >
                                <Check size={14} />
                                <span>دانەوە</span>
                              </button>
                              <button
                                onClick={() => printCompanyInvoiceDebtPopup({
                                  invoiceNo: group.invoiceNo,
                                  companyName: group.relatedEntityId,
                                  date: group.date,
                                  originalAmount: group.originalAmount,
                                  paidAmount: group.paidAmount,
                                  remainingAmount: group.remainingAmount,
                                  items: group.items
                                })}
                                className="p-1.5 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 transition cursor-pointer"
                                title="چاپکردنی ئەم وەسڵە"
                              >
                                <Printer size={16} />
                              </button>
                              <button
                                onClick={() => printStatement(group.relatedEntityId)}
                                className="p-1.5 bg-indigo-50 text-indigo-600 rounded-lg hover:bg-indigo-100 transition cursor-pointer"
                                title="کەشف حیسابی کۆمپانیا"
                              >
                                <FileText size={16} />
                              </button>
                              <button
                                onClick={() => setDeletingInvoiceGroup(group)}
                                className="p-1.5 bg-red-50 text-red-600 rounded-lg hover:bg-red-100 transition cursor-pointer"
                                title="سڕینەوەی سەرجەم قەرزەکانی ئەم وەسڵە"
                              >
                                <Trash2 size={16} />
                              </button>
                            </div>
                          </td>
                        </tr>

                        {/* Accordion view for items in this invoice */}
                        {isExpanded && (
                          <tr className="bg-amber-50/30 border-y border-amber-100">
                            <td colSpan={6} className="px-6 py-3">
                              <div className="bg-white rounded-xl border border-amber-200/80 p-3 shadow-inner">
                                <div className="text-xs font-bold text-slate-700 mb-2 flex items-center justify-between">
                                  <span className="flex items-center gap-1.5 text-amber-900">
                                    <Package size={14} className="text-amber-600" />
                                    کاڵاکانی وەسڵی #{group.invoiceNo} ({group.items.length} کاڵا):
                                  </span>
                                  <span className="text-[11px] text-slate-400 font-normal">
                                    دەتوانیت هەر کاڵایەک بە جیا بسڕیتەوە
                                  </span>
                                </div>
                                <table className="w-full text-right text-xs">
                                  <thead className="bg-slate-50 text-slate-500">
                                    <tr>
                                      <th className="px-3 py-1.5 font-semibold w-8 text-center">#</th>
                                      <th className="px-3 py-1.5 font-semibold">وردەکاری کاڵا</th>
                                      <th className="px-3 py-1.5 font-semibold">بڕی سەرەتایی</th>
                                      <th className="px-3 py-1.5 font-semibold">دراوە</th>
                                      <th className="px-3 py-1.5 font-semibold">ماوەی قەرز</th>
                                      <th className="px-3 py-1.5 font-semibold w-12 text-center"></th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {group.items.map((item, idx) => (
                                      <tr key={item.id} className="hover:bg-slate-50/50">
                                        <td className="px-3 py-2 text-center text-slate-400 font-mono">{idx + 1}</td>
                                        <td className="px-3 py-2 font-medium text-slate-800">{item.description}</td>
                                        <td className="px-3 py-2 font-mono" dir="ltr">{item.originalAmount.toLocaleString()} د.ع</td>
                                        <td className="px-3 py-2 font-mono text-green-700" dir="ltr">{item.paidAmount.toLocaleString()} د.ع</td>
                                        <td className="px-3 py-2 font-mono font-bold text-amber-700" dir="ltr">{item.remainingAmount.toLocaleString()} د.ع</td>
                                        <td className="px-3 py-2 text-center">
                                          <button
                                            onClick={() => setDeletingDebt(item)}
                                            className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded transition cursor-pointer"
                                            title="سڕینەوەی ئەم ئایتمە"
                                          >
                                            <Trash2 size={14} />
                                          </button>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                ) : (
                  filteredDebts.map(debt => (
                    <tr key={debt.id} className="hover:bg-slate-50/50 transition">
                      <td className="px-4 py-4 font-medium text-slate-900">{debt.relatedEntityId}</td>
                      <td className="px-4 py-4 text-slate-600">
                        <div>{debt.description}</div>
                        {debt.invoiceNo && (
                          <span className="inline-block mt-0.5 text-[11px] font-mono bg-amber-50 text-amber-700 px-1.5 py-0.5 rounded border border-amber-200" dir="ltr">
                            وەسڵ: #{debt.invoiceNo}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        <div className="font-bold text-amber-600 text-base" dir="ltr">
                          {debt.remainingAmount.toLocaleString()} د.ع
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        {debt.isPartiallyPaid ? (
                          <div className="space-y-1 text-xs">
                            <span className="inline-flex items-center gap-1 bg-green-50 text-green-700 px-2 py-0.5 rounded-md font-medium border border-green-200">
                              دراوە: {debt.paidAmount.toLocaleString()} د.ع
                            </span>
                            <div className="text-[11px] text-slate-400" dir="ltr">
                              سەرەتایی: {debt.originalAmount.toLocaleString()}
                            </div>
                          </div>
                        ) : (
                          <span className="inline-block bg-slate-100 text-slate-600 px-2 py-0.5 rounded text-xs">
                            تەواوی بڕ نەدراوە
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-4 text-slate-500 text-xs font-mono" dir="ltr">{format(debt.date, 'yyyy-MM-dd HH:mm')}</td>
                      <td className="px-4 py-4">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => {
                              setPayModalDebt(debt.rawTransaction);
                              setPayModalCompany(debt.relatedEntityId || '');
                              setIsPayModalOpen(true);
                            }}
                            className="px-2.5 py-1.5 bg-green-50 text-green-700 hover:bg-green-100 rounded-lg text-xs font-bold transition flex items-center gap-1 border border-green-200"
                            title="دانەوەی قەرز (تەواوەتی یان بەشەکی)"
                          >
                            <Check size={14} />
                            <span>دانەوە</span>
                          </button>
                          <button
                            onClick={() => printTransaction(debt.rawTransaction)}
                            className="p-1.5 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 transition"
                            title="چاپکردنی تەنها ئەمە"
                          >
                            <Printer size={16} />
                          </button>
                          <button
                            onClick={() => printStatement(debt.relatedEntityId || debt.description)}
                            className="p-1.5 bg-indigo-50 text-indigo-600 rounded-lg hover:bg-indigo-100 transition"
                            title="کەشف حیساب"
                          >
                            <FileText size={16} />
                          </button>
                          <button
                            onClick={() => setDeletingDebt(debt)}
                            className="p-1.5 bg-red-50 text-red-600 rounded-lg hover:bg-red-100 transition"
                            title="سڕینەوە"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
                {filteredDebts.length === 0 && (
                  <tr>
                    <td colSpan={6} className="text-center py-10 text-slate-500">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <CheckCircle2 size={32} className="text-green-500" />
                        <span className="font-bold text-slate-700">هیچ قەرزێکی ماوە بوونی نییە</span>
                        <span className="text-xs text-slate-400">هەموو قەرزەکان دراونەتەوە یان هیچ تۆمارێک بەپێی ئەم فلتەرە نییە.</span>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Delete Confirmation Modal for Single Debt */}
      <ConfirmModal
        isOpen={!!deletingDebt}
        onClose={() => setDeletingDebt(null)}
        onConfirm={confirmDeleteDebt}
        title="سڕینەوەی قەرز"
        message="ئایا دڵنیایت لە سڕینەوەی ئەم تۆمارەی قەرز؟"
        details={deletingDebt ? [
          { label: targetName, value: deletingDebt.relatedEntityId || '-' },
          { label: 'بڕی ماوەی قەرز', value: `${(deletingDebt.remainingAmount || 0).toLocaleString()} د.ع` },
          { label: 'بڕی سەرەتایی', value: `${(deletingDebt.originalAmount || 0).toLocaleString()} د.ع` },
          { label: 'وردەکاری', value: deletingDebt.description || '-' }
        ] : []}
      />

      {/* Delete Confirmation Modal for Invoice Group */}
      <ConfirmModal
        isOpen={!!deletingInvoiceGroup}
        onClose={() => setDeletingInvoiceGroup(null)}
        onConfirm={confirmDeleteInvoiceGroup}
        title="سڕینەوەی سەرجەم قەرزەکانی ئەم وەسڵە"
        message={`ئایا دڵنیایت لە سڕینەوەی هەموو کاڵا و تۆمارەکانی پەیوەست بە وەسڵی #${deletingInvoiceGroup?.invoiceNo}؟`}
        details={deletingInvoiceGroup ? [
          { label: 'ژمارەی سەر وەسڵ', value: `#${deletingInvoiceGroup.invoiceNo}` },
          { label: targetName, value: deletingInvoiceGroup.relatedEntityId },
          { label: 'ژمارەی کاڵاکان', value: `${deletingInvoiceGroup.items.length} کاڵا` },
          { label: 'کۆی ماوەی قەرز', value: `${deletingInvoiceGroup.remainingAmount.toLocaleString()} د.ع` }
        ] : []}
      />

      {/* Pay Debt Modal */}
      <PayCompanyDebtModal
        isOpen={isPayModalOpen}
        onClose={() => {
          setIsPayModalOpen(false);
          setPayModalDebt(null);
          setPayModalCompany('');
        }}
        initialCompany={payModalCompany}
        initialDebt={payModalDebt}
        type={type}
        targetName={targetName}
      />
    </div>
  );
}
