import React, { useState, useEffect, useMemo } from 'react';
import { collection, addDoc, onSnapshot, query, where, deleteDoc, doc, getDocs } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { handleFirestoreError, OperationType } from '../../lib/firestoreErrors';
import { Transaction } from '../../types';
import { format, startOfDay, endOfDay, startOfWeek, endOfWeek, startOfMonth, endOfMonth, isWithinInterval } from 'date-fns';
import { Plus, Trash2, Printer, FileText, Calendar, Search, DollarSign, Clock, X, TrendingUp, Layers, List, Package, ChevronDown, ChevronUp } from 'lucide-react';
import ConfirmModal from '../common/ConfirmModal';
import { printStatementPopup, renderReceiptHeaderHtml, printCompanyInvoiceCashPopup, printHtml } from '../../lib/statementPrinter';

export interface InvoiceCashGroup {
  id: string;
  invoiceNo: string;
  relatedEntityId: string;
  date: number;
  totalAmount: number;
  items: Transaction[];
}

export default function CashView({ type = 'cash', targetName = 'مارکێت' }: { type?: 'cash' | 'company_cash', targetName?: string }) {
  const [cashSales, setCashSales] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingSale, setDeletingSale] = useState<Transaction | null>(null);
  const [deletingInvoiceGroup, setDeletingInvoiceGroup] = useState<InvoiceCashGroup | null>(null);

  // View Mode: default to by_invoice for company cash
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

  useEffect(() => {
    const isCompany = type.includes('company');
    const q = query(collection(db, 'transactions'));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const salesData: Transaction[] = [];
        snapshot.forEach((doc) => {
          const d = { id: doc.id, ...doc.data() } as Transaction;
          if (isCompany) {
            if (d.type === 'company_cash') {
              salesData.push(d);
            }
          } else {
            if (d.type === 'cash') {
              salesData.push(d);
            }
          }
        });
        
        setCashSales(salesData.sort((a, b) => b.date - a.date));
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
      unsubscribe();
      unsubSuggestions();
    };
  }, [type]);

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

  const confirmDeleteSale = async () => {
    if (!deletingSale) return;
    try {
      await deleteDoc(doc(db, 'transactions', deletingSale.id));
      setDeletingSale(null);
    } catch (error) {
      console.error(error);
      alert('هەڵەیەک ڕوویدا لە کاتی سڕینەوە');
    }
  };

  const confirmDeleteInvoiceGroup = async () => {
    if (!deletingInvoiceGroup) return;
    try {
      for (const it of deletingInvoiceGroup.items) {
        if (it.id) {
          await deleteDoc(doc(db, 'transactions', it.id));
        }
      }
      setDeletingInvoiceGroup(null);
    } catch (error) {
      console.error(error);
      alert('هەڵەیەک ڕوویدا لە کاتی سڕینەوە');
    }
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

  const filteredSales = useMemo(() => {
    return cashSales.filter(sale => {
      const matchDate = isDateInFilter(sale.date);
      const matchSearch = !searchQuery.trim() || 
        (sale.relatedEntityId && sale.relatedEntityId.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (sale.description && sale.description.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (sale.invoiceNo && sale.invoiceNo.toLowerCase().includes(searchQuery.toLowerCase()));
      return matchDate && matchSearch;
    });
  }, [cashSales, filterPeriod, selectedDay, startDate, endDate, searchQuery]);

  const totalFilteredCash = useMemo(() => {
    return filteredSales.reduce((acc, curr) => acc + (curr.amount || 0), 0);
  }, [filteredSales]);

  const invoiceCashGroups = useMemo<InvoiceCashGroup[]>(() => {
    const map = new Map<string, InvoiceCashGroup>();

    filteredSales.forEach((sale) => {
      const hasInv = Boolean(sale.invoiceNo && sale.invoiceNo.trim());
      const invNo = hasInv ? sale.invoiceNo!.trim() : 'بێ وەسڵ';
      const entity = sale.relatedEntityId && sale.relatedEntityId.trim() ? sale.relatedEntityId.trim() : 'نەزانراو';
      const key = hasInv ? `${invNo}___${entity}` : `NO_INV_${sale.id}`;

      if (!map.has(key)) {
        map.set(key, {
          id: key,
          invoiceNo: invNo,
          relatedEntityId: entity,
          date: sale.date,
          totalAmount: Number(sale.amount) || 0,
          items: [sale]
        });
      } else {
        const grp = map.get(key)!;
        grp.items.push(sale);
        grp.totalAmount += Number(sale.amount) || 0;
        if (sale.date > grp.date) {
          grp.date = sale.date;
        }
      }
    });

    const list = Array.from(map.values());
    list.sort((a, b) => b.date - a.date);
    return list;
  }, [filteredSales]);

  const avgCash = filteredSales.length > 0 ? Math.round(totalFilteredCash / filteredSales.length) : 0;


  const printTransaction = async (transaction: Transaction) => {
    const isCompany = transaction.type.includes('company');
    const roleTitle = isCompany ? 'کۆمپانیا' : 'مارکێت / کۆگا';
    
    let typeLabel = '';
    if (transaction.type.includes('debt')) typeLabel = 'قەرز';
    if (transaction.type.includes('paid')) typeLabel = 'واسڵکراو';
    if (transaction.type === 'cash' || transaction.type === 'company_cash') typeLabel = 'نەقد';

    let marketDebt = 0;
    if (!isCompany && transaction.relatedEntityId) {
      try {
        const snap = await getDocs(query(collection(db, 'transactions'), where('relatedEntityId', '==', transaction.relatedEntityId)));
        snap.forEach(d => {
          const data = d.data();
          if (data.type === 'debt' || data.type === 'market_debt') marketDebt += data.amount || 0;
          else if (data.type === 'paid_debt' || data.type === 'market_paid_debt') marketDebt -= data.amount || 0;
        });
        marketDebt = Math.max(0, marketDebt);
      } catch (e) {
        console.error('Error computing market debt', e);
      }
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
    printStatementPopup(entityName, allTrans);
  };
  return (
    <div className="space-y-6">
      {/* Top Filter and Search Bar */}
      <section className="bg-white p-4 sm:p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Calendar className="text-emerald-600" size={20} />
            <span className="font-bold text-slate-800 text-sm">فلتەری بەروار و گەڕان</span>
          </div>
          
          <div className="w-full md:w-72 relative">
            <Search className="absolute right-3 top-2.5 text-slate-400" size={16} />
            <input
              type="text"
              placeholder={`گەڕان بەپێی ناوی ${targetName} یان وردەکاری...`}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-3 pr-9 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-emerald-500 focus:bg-white outline-none"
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

        {/* Quick Period Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setFilterPeriod('all')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'all'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            هەموو کات
          </button>
          <button
            onClick={() => setFilterPeriod('today')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'today'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            ئەمڕۆ
          </button>
          <button
            onClick={() => setFilterPeriod('this_week')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'this_week'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            ئەم هەفتەیە
          </button>
          <button
            onClick={() => setFilterPeriod('this_month')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'this_month'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            ئەم مانگە
          </button>
          <button
            onClick={() => setFilterPeriod('custom_day')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'custom_day'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            بەرواری دیاریکراو
          </button>
          <button
            onClick={() => setFilterPeriod('range')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
              filterPeriod === 'range'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            مەودای بەروار
          </button>
        </div>

        {/* Date Pickers for Custom Day or Range */}
        {filterPeriod === 'custom_day' && (
          <div className="flex items-center gap-3 bg-emerald-50/70 p-3 rounded-xl border border-emerald-100 text-xs">
            <span className="font-bold text-emerald-900">بەروار هەڵبژێرە:</span>
            <input
              type="date"
              value={selectedDay}
              onChange={(e) => setSelectedDay(e.target.value)}
              className="px-3 py-1.5 bg-white border border-emerald-200 rounded-lg outline-none font-mono text-emerald-900"
            />
          </div>
        )}

        {filterPeriod === 'range' && (
          <div className="flex flex-wrap items-center gap-3 bg-emerald-50/70 p-3 rounded-xl border border-emerald-100 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-bold text-emerald-900">لە بەرواری:</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-3 py-1.5 bg-white border border-emerald-200 rounded-lg outline-none font-mono text-emerald-900"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-emerald-900">تا بەرواری:</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-3 py-1.5 bg-white border border-emerald-200 rounded-lg outline-none font-mono text-emerald-900"
              />
            </div>
          </div>
        )}
      </section>

      {/* Summary Stats Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* 1. Total Cash */}
        <div className="bg-white p-4 rounded-2xl border border-emerald-200/80 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3.5 bg-emerald-100 text-emerald-700 rounded-xl shrink-0">
            <DollarSign size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">
              کۆی نەقد ({filterPeriod === 'all' ? 'هەموو کات' : 'بەپێی بەروار'})
            </div>
            <div className="text-xl font-bold text-emerald-600 tracking-tight" dir="ltr">
              {totalFilteredCash.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">د.ع</div>
          </div>
        </div>

        {/* 2. Count of Transactions */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3.5 bg-slate-100 text-slate-700 rounded-xl shrink-0">
            <Clock size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">
              ژمارەی تۆمارەکان
            </div>
            <div className="text-xl font-bold text-slate-800 tracking-tight" dir="ltr">
              {filteredSales.length}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">مامەڵەی نەقد</div>
          </div>
        </div>

        {/* 3. Average Transaction */}
        <div className="bg-white p-4 rounded-2xl border border-indigo-200/80 shadow-sm flex items-center gap-3.5 hover:shadow-md transition">
          <div className="p-3.5 bg-indigo-100 text-indigo-700 rounded-xl shrink-0">
            <TrendingUp size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500 mb-0.5 font-medium truncate">
              تێکڕای مامەڵە
            </div>
            <div className="text-xl font-bold text-indigo-600 tracking-tight" dir="ltr">
              {avgCash.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 truncate">بۆ هەر مامەڵەیەک</div>
          </div>
        </div>
      </div>

      {/* Add Cash Form */}
      <section className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200">
        <h3 className="text-lg font-bold mb-4 text-slate-800 border-b border-slate-100 pb-3 flex items-center gap-2">تۆمارکردنی نەقد</h3>
        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-5 gap-4 items-end">
          <div>
            <label className="block text-sm text-slate-600 mb-1">{`ناوی ${targetName}`}</label>
            <input
              type="text"
              required
              list={`suggestions-cash-${type}`}
              className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-sm"
              value={relatedEntityId}
              onChange={(e) => setRelatedEntityId(e.target.value)}
            />
            <datalist id={`suggestions-cash-${type}`}>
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
              className="px-6 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition flex items-center gap-2 font-medium text-sm h-10"
            >
              <Plus size={18} />
              <span>تۆمارکردن</span>
            </button>
          </div>
        </form>
      </section>

      {/* Cash Table */}
      <section className="bg-white rounded-2xl shadow-sm border border-slate-200 flex flex-col overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col md:flex-row justify-between md:items-center gap-3">
          <h4 className="font-bold text-slate-700 flex items-center gap-2">💵 لیستی نەقدەکان</h4>
          <div className="flex flex-wrap items-center gap-2">
            {/* View Mode Toggle: Default by invoice for company cash */}
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
              <button
                type="button"
                onClick={() => setViewMode('by_invoice')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  viewMode === 'by_invoice'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                }`}
              >
                <Layers size={14} />
                <span>بەپێی ژمارەی وەسڵ ({invoiceCashGroups.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('by_item')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  viewMode === 'by_item'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                }`}
              >
                <List size={14} />
                <span>ئایتم بە ئایتم ({filteredSales.length})</span>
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
                  <th className="px-4 py-3 font-semibold">بڕی نەقد</th>
                  <th className="px-4 py-3 font-semibold">بەروار</th>
                  <th className="px-4 py-3 font-semibold text-center">کردارەکان</th>
                </tr>
              </thead>
              <tbody className="text-sm divide-y divide-slate-50">
                {viewMode === 'by_invoice' ? (
                  invoiceCashGroups.map(group => {
                    const isExpanded = expandedInvoices.has(group.id);
                    return (
                      <React.Fragment key={group.id}>
                        <tr className={`hover:bg-slate-50/70 transition ${isExpanded ? 'bg-emerald-50/20' : ''}`}>
                          <td className="px-4 py-4 font-bold text-slate-900">{group.relatedEntityId}</td>
                          <td className="px-4 py-4 text-slate-600">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-block text-xs font-mono font-bold bg-emerald-100 text-emerald-900 px-2 py-0.5 rounded-lg border border-emerald-300" dir="ltr">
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
                            <div className="font-black text-emerald-600 text-base" dir="ltr">
                              {group.totalAmount.toLocaleString()} د.ع
                            </div>
                          </td>
                          <td className="px-4 py-4 text-slate-500 text-xs font-mono" dir="ltr">
                            {format(group.date, 'yyyy-MM-dd HH:mm')}
                          </td>
                          <td className="px-4 py-4">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                onClick={() => printCompanyInvoiceCashPopup({
                                  invoiceNo: group.invoiceNo,
                                  companyName: group.relatedEntityId,
                                  date: group.date,
                                  totalAmount: group.totalAmount,
                                  items: group.items
                                })}
                                className="p-1.5 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 transition cursor-pointer"
                                title="چاپکردنی وەسڵ"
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
                                title="سڕینەوەی وەسڵ"
                              >
                                <Trash2 size={16} />
                              </button>
                            </div>
                          </td>
                        </tr>

                        {/* Accordion view for items in this invoice */}
                        {isExpanded && (
                          <tr className="bg-emerald-50/30 border-y border-emerald-100">
                            <td colSpan={5} className="px-6 py-3">
                              <div className="bg-white rounded-xl border border-emerald-200/80 p-3 shadow-inner">
                                <div className="text-xs font-bold text-slate-700 mb-2 flex items-center justify-between">
                                  <span className="flex items-center gap-1.5 text-emerald-900">
                                    <Package size={14} className="text-emerald-600" />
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
                                      <th className="px-3 py-1.5 font-semibold">بڕی نەقد</th>
                                      <th className="px-3 py-1.5 font-semibold w-12 text-center"></th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {group.items.map((item, idx) => (
                                      <tr key={item.id} className="hover:bg-slate-50/50">
                                        <td className="px-3 py-2 text-center text-slate-400 font-mono">{idx + 1}</td>
                                        <td className="px-3 py-2 font-medium text-slate-800">{item.description}</td>
                                        <td className="px-3 py-2 font-mono font-bold text-emerald-700" dir="ltr">{(Number(item.amount) || 0).toLocaleString()} د.ع</td>
                                        <td className="px-3 py-2 text-center">
                                          <button
                                            onClick={() => setDeletingSale(item)}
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
                  filteredSales.map(sale => (
                    <tr key={sale.id} className="hover:bg-slate-50/50 transition">
                      <td className="px-4 py-4 font-medium text-slate-900">{sale.relatedEntityId}</td>
                      <td className="px-4 py-4 text-slate-600">
                        <div>{sale.description}</div>
                        {sale.invoiceNo && (
                          <span className="inline-block mt-0.5 text-[11px] font-mono bg-emerald-50 text-emerald-700 px-1.5 py-0.5 rounded border border-emerald-200" dir="ltr">
                            وەسڵ: #{sale.invoiceNo}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-4 font-bold text-green-600" dir="ltr">{sale.amount.toLocaleString()}</td>
                      <td className="px-4 py-4 text-slate-500 text-xs font-mono" dir="ltr">{format(sale.date, 'yyyy-MM-dd HH:mm')}</td>
                      <td className="px-4 py-4">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => printTransaction(sale)}
                            className="p-1.5 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 transition"
                            title="چاپکردنی تەنها ئەمە"
                          >
                            <Printer size={16} />
                          </button>
                          <button
                            onClick={() => printStatement(sale.relatedEntityId || sale.description)}
                            className="p-1.5 bg-indigo-50 text-indigo-600 rounded-lg hover:bg-indigo-100 transition"
                            title="کەشف حیساب"
                          >
                            <FileText size={16} />
                          </button>
                          <button
                            onClick={() => setDeletingSale(sale)}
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
                {filteredSales.length === 0 && (
                  <tr>
                    <td colSpan={5} className="text-center py-8 text-slate-500">
                      هیچ تۆمارێکی نەقدی بەپێی ئەم فلتەرە نەدۆزرایەوە
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Delete Confirmation Modal for Single Cash Item */}
      <ConfirmModal
        isOpen={!!deletingSale}
        onClose={() => setDeletingSale(null)}
        onConfirm={confirmDeleteSale}
        title="سڕینەوەی تۆماری نەقد"
        message="ئایا دڵنیایت لە سڕینەوەی ئەم تۆمارەی نەقد؟"
        details={deletingSale ? [
          { label: targetName, value: deletingSale.relatedEntityId || '-' },
          { label: 'بڕی پارە', value: `${(deletingSale.amount || 0).toLocaleString()} د.ع` },
          { label: 'وردەکاری', value: deletingSale.description || '-' }
        ] : []}
      />

      {/* Delete Confirmation Modal for Invoice Group */}
      <ConfirmModal
        isOpen={!!deletingInvoiceGroup}
        onClose={() => setDeletingInvoiceGroup(null)}
        onConfirm={confirmDeleteInvoiceGroup}
        title="سڕینەوەی وەسڵی نەقد"
        message={`ئایا دڵنیایت لە سڕینەوەی سەرجەم تۆمارەکانی وەسڵی #${deletingInvoiceGroup?.invoiceNo}؟`}
        details={deletingInvoiceGroup ? [
          { label: 'ژمارەی سەر وەسڵ', value: `#${deletingInvoiceGroup.invoiceNo}` },
          { label: targetName, value: deletingInvoiceGroup.relatedEntityId },
          { label: 'ژمارەی کاڵاکان', value: `${deletingInvoiceGroup.items.length} کاڵا` },
          { label: 'کۆی نەقدی وەسڵ', value: `${deletingInvoiceGroup.totalAmount.toLocaleString()} د.ع` }
        ] : []}
      />
    </div>
  );
}
