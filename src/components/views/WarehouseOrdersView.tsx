import React, { useState, useEffect, useMemo } from 'react';
import { collection, query, onSnapshot, addDoc, doc, updateDoc, deleteDoc, getDoc, setDoc, orderBy, where, getDocs } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { handleFirestoreError, OperationType } from '../../lib/firestoreErrors';
import { Item, CashvanTransfer, CashvanRequisition, Order } from '../../types';
import {
  Plus,
  Search,
  Check,
  Send,
  Printer,
  Truck,
  ClipboardList,
  CheckCircle2,
  Clock,
  Eye,
  X,
  Package,
  Edit2,
  Trash2,
  AlertTriangle,
  ShoppingCart,
  Store,
  User,
  Calendar,
  Gift,
  CheckCircle,
  FileText,
  Boxes,
  ArrowRight,
  Filter,
  DollarSign
} from 'lucide-react';
import { format, isSameDay } from 'date-fns';
import ConfirmModal from '../common/ConfirmModal';
import {
  deductWarehouseStock,
  restoreWarehouseStock,
  mergeCashvanInventoryItems,
  upsertCashvanInventoryEntry
} from '../../lib/invoiceSync';
import { renderReceiptHeaderHtml, printHtml, mergeReceiptItemsWithGifts } from '../../lib/statementPrinter';
import { normalizeKurdishArabicText } from '../../lib/similaritySearch';

