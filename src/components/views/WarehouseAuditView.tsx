import React, { useState, useEffect, useMemo } from 'react';
import { collection, doc, onSnapshot, query, updateDoc } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { handleFirestoreError, OperationType } from '../../lib/firestoreErrors';
import { Item, Role } from '../../types';
import {
  Boxes,
  Search,
  Package,
  Printer,
  PackagePlus,
  Layers,
  Pencil,
  X,
  Check
} from 'lucide-react';
import { printWarehouseStockSummaryPopup } from '../../lib/statementPrinter';
import { normalizeKurdishArabicText } from '../../lib/similaritySearch';

interface WarehouseAuditViewProps {
  role: Role;
  onNavigateToEntry?: () => void;
  onNavigateToInventory?: () => void;
}

interface AggregatedStockItem {
  key: string;
  name: string;
  totalCartons: number;
  totalCartonBonus: number;
  totalPackets: number;
  totalPacketBonus: number;
  docs: Item[];
  showCarton: boolean;
  showPacket: boolean;
}

export default function WarehouseAuditView({
  onNavigateToEntry
}: WarehouseAuditViewProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [editingItem, setEditingItem] = useState<AggregatedStockItem | null>(null);
  const [editCartonQty, setEditCartonQty] = useState('');
  const [editPacketQty, setEditPacketQty] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    const q = query(collection(db, 'items'));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const itemsData: Item[] = [];
        snapshot.forEach((docSnap) => {
          itemsData.push({ id: docSnap.id, ...docSnap.data() } as Item);
        });
        setItems(itemsData);
        setLoading(false);
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'items');
      }
    );

    return () => {
      unsubscribe();
    };
  }, []);

  // Aggregate ALL items by normalized Name (keeping 0-stock items visible too)
  const aggregatedItems: AggregatedStockItem[] = useMemo(() => {
    const map = new Map<string, AggregatedStockItem>();

    items.forEach((item) => {
      const rawName = (item.name || '').trim();
      if (!rawName) return;
      const normKey = normalizeKurdishArabicText(rawName).toLowerCase();

      const cTotal =
        item.cartonQuantity !== undefined
          ? item.cartonQuantity
          : item.unitType === 'carton'
          ? item.quantity || 0
          : 0;
      const cBonus =
        item.cartonBonusQuantity ||
        (item.unitType === 'carton' ? item.bonusQuantity || 0 : 0) ||
        0;

      const pTotal =
        item.packetQuantity !== undefined
          ? item.packetQuantity
          : item.unitType === 'packet'
          ? item.quantity || 0
          : 0;
      const pBonus =
        item.packetBonusQuantity ||
        (item.unitType === 'packet' ? item.bonusQuantity || 0 : 0) ||
        0;

      if (!map.has(normKey)) {
        map.set(normKey, {
          key: normKey,
          name: rawName,
          totalCartons: cTotal,
          totalCartonBonus: cBonus,
          totalPackets: pTotal,
          totalPacketBonus: pBonus,
          docs: [item],
          showCarton: false,
          showPacket: false
        });
      } else {
        const ag = map.get(normKey)!;
        ag.totalCartons += cTotal;
        ag.totalCartonBonus += cBonus;
        ag.totalPackets += pTotal;
        ag.totalPacketBonus += pBonus;
        ag.docs.push(item);
      }
    });

    map.forEach((ag) => {
      const hasCarton =
        ag.totalCartons > 0 ||
        ag.docs.some(
          (d) =>
            d.unitType === 'carton' ||
            d.unitType === 'both' ||
            (d.cartonQuantity !== undefined && d.cartonQuantity > 0) ||
            Boolean(d.cartonCostPrice || d.cartonSellingPrice || d.cartonPurchaseCost)
        );
      const hasPacket =
        ag.totalPackets > 0 ||
        ag.docs.some(
          (d) =>
            d.unitType === 'packet' ||
            d.unitType === 'both' ||
            (d.packetQuantity !== undefined && d.packetQuantity > 0) ||
            Boolean(d.packetCostPrice || d.packetSellingPrice || d.packetPurchaseCost)
        );
      ag.showCarton = hasCarton || !hasPacket;
      ag.showPacket = hasPacket;
    });

    const rawQuery = searchTerm.trim();
    const normQuery = normalizeKurdishArabicText(rawQuery);

    let list = Array.from(map.values());
    if (normQuery) {
      list = list.filter((ag) =>
        normalizeKurdishArabicText(ag.name).includes(normQuery)
      );
      list.sort((a, b) => {
        const normA = normalizeKurdishArabicText(a.name);
        const normB = normalizeKurdishArabicText(b.name);
        const aStarts = normA.startsWith(normQuery);
        const bStarts = normB.startsWith(normQuery);
        if (aStarts && !bStarts) return -1;
        if (!aStarts && bStarts) return 1;
        return a.name.localeCompare(b.name, 'ckb');
      });
    } else {
      list.sort((a, b) => a.name.localeCompare(b.name, 'ckb'));
    }

    return list;
  }, [items, searchTerm]);

  const handlePrintStockSummary = () => {
    printWarehouseStockSummaryPopup({
      items: aggregatedItems.map((ag) => ({
        name: ag.name,
        totalCartons: ag.totalCartons,
        totalCartonBonus: ag.totalCartonBonus,
        totalPackets: ag.totalPackets,
        totalPacketBonus: ag.totalPacketBonus
      })),
      totalCartonsAll: aggregatedItems.reduce((acc, a) => acc + a.totalCartons, 0),
      totalCartonBonusAll: aggregatedItems.reduce(
        (acc, a) => acc + a.totalCartonBonus,
        0
      ),
      totalPacketsAll: aggregatedItems.reduce((acc, a) => acc + a.totalPackets, 0),
      totalPacketBonusAll: aggregatedItems.reduce(
        (acc, a) => acc + a.totalPacketBonus,
        0
      ),
      date: Date.now(),
      simpleAuditOnly: true
    });
  };

  const grandTotalCartons = useMemo(
    () => aggregatedItems.reduce((acc, a) => acc + a.totalCartons, 0),
    [aggregatedItems]
  );
  const grandTotalPackets = useMemo(
    () => aggregatedItems.reduce((acc, a) => acc + a.totalPackets, 0),
    [aggregatedItems]
  );

  const openEditModal = (ag: AggregatedStockItem) => {
    setEditingItem(ag);
    setEditCartonQty(String(ag.totalCartons));
    setEditPacketQty(String(ag.totalPackets));
    setSaveError('');
  };

  const closeEditModal = () => {
    if (saving) return;
    setEditingItem(null);
    setSaveError('');
  };

  const applyUnitDelta = async (
    docs: Item[],
    unit: 'carton' | 'packet',
    delta: number
  ) => {
    if (delta === 0 || docs.length === 0) return;

    const getBatchUnitQty = (d: Item) => {
      const total = Number(d.quantity || 0);
      if (unit === 'packet') {
        return d.packetQuantity !== undefined
          ? Number(d.packetQuantity)
          : d.unitType === 'packet'
          ? total
          : 0;
      }
      return d.cartonQuantity !== undefined
        ? Number(d.cartonQuantity)
        : d.unitType === 'carton'
        ? total
        : 0;
    };

    if (delta > 0) {
      const sorted = [...docs].sort((a, b) => {
        const aHasPrice =
          unit === 'packet'
            ? Boolean(a.packetCostPrice || a.packetPurchaseCost || a.packetSellingPrice)
            : Boolean(
                a.cartonCostPrice ||
                  a.cartonPurchaseCost ||
                  a.cartonSellingPrice ||
                  a.costPrice
              );
        const bHasPrice =
          unit === 'packet'
            ? Boolean(b.packetCostPrice || b.packetPurchaseCost || b.packetSellingPrice)
            : Boolean(
                b.cartonCostPrice ||
                  b.cartonPurchaseCost ||
                  b.cartonSellingPrice ||
                  b.costPrice
              );
        if (aHasPrice !== bHasPrice) return aHasPrice ? -1 : 1;
        return (b.createdAt || 0) - (a.createdAt || 0);
      });

      const target = sorted[0];
      const curTotal = Number(target.quantity || 0);
      const curUnitQty = getBatchUnitQty(target);
      const updates: Record<string, any> = {
        quantity: curTotal + delta
      };

      if (unit === 'carton') {
        updates.cartonQuantity = curUnitQty + delta;
        if (target.cartonPurchasedQuantity !== undefined) {
          updates.cartonPurchasedQuantity =
            Number(target.cartonPurchasedQuantity) + delta;
        }
      } else {
        updates.packetQuantity = curUnitQty + delta;
        if (target.packetPurchasedQuantity !== undefined) {
          updates.packetPurchasedQuantity =
            Number(target.packetPurchasedQuantity) + delta;
        }
      }

      await updateDoc(doc(db, 'items', target.id), updates);
      Object.assign(target, updates);
      return;
    }

    let remaining = Math.abs(delta);
    const sorted = [...docs].sort((a, b) => {
      const aQty = getBatchUnitQty(a);
      const bQty = getBatchUnitQty(b);
      if (aQty > 0 && bQty <= 0) return -1;
      if (bQty > 0 && aQty <= 0) return 1;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    for (const target of sorted) {
      if (remaining <= 0) break;
      const curTotal = Number(target.quantity || 0);
      const curUnitQty = getBatchUnitQty(target);
      if (curUnitQty <= 0) continue;

      const deduct = Math.min(remaining, curUnitQty);
      const newUnitQty = Math.max(0, curUnitQty - deduct);
      const updates: Record<string, any> = {
        quantity: Math.max(0, curTotal - deduct)
      };

      if (unit === 'carton') {
        updates.cartonQuantity = newUnitQty;
        if (target.cartonPurchasedQuantity !== undefined) {
          updates.cartonPurchasedQuantity = Math.max(
            0,
            Number(target.cartonPurchasedQuantity) - deduct
          );
        }
        if (
          target.cartonBonusQuantity !== undefined &&
          newUnitQty < Number(target.cartonBonusQuantity)
        ) {
          updates.cartonBonusQuantity = newUnitQty;
        }
      } else {
        updates.packetQuantity = newUnitQty;
        if (target.packetPurchasedQuantity !== undefined) {
          updates.packetPurchasedQuantity = Math.max(
            0,
            Number(target.packetPurchasedQuantity) - deduct
          );
        }
        if (
          target.packetBonusQuantity !== undefined &&
          newUnitQty < Number(target.packetBonusQuantity)
        ) {
          updates.packetBonusQuantity = newUnitQty;
        }
      }

      await updateDoc(doc(db, 'items', target.id), updates);
      Object.assign(target, updates);
      remaining -= deduct;
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;

    const newCartons = editingItem.showCarton
      ? Number(editCartonQty.trim() === '' ? 0 : editCartonQty)
      : editingItem.totalCartons;
    const newPackets = editingItem.showPacket
      ? Number(editPacketQty.trim() === '' ? 0 : editPacketQty)
      : editingItem.totalPackets;

    if (
      !Number.isFinite(newCartons) ||
      newCartons < 0 ||
      !Number.isFinite(newPackets) ||
      newPackets < 0
    ) {
      setSaveError('تکایە ژمارەیەکی دروست بنووسە.');
      return;
    }

    const deltaC = newCartons - editingItem.totalCartons;
    const deltaP = newPackets - editingItem.totalPackets;

    if (deltaC === 0 && deltaP === 0) {
      setEditingItem(null);
      return;
    }

    setSaving(true);
    setSaveError('');
    try {
      const workingDocs = editingItem.docs.map((d) => ({ ...d }));
      if (deltaC !== 0) {
        await applyUnitDelta(workingDocs, 'carton', deltaC);
      }
      if (deltaP !== 0) {
        await applyUnitDelta(workingDocs, 'packet', deltaP);
      }
      setEditingItem(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'items');
      setSaveError('هەڵەیەک ڕوویدا لە کاتی پاشەکەوتکردن.');
    } finally {
      setSaving(false);
    }
  };

  const formatSimpleQty = (ag: AggregatedStockItem) => {
    const parts: string[] = [];
    if (ag.totalCartons > 0) {
      parts.push(`${ag.totalCartons.toLocaleString()} کارتۆن`);
    }
    if (ag.totalPackets > 0) {
      parts.push(`${ag.totalPackets.toLocaleString()} پاکەت`);
    }
    if (parts.length === 0) {
      return '0';
    }
    return parts.join(' و ');
  };

  return (
    <div className="space-y-6" dir="rtl">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-5 rounded-3xl border border-slate-200/80 shadow-xs">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-md shadow-indigo-100">
            <Boxes size={26} />
          </div>
          <div>
            <h2 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
              جەردی کۆگا
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              لیستی کاڵاکانی کۆگا (ناوی کاڵا و بڕی کاڵا)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={handlePrintStockSummary}
            className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs hover:shadow-md transition active:scale-[0.98]"
          >
            <Printer size={16} />
            <span>چاپکردنی جەردی کۆگا</span>
          </button>

          {onNavigateToEntry && (
            <button
              type="button"
              onClick={onNavigateToEntry}
              className="flex items-center justify-center gap-2 px-3.5 py-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-xl text-xs sm:text-sm font-bold border border-indigo-200 transition"
              title="داخڵکردنی کاڵای نوێ"
            >
              <PackagePlus size={16} />
              <span className="hidden md:inline">داخڵکردنی کاڵا</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex items-center gap-3.5">
          <div className="w-11 h-11 bg-indigo-50 text-indigo-600 rounded-xl flex items-center justify-center shrink-0">
            <Layers size={22} />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-500 font-medium truncate">
              جۆری کاڵاکان
            </div>
            <div className="text-xl sm:text-2xl font-black text-slate-800 tracking-tight">
              {aggregatedItems.length}
            </div>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-indigo-200 shadow-xs flex items-center gap-3.5 bg-linear-to-br from-indigo-50/40 to-white">
          <div className="w-11 h-11 bg-indigo-600 text-white rounded-xl flex items-center justify-center shrink-0 shadow-xs">
            <Boxes size={22} />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-indigo-800 font-bold truncate">
              کۆی گشتی کارتۆن
            </div>
            <div
              className="text-xl sm:text-2xl font-black text-indigo-700 tracking-tight"
              dir="ltr"
            >
              {grandTotalCartons.toLocaleString()}
            </div>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex items-center gap-3.5">
          <div className="w-11 h-11 bg-emerald-50 text-emerald-600 rounded-xl flex items-center justify-center shrink-0">
            <Package size={22} />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-500 font-medium truncate">
              کۆی گشتی پاکەت
            </div>
            <div
              className="text-xl sm:text-2xl font-black text-slate-800 tracking-tight"
              dir="ltr"
            >
              {grandTotalPackets.toLocaleString()}
            </div>
          </div>
        </div>
      </div>

      {/* Search Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1">
          <input
            type="text"
            placeholder="گەڕان بەپێی ناوی کاڵا..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pr-10 pl-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm font-medium focus:ring-2 focus:ring-indigo-500 focus:bg-white outline-none transition"
          />
          <Search size={18} className="absolute right-3.5 top-3 text-slate-400" />
        </div>

        <div className="text-xs font-bold text-slate-600 px-3 py-2 bg-slate-100 rounded-xl whitespace-nowrap">
          {aggregatedItems.length} کاڵا
        </div>
      </div>

      {/* Clean Simple Audit Table: Only Item Name & Item Quantity */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-500 font-bold">
            خەریکی بارکردنی زانیارییەکانە...
          </div>
        ) : aggregatedItems.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <div className="w-14 h-14 bg-slate-100 text-slate-400 rounded-2xl flex items-center justify-center mx-auto">
              <Boxes size={28} />
            </div>
            <p className="text-slate-600 font-bold text-sm">
              هیچ کاڵایەک نەدۆزرایەوە
            </p>
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="text-xs text-indigo-600 font-bold hover:underline"
              >
                سڕینەوەی وشەی گەڕان
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-700 text-xs sm:text-sm font-black">
                  <th className="py-3.5 px-4 w-16 text-center">#</th>
                  <th className="py-3.5 px-4">ناوی کاڵا</th>
                  <th className="py-3.5 px-4 text-center w-56">بڕی کاڵا</th>
                  <th className="py-3.5 px-3 text-center w-16"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs sm:text-sm">
                {aggregatedItems.map((ag, idx) => {
                  const isZero = ag.totalCartons <= 0 && ag.totalPackets <= 0;
                  return (
                    <tr
                      key={ag.key}
                      className="hover:bg-slate-50/70 transition-colors"
                    >
                      <td className="py-3.5 px-4 text-center font-mono text-xs text-slate-500 font-bold">
                        {idx + 1}
                      </td>
                      <td className="py-3.5 px-4 font-black text-slate-900 text-sm sm:text-base">
                        <div className="flex items-center gap-2.5">
                          <div
                            className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                              isZero
                                ? 'bg-slate-100 text-slate-400'
                                : 'bg-indigo-50 text-indigo-600'
                            }`}
                          >
                            <Package size={16} />
                          </div>
                          <span className={isZero ? 'text-slate-500' : ''}>
                            {ag.name}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <span
                          className={`inline-block font-mono font-black text-sm sm:text-base px-3.5 py-1.5 rounded-xl border ${
                            isZero
                              ? 'text-rose-700 bg-rose-50 border-rose-200'
                              : 'text-indigo-700 bg-indigo-50 border-indigo-100'
                          }`}
                          dir="ltr"
                        >
                          {formatSimpleQty(ag)}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 text-center">
                        <button
                          type="button"
                          onClick={() => openEditModal(ag)}
                          className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-slate-100 hover:bg-indigo-600 text-slate-600 hover:text-white transition active:scale-95"
                          title="دەستکاریکردنی عەدەدی کاڵا"
                          aria-label="دەستکاریکردنی عەدەدی کاڵا"
                        >
                          <Pencil size={16} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Minimal Quantity-Only Edit Modal */}
      {editingItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          dir="rtl"
          onClick={closeEditModal}
        >
          <div
            className="bg-white w-full max-w-sm rounded-2xl border border-slate-200 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <h3 className="font-black text-slate-900 text-base truncate pl-2">
                {editingItem.name}
              </h3>
              <button
                type="button"
                onClick={closeEditModal}
                disabled={saving}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 text-slate-500 flex items-center justify-center transition"
                aria-label="داخستن"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="p-5 space-y-4">
              {editingItem.showCarton && (
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1.5">
                    عەدەدی کارتۆن
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    value={editCartonQty}
                    onChange={(e) => setEditCartonQty(e.target.value)}
                    disabled={saving}
                    autoFocus
                    className="w-full px-4 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono font-black text-lg text-slate-900 text-center focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 focus:bg-white outline-none transition"
                    dir="ltr"
                  />
                </div>
              )}

              {editingItem.showPacket && (
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1.5">
                    عەدەدی پاکەت
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    value={editPacketQty}
                    onChange={(e) => setEditPacketQty(e.target.value)}
                    disabled={saving}
                    autoFocus={!editingItem.showCarton}
                    className="w-full px-4 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono font-black text-lg text-slate-900 text-center focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 focus:bg-white outline-none transition"
                    dir="ltr"
                  />
                </div>
              )}

              {saveError && (
                <p className="text-xs font-bold text-rose-600 text-center">
                  {saveError}
                </p>
              )}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-xl text-sm font-bold transition active:scale-[0.98]"
                >
                  <Check size={16} />
                  <span>{saving ? 'پاشەکەوتکردن...' : 'پاشەکەوتکردن'}</span>
                </button>
                <button
                  type="button"
                  onClick={closeEditModal}
                  disabled={saving}
                  className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-700 rounded-xl text-sm font-bold transition"
                >
                  پاشگەزبوونەوە
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