export default function WarehouseOrdersView() {
  const [items, setItems] = useState<Item[]>([]);
  const [cashvans, setCashvans] = useState<any[]>([]);
  const [transfers, setTransfers] = useState<CashvanTransfer[]>([]);
  const [requisitions, setRequisitions] = useState<CashvanRequisition[]>([]);
  const [repOrders, setRepOrders] = useState<Order[]>([]);
  const [selectedVanInventory, setSelectedVanInventory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  // Active Sub-Tab:
  // 'all_feed' -> All Orders & Requisitions combined
  // 'rep_orders' -> Rep market orders (تەڵەبیەی مەندووب)
  // 'cashvan_reqs' -> Cashvan requisitions (تەڵەبیەی پێشوەختەی کاشڤان)
  // 'direct_transfer' -> Direct Van Loading (پێدانی ڕاستەوخۆ)
  // 'van_inventory' -> Van inventories (کاڵای نێو ڤانەکان)
  // 'history' -> Transfers history (مێژووی وەسڵەکان)
  const [activeTab, setActiveTab] = useState<'all_feed' | 'rep_orders' | 'cashvan_reqs' | 'direct_transfer' | 'van_inventory' | 'history'>('all_feed');

  // Direct Transfer State
  const [selectedCashvan, setSelectedCashvan] = useState('');
  const [cart, setCart] = useState<{ item: Item; quantity: number; unit: 'carton' | 'packet' }[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);

  // Rep Order Details Modal, Edit & Fulfillment
  const [viewingOrder, setViewingOrder] = useState<Order | null>(null);
  const [fulfillingOrder, setFulfillingOrder] = useState<Order | null>(null);
  const [deletingOrder, setDeletingOrder] = useState<Order | null>(null);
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
  const [repOrderFilter, setRepOrderFilter] = useState<'all' | 'pending' | 'completed'>('all');
  const [repOrderSearch, setRepOrderSearch] = useState('');

  // Cashvan Requisition Details Modal & Actions
  const [viewingRequisition, setViewingRequisition] = useState<CashvanRequisition | null>(null);
  const [editingRequisition, setEditingRequisition] = useState<CashvanRequisition | null>(null);
  const [editReqItems, setEditReqItems] = useState<{ itemId: string; name: string; quantity: number; unit: 'carton' | 'packet'; price?: number }[]>([]);
  const [editReqNotes, setEditReqNotes] = useState('');
  const [editReqCashvanName, setEditReqCashvanName] = useState('');
  const [editReqStatus, setEditReqStatus] = useState<'pending' | 'preparing' | 'ready' | 'completed' | 'cancelled'>('pending');
  const [editReqSearchTerm, setEditReqSearchTerm] = useState('');
  const [deletingRequisition, setDeletingRequisition] = useState<CashvanRequisition | null>(null);
  const [reqFilter, setReqFilter] = useState<'all' | 'pending' | 'completed'>('all');
  const [reqSearch, setReqSearch] = useState('');

  // Edit & Delete State for Transfers
  const [deletingTransfer, setDeletingTransfer] = useState<CashvanTransfer | null>(null);
  const [editingTransfer, setEditingTransfer] = useState<CashvanTransfer | null>(null);
  const [editCashvanName, setEditCashvanName] = useState('');
  const [editItems, setEditItems] = useState<{ itemId: string; name: string; quantity: number; unit: 'carton' | 'packet'; price: number; barcode?: string }[]>([]);
  const [editSearchTerm, setEditSearchTerm] = useState('');

  // Van Inventory Item Delete
  const [deletingVanItem, setDeletingVanItem] = useState<any | null>(null);
  const [returnToWarehouseOnDelete, setReturnToWarehouseOnDelete] = useState<boolean>(true);

  // Global search for feed
  const [feedSearch, setFeedSearch] = useState('');

  // 1. Fetch Items
  useEffect(() => {
    const unsubItems = onSnapshot(
      query(collection(db, 'items')),
      (snapshot) => {
        const data: Item[] = [];
        snapshot.forEach(doc => data.push({ id: doc.id, ...doc.data() } as Item));
        setItems(data);
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'items')
    );

    // 2. Fetch Cashvans & Reps
    const unsubCashvans = onSnapshot(
      query(collection(db, 'cashvans')),
      (snapshot) => {
        const data: any[] = [];
        snapshot.forEach(doc => data.push({ id: doc.id, ...doc.data() }));
        setCashvans(prev => {
          const reps = prev.filter(p => p.isRep);
          const combined = [...reps, ...data];
          return Array.from(new Map(combined.map(item => [item.name, item])).values());
        });
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'cashvans')
    );

    const unsubReps = onSnapshot(
      query(collection(db, 'reps')),
      (snapshot) => {
        const data: any[] = [];
        snapshot.forEach(doc => data.push({ id: doc.id, ...doc.data(), isRep: true }));
        setCashvans(prev => {
          const cvs = prev.filter(p => !p.isRep);
          const combined = [...cvs, ...data];
          return Array.from(new Map(combined.map(item => [item.name, item])).values());
        });
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'reps')
    );

    // 3. Fetch Transfers
    const unsubTransfers = onSnapshot(
      query(collection(db, 'cashvan_transfers')),
      (snapshot) => {
        const data: CashvanTransfer[] = [];
        snapshot.forEach(doc => data.push({ id: doc.id, ...doc.data() } as CashvanTransfer));
        setTransfers(data.sort((a, b) => b.date - a.date));
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'cashvan_transfers')
    );

    // 4. Fetch Cashvan Requisitions
    const unsubReqs = onSnapshot(
      query(collection(db, 'cashvan_requisitions')),
      (snapshot) => {
        const data: CashvanRequisition[] = [];
        snapshot.forEach(doc => data.push({ id: doc.id, ...doc.data() } as CashvanRequisition));
        setRequisitions(data.sort((a, b) => b.createdAt - a.createdAt));
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'cashvan_requisitions')
    );

    // 5. Fetch Rep Orders
    const unsubOrders = onSnapshot(
      query(collection(db, 'orders'), orderBy('timestamp', 'desc')),
      (snapshot) => {
        const data: Order[] = [];
        snapshot.forEach(doc => {
          const ord = { id: doc.id, ...doc.data() } as Order;
          if (ord.status !== 'deleted') {
            data.push(ord);
          }
        });
        setRepOrders(data);
        setLoading(false);
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'orders')
    );

    return () => {
      unsubItems();
      unsubCashvans();
      unsubReps();
      unsubTransfers();
      unsubReqs();
      unsubOrders();
    };
  }, []);

  // Listen to selected cashvan inventory
  useEffect(() => {
    if (!selectedCashvan) {
      setSelectedVanInventory([]);
      return;
    }
    const qInv = query(collection(db, 'cashvan_inventory'));
    const unsub = onSnapshot(
      qInv,
      (snap) => {
        const vanItems: any[] = [];
        const cleanTarget = selectedCashvan.trim().toLowerCase();
        snap.forEach(d => {
          const data = d.data();
          if ((data.cashvanName || '').trim().toLowerCase() === cleanTarget) {
            vanItems.push({ id: d.id, ...data });
          }
        });
        const merged = mergeCashvanInventoryItems(vanItems).sort(
          (a, b) => (Number(b.quantity || 0) > 0 ? 1 : 0) - (Number(a.quantity || 0) > 0 ? 1 : 0)
        );
        setSelectedVanInventory(merged);
      },
      (error) => handleFirestoreError(error, OperationType.GET, 'cashvan_inventory')
    );
    return () => unsub();
  }, [selectedCashvan]);

  // Counts & Stats
  const pendingRepOrders = repOrders.filter(o => o.status === 'pending');
  const completedRepOrders = repOrders.filter(o => o.status === 'completed');

  const pendingRequisitions = requisitions.filter(r => r.status === 'pending' || r.status === 'preparing');
  const completedRequisitions = requisitions.filter(r => r.status === 'completed');

  // Combined Feed Items
  const combinedFeed = React.useMemo(() => {
    const list: {
      id: string;
      source: 'rep_order' | 'cashvan_req';
      timestamp: number;
      requesterName: string;
      targetName: string;
      status: string;
      itemCount: number;
      giftCount: number;
      totalAmount?: number;
      paymentType?: string;
      rawOrder?: Order;
      rawReq?: CashvanRequisition;
    }[] = [];

    repOrders.forEach(o => {
      const giftCount = o.items.reduce((s, it) => s + (it.giftQuantity || 0), 0);
      const regularCount = o.items.reduce((s, it) => s + (it.quantity || 0), 0);
      list.push({
        id: o.id,
        source: 'rep_order',
        timestamp: o.timestamp,
        requesterName: o.repName || 'مەندووب',
        targetName: o.marketName || 'مارکێت',
        status: o.status || 'pending',
        itemCount: regularCount,
        giftCount,
        totalAmount: o.totalAmount,
        paymentType: o.paymentType,
        rawOrder: o
      });
    });

    requisitions.forEach(r => {
      const totalUnits = r.items.reduce((s, it) => s + (it.quantity || 0), 0);
      list.push({
        id: r.id,
        source: 'cashvan_req',
        timestamp: r.createdAt,
        requesterName: r.cashvanName || 'کاشڤان',
        targetName: 'بارکردن بۆ ناو ڤان',
        status: r.status || 'pending',
        itemCount: totalUnits,
        giftCount: 0,
        rawReq: r
      });
    });

    return list.sort((a, b) => b.timestamp - a.timestamp);
  }, [repOrders, requisitions]);

  const filteredFeed = combinedFeed.filter(item => {
    if (!feedSearch.trim()) return true;
    const term = feedSearch.toLowerCase();
    return (
      item.requesterName.toLowerCase().includes(term) ||
      item.targetName.toLowerCase().includes(term) ||
      (item.rawOrder?.invoiceNo && item.rawOrder.invoiceNo.toLowerCase().includes(term)) ||
      (item.rawOrder?.items && item.rawOrder.items.some(i => i.name.toLowerCase().includes(term))) ||
      (item.rawReq?.items && item.rawReq.items.some(i => i.name.toLowerCase().includes(term)))
    );
  });

  // --- ACTIONS: REP ORDER ---

  // Fulfill / Prepare Rep Order (Deduct from warehouse stock, mark completed & post to accounts)
  const handleFulfillRepOrder = async (order: Order) => {
    setIsProcessing(true);
    try {
      // If not already deducted on order creation, deduct now
      if (!(order as any).stockDeducted) {
        await deductWarehouseStock(order.items);
      }

      // Mark order as completed & accepted by warehouse
      await updateDoc(doc(db, 'orders', order.id), {
        status: 'completed',
        acceptedByWarehouse: true,
        fulfilledAt: Date.now(),
        stockDeducted: true
      });

      // Post to accounts (transactions collection) immediately upon warehouse acceptance
      const pType = (order.paymentStatus === 'cash' || (order as any).paymentType === 'cash') ? 'cash' : 'debt';
      const invKey = order.invoiceId || (order as any).invoiceNo || order.id;

      const qT = query(collection(db, 'transactions'), where('invoiceNo', '==', invKey));
      const snapT = await getDocs(qT);
      if (snapT.empty) {
        await addDoc(collection(db, 'transactions'), {
          type: pType,
          invoiceNo: invKey,
          amount: Number(order.totalAmount) || 0,
          date: Date.now(),
          description: pType === 'cash' 
            ? `نەقدی داواکاری مەندووب (${order.repName || 'مەندووب'}) بۆ (${order.marketName || 'مارکێت'})` 
            : `قەرزی داواکاری مەندووب (${order.repName || 'مەندووب'}) بۆ (${order.marketName || 'مارکێت'})`,
          relatedEntityId: order.marketName || 'مارکێت',
          repName: order.repName,
          orderId: order.id
        });
      }

      // Update Rep's totalSales and totalProfit directly now that order is accepted
      if (order.repName) {
        const repSnap = await getDocs(query(collection(db, 'reps'), where('name', '==', order.repName.trim())));
        if (!repSnap.empty) {
          const rDoc = repSnap.docs[0];
          await updateDoc(doc(db, 'reps', rDoc.id), {
            totalSales: (rDoc.data().totalSales || 0) + (order.totalAmount || 0),
            totalProfit: (rDoc.data().totalProfit || 0) + (order.totalProfit || 0)
          });
        }
      }

      setFulfillingOrder(null);
      alert('تەڵەبیەی مەندووب بە سەرکەوتوویی لەلایەن کۆگاوە قبوڵکرا و تۆمارکرا لە حیسابات');
    } catch (err) {
      console.error(err);
      alert('هەڵەیەک ڕوویدا لە ئامادەکردنی تەڵەبیە');
    } finally {
      setIsProcessing(false);
    }
  };

  // Start Editing Rep Order
  const handleStartEditOrder = (order: Order) => {
    setEditingOrder(order);
    setEditOrderMarketName(order.marketName || '');
    setEditOrderRepName(order.repName || '');
    setEditOrderPaymentType(order.paymentStatus || order.paymentType || 'debt');
    const merged = mergeReceiptItemsWithGifts(order.items || [], items);
    setEditOrderItems(
      merged.map((it) => ({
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

  // Add Item to Edit Order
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

  // Update Edit Order Item Qty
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

  // Update Edit Order Item Unit
  const handleUpdateEditOrderItemUnit = (index: number, newUnit: 'carton' | 'packet') => {
    setEditOrderItems((prev) =>
      prev.map((it, idx) => {
        if (idx === index) {
          const matchingWarehouseItem = items.find((w) => w.id === it.itemId);
          let newPrice = it.price;
          if (matchingWarehouseItem) {
            newPrice = newUnit === 'packet'
              ? (matchingWarehouseItem.packetSellingPrice || matchingWarehouseItem.sellingPrice || 0)
              : (matchingWarehouseItem.cartonSellingPrice || matchingWarehouseItem.sellingPrice || 0);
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

  // Update Edit Order Item Price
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

  // Update Edit Order Gift Qty
  const handleUpdateEditOrderItemGiftQty = (index: number, giftQty: number) => {
    const cleanGiftQty = Math.round(giftQty * 100) / 100;
    setEditOrderItems((prev) =>
      prev.map((it, idx) => {
        if (idx === index) {
          const safeGift = Math.max(0, cleanGiftQty);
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

  // Remove Edit Order Item
  const handleRemoveEditOrderItem = (index: number) => {
    setEditOrderItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  // Save Edited Rep Order
  const handleSaveEditedOrder = async () => {
    if (!editingOrder) return;
    if (editOrderItems.length === 0) {
      alert('تکایە بەلایەنی کەم یەک کاڵا لە داواکارییەکە دابنێ');
      return;
    }

    setIsProcessing(true);
    try {
      let calculatedTotal = 0;
      let calculatedProfit = 0;

      const orderItems = editOrderItems.map(it => {
        const itemObj = items.find(i => i.id === it.itemId || i.name === it.name);
        const itemCost = it.unit === 'packet'
          ? (itemObj?.packetCostPrice || itemObj?.costPrice || 0)
          : (itemObj?.cartonCostPrice || itemObj?.costPrice || 0);
        const qty = Number(it.quantity) || 0;
        const giftQty = Number(it.giftQuantity) || 0;
        const price = qty > 0 ? (Number(it.price) || 0) : 0;
        const lineTotal = qty * price;
        const lineProfit = lineTotal - ((qty + giftQty) * itemCost);

        calculatedTotal += lineTotal;
        calculatedProfit += lineProfit;

        return {
          itemId: it.itemId,
          name: it.name,
          quantity: qty,
          giftQuantity: giftQty,
          unit: it.unit,
          price,
          totalPrice: lineTotal,
          isGift: qty <= 0 && giftQty > 0
        };
      });

      const wasDeducted = Boolean((editingOrder as any).stockDeducted) || editingOrder.status === 'completed';
      if (wasDeducted && editingOrder.items && editingOrder.items.length > 0) {
        await restoreWarehouseStock(editingOrder.items as any);
        await deductWarehouseStock(orderItems);
      }

      const payload: any = {
        items: orderItems,
        totalAmount: calculatedTotal,
        totalProfit: calculatedProfit,
        paymentStatus: editOrderPaymentType,
        paymentType: editOrderPaymentType,
        stockDeducted: wasDeducted,
        lastEditedAt: Date.now(),
        lastEditedBy: 'warehouse'
      };

      await updateDoc(doc(db, 'orders', editingOrder.id), payload);

      // Keep market transaction in sync if it exists
      const invKey = editingOrder.invoiceId || (editingOrder as any).invoiceNo || editingOrder.id;
      const qT = query(collection(db, 'transactions'), where('invoiceNo', '==', invKey));
      const snapT = await getDocs(qT);
      if (!snapT.empty) {
        for (const tDoc of snapT.docs) {
          await updateDoc(doc(db, 'transactions', tDoc.id), {
            type: editOrderPaymentType === 'cash' ? 'cash' : 'debt',
            amount: calculatedTotal,
            description: editOrderPaymentType === 'cash'
              ? `نەقدی داواکاری مەندووب (${editingOrder.repName || ''}) بۆ (${editingOrder.marketName || ''})`
              : `قەرزی داواکاری مەندووب (${editingOrder.repName || ''}) بۆ (${editingOrder.marketName || ''})`,
            relatedEntityId: editingOrder.marketName || ''
          });
        }
      }

      setEditingOrder(null);
      alert('دەستکاریکردنی تەڵەبیە بە سەرکەوتوویی پاشەکەوت کرا و کۆگا نوێکرایەوە');
    } catch (err) {
      console.error(err);
      alert('هەڵەیەک ڕوویدا لە پاشەکەوتکردنی دەستکارییەکان');
    } finally {
      setIsProcessing(false);
    }
  };

  // Delete Rep Order
  const handleDeleteRepOrder = async () => {
    if (!deletingOrder) return;
    try {
      const wasDeducted = Boolean((deletingOrder as any).stockDeducted) || deletingOrder.status === 'completed';
      if (wasDeducted && deletingOrder.items && deletingOrder.items.length > 0) {
        await restoreWarehouseStock(deletingOrder.items as any);
      }
      await updateDoc(doc(db, 'orders', deletingOrder.id), { status: 'deleted' });

      const invKey = deletingOrder.invoiceId || (deletingOrder as any).invoiceNo || deletingOrder.id;
      const qT = query(collection(db, 'transactions'), where('invoiceNo', '==', invKey));
      const snapT = await getDocs(qT);
      for (const tDoc of snapT.docs) {
        await deleteDoc(doc(db, 'transactions', tDoc.id));
      }

      setDeletingOrder(null);
      alert('تەڵەبیەکە بە سەرکەوتوویی سڕایەوە و کاڵاکان گەڕێندرانەوە بۆ کۆگا');
    } catch (err) {
      console.error(err);
      alert('هەڵەیەک ڕوویدا لە سڕینەوەی تەڵەبیە');
    }
  };

  // Print Rep Order Slip (A4 Portrait)
  const printRepOrderSlip = async (order: Order) => {
    const invoiceId = (order.invoiceId || (order as any).invoiceNo || order.id).toString();
    const cleanMarket = (order.marketName || '').trim();
    const isDebtOrder = order.paymentStatus === 'debt' || (order as any).paymentType === 'debt';

    const mergedItems = mergeReceiptItemsWithGifts(order.items || [], items);

    let totalUnits = 0;
    let totalGifts = 0;
    let computedGrandTotal = 0;

    const itemsHtml = mergedItems.map((item, idx) => {
      const unitLabel = item.unit === 'packet' ? 'پاکەت' : 'کارتۆن';
      totalUnits += item.soldQuantity;
      totalGifts += item.giftQuantity;
      computedGrandTotal += item.lineTotal;

      return `
        <tr>
          <td style="text-align: center; border: 1.5px solid #1e3a8a; padding: 8px; color: #000; font-weight: 800;">${idx + 1}</td>
          <td style="border: 1.5px solid #1e3a8a; padding: 8px; font-weight: 900; color: #000;">${item.name}</td>
          <td style="text-align: center; border: 1.5px solid #1e3a8a; padding: 8px; font-weight: 900; font-size: 14px; color: #000;">${item.soldQuantity}</td>
          <td style="text-align: center; border: 1.5px solid #1e3a8a; padding: 8px; color: #92400e; font-weight: 900;">${item.giftQuantity > 0 ? item.giftQuantity + ' 🎁' : '-'}</td>
          <td style="text-align: center; border: 1.5px solid #1e3a8a; padding: 8px; color: #000; font-weight: 800;">${unitLabel}</td>
          <td style="text-align: left; border: 1.5px solid #1e3a8a; padding: 8px; font-family: monospace; color: #1e3a8a; font-weight: 900;" dir="ltr">${item.soldQuantity > 0 ? item.price.toLocaleString() : '0'} د.ع</td>
          <td style="text-align: left; border: 1.5px solid #1e3a8a; padding: 8px; font-weight: 900; font-family: monospace; color: #000;" dir="ltr">${item.lineTotal.toLocaleString()} د.ع</td>
        </tr>
      `;
    }).join('');

    const finalOrderTotal = computedGrandTotal > 0 ? computedGrandTotal : (Number(order.totalAmount) || 0);

    let oldDebt = 0;
    if (cleanMarket) {
      try {
        const snap = await getDocs(query(collection(db, 'transactions'), where('relatedEntityId', '==', cleanMarket)));
        const matchingDocs = snap.docs;
        if (matchingDocs.length > 0) {
          matchingDocs.forEach(d => {
            const data = d.data();
            const isSameOrder =
              (data.invoiceNo && (data.invoiceNo === invoiceId || data.invoiceNo === order.invoiceNo || data.invoiceNo === order.invoiceId)) ||
              (data.orderId && data.orderId === order.id);
            if (!isSameOrder) {
              if (data.type === 'debt' || data.type === 'market_debt') {
                oldDebt += Number(data.amount) || 0;
              } else if (data.type === 'paid_debt' || data.type === 'market_paid_debt') {
                oldDebt -= Number(data.amount) || 0;
              }
            }
          });
        } else {
          // Fallback case-insensitive / trimmed lookup
          const allTransSnap = await getDocs(collection(db, 'transactions'));
          const targetLower = cleanMarket.toLowerCase();
          allTransSnap.forEach(d => {
            const data = d.data();
            if ((data.relatedEntityId || '').trim().toLowerCase() === targetLower) {
              const isSameOrder =
                (data.invoiceNo && (data.invoiceNo === invoiceId || data.invoiceNo === order.invoiceNo || data.invoiceNo === order.invoiceId)) ||
                (data.orderId && data.orderId === order.id);
              if (!isSameOrder) {
                if (data.type === 'debt' || data.type === 'market_debt') {
                  oldDebt += Number(data.amount) || 0;
                } else if (data.type === 'paid_debt' || data.type === 'market_paid_debt') {
                  oldDebt -= Number(data.amount) || 0;
                }
              }
            }
          });
        }
        oldDebt = Math.max(0, oldDebt);
      } catch (e) {
        console.error('Error fetching market debt:', e);
      }
    }

    const totalMarketDebt = isDebtOrder ? (oldDebt + finalOrderTotal) : oldDebt;

    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ckb">
        <head>
          <meta charset="utf-8">
          <title>وەسڵی تەڵەبیە #${invoiceId}</title>
          <style>
            * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            @page { size: A4 portrait; margin: 12mm; }
            body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #000; padding: 16px; line-height: 1.5; font-weight: 700; }
            .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 20px; font-size: 14px; background: #fff; padding: 12px 16px; border-radius: 8px; border: 2px solid #1e3a8a; color: #000; }
            .meta-item { display: flex; justify-content: space-between; }
            table { width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 13px; }
            th, td { border: 1.5px solid #1e3a8a; padding: 10px 8px; text-align: right; color: #000; font-weight: 800; }
            th { background-color: #1e3a8a; color: #fff; font-weight: 900; }
            .total-box { margin-top: 15px; padding: 16px; background: #fff; border: 2px solid #1e3a8a; border-radius: 10px; font-size: 15px; color: #000; }
            .total-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
            .signatures { margin-top: 50px; display: grid; grid-template-columns: 1fr 1fr; gap: 40px; text-align: center; font-weight: 900; color: #000; }
            .sig-line { border-top: 1.5px solid #000; margin-top: 40px; padding-top: 8px; font-weight: 900; }
            @media print {
              body { padding: 0; }
              .no-print { display: none; }
            }
          </style>
        </head>
        <body>
          ${renderReceiptHeaderHtml({
            isSale: true,
            customerName: order.marketName,
            repName: order.repName,
            repPhone: (order as any).repPhone,
            invoiceNo: invoiceId,
            date: order.timestamp
          })}

          <div class="meta-grid">
            <div class="meta-item"><span style="color:#1e3a8a;font-weight:900;">بەروار و کات:</span> <span dir="ltr" style="font-weight:900;">${format(order.timestamp, 'yyyy/MM/dd - HH:mm')}</span></div>
            <div class="meta-item"><span style="color:#1e3a8a;font-weight:900;">جۆری پارەدان:</span> <strong>${!isDebtOrder ? 'نەقد 💵' : 'قەرز 💳'}</strong></div>
            <div class="meta-item" style="grid-column: span 2;"><span style="color:#1e3a8a;font-weight:900;">دۆخی داواکاری:</span> <strong>${order.status === 'completed' ? 'ئامادەکراو / تەواوکراو ✅' : 'چاوەڕوانکراو ⏳'}</strong></div>
          </div>

          <table>
            <thead>
              <tr>
                <th style="width: 40px; text-align: center;">#</th>
                <th>ناوی کاڵا</th>
                <th style="text-align: center; width: 80px;">بڕی فرۆش</th>
                <th style="text-align: center; width: 80px;">هەدیە 🎁</th>
                <th style="text-align: center; width: 80px;">یەکە</th>
                <th style="text-align: left; width: 105px;">نرخی دانە</th>
                <th style="text-align: left; width: 115px;">کۆی گشتی</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>

          <div class="total-box">
            <div class="total-row">
              <span style="font-weight: 900; color: #000;">کۆی گشتی عەدەدی کاڵاکان:</span>
              <span dir="ltr" style="font-size: 16px; font-weight: 900;">${totalUnits} دانە ${totalGifts > 0 ? ` (+ ${totalGifts} هەدیە)` : ''}</span>
            </div>
            <div class="total-row" style="border-top: 2px solid #1e3a8a; padding-top: 8px; margin-top: 8px;">
              <span style="font-weight: 900; color: #000; font-size: 16px;">کۆی گشتی بڕی پارەی وەسڵ:</span>
              <span dir="ltr" style="color: #1e3a8a; font-size: 20px; font-weight: 900;">${finalOrderTotal.toLocaleString()} د.ع</span>
            </div>
            ${isDebtOrder && oldDebt > 0 ? `
              <div class="total-row" style="border-top: 1.5px dashed #1e3a8a; padding-top: 8px; margin-top: 8px;">
                <span style="font-weight: 900; color: #000;">قەرزی پێشووی مارکێت / کۆگا:</span>
                <span dir="ltr" style="font-weight: 900; color: #000;">${oldDebt.toLocaleString()} د.ع</span>
              </div>
            ` : ''}
            <div class="total-row" style="border-top: 2px dashed #1e3a8a; padding-top: 8px; margin-top: 8px;">
              <span style="font-weight: 900; color: #9f1239; font-size: 16px;">کۆی گشتی قەرزی مارکێت / کۆگا:</span>
              <span dir="ltr" style="color: #9f1239; font-size: 18px; font-weight: 900;">${totalMarketDebt.toLocaleString()} د.ع</span>
            </div>
          </div>

          <div class="signatures">
            <div>
              <div>واژووی مارکێت/کۆگا</div>
              <div class="sig-line"></div>
            </div>
            <div>
              <div>واژووی شوفێر</div>
              <div class="sig-line"></div>
            </div>
          </div>
        </body>
      </html>
    `;

    printHtml(html, { isThermal: false });
  };

  // --- ACTIONS: CASHVAN REQUISITION ---

  // Fulfill Cashvan Requisition (Deduct from warehouse & add to van inventory)
  const handleFulfillRequisition = async (req: CashvanRequisition) => {
    setIsProcessing(true);
    try {
      const transferNo = `TRF-${Date.now().toString().slice(-6)}`;
      let totalValue = 0;

      const transferItems = req.items.map(rItem => {
        const itemObj = items.find(i => i.id === rItem.itemId);
        const itemPrice = rItem.unit === 'packet'
          ? (itemObj?.packetSellingPrice || itemObj?.sellingPrice || itemObj?.packetCostPrice || itemObj?.costPrice || rItem.price || 0)
          : (itemObj?.cartonSellingPrice || itemObj?.sellingPrice || itemObj?.cartonCostPrice || itemObj?.costPrice || rItem.price || 0);
        totalValue += itemPrice * rItem.quantity;

        return {
          itemId: rItem.itemId,
          name: rItem.name,
          quantity: rItem.quantity,
          unit: rItem.unit,
          price: itemPrice,
          barcode: itemObj?.barcode || ''
        };
      });

      // 1. Add Cashvan Transfer
      const transferData: Omit<CashvanTransfer, 'id'> = {
        transferNo,
        cashvanName: req.cashvanName,
        items: transferItems,
        totalValue,
        date: Date.now(),
        requisitionId: req.id
      };
      await addDoc(collection(db, 'cashvan_transfers'), transferData);

      // 2. Deduct warehouse stock (if not already deducted upon requisition creation)
      if (!(req as any).stockDeducted) {
        await deductWarehouseStock(req.items);
      }

      for (const rItem of req.items) {
        const itemObj = items.find(i => i.id === rItem.itemId || i.name === rItem.name);

        // Add to isolated cashvan inventory (merges by normalized name + unit)
        await upsertCashvanInventoryEntry({
          cashvanName: req.cashvanName,
          itemId: rItem.itemId,
          name: rItem.name,
          quantityDelta: rItem.quantity,
          unit: rItem.unit === 'packet' ? 'packet' : 'carton',
          itemObj
        });
      }

      // 3. Mark Requisition Completed
      await updateDoc(doc(db, 'cashvan_requisitions', req.id), {
        status: 'completed',
        fulfilledAt: Date.now(),
        transferNo
      });

      setViewingRequisition(null);
      alert('تەڵەبیەی پێشوەختەکە بە سەرکەوتوویی بارکرا بۆ نێو ڤانەکە و پسوڵەکە تۆمارکرا');
    } catch (err) {
      console.error(err);
      alert('هەڵەیەک ڕوویدا لە بارکردنی تەڵەبیە');
    } finally {
      setIsProcessing(false);
    }
  };

  // Print Cashvan Requisition Slip (A4 Portrait)
  const printRequisitionReceipt = (req: CashvanRequisition) => {
    const mergedItems = mergeReceiptItemsWithGifts(req.items || [], items);
    let totalUnits = 0;
    let totalAmount = 0;

    const itemsHtml = mergedItems.map((item, idx) => {
      const unitLabel = item.unit === 'packet' ? 'پاکەت' : 'کارتۆن';
      const qty = item.soldQuantity + item.giftQuantity;
      totalUnits += qty;
      totalAmount += item.lineTotal;

      return `
        <tr>
          <td style="text-align: center; border: 1.5px solid #1e3a8a; padding: 8px; color: #000; font-weight: 800;">${idx + 1}</td>
          <td style="border: 1.5px solid #1e3a8a; padding: 8px; font-weight: 900; color: #000;">${item.name}</td>
          <td style="text-align: center; border: 1.5px solid #1e3a8a; padding: 8px; font-weight: 900; font-size: 14px; color: #000;">${qty}</td>
          <td style="text-align: center; border: 1.5px solid #1e3a8a; padding: 8px; color: #000; font-weight: 800;">${unitLabel}</td>
          <td style="text-align: left; border: 1.5px solid #1e3a8a; padding: 8px; font-family: monospace; color: #1e3a8a; font-weight: 900;" dir="ltr">${item.price.toLocaleString()} د.ع</td>
          <td style="text-align: left; border: 1.5px solid #1e3a8a; padding: 8px; font-weight: 900; font-family: monospace; color: #000;" dir="ltr">${item.lineTotal.toLocaleString()} د.ع</td>
        </tr>
      `;
    }).join('');

    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ckb">
        <head>
          <meta charset="utf-8">
          <title>وەسڵی داواکاری پێشوەختە #${req.id}</title>
          <style>
            * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            @page { size: A4 portrait; margin: 12mm; }
            body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #000; padding: 16px; line-height: 1.5; font-weight: 700; }
            .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 20px; font-size: 14px; background: #fff; padding: 12px 16px; border-radius: 8px; border: 2px solid #1e3a8a; color: #000; }
            .meta-item { display: flex; justify-content: space-between; }
            table { width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 13px; }
            th, td { border: 1.5px solid #1e3a8a; padding: 10px 8px; text-align: right; color: #000; font-weight: 800; }
            th { background-color: #1e3a8a; color: #fff; font-weight: 900; }
            .total-box { margin-top: 15px; padding: 16px; background: #fff; border: 2px solid #1e3a8a; border-radius: 10px; font-size: 15px; color: #000; }
            .total-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
            .signatures { margin-top: 50px; display: grid; grid-template-columns: 1fr 1fr; gap: 40px; text-align: center; font-weight: 900; color: #000; }
            .sig-line { border-top: 1.5px solid #000; margin-top: 40px; padding-top: 8px; font-weight: 900; }
            @media print {
              body { padding: 0; }
              .no-print { display: none; }
            }
          </style>
        </head>
        <body>
          ${renderReceiptHeaderHtml({
            repName: req.cashvanName,
            repPhone: cashvans.find(c => c.name === req.cashvanName)?.phone,
            invoiceNo: req.id,
            date: req.createdAt
          })}

          <div class="meta-grid">
            <div class="meta-item"><span style="color:#1e3a8a;font-weight:900;">ناوی کاشڤان:</span> <strong>${req.cashvanName}</strong></div>
            <div class="meta-item"><span style="color:#1e3a8a;font-weight:900;">کۆدی داواکاری:</span> <strong dir="ltr">${req.id}</strong></div>
            <div class="meta-item"><span style="color:#1e3a8a;font-weight:900;">بەروار و کات:</span> <span dir="ltr" style="font-weight:900;">${format(req.createdAt, 'yyyy/MM/dd - HH:mm')}</span></div>
            <div class="meta-item"><span style="color:#1e3a8a;font-weight:900;">دۆخی داواکاری:</span> <strong>${req.status === 'completed' ? 'بارکراوە بۆ ڤان ✅' : req.status === 'preparing' ? 'خەریکی ئامادەکردنە ⏳' : 'چاوەڕوانکراوە ⏱️'}</strong></div>
          </div>

          <table>
            <thead>
              <tr>
                <th style="width: 40px; text-align: center;">#</th>
                <th>ناوی کاڵا</th>
                <th style="text-align: center; width: 90px;">بڕی داواکراو</th>
                <th style="text-align: center; width: 80px;">یەکە</th>
                <th style="text-align: left; width: 105px;">نرخی دانە</th>
                <th style="text-align: left; width: 115px;">کۆی گشتی</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>

          <div class="total-box">
            <div class="total-row">
              <span style="font-weight: 900; color: #000;">کۆی گشتی ژمارەی کاڵاکانی داواکاری:</span>
              <span dir="ltr" style="color: #1e3a8a; font-size: 17px; font-weight: 900;">${totalUnits} دانە</span>
            </div>
            <div class="total-row" style="border-top: 2px solid #1e3a8a; padding-top: 8px; margin-top: 8px;">
              <span style="font-weight: 900; color: #000; font-size: 16px;">کۆی گشتی بەهای کاڵاکان:</span>
              <span dir="ltr" style="color: #1e3a8a; font-size: 19px; font-weight: 900;">${totalAmount.toLocaleString()} د.ع</span>
            </div>
          </div>

          <div class="signatures">
            <div>
              <div>واژۆی مارکێت/کۆگا</div>
              <div class="sig-line"></div>
            </div>
            <div>
              <div>واژۆی شوفێر</div>
              <div class="sig-line"></div>
            </div>
          </div>
        </body>
      </html>
    `;

    printHtml(html, { isThermal: false });
  };

  // --- ACTIONS: DIRECT VAN LOADING ---
  const aggregatedWarehouseItems = useMemo(() => {
    const map = new Map<string, Item & { totalCartons: number; totalPackets: number }>();
    items.forEach(item => {
      const rawName = (item.name || '').trim();
      if (!rawName) return;
      const normKey = normalizeKurdishArabicText(rawName).toLowerCase();

      const cTotal = item.cartonQuantity !== undefined ? Number(item.cartonQuantity) : (item.unitType === 'carton' ? Number(item.quantity || 0) : 0);
      const pTotal = item.packetQuantity !== undefined ? Number(item.packetQuantity) : (item.unitType === 'packet' ? Number(item.quantity || 0) : 0);
      const qtyVal = (cTotal > 0 || pTotal > 0) ? (cTotal > 0 ? cTotal : pTotal) : Number(item.quantity || 0);

      if (!map.has(normKey)) {
        map.set(normKey, {
          ...item,
          name: rawName,
          totalCartons: cTotal,
          totalPackets: pTotal,
          quantity: cTotal > 0 ? cTotal : (pTotal > 0 ? pTotal : qtyVal)
        });
      } else {
        const ag = map.get(normKey)!;
        ag.totalCartons += cTotal;
        ag.totalPackets += pTotal;
        ag.quantity = (ag.totalCartons > 0 || ag.totalPackets > 0)
          ? (ag.totalCartons > 0 ? ag.totalCartons : ag.totalPackets)
          : (Number(ag.quantity || 0) + Number(item.quantity || 0));
        if (item.cartonSellingPrice) ag.cartonSellingPrice = item.cartonSellingPrice;
        if (item.packetSellingPrice) ag.packetSellingPrice = item.packetSellingPrice;
        if (item.cartonCostPrice) ag.cartonCostPrice = item.cartonCostPrice;
        if (item.packetCostPrice) ag.packetCostPrice = item.packetCostPrice;
        if (item.sellingPrice) ag.sellingPrice = item.sellingPrice;
        if (item.costPrice) ag.costPrice = item.costPrice;
        if (item.cartonWholesalePrice) ag.cartonWholesalePrice = item.cartonWholesalePrice;
        if (item.packetWholesalePrice) ag.packetWholesalePrice = item.packetWholesalePrice;
      }
    });
    return Array.from(map.values()).sort(
      (a, b) => ((b.totalCartons > 0 || b.totalPackets > 0 || (b.quantity || 0) > 0) ? 1 : 0) - ((a.totalCartons > 0 || a.totalPackets > 0 || (a.quantity || 0) > 0) ? 1 : 0)
    );
  }, [items]);

  const addToCart = (item: Item & { totalCartons?: number; totalPackets?: number }) => {
    const unit: 'carton' | 'packet' = item.packetSellingPrice && !item.cartonSellingPrice ? 'packet' : 'carton';
    const maxAvail = unit === 'packet'
      ? (item.totalPackets !== undefined && (item.totalPackets > 0 || (item.totalCartons || 0) > 0) ? item.totalPackets : (item.quantity || 0))
      : (item.totalCartons !== undefined && (item.totalCartons > 0 || (item.totalPackets || 0) > 0) ? item.totalCartons : (item.quantity || 0));
    const checkQty = maxAvail > 0 ? maxAvail : (item.quantity || 0);

    setCart(prev => {
      const existing = prev.find(p => p.item.id === item.id);
      if (existing) {
        if (existing.quantity >= checkQty) {
          alert('بڕی زیاتر لە کۆگا بەردەست نییە');
          return prev;
        }
        return prev.map(p => p.item.id === item.id ? { ...p, quantity: p.quantity + 1 } : p);
      }
      if (checkQty <= 0) {
        alert('ئەم کاڵایە لە کۆگا بەردەست نییە');
        return prev;
      }
      return [...prev, { item, quantity: 1, unit }];
    });
  };

  const updateQuantity = (itemId: string, qty: number, unit?: 'carton' | 'packet') => {
    const item = aggregatedWarehouseItems.find(i => i.id === itemId) || items.find(i => i.id === itemId);
    if (!item) return;

    const targetUnit = unit || cart.find(c => c.item.id === itemId)?.unit || 'carton';
    const agItem = item as Item & { totalCartons?: number; totalPackets?: number };
    const maxAvail = targetUnit === 'packet'
      ? (agItem.totalPackets !== undefined ? agItem.totalPackets : (item.quantity || 0))
      : (agItem.totalCartons !== undefined ? agItem.totalCartons : (item.quantity || 0));
    const checkQty = maxAvail > 0 ? maxAvail : (item.quantity || 0);

    setCart(prev => {
      if (qty < 1) {
        return prev.filter(p => p.item.id !== itemId);
      }
      if (qty > checkQty) {
        alert(`بڕی داواکراو لە کۆگا بەردەست نییە (تەنها ${checkQty} هەیە)`);
        return prev;
      }
      return prev.map(p => p.item.id === itemId ? { ...p, quantity: qty, unit: targetUnit } : p);
    });
  };

  const printTransferReceipt = (transfer: CashvanTransfer) => {
    const mergedItems = mergeReceiptItemsWithGifts(transfer.items || [], items);
    let totalUnits = 0;
    let totalAmount = 0;

    const itemsHtml = mergedItems.map((item, idx) => {
      const unitLabel = item.unit === 'packet' ? 'پاکەت' : 'کارتۆن';
      const qty = item.soldQuantity + item.giftQuantity;
      totalUnits += qty;
      totalAmount += item.lineTotal;

      return `
        <tr>
          <td style="text-align: center; border: 1.5px solid #1e3a8a; padding: 8px; color: #000; font-weight: 800;">${idx + 1}</td>
          <td style="border: 1.5px solid #1e3a8a; padding: 8px; font-weight: 900; color: #000;">${item.name}</td>
          <td style="text-align: center; border: 1.5px solid #1e3a8a; padding: 8px; font-weight: 900; font-size: 14px; color: #000;">${qty}</td>
          <td style="text-align: center; border: 1.5px solid #1e3a8a; padding: 8px; color: #000; font-weight: 800;">${unitLabel}</td>
          <td style="text-align: left; border: 1.5px solid #1e3a8a; padding: 8px; font-family: monospace; color: #1e3a8a; font-weight: 900;" dir="ltr">${item.price.toLocaleString()} د.ع</td>
          <td style="text-align: left; border: 1.5px solid #1e3a8a; padding: 8px; font-weight: 900; font-family: monospace; color: #000;" dir="ltr">${item.lineTotal.toLocaleString()} د.ع</td>
        </tr>
      `;
    }).join('');

    const finalTotalValue = totalAmount > 0 ? totalAmount : (transfer.totalValue || 0);

    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ckb">
        <head>
          <meta charset="utf-8">
          <title>پسوڵەی بارکردن #${transfer.transferNo || ('TRF-' + transfer.date.toString().slice(-6))}</title>
          <style>
            * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            @page { size: A4 portrait; margin: 12mm; }
            body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #000; padding: 16px; line-height: 1.5; font-weight: 700; }
            .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 20px; font-size: 14px; background: #fff; padding: 12px 16px; border-radius: 8px; border: 2px solid #1e3a8a; color: #000; }
            .meta-item { display: flex; justify-content: space-between; }
            table { width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 13px; }
            th, td { border: 1.5px solid #1e3a8a; padding: 10px 8px; text-align: right; color: #000; font-weight: 800; }
            th { background-color: #1e3a8a; color: #fff; font-weight: 900; }
            .total-box { margin-top: 15px; padding: 16px; background: #fff; border: 2px solid #1e3a8a; border-radius: 10px; font-size: 15px; color: #000; }
            .total-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
            .signatures { margin-top: 50px; display: grid; grid-template-columns: 1fr 1fr; gap: 40px; text-align: center; font-weight: 900; color: #000; }
            .sig-line { border-top: 1.5px solid #000; margin-top: 40px; padding-top: 8px; font-weight: 900; }
            @media print {
              body { padding: 0; }
              .no-print { display: none; }
            }
          </style>
        </head>
        <body>
          ${renderReceiptHeaderHtml({
            repName: transfer.cashvanName,
            repPhone: cashvans.find(c => c.name === transfer.cashvanName)?.phone,
            invoiceNo: transfer.transferNo || ('TRF-' + transfer.date.toString().slice(-6)),
            date: transfer.date
          })}

          <div class="meta-grid">
            <div class="meta-item"><span style="color:#1e3a8a;font-weight:900;">ناوی کاشڤان:</span> <strong>${transfer.cashvanName}</strong></div>
            <div class="meta-item"><span style="color:#1e3a8a;font-weight:900;">ژمارەی پسوڵە:</span> <strong dir="ltr">${transfer.transferNo || ('TRF-' + transfer.date.toString().slice(-6))}</strong></div>
            <div class="meta-item"><span style="color:#1e3a8a;font-weight:900;">بەروار و کات:</span> <span dir="ltr" style="font-weight:900;">${format(transfer.date, 'yyyy/MM/dd - HH:mm')}</span></div>
            <div class="meta-item"><span style="color:#1e3a8a;font-weight:900;">کۆی جۆری کاڵاکان:</span> <strong>${mergedItems.length} جۆر</strong></div>
          </div>

          <table>
            <thead>
              <tr>
                <th style="width: 40px; text-align: center;">#</th>
                <th>ناوی کاڵا</th>
                <th style="text-align: center; width: 90px;">بڕی بارکراو</th>
                <th style="text-align: center; width: 80px;">یەکە</th>
                <th style="text-align: left; width: 105px;">نرخی دانە</th>
                <th style="text-align: left; width: 115px;">کۆی گشتی</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>

          <div class="total-box">
            <div class="total-row">
              <span style="font-weight: 900; color: #000;">کۆی گشتی ژمارەی کاڵا بارکراوەکان:</span>
              <span dir="ltr" style="color: #1e3a8a; font-size: 17px; font-weight: 900;">${totalUnits} دانە / کارتۆن</span>
            </div>
            <div class="total-row" style="border-top: 2px solid #1e3a8a; padding-top: 8px; margin-top: 8px;">
              <span style="font-weight: 900; color: #000; font-size: 16px;">کۆی گشتی بەهای بارکراو:</span>
              <span dir="ltr" style="color: #1e3a8a; font-size: 19px; font-weight: 900;">${finalTotalValue.toLocaleString()} د.ع</span>
            </div>
          </div>

          <div class="signatures">
            <div>
              <div>واژۆی مارکێت/کۆگا</div>
              <div class="sig-line"></div>
            </div>
            <div>
              <div>واژۆی شوفێر</div>
              <div class="sig-line"></div>
            </div>
          </div>
        </body>
      </html>
    `;

    printHtml(html, { isThermal: false });
  };

  const handleTransfer = async () => {
    if (!selectedCashvan || cart.length === 0) {
      alert('تکایە ناوی کاشڤان و لانیکەم یەک کاڵا دیاری بکە');
      return;
    }

    setIsProcessing(true);
    try {
      if (selectedCashvan && !cashvans.find(c => c.name === selectedCashvan)) {
        await addDoc(collection(db, 'cashvans'), {
          name: selectedCashvan,
          phone: '',
          totalSales: 0,
          totalProfit: 0,
          createdAt: Date.now()
        });
      }

      const totalValue = cart.reduce((acc, curr) => {
        const itemPrice = curr.unit === 'packet'
          ? (curr.item.packetSellingPrice || curr.item.sellingPrice || curr.item.packetCostPrice || curr.item.costPrice || 0)
          : (curr.item.cartonSellingPrice || curr.item.sellingPrice || curr.item.cartonCostPrice || curr.item.costPrice || 0);
        return acc + (itemPrice * curr.quantity);
      }, 0);

      const transferNo = `TRF-${Date.now().toString().slice(-6)}`;
      const transferData: Omit<CashvanTransfer, 'id'> = {
        transferNo,
        cashvanName: selectedCashvan,
        items: cart.map(c => ({
          itemId: c.item.id,
          name: c.item.name,
          quantity: c.quantity,
          unit: c.unit,
          price: c.unit === 'packet'
            ? (c.item.packetSellingPrice || c.item.sellingPrice || c.item.packetCostPrice || c.item.costPrice || 0)
            : (c.item.cartonSellingPrice || c.item.sellingPrice || c.item.cartonCostPrice || c.item.costPrice || 0),
          barcode: c.item.barcode || ''
        })),
        totalValue,
        date: Date.now()
      };

      const docRef = await addDoc(collection(db, 'cashvan_transfers'), transferData);

      // Deduct from warehouse stock across matching batches and add to isolated cashvan inventory
      await deductWarehouseStock(
        cart.map(c => ({
          itemId: c.item.id,
          name: c.item.name,
          quantity: c.quantity,
          unit: c.unit
        }))
      );

      for (const cartItem of cart) {
        // Add to isolated cashvan inventory (merges by normalized name + unit)
        await upsertCashvanInventoryEntry({
          cashvanName: selectedCashvan,
          itemId: cartItem.item.id,
          name: cartItem.item.name,
          quantityDelta: cartItem.quantity,
          unit: cartItem.unit,
          itemObj: cartItem.item
        });
      }

      const createdTransfer: CashvanTransfer = {
        id: docRef.id,
        ...transferData
      };

      setCart([]);
      printTransferReceipt(createdTransfer);
      alert('بەسەرکەوتوویی کاڵاکان ڕادەستی کاشڤان کران و پسوڵەکە ئامادەی چاپکردنە');
    } catch (error) {
      console.error(error);
      alert('هەڵەیەک ڕوویدا لە کاتی پێدانی کاڵا');
    } finally {
      setIsProcessing(false);
    }
  };

  // Delete Transfer Record & Revert Stock
  const handleDeleteTransfer = async () => {
    if (!deletingTransfer) return;
    setIsProcessing(true);
    try {
      for (const tItem of deletingTransfer.items) {
        // Revert warehouse
        const itemRef = doc(db, 'items', tItem.itemId);
        const itemSnap = await getDoc(itemRef);
        if (itemSnap.exists()) {
          const curData = itemSnap.data();
          const currentTotal = curData.quantity || 0;
          await updateDoc(itemRef, { quantity: currentTotal + tItem.quantity });
        }

        // Deduct from cashvan (keeps 0 instead of deleting)
        await upsertCashvanInventoryEntry({
          cashvanName: deletingTransfer.cashvanName,
          itemId: tItem.itemId,
          name: tItem.name,
          quantityDelta: -tItem.quantity,
          unit: tItem.unit === 'packet' ? 'packet' : 'carton'
        });
      }

      await deleteDoc(doc(db, 'cashvan_transfers', deletingTransfer.id));
      setDeletingTransfer(null);
      alert('وەسڵی بارکردنەکە بە سەرکەوتوویی سڕایەوە و عەدەدەکان گەڕانەوە شوێنی خۆیان');
    } catch (err) {
      console.error(err);
      alert('هەڵەیەک ڕوویدا لە سڕینەوەی وەسڵ');
    } finally {
      setIsProcessing(false);
    }
  };

  const filteredWarehouseItems = useMemo(() => {
    if (!searchTerm.trim()) return aggregatedWarehouseItems;
    const q = normalizeKurdishArabicText(searchTerm.trim()).toLowerCase();
    return aggregatedWarehouseItems.filter(item =>
      normalizeKurdishArabicText(item.name || '').toLowerCase().includes(q)
    );
  }, [aggregatedWarehouseItems, searchTerm]);

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="bg-white p-5 rounded-3xl shadow-sm border border-slate-200">
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
          <div>
            <h2 className="text-xl sm:text-2xl font-black text-slate-800 flex items-center gap-2.5">
              <Boxes className="text-indigo-600" size={26} />
              بەڕێوەبردنی داواکارییەکان (کۆگا)
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              تەڵەبیەی مەندووب بۆ مارکێتەکان، داواکاری پێشوەختەی کاشڤان، و بارکردن لە کۆگای سەرەکی
            </p>
          </div>

          {/* Quick Summary Badges */}
          <div className="flex items-center gap-2 flex-wrap text-xs">
            <span className="px-3 py-1.5 bg-indigo-50 border border-indigo-200 text-indigo-700 rounded-xl font-bold flex items-center gap-1.5 shadow-2xs">
              <ShoppingCart size={14} />
              تەڵەبیەی مەندووب: <strong>{pendingRepOrders.length} چاوەڕوانکراو</strong>
            </span>
            <span className="px-3 py-1.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl font-bold flex items-center gap-1.5 shadow-2xs">
              <Truck size={14} />
              تەڵەبیەی کاشڤان: <strong>{pendingRequisitions.length} چاوەڕوانکراو</strong>
            </span>
          </div>
        </div>

        {/* Unified Sub-Tabs Navigation */}
        <div className="flex items-center gap-2 mt-5 pt-4 border-t border-slate-100 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setActiveTab('all_feed')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 shrink-0 ${
              activeTab === 'all_feed'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Boxes size={15} />
            <span>هەموو داواکارییەکان ({combinedFeed.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('rep_orders')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 shrink-0 relative ${
              activeTab === 'rep_orders'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <ShoppingCart size={15} />
            <span>تەڵەبیەی مەندووب (مارکێت)</span>
            {pendingRepOrders.length > 0 && (
              <span className="bg-red-500 text-white text-[10px] font-black px-1.5 py-0.2 rounded-full">
                {pendingRepOrders.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('cashvan_reqs')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 shrink-0 relative ${
              activeTab === 'cashvan_reqs'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <ClipboardList size={15} />
            <span>تەڵەبیەی پێشوەختەی کاشڤان (ڤان)</span>
            {pendingRequisitions.length > 0 && (
              <span className="bg-amber-500 text-white text-[10px] font-black px-1.5 py-0.2 rounded-full animate-pulse">
                {pendingRequisitions.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('direct_transfer')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 shrink-0 ${
              activeTab === 'direct_transfer'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Plus size={15} />
            <span>پێدانی ڕاستەوخۆ بە کاشڤان</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('van_inventory')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 shrink-0 ${
              activeTab === 'van_inventory'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Package size={15} />
            <span>کاڵای نێو ڤانەکان</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 shrink-0 ${
              activeTab === 'history'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Printer size={15} />
            <span>مێژووی وەسڵەکانی بارکردن</span>
          </button>
        </div>
      </div>

      {/* ========================================================
          SUB-TAB 1: ALL ORDERS FEED (گشتی)
      ======================================================== */}
      {activeTab === 'all_feed' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-white p-4 rounded-2xl shadow-sm border border-slate-200">
            <div className="relative flex-1 w-full max-w-md">
              <Search className="absolute right-3 top-2.5 text-slate-400" size={16} />
              <input
                type="text"
                placeholder="گەڕان بۆ داواکاری بەپێی ناوی مەندووب، کاشڤان، مارکێت، یان کاڵا..."
                className="w-full pl-3 pr-9 py-2 border border-slate-200 rounded-xl outline-none text-xs"
                value={feedSearch}
                onChange={(e) => setFeedSearch(e.target.value)}
              />
            </div>
            <div className="text-xs text-slate-500 font-bold">
              پیشاندانی {filteredFeed.length} داواکاری
            </div>
          </div>

          <div className="space-y-3">
            {filteredFeed.map(item => {
              const isRepOrder = item.source === 'rep_order';
              const isCompleted = item.status === 'completed';

              return (
                <div
                  key={`feed-${item.source}-${item.id}`}
                  className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-2xs hover:shadow-sm transition flex flex-col md:flex-row justify-between items-start md:items-center gap-4"
                >
                  <div className="flex items-start gap-3.5 flex-1 min-w-0">
                    <div className={`p-3 rounded-2xl shrink-0 ${isRepOrder ? 'bg-indigo-50 text-indigo-600 border border-indigo-100' : 'bg-amber-50 text-amber-700 border border-amber-100'}`}>
                      {isRepOrder ? <ShoppingCart size={22} /> : <Truck size={22} />}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black ${
                          isRepOrder ? 'bg-indigo-100 text-indigo-800' : 'bg-amber-100 text-amber-800'
                        }`}>
                          {isRepOrder ? '🛍️ تەڵەبیەی مەندووب' : '🚚 تەڵەبیەی کاشڤان'}
                        </span>

                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                          isCompleted
                            ? 'bg-emerald-100 text-emerald-800'
                            : item.status === 'preparing'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}>
                          {isCompleted ? 'تەواوکراو ✅' : item.status === 'preparing' ? 'خەریکی ئامادەکردن ⏳' : 'چاوەڕوانکراو ⏱️'}
                        </span>

                        <span className="text-slate-400 text-xs font-mono" dir="ltr">
                          {format(item.timestamp, 'yyyy/MM/dd - HH:mm')}
                        </span>
                      </div>

                      <h4 className="text-sm sm:text-base font-bold text-slate-800 mt-1.5 flex items-center gap-2">
                        <span>{item.targetName}</span>
                        <span className="text-xs text-slate-400 font-normal">| داواکار: <strong className="text-slate-700">{item.requesterName}</strong></span>
                      </h4>

                      <div className="flex items-center gap-3 text-xs text-slate-500 mt-1 flex-wrap">
                        <span>کۆی کاڵاکان: <strong className="text-slate-800">{item.itemCount} یەکە</strong></span>
                        {item.giftCount > 0 && (
                          <span className="text-yellow-700 font-bold bg-yellow-100 px-2 py-0.5 rounded-md">
                            🎁 {item.giftCount} هەدیە
                          </span>
                        )}
                        {item.totalAmount !== undefined && (
                          <span className="font-mono text-emerald-700 font-bold" dir="ltr">
                            کۆی پارە: {item.totalAmount.toLocaleString()} IQD
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-end md:self-center shrink-0">
                    {isRepOrder && item.rawOrder && (
                      <>
                        <button
                          type="button"
                          onClick={() => setViewingOrder(item.rawOrder!)}
                          className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
                        >
                          <Eye size={14} />
                          <span>وردەکاری</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStartEditOrder(item.rawOrder!)}
                          className="px-3 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
                          title="دەستکاریکردنی تەڵەبیە"
                        >
                          <Edit2 size={14} />
                          <span>دەستکاری</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => printRepOrderSlip(item.rawOrder!)}
                          className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition"
                          title="چاپکردنی وەسڵ"
                        >
                          <Printer size={15} />
                        </button>
                        {!isCompleted && (
                          <button
                            type="button"
                            onClick={() => setFulfillingOrder(item.rawOrder!)}
                            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center gap-1.5 active:scale-95"
                          >
                            <Check size={14} />
                            <span>قبوڵکردن و تۆمار لە حیسابات</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDeletingOrder(item.rawOrder!)}
                          className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl text-xs font-bold transition"
                          title="سڕینەوەی تەڵەبیە"
                        >
                          <Trash2 size={15} />
                        </button>
                      </>
                    )}

                    {!isRepOrder && item.rawReq && (
                      <>
                        <button
                          type="button"
                          onClick={() => setViewingRequisition(item.rawReq!)}
                          className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
                        >
                          <Eye size={14} />
                          <span>بینین و بارکردن</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => printRequisitionReceipt(item.rawReq!)}
                          className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition"
                          title="چاپکردنی وەسڵ"
                        >
                          <Printer size={15} />
                        </button>
                        {!isCompleted && (
                          <button
                            type="button"
                            onClick={() => handleFulfillRequisition(item.rawReq!)}
                            disabled={isProcessing}
                            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center gap-1.5 active:scale-95"
                          >
                            <Truck size={14} />
                            <span>بارکردن بۆ ڤان</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}

            {filteredFeed.length === 0 && (
              <div className="bg-white rounded-3xl p-12 text-center text-slate-400 border border-slate-200 font-bold text-xs">
                هیچ داواکارییەک لە سیستەمدا نییە
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================
          SUB-TAB 2: REP ORDERS (تەڵەبیەی مەندووب بۆ مارکێتەکان)
      ======================================================== */}
      {activeTab === 'rep_orders' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-white p-4 rounded-2xl shadow-sm border border-slate-200">
            <div className="flex items-center gap-1.5 bg-slate-100 p-1.5 rounded-xl border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setRepOrderFilter('all')}
                className={`px-3 py-1.5 rounded-lg font-bold transition ${
                  repOrderFilter === 'all' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                هەموو ({repOrders.length})
              </button>
              <button
                type="button"
                onClick={() => setRepOrderFilter('pending')}
                className={`px-3 py-1.5 rounded-lg font-bold transition ${
                  repOrderFilter === 'pending' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                چاوەڕوانکراو ({pendingRepOrders.length})
              </button>
              <button
                type="button"
                onClick={() => setRepOrderFilter('completed')}
                className={`px-3 py-1.5 rounded-lg font-bold transition ${
                  repOrderFilter === 'completed' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                تەواوکراو ({completedRepOrders.length})
              </button>
            </div>

            <div className="relative flex-1 w-full max-w-sm">
              <Search className="absolute right-3 top-2.5 text-slate-400" size={16} />
              <input
                type="text"
                placeholder="گەڕان بۆ تەڵەبیەی مارکێت یان مەندووب..."
                className="w-full pl-3 pr-9 py-2 border border-slate-200 rounded-xl outline-none text-xs"
                value={repOrderSearch}
                onChange={(e) => setRepOrderSearch(e.target.value)}
              />
            </div>
          </div>

          {/* Orders List */}
          <div className="space-y-3">
            {repOrders
              .filter(o => {
                if (repOrderFilter === 'pending' && o.status === 'completed') return false;
                if (repOrderFilter === 'completed' && o.status !== 'completed') return false;
                if (repOrderSearch.trim()) {
                  const term = repOrderSearch.toLowerCase();
                  return (
                    o.marketName.toLowerCase().includes(term) ||
                    (o.repName && o.repName.toLowerCase().includes(term)) ||
                    (o.invoiceNo && o.invoiceNo.toLowerCase().includes(term))
                  );
                }
                return true;
              })
              .map(order => {
                const totalUnits = order.items.reduce((s, it) => s + (it.quantity || 0), 0);
                const totalGifts = order.items.reduce((s, it) => s + (it.giftQuantity || 0), 0);
                const isCompleted = order.status === 'completed';

                return (
                  <div
                    key={order.id}
                    className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs hover:shadow-sm transition flex flex-col md:flex-row justify-between items-start md:items-center gap-4"
                  >
                    <div className="flex items-start gap-3.5 flex-1 min-w-0">
                      <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl shrink-0 border border-indigo-100">
                        <Store size={22} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                            isCompleted ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                          }`}>
                            {isCompleted ? 'تەواوکراو و بارکراو ✅' : 'چاوەڕوانکراو ⏱️'}
                          </span>
                          <span className="text-xs text-slate-400 font-mono" dir="ltr">
                            {format(order.timestamp, 'yyyy/MM/dd - HH:mm')}
                          </span>
                          {order.invoiceNo && (
                            <span className="text-xs bg-slate-100 text-slate-600 font-mono px-2 py-0.5 rounded-md">
                              #{order.invoiceNo}
                            </span>
                          )}
                        </div>

                        <h3 className="text-base font-bold text-slate-900 mt-1">
                          {order.marketName}
                        </h3>

                        <div className="flex items-center gap-3 text-xs text-slate-500 mt-1 flex-wrap">
                          <span>مەندووب: <strong className="text-slate-800">{order.repName || 'دیارینەکراو'}</strong></span>
                          <span>بڕی کاڵا: <strong className="text-slate-800">{totalUnits} دانە</strong></span>
                          {totalGifts > 0 && (
                            <span className="text-yellow-800 font-bold bg-yellow-100 px-2 py-0.5 rounded-md">
                              🎁 {totalGifts} هەدیە
                            </span>
                          )}
                          <span className="font-mono text-emerald-700 font-bold" dir="ltr">
                            {(order.totalAmount || 0).toLocaleString()} IQD
                          </span>
                          <span>({order.paymentType === 'cash' ? 'نەقد' : 'قەرز'})</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 self-end md:self-center shrink-0">
                      <button
                        type="button"
                        onClick={() => setViewingOrder(order)}
                        className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
                      >
                        <Eye size={14} />
                        <span>بینینی کاڵاکان</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleStartEditOrder(order)}
                        className="px-3 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
                        title="دەستکاریکردنی تەڵەبیە"
                      >
                        <Edit2 size={14} />
                        <span>دەستکاری</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => printRepOrderSlip(order)}
                        className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition"
                        title="چاپکردنی وەسڵ"
                      >
                        <Printer size={15} />
                      </button>

                      {!isCompleted && (
                        <button
                          type="button"
                          onClick={() => setFulfillingOrder(order)}
                          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center gap-1.5 active:scale-95"
                        >
                          <Check size={14} />
                          <span>ئامادەکرا و بارکرا</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setDeletingOrder(order)}
                        className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl text-xs font-bold transition"
                        title="سڕینەوەی تەڵەبیە"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                );
              })}

            {repOrders.length === 0 && (
              <div className="bg-white rounded-3xl p-12 text-center text-slate-400 border border-slate-200 font-bold text-xs">
                هیچ تەڵەبیەیەکی مەندووب تۆمار نەکراوە
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================
          SUB-TAB 3: CASHVAN REQUISITIONS (تەڵەبیەی کاشڤان)
      ======================================================== */}
      {activeTab === 'cashvan_reqs' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-white p-4 rounded-2xl shadow-sm border border-slate-200">
            <div className="flex items-center gap-1.5 bg-slate-100 p-1.5 rounded-xl border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setReqFilter('all')}
                className={`px-3 py-1.5 rounded-lg font-bold transition ${
                  reqFilter === 'all' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                هەموو ({requisitions.length})
              </button>
              <button
                type="button"
                onClick={() => setReqFilter('pending')}
                className={`px-3 py-1.5 rounded-lg font-bold transition ${
                  reqFilter === 'pending' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                چاوەڕوانکراو ({pendingRequisitions.length})
              </button>
              <button
                type="button"
                onClick={() => setReqFilter('completed')}
                className={`px-3 py-1.5 rounded-lg font-bold transition ${
                  reqFilter === 'completed' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                بارکراو بۆ ڤان ({completedRequisitions.length})
              </button>
            </div>

            <div className="relative flex-1 w-full max-w-sm">
              <Search className="absolute right-3 top-2.5 text-slate-400" size={16} />
              <input
                type="text"
                placeholder="گەڕان بۆ تەڵەبیەی پێشوەختەی کاشڤان..."
                className="w-full pl-3 pr-9 py-2 border border-slate-200 rounded-xl outline-none text-xs"
                value={reqSearch}
                onChange={(e) => setReqSearch(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-3">
            {requisitions
              .filter(r => {
                if (reqFilter === 'pending' && r.status === 'completed') return false;
                if (reqFilter === 'completed' && r.status !== 'completed') return false;
                if (reqSearch.trim()) {
                  const term = reqSearch.toLowerCase();
                  return (
                    r.cashvanName.toLowerCase().includes(term) ||
                    (r.items && r.items.some(it => it.name.toLowerCase().includes(term)))
                  );
                }
                return true;
              })
              .map(req => {
                const totalUnits = req.items.reduce((s, it) => s + (it.quantity || 0), 0);
                const isCompleted = req.status === 'completed';

                return (
                  <div
                    key={req.id}
                    className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs hover:shadow-sm transition flex flex-col md:flex-row justify-between items-start md:items-center gap-4"
                  >
                    <div className="flex items-start gap-3.5 flex-1 min-w-0">
                      <div className="p-3 bg-amber-50 text-amber-700 rounded-2xl shrink-0 border border-amber-100">
                        <Truck size={22} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                            isCompleted
                              ? 'bg-emerald-100 text-emerald-800'
                              : req.status === 'preparing'
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}>
                            {isCompleted ? 'بارکراوە بۆ ڤان ✅' : req.status === 'preparing' ? 'خەریکی ئامادەکردنە ⏳' : 'چاوەڕوانکراوە ⏱️'}
                          </span>
                          <span className="text-xs text-slate-400 font-mono" dir="ltr">
                            {format(req.createdAt, 'yyyy/MM/dd - HH:mm')}
                          </span>
                        </div>

                        <h3 className="text-base font-bold text-slate-900 mt-1">
                          {req.cashvanName}
                        </h3>

                        <div className="flex items-center gap-3 text-xs text-slate-500 mt-1 flex-wrap">
                          <span>جۆری کاڵاکان: <strong className="text-slate-800">{req.items.length} جۆر</strong></span>
                          <span>کۆی عەدەد: <strong className="text-slate-800">{totalUnits} دانە</strong></span>
                          {req.notes && <span className="text-slate-400">تێبینی: {req.notes}</span>}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 self-end md:self-center shrink-0">
                      <button
                        type="button"
                        onClick={() => setViewingRequisition(req)}
                        className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
                      >
                        <Eye size={14} />
                        <span>بینین و بارکردن</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => printRequisitionReceipt(req)}
                        className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition"
                        title="چاپکردنی وەسڵ"
                      >
                        <Printer size={15} />
                      </button>

                      {!isCompleted && (
                        <button
                          type="button"
                          onClick={() => handleFulfillRequisition(req)}
                          disabled={isProcessing}
                          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center gap-1.5 active:scale-95"
                        >
                          <Truck size={14} />
                          <span>بارکردن بۆ ڤان</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setDeletingRequisition(req)}
                        className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl text-xs font-bold transition"
                        title="سڕینەوەی تەڵەبیە"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                );
              })}

            {requisitions.length === 0 && (
              <div className="bg-white rounded-3xl p-12 text-center text-slate-400 border border-slate-200 font-bold text-xs">
                هیچ تەڵەبیەیەکی پێشوەختەی کاشڤان بوونی نییە
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================
          SUB-TAB 4: DIRECT TRANSFER (پێدانی ڕاستەوخۆ بە کاشڤان)
      ======================================================== */}
      {activeTab === 'direct_transfer' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Left: Product Selection */}
          <section className="bg-white p-6 rounded-3xl shadow-sm border border-slate-200 flex flex-col">
            <h3 className="text-base font-bold text-slate-800 mb-3 flex items-center gap-2">
              <Plus className="text-indigo-600" size={18} />
              هەڵبژاردنی کاڵاکان لە کۆگای سەرەکی
            </h3>

            <div className="mb-4">
              <label className="block text-xs font-bold text-slate-600 mb-1">کاشڤان / مەندووب دیاری بکە *</label>
              <select
                className="w-full px-3 py-2.5 border border-indigo-200 bg-indigo-50/20 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-sm text-slate-800"
                value={selectedCashvan}
                onChange={(e) => setSelectedCashvan(e.target.value)}
              >
                <option value="">-- ناوی کاشڤان هەڵبژێرە --</option>
                {cashvans.map(c => (
                  <option key={`wh-transfer-cv-${c.isRep ? 'rep' : 'cv'}-${c.id || c.name}`} value={c.name}>
                    🚚 {c.name} {c.isRep ? '(مەندووب)' : '(کاشڤان)'}
                  </option>
                ))}
              </select>
            </div>

            <div className="mb-3 relative">
              <Search className="absolute right-3 top-2.5 text-slate-400" size={16} />
              <input
                type="text"
                placeholder="گەڕان بۆ کاڵا بەپێی ناو..."
                className="w-full pl-3 pr-9 py-2 border border-slate-200 rounded-xl outline-none text-xs"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>

            <div className="max-h-[380px] overflow-y-auto space-y-2 border border-slate-100 rounded-2xl p-2 flex-1">
              {filteredWarehouseItems.map(item => (
                <div key={item.id} className="flex justify-between items-center p-2.5 hover:bg-slate-50 rounded-xl border border-slate-100 transition">
                  <div>
                    <div className="font-bold text-xs text-slate-800">{item.name}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      ماوە لە کۆگا:{' '}
                      <strong className="text-indigo-600">
                        {item.totalCartons > 0 || item.totalPackets > 0
                          ? [
                              item.totalCartons > 0 ? `${item.totalCartons} کارتۆن` : '',
                              item.totalPackets > 0 ? `${item.totalPackets} پاکەت` : ''
                            ].filter(Boolean).join(' و ')
                          : `${item.quantity || 0} ${item.packetSellingPrice && !item.cartonSellingPrice ? 'پاکەت' : 'کارتۆن'}`}
                      </strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => addToCart(item)}
                    disabled={(item.totalCartons <= 0 && item.totalPackets <= 0 && (item.quantity || 0) <= 0)}
                    className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-600 hover:text-white text-indigo-700 font-bold rounded-lg text-xs transition disabled:opacity-40 flex items-center gap-1"
                  >
                    <Plus size={14} />
                    زیادکردن
                  </button>
                </div>
              ))}
              {filteredWarehouseItems.length === 0 && (
                <div className="text-center text-slate-400 py-8 text-xs">هیچ کاڵایەک نەدۆزرایەوە</div>
              )}
            </div>
          </section>

          {/* Right: Transfer Cart */}
          <section className="bg-white p-6 rounded-3xl shadow-sm border border-slate-200 flex flex-col justify-between">
            <div>
              <div className="flex justify-between items-center mb-3 pb-2 border-b border-slate-100">
                <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
                  <Truck className="text-indigo-600" size={18} />
                  لیستی بارکردن بۆ: {selectedCashvan || '...'}
                </h3>
                <span className="text-xs bg-indigo-50 text-indigo-700 px-2.5 py-1 rounded-full font-bold">
                  {cart.length} جۆر کاڵا
                </span>
              </div>

              <div className="overflow-y-auto max-h-[380px] space-y-2.5">
                {cart.map(c => (
                  <div key={c.item.id} className="p-3 bg-slate-50 rounded-xl border border-slate-200/70 flex justify-between items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="font-bold text-xs text-slate-800 truncate">{c.item.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                        نرخ: {(c.unit === 'packet' ? (c.item.packetSellingPrice || c.item.sellingPrice || 0) : (c.item.cartonSellingPrice || c.item.sellingPrice || 0)).toLocaleString()} د.ع
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <select
                        className="px-2 py-1 border border-slate-300 rounded-lg text-xs bg-white font-bold text-slate-700 outline-none"
                        value={c.unit}
                        onChange={(e) => updateQuantity(c.item.id, c.quantity, e.target.value as 'carton' | 'packet')}
                      >
                        <option value="carton">کارتۆن</option>
                        <option value="packet">پاکەت</option>
                      </select>

                      <div className="flex items-center border border-slate-300 rounded-lg bg-white overflow-hidden p-0.5 gap-0.5">
                        <button
                          type="button"
                          onClick={() => updateQuantity(c.item.id, Math.max(0, c.quantity - 1), c.unit)}
                          className="px-1.5 py-0.5 text-xs font-bold text-slate-700 hover:bg-slate-100 rounded"
                          title="-1"
                        >
                          -1
                        </button>
                        <button
                          type="button"
                          onClick={() => updateQuantity(c.item.id, Math.max(0, Math.round((c.quantity - 0.5) * 10) / 10), c.unit)}
                          className="px-1 py-0.5 text-[10px] font-bold text-slate-700 hover:bg-slate-100 rounded"
                          title="-0.5"
                        >
                          -½
                        </button>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          className="w-11 text-center text-xs font-bold font-mono outline-none border-none py-0.5"
                          value={c.quantity}
                          onChange={(e) => updateQuantity(c.item.id, parseFloat(e.target.value) || 0, c.unit)}
                        />
                        <button
                          type="button"
                          onClick={() => updateQuantity(c.item.id, Math.round((c.quantity + 0.5) * 10) / 10, c.unit)}
                          className="px-1 py-0.5 text-[10px] font-bold text-indigo-700 hover:bg-indigo-50 rounded"
                          title="+0.5"
                        >
                          +½
                        </button>
                        <button
                          type="button"
                          onClick={() => updateQuantity(c.item.id, c.quantity + 1, c.unit)}
                          className="px-1.5 py-0.5 text-xs font-bold text-indigo-700 hover:bg-indigo-50 rounded"
                          title="+1"
                        >
                          +1
                        </button>
                      </div>
                    </div>
                  </div>
                ))}

                {cart.length === 0 && (
                  <div className="text-center text-slate-400 py-16 text-xs">
                    هیچ کاڵایەک بۆ بارکردن هەڵنەبژێردراوە
                  </div>
                )}
              </div>
            </div>

            <div className="mt-4 pt-4 border-t border-slate-100 space-y-3">
              <div className="flex justify-between items-center text-sm font-bold text-slate-800 bg-slate-50 p-3 rounded-xl">
                <span>کۆی گشتی بڕی پارەی بارکردن:</span>
                <span className="text-emerald-700 font-mono font-black" dir="ltr">
                  {cart.reduce((sum, curr) => {
                    const pr = curr.unit === 'packet'
                      ? (curr.item.packetSellingPrice || curr.item.sellingPrice || 0)
                      : (curr.item.cartonSellingPrice || curr.item.sellingPrice || 0);
                    return sum + (pr * curr.quantity);
                  }, 0).toLocaleString()} IQD
                </span>
              </div>

              <button
                type="button"
                onClick={handleTransfer}
                disabled={isProcessing || !selectedCashvan || cart.length === 0}
                className="w-full py-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold rounded-xl text-sm shadow-md transition flex items-center justify-center gap-2 active:scale-98"
              >
                <Truck size={18} />
                <span>{isProcessing ? 'خەریکی تۆمارکردنە...' : 'بارکردن بۆ نێو ڤان و چاپکردنی پسوڵە'}</span>
              </button>
            </div>
          </section>
        </div>
      )}

      {/* ========================================================
          SUB-TAB 5: VAN INVENTORY (کاڵای نێو ڤانەکان)
      ======================================================== */}
      {activeTab === 'van_inventory' && (
        <div className="bg-white p-6 rounded-3xl shadow-sm border border-slate-200 space-y-4">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-base font-bold text-slate-800">مەخزەن و کاڵاکانی نێو ڤانەکان</h3>
              <p className="text-xs text-slate-500">بینینی بڕی مەوجودی کاڵا لەناو سەیارەی هەر کاشڤانێکدا</p>
            </div>

            <div className="w-full sm:w-64">
              <select
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-bold outline-none"
                value={selectedCashvan}
                onChange={(e) => setSelectedCashvan(e.target.value)}
              >
                <option value="">-- کاشڤان هەڵبژێرە --</option>
                {cashvans.map(c => (
                  <option key={`van-inv-${c.id || c.name}`} value={c.name}>
                    🚚 {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {selectedCashvan ? (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <th className="p-3">#</th>
                    <th className="p-3">ناوی کاڵا</th>
                    <th className="p-3">بڕی ماوە لە ڤان</th>
                    <th className="p-3">یەکە</th>
                    <th className="p-3">نرخی فرۆشتن</th>
                    <th className="p-3 text-center">کردار</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {selectedVanInventory.map((item, idx) => (
                    <tr key={item.id} className="hover:bg-slate-50">
                      <td className="p-3">{idx + 1}</td>
                      <td className="p-3 font-bold text-slate-800">{item.name}</td>
                      <td className="p-3 font-bold text-indigo-600 font-mono text-sm">{item.quantity}</td>
                      <td className="p-3 text-slate-500">{item.unit === 'packet' ? 'پاکەت' : 'کارتۆن'}</td>
                      <td className="p-3 font-mono text-emerald-700" dir="ltr">
                        {(item.sellingPrice || item.cartonSellingPrice || 0).toLocaleString()} IQD
                      </td>
                      <td className="p-3 text-center">
                        <button
                          type="button"
                          onClick={() => setDeletingVanItem(item)}
                          className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition"
                          title="سڕینەوە یان گەڕاندنەوە بۆ کۆگا"
                        >
                          <Trash2 size={15} />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {selectedVanInventory.length === 0 && (
                    <tr>
                      <td colSpan={6} className="p-8 text-center text-slate-400">
                        هیچ کاڵایەک لەناو ڤانی ({selectedCashvan}) دا نییە
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="py-16 text-center text-slate-400 text-xs">
              تکایە لەسەرەوە کاشڤانێک هەڵبژێرە بۆ بینینی کاڵاکانی نێو ڤانەکەی
            </div>
          )}
        </div>
      )}

      {/* ========================================================
          SUB-TAB 6: TRANSFERS HISTORY (مێژووی وەسڵەکان)
      ======================================================== */}
      {activeTab === 'history' && (
        <div className="bg-white p-6 rounded-3xl shadow-sm border border-slate-200 space-y-4">
          <div className="flex justify-between items-center border-b border-slate-100 pb-3">
            <h3 className="text-base font-bold text-slate-800">مێژووی وەسڵەکانی بارکردنی کاڵا بۆ کاشڤان</h3>
            <span className="text-xs text-slate-500 font-bold">{transfers.length} وەسڵ</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <th className="p-3">ژمارەی وەسڵ</th>
                  <th className="p-3">ناوی کاشڤان</th>
                  <th className="p-3">بەروار</th>
                  <th className="p-3">جۆری کاڵاکان</th>
                  <th className="p-3">کۆی نرخ</th>
                  <th className="p-3 text-center">کردارەکان</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {transfers.map(trf => (
                  <tr key={trf.id} className="hover:bg-slate-50">
                    <td className="p-3 font-mono font-bold text-slate-800" dir="ltr">{trf.transferNo}</td>
                    <td className="p-3 font-bold text-slate-800">{trf.cashvanName}</td>
                    <td className="p-3 text-slate-500 font-mono" dir="ltr">{format(trf.date, 'yyyy/MM/dd - HH:mm')}</td>
                    <td className="p-3 text-slate-600">{trf.items.length} جۆر ({trf.items.reduce((s, it) => s + (it.quantity || 0), 0)} دانە)</td>
                    <td className="p-3 font-mono font-bold text-emerald-700" dir="ltr">{(trf.totalValue || 0).toLocaleString()} IQD</td>
                    <td className="p-3 text-center flex items-center justify-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => printTransferReceipt(trf)}
                        className="p-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition"
                        title="چاپکردنەوەی پسوڵە"
                      >
                        <Printer size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingTransfer(trf)}
                        className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition"
                        title="سڕینەوە و گەڕاندنەوەی عەدەد"
                      >
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
                {transfers.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-slate-400">
                      هیچ مێژوویەکی بارکردن تۆمار نەکراوە
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: VIEW & FULFILL REP ORDER
      ======================================================== */}
      {viewingOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-2xl overflow-hidden shadow-2xl border border-slate-200 max-h-[90vh] flex flex-col animate-in fade-in zoom-in-95">
            <div className="p-5 bg-slate-900 text-white flex justify-between items-center">
              <div>
                <h3 className="text-base font-bold flex items-center gap-2">
                  <ShoppingCart size={18} className="text-indigo-400" />
                  وەسڵی تەڵەبیەی: {viewingOrder.marketName}
                </h3>
                <div className="text-xs text-slate-400 mt-0.5">
                  مەندووب: {viewingOrder.repName || 'دیارینەکراو'} | بەروار: {format(viewingOrder.timestamp, 'yyyy/MM/dd - HH:mm')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewingOrder(null)}
                className="p-1 text-slate-400 hover:text-white rounded-lg transition"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 flex-1">
              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-50 text-slate-700 border-b border-slate-200 font-bold">
                    <tr>
                      <th className="p-3">#</th>
                      <th className="p-3">ناوی کاڵا</th>
                      <th className="p-3 text-center">عەدەد</th>
                      <th className="p-3 text-center">هەدیە 🎁</th>
                      <th className="p-3 text-center">یەکە</th>
                      <th className="p-3 text-left">کۆی نرخ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {viewingOrder.items.map((item, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        <td className="p-3 text-slate-400">{idx + 1}</td>
                        <td className="p-3 font-bold text-slate-800">{item.name}</td>
                        <td className="p-3 text-center font-bold text-indigo-700 font-mono text-sm">{item.quantity}</td>
                        <td className="p-3 text-center">
                          {(item.giftQuantity || 0) > 0 ? (
                            <span className="bg-yellow-100 text-yellow-900 px-2 py-0.5 rounded-md font-black text-xs">
                              {item.giftQuantity} دانە
                            </span>
                          ) : '-'}
                        </td>
                        <td className="p-3 text-center text-slate-500">{item.unit === 'packet' ? 'پاکەت' : 'کارتۆن'}</td>
                        <td className="p-3 text-left font-mono font-bold text-slate-700" dir="ltr">
                          {(item.totalPrice || 0).toLocaleString()} IQD
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex justify-between items-center text-sm font-bold">
                <span>کۆی گشتی تەڵەبیە:</span>
                <span className="text-emerald-700 font-mono text-base" dir="ltr">
                  {(viewingOrder.totalAmount || 0).toLocaleString()} IQD
                </span>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-between items-center flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => printRepOrderSlip(viewingOrder)}
                  className="px-4 py-2.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-xl text-xs font-bold flex items-center gap-1.5 transition"
                >
                  <Printer size={15} />
                  <span>چاپکردنی وەسڵ</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const ord = viewingOrder;
                    setViewingOrder(null);
                    handleStartEditOrder(ord);
                  }}
                  className="px-4 py-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-xl text-xs font-bold flex items-center gap-1.5 transition"
                >
                  <Edit2 size={15} />
                  <span>دەستکاریکردنی تەڵەبیە</span>
                </button>
              </div>

              {viewingOrder.status !== 'completed' && (
                <button
                  type="button"
                  onClick={() => {
                    const ord = viewingOrder;
                    setViewingOrder(null);
                    setFulfillingOrder(ord);
                  }}
                  className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition active:scale-95"
                >
                  <Check size={16} />
                  <span>قبوڵکردن و تۆمارکردن لە حیسابات</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: EDIT REP ORDER (دەستکاریکردنی تەڵەبیەی مەندووب)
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
              {/* Payment Type Switch */}
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <span className="font-bold text-slate-700">جۆری وەسڵ / پارەدان:</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditOrderPaymentType('debt')}
                    className={`px-4 py-2 rounded-xl font-bold transition flex items-center gap-1.5 ${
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
                    className={`px-4 py-2 rounded-xl font-bold transition flex items-center gap-1.5 ${
                      editOrderPaymentType === 'cash'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-200'
                    }`}
                  >
                    <span>بە نەقد (کاش) 💵</span>
                  </button>
                </div>
              </div>

              {/* Order Items Table */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white">
                <div className="p-3 bg-slate-100 border-b border-slate-200 flex justify-between items-center font-bold text-slate-700">
                  <span>کاڵاکانی ناو تەڵەبیە ({editOrderItems.length})</span>
                  <span>کۆی گشتی عەدەد: {editOrderItems.reduce((s, i) => s + i.quantity, 0)}</span>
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
                                className="w-6 h-6 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg font-bold text-[11px] flex items-center justify-center"
                                title="-1"
                              >
                                -1
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUpdateEditOrderItemQty(idx, -0.5)}
                                className="px-1 h-6 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg font-bold text-[10px] flex items-center justify-center"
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
                                  const clean = isNaN(val) ? 0 : Math.max(0, Math.round(val * 100) / 100);
                                  setEditOrderItems(prev => prev.map((it, i) => i === idx ? {
                                    ...it,
                                    quantity: clean,
                                    totalPrice: clean * (it.price || 0)
                                  } : it));
                                }}
                                className="w-11 text-center font-bold font-mono py-1 border border-slate-200 rounded-lg text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => handleUpdateEditOrderItemQty(idx, 0.5)}
                                className="px-1 h-6 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg font-bold text-[10px] flex items-center justify-center"
                                title="+0.5"
                              >
                                +½
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUpdateEditOrderItemQty(idx, 1)}
                                className="w-6 h-6 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg font-bold text-[11px] flex items-center justify-center"
                                title="+1"
                              >
                                +1
                              </button>
                            </div>
                          </td>
                          <td className="p-2.5 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleUpdateEditOrderItemGiftQty(idx, Math.max(0, (item.giftQuantity || 0) - 0.5))}
                                className="px-1 h-6 bg-yellow-100 hover:bg-yellow-200 text-amber-900 rounded font-bold text-[10px]"
                                title="-0.5"
                              >
                                -½
                              </button>
                              <input
                                type="number"
                                step="any"
                                min="0"
                                value={item.giftQuantity || 0}
                                onChange={(e) => handleUpdateEditOrderItemGiftQty(idx, parseFloat(e.target.value) || 0)}
                                className="w-11 text-center font-bold font-mono py-1 border border-yellow-300 bg-yellow-50/50 rounded-lg text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => handleUpdateEditOrderItemGiftQty(idx, (item.giftQuantity || 0) + 0.5)}
                                className="px-1 h-6 bg-yellow-100 hover:bg-yellow-200 text-amber-900 rounded font-bold text-[10px]"
                                title="+0.5"
                              >
                                +½
                              </button>
                            </div>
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

              {/* Add Item From Warehouse Catalog */}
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
                    .map((wItem) => {
                      const cPrice = wItem.cartonSellingPrice || wItem.sellingPrice || 0;
                      const pPrice = wItem.packetSellingPrice || wItem.sellingPrice || 0;
                      return (
                        <div
                          key={wItem.id}
                          className="p-2.5 flex items-center justify-between hover:bg-indigo-50/50 transition gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-bold text-slate-800 truncate">{wItem.name}</div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-2">
                              <span>کارتۆن: <strong className="font-mono text-emerald-700">{cPrice.toLocaleString()} IQD</strong></span>
                              <span>•</span>
                              <span>پاکەت: <strong className="font-mono text-emerald-700">{pPrice.toLocaleString()} IQD</strong></span>
                              <span>•</span>
                              <span>مەوجودی کۆگا: <strong className="font-mono text-slate-700">{wItem.quantity || 0}</strong></span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleAddItemToEditOrder(wItem)}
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
                <span className="text-emerald-900">کۆی گشتی نوێکراوەی تەڵەبیە:</span>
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
                disabled={isProcessing || editOrderItems.length === 0}
                className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition active:scale-95"
              >
                <Check size={16} />
                <span>{isProcessing ? 'خەریکی پاشەکەوتکردنە...' : 'پاشەکەوتکردنی دەستکارییەکان'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: CONFIRM ORDER FULFILLMENT
      ======================================================== */}
      {fulfillingOrder && (
        <ConfirmModal
          isOpen={true}
          title="قبوڵکردن و تۆمارکردنی تەڵەبیە لە حیسابات"
          message={`ئایا دڵنیایت لە قبوڵکردنی تەڵەبیەی مارکێتی (${fulfillingOrder.marketName})؟ کاڵاکان لە کۆگا دادەبەزن و ڕاستەوخۆ دەچێتە بەشەکانی حیسابات.`}
          confirmText="بەڵێ، قبوڵکردن و تۆمار لە حیسابات"
          cancelText="پاشگەزبوونەوە"
          onConfirm={() => handleFulfillRepOrder(fulfillingOrder)}
          onClose={() => setFulfillingOrder(null)}
          confirmVariant="success"
          icon="check"
        />
      )}

      {/* ========================================================
          MODAL: CONFIRM DELETE ORDER
      ======================================================== */}
      {deletingOrder && (
        <ConfirmModal
          isOpen={true}
          title="سڕینەوەی تەڵەبیەی مەندووب"
          message={`ئایا دڵنیایت لە سڕینەوەی تەڵەبیەی (${deletingOrder.marketName}) بە بڕی ${(deletingOrder.totalAmount || 0).toLocaleString()} IQD؟`}
          confirmText="سڕینەوە"
          cancelText="پاشگەزبوونەوە"
          onConfirm={handleDeleteRepOrder}
          onClose={() => setDeletingOrder(null)}
          confirmVariant="danger"
          icon="trash"
        />
      )}

      {/* ========================================================
          MODAL: VIEW & FULFILL CASHVAN REQUISITION
      ======================================================== */}
      {viewingRequisition && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-2xl overflow-hidden shadow-2xl border border-slate-200 max-h-[90vh] flex flex-col animate-in fade-in zoom-in-95">
            <div className="p-5 bg-slate-900 text-white flex justify-between items-center">
              <div>
                <h3 className="text-base font-bold flex items-center gap-2">
                  <Truck size={18} className="text-amber-400" />
                  تەڵەبیەی پێشوەختەی کاشڤان: {viewingRequisition.cashvanName}
                </h3>
                <div className="text-xs text-slate-400 mt-0.5">
                  بەروار: {format(viewingRequisition.createdAt, 'yyyy/MM/dd - HH:mm')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewingRequisition(null)}
                className="p-1 text-slate-400 hover:text-white rounded-lg transition"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 flex-1">
              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-50 text-slate-700 border-b border-slate-200 font-bold">
                    <tr>
                      <th className="p-3">#</th>
                      <th className="p-3">ناوی کاڵا</th>
                      <th className="p-3 text-center">بڕی داواکراو</th>
                      <th className="p-3 text-center">یەکە</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {viewingRequisition.items.map((item, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        <td className="p-3 text-slate-400">{idx + 1}</td>
                        <td className="p-3 font-bold text-slate-800">{item.name}</td>
                        <td className="p-3 text-center font-bold text-amber-700 font-mono text-sm">{item.quantity}</td>
                        <td className="p-3 text-center text-slate-500">{item.unit === 'packet' ? 'پاکەت' : 'کارتۆن'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-between items-center">
              <button
                type="button"
                onClick={() => printRequisitionReceipt(viewingRequisition)}
                className="px-4 py-2.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-xl text-xs font-bold flex items-center gap-1.5 transition"
              >
                <Printer size={15} />
                <span>چاپکردنی وەسڵ</span>
              </button>

              {viewingRequisition.status !== 'completed' && (
                <button
                  type="button"
                  onClick={() => handleFulfillRequisition(viewingRequisition)}
                  disabled={isProcessing}
                  className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition active:scale-95"
                >
                  <Truck size={16} />
                  <span>بارکردن بۆ نێو ڤان</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: DELETE CASHVAN REQUISITION
      ======================================================== */}
      {deletingRequisition && (
        <ConfirmModal
          isOpen={true}
          title="سڕینەوەی تەڵەبیەی کاشڤان"
          message={`ئایا دڵنیایت لە سڕینەوەی ئەم داواکارییە پێشوەختەیە بۆ (${deletingRequisition.cashvanName})؟`}
          confirmText="سڕینەوە"
          cancelText="پاشگەزبوونەوە"
          onConfirm={async () => {
            try {
              if (deletingRequisition.items && (deletingRequisition as any).stockDeducted) {
                await restoreWarehouseStock(deletingRequisition.items);
              }
              await deleteDoc(doc(db, 'cashvan_requisitions', deletingRequisition.id));
              setDeletingRequisition(null);
              alert('تەڵەبیەکە بە سەرکەوتوویی سڕایەوە');
            } catch (err) {
              console.error(err);
              alert('هەڵەیەک ڕوویدا لە سڕینەوە');
            }
          }}
          onClose={() => setDeletingRequisition(null)}
          confirmVariant="danger"
          icon="trash"
        />
      )}

      {/* ========================================================
          MODAL: DELETE TRANSFER
      ======================================================== */}
      {deletingTransfer && (
        <ConfirmModal
          isOpen={true}
          title="سڕینەوەی وەسڵی بارکردنی کاشڤان"
          message={`ئایا دڵنیایت لە سڕینەوەی وەسڵی (${deletingTransfer.transferNo}) بۆ (${deletingTransfer.cashvanName})؟ کاڵاکان لە ڤان کەم دەبنەوە و دەگەڕێنەوە بۆ کۆگای سەرەکی.`}
          confirmText="سڕینەوە و گەڕاندنەوە"
          cancelText="پاشگەزبوونەوە"
          onConfirm={handleDeleteTransfer}
          onClose={() => setDeletingTransfer(null)}
          confirmVariant="danger"
          icon="trash"
        />
      )}

      {/* ========================================================
          MODAL: DELETE VAN INVENTORY ITEM
      ======================================================== */}
      {deletingVanItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-md p-6 shadow-2xl border border-slate-200 space-y-4">
            <h3 className="text-base font-bold text-slate-800">
              سڕینەوەی کاڵا لەناو ڤانی ({selectedCashvan})
            </h3>
            <p className="text-xs text-slate-600">
              ئایا دڵنیایت لە سڕینەوەی کاڵای ({deletingVanItem.name}) بە بڕی ({deletingVanItem.quantity} {deletingVanItem.unit === 'packet' ? 'پاکەت' : 'کارتۆن'}) لە ڤانەکە؟
            </p>

            <label className="flex items-center gap-2 text-xs font-bold text-slate-700 bg-slate-50 p-3 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={returnToWarehouseOnDelete}
                onChange={(e) => setReturnToWarehouseOnDelete(e.target.checked)}
                className="w-4 h-4 rounded text-indigo-600"
              />
              <span>بڕەکەی بگەڕێتەوە سەر مەوجودی کۆگای سەرەکی</span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingVanItem(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold"
              >
                پاشگەزبوونەوە
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const docsToClear: Array<{ id: string; itemId?: string; quantity: number }> =
                      deletingVanItem.mergedDocs && deletingVanItem.mergedDocs.length > 0
                        ? deletingVanItem.mergedDocs
                        : [{ id: deletingVanItem.id, itemId: deletingVanItem.itemId, quantity: deletingVanItem.quantity || 0 }];

                    if (returnToWarehouseOnDelete) {
                      for (const subDoc of docsToClear) {
                        const targetId = subDoc.itemId || deletingVanItem.itemId;
                        const subQty = Number(subDoc.quantity || 0);
                        if (!targetId || subQty <= 0) continue;
                        const itemRef = doc(db, 'items', targetId);
                        const itemSnap = await getDoc(itemRef);
                        if (itemSnap.exists()) {
                          const curQty = itemSnap.data().quantity || 0;
                          await updateDoc(itemRef, { quantity: curQty + subQty });
                        }
                      }
                    }
                    for (const subDoc of docsToClear) {
                      await deleteDoc(doc(db, 'cashvan_inventory', subDoc.id));
                    }
                    setDeletingVanItem(null);
                    alert('کاڵاکە لەناو ڤانەکە سڕایەوە');
                  } catch (err) {
                    console.error(err);
                    alert('هەڵەیەک ڕوویدا');
                  }
                }}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold"
              >
                سڕینەوە
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
