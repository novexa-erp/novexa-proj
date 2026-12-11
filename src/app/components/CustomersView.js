"use client";
import { useState, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  collection, addDoc, doc, updateDoc,
  serverTimestamp, onSnapshot, query, orderBy, where, getDocs, runTransaction,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { getLimits, checkMonthlyLimit, loadPlansFromFirestore, getEffectiveLimit } from "@/lib/planLimits";
import InvoiceModal, { EMPTY_FORM, calcTotals } from "./InvoiceModal";
import CustomerAddSellModal from "./CustomerAddSellModal";
import InvoicePDFModal from "./InvoicePDF";
import CustomerHistoryPDFModal from "./CustomerHistoryPDF";
import {
  getInvoiceBalance,
  getInvoiceBaseAmount,
  getInvoiceOriginalItems,
  getInvoicePurchaseCreditApplied,
  getInvoicePurchaseTotal,
} from "./customerInvoiceUtils";
import SweetAlert from "./SweetAlert";
import EmailConfirmationDialog from "./EmailConfirmationDialog";
import { generateInvoicePdfBase64, sendInvoiceEmail } from "@/lib/emailUtils";

// ── Fetch payments for an invoice (for full PDF with payment history) ─────────
async function fetchInvoicePayments(db, uid, invoiceId) {
  try {
    const { getDocs: gd, collection: col, query: q, where: w } = await import("firebase/firestore");
    const snap = await gd(q(col(db, "users", uid, "payments"), w("invoiceId", "==", invoiceId)));
    return snap.docs.map(d => {
      const data = d.data();
      // Convert Firestore Timestamps to ISO strings for rendering
      return {
        ...data,
        id: d.id,
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt,
      };
    });
  } catch { return []; }
}

// ── helpers ───────────────────────────────────────────────────────────────────
function formatRs(n) {
  if (!n && n !== 0) return "Rs. 0";
  return "Rs. " + Number(n).toLocaleString("en-PK");
}
function getLocalDateInputValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
function parseLocalPaymentDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  if (!match) return null;
  const [, yearValue, monthValue, dayValue] = match;
  const now = new Date();
  const date = new Date(
    Number(yearValue),
    Number(monthValue) - 1,
    Number(dayValue),
    now.getHours(),
    now.getMinutes(),
    now.getSeconds(),
    now.getMilliseconds()
  );
  if (
    date.getFullYear() !== Number(yearValue) ||
    date.getMonth() !== Number(monthValue) - 1 ||
    date.getDate() !== Number(dayValue)
  ) return null;
  return date;
}
function fmtDate(ts) {
  if (!ts) return "—";
  try {
    const d = ts?.toDate ? ts.toDate() : new Date(ts);
    return d.toLocaleDateString("en-PK", { day: "2-digit", month: "short", year: "numeric" });
  } catch { return "—"; }
}
function initials(name) {
  return (name || "?").split(" ").map(w => w[0]).join("").toUpperCase().slice(0, 2);
}

// ── Variant multiplier — inventory product variants have fixed prices, never multiply ──
function getVarMult(item) {
  if (!item.variantLabel || item.productId) return 1;
  const n = parseFloat(item.variantLabel);
  return (!isNaN(n) && n > 0) ? n : 1;
}
const AVATAR_COLORS = [
  "linear-gradient(135deg,#2563EB,#60A5FA)",
  "linear-gradient(135deg,#F59E0B,#FCD34D)",
  "linear-gradient(135deg,#8B5CF6,#C4B5FD)",
  "linear-gradient(135deg,#10B981,#34D399)",
  "linear-gradient(135deg,#EF4444,#FCA5A5)",
  "linear-gradient(135deg,#F97316,#FDBA74)",
];
function avatarColor(id) {
  const code = (id || "").split("").reduce((a, c) => a + c.charCodeAt(0), 0);
  return AVATAR_COLORS[code % AVATAR_COLORS.length];
}
const STATUS_STYLE = {
  Paid:    { color: "#34d399", bg: "rgba(52,211,153,0.1)",  border: "rgba(52,211,153,0.25)"  },
  Unpaid:  { color: "#f87171", bg: "rgba(248,113,113,0.1)", border: "rgba(248,113,113,0.25)" },
  Partial: { color: "#fbbf24", bg: "rgba(251,191,36,0.1)",  border: "rgba(251,191,36,0.25)"  },
};

// ── Global invoice serial counter (same as InvoicesView) ──────────────────────
// Format: INV-01140726  (serial 2-digit + DD + MM + YY)
async function getNextInvoiceNumber() {
  const counterRef = doc(db, "globalCounters", "invoiceSerial");
  let serial;
  await runTransaction(db, async (txn) => {
    const snap = await txn.get(counterRef);
    serial = snap.exists() ? (snap.data().count || 0) + 1 : 1;
    txn.set(counterRef, { count: serial });
  });
  const now = new Date();
  const dd  = String(now.getDate()).padStart(2, "0");
  const mm  = String(now.getMonth() + 1).padStart(2, "0");
  const yy  = String(now.getFullYear()).slice(-2);
  return `INV-${String(serial).padStart(2, "0")}${dd}${mm}${yy}`;
}

// ── Customer invoice serial counter ───────────────────────────────────────────
// Format: CUS-INV-01170826  (serial 2-digit + DD + MM + YY)
async function getNextCustomerInvoiceNumber() {
  const counterRef = doc(db, "globalCounters", "invoiceSerial");
  let serial;
  await runTransaction(db, async (txn) => {
    const snap = await txn.get(counterRef);
    serial = snap.exists() ? (snap.data().count || 0) + 1 : 1;
    txn.set(counterRef, { count: serial });
  });
  const now = new Date();
  const dd  = String(now.getDate()).padStart(2, "0");
  const mm  = String(now.getMonth() + 1).padStart(2, "0");
  const yy  = String(now.getFullYear()).slice(-2);
  return `CUS-INV-${String(serial).padStart(2, "0")}${dd}${mm}${yy}`;
}

// ── Global customer serial counter ────────────────────────────────────────────
// Format: CUS-01170826  (serial 2-digit + DD + MM + YY)
async function getNextCustomerNumber() {
  const counterRef = doc(db, "globalCounters", "customerSerial");
  let serial;
  await runTransaction(db, async (txn) => {
    const snap = await txn.get(counterRef);
    serial = snap.exists() ? (snap.data().count || 0) + 1 : 1;
    txn.set(counterRef, { count: serial });
  });
  const now = new Date();
  const dd  = String(now.getDate()).padStart(2, "0");
  const mm  = String(now.getMonth() + 1).padStart(2, "0");
  const yy  = String(now.getFullYear()).slice(-2);
  return `CUS-${String(serial).padStart(2, "0")}${dd}${mm}${yy}`;
}

// ── shared input ──────────────────────────────────────────────────────────────
const base = {
  width: "100%", outline: "none", background: "rgba(255,255,255,0.04)",
  border: "1.5px solid rgba(255,255,255,0.09)", borderRadius: 10,
  padding: "9px 13px", color: "#fff", fontSize: 13,
  transition: "border-color .2s, background .2s",
};
const focusStyle = {
  background: "rgba(37,99,235,0.07)", border: "1.5px solid rgba(37,99,235,0.5)",
  boxShadow: "0 0 0 3px rgba(37,99,235,0.08)",
};
const lbl = {
  display: "block", color: "#9ca3af", fontSize: 11, fontWeight: 700,
  textTransform: "uppercase", letterSpacing: "0.07em", marginBottom: 5,
};
function SInput({ type = "text", placeholder, value, onChange, req, inputMode }) {
  const [f, setF] = useState(false);
  return (
    <input type={type} placeholder={placeholder} value={value} onChange={onChange}
      required={req} autoComplete="off" inputMode={inputMode}
      className="invoice-input"
      onFocus={() => setF(true)} onBlur={() => setF(false)}
      style={{ ...base, ...(f ? focusStyle : {}) }} />
  );
}
function STextarea({ placeholder, value, onChange, rows = 2 }) {
  const [f, setF] = useState(false);
  return (
    <textarea placeholder={placeholder} value={value} onChange={onChange} rows={rows}
      className="invoice-input"
      onFocus={() => setF(true)} onBlur={() => setF(false)}
      style={{ ...base, ...(f ? focusStyle : {}), resize: "vertical" }} />
  );
}

const CEMPTY = { name: "", shopName: "", phone: "", email: "", address: "", city: "", notes: "" };

// ── Customer Create/Edit Modal ────────────────────────────────────────────────
function CustomerModal({ initial, onClose, onSave, saving }) {
  const [form, setForm] = useState(initial || CEMPTY);
  const set = k => e => setForm(p => ({ ...p, [k]: e.target.value }));
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 overflow-y-auto"
      style={{ background: "rgba(0,0,0,0.75)", backdropFilter: "blur(6px)" }}>
      <div className="w-full max-w-lg my-6 rounded-2xl"
        style={{ background: "#0d1117", border: "1px solid rgba(255,255,255,0.1)" }}>
        <div className="flex items-center justify-between px-6 py-5 border-b border-white/[0.07]">
          <div>
            <h2 className="text-white font-black text-xl">{initial ? "Edit Customer" : "New Customer"}</h2>
            <p className="text-gray-500 text-xs mt-0.5">{initial ? "Update customer details" : "Fill in the details below"}</p>
          </div>
          <button onClick={onClose}
            className="w-8 h-8 rounded-xl flex items-center justify-center text-gray-500 hover:text-white hover:bg-white/10 transition-colors">✕</button>
        </div>
        <form onSubmit={e => { e.preventDefault(); onSave(form); }} className="flex flex-col gap-4 p-6">
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 md:col-span-1">
              <label style={lbl}>Customer Name <span style={{ color: "#f87171" }}>*</span></label>
              <SInput placeholder="e.g. Ahmed Raza" value={form.name} onChange={set("name")} req />
            </div>
            <div className="col-span-2 md:col-span-1">
              <label style={lbl}>Shop / Brand Name</label>
              <SInput placeholder="e.g. Ali Traders" value={form.shopName} onChange={set("shopName")} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label style={lbl}>Phone <span style={{ color: "#f87171" }}>*</span></label>
              <SInput type="tel" inputMode="tel" placeholder="+92 300 1234567" value={form.phone}
                onChange={e => {
                  let val = e.target.value;
                  if (val === "" || val === "+") { setForm(p => ({ ...p, phone: "" })); return; }
                  val = val.replace(/[^+\d]/g, "");
                  if (!val.startsWith("+")) val = "+" + val.replace(/^\+*/, "");
                  if (val.length > 13) val = val.slice(0, 13);
                  setForm(p => ({ ...p, phone: val }));
                }} req />
            </div>
            <div>
              <label style={lbl}>Email <span style={{ color: "#f87171" }}>*</span></label>
              <SInput type="email" placeholder="customer@email.com" value={form.email} onChange={set("email")} req />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label style={lbl}>City <span style={{ color: "#f87171" }}>*</span></label>
              <SInput placeholder="e.g. Lahore" value={form.city} onChange={set("city")} req />
            </div>
            <div>
              <label style={lbl}>Address <span style={{ color: "#f87171" }}>*</span></label>
              <SInput placeholder="Street, Area..." value={form.address} onChange={set("address")} req />
            </div>
          </div>
          <div>
            <label style={lbl}>Notes / Remarks</label>
            <STextarea placeholder="Any extra details..." value={form.notes} onChange={set("notes")} />
          </div>
          <div className="flex gap-3 mt-1">
            <button type="button" onClick={onClose}
              className="flex-1 py-3 rounded-2xl text-sm font-semibold"
              style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#9ca3af" }}>
              Cancel
            </button>
            <button type="submit" disabled={saving}
              className="flex-1 py-3 rounded-2xl text-sm font-black"
              style={{ background: "linear-gradient(135deg,#2563EB,#1d4ed8)", color: "#fff",
                opacity: saving ? 0.7 : 1, cursor: saving ? "not-allowed" : "pointer" }}>
              {saving ? "Saving..." : initial ? "Update →" : "Create Customer →"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Delete Confirm ────────────────────────────────────────────────────────────
function DeleteConfirm({ name, onConfirm, onCancel }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.75)", backdropFilter: "blur(4px)" }}>
      <div className="w-full max-w-sm rounded-2xl p-6 flex flex-col gap-4 text-center"
        style={{ background: "#0d1117", border: "1px solid rgba(248,113,113,0.3)" }}>
        <p className="text-3xl">🗑️</p>
        <h3 className="text-white font-bold text-base">Delete Customer?</h3>
        <p className="text-gray-400 text-sm">
          Delete <strong className="text-white">{name}</strong>? This cannot be undone.
        </p>
        <div className="flex gap-3">
          <button onClick={onCancel}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold"
            style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#9ca3af" }}>
            Cancel
          </button>
          <button onClick={onConfirm}
            className="flex-1 py-2.5 rounded-xl text-sm font-bold"
            style={{ background: "rgba(248,113,113,0.15)", border: "1px solid rgba(248,113,113,0.4)", color: "#f87171" }}>
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Customer Detail ───────────────────────────────────────────────────────────
function CustomerDetail({ customer, uid, products, userDoc, onBack, onEdit, onDelete, onEmailConfirm }) {
  // ★ STAFF PERMISSIONS
  const isStaff = userDoc?.role === "staff";
  const staffPerms = isStaff ? (userDoc?.permissions?.customers || {}) : null;
  const canEdit = !isStaff || (staffPerms?.edit === true);
  const canDelete = !isStaff || (staffPerms?.delete === true);
  
  // real-time listener on THIS customer's invoices subcollection
  const [custInvoices, setCustInvoices] = useState([]);
  const [invLoading,   setInvLoading]   = useState(true);
  const [showInvModal, setShowInvModal] = useState(false);
  const [editInv,      setEditInv]      = useState(null);
  const [savingInv,    setSavingInv]    = useState(false);
  const [deleteInvId,  setDeleteInvId]  = useState(null);
  const [pdfInv,       setPdfInv]       = useState(null);
  // ── Quick Pay Modal State ────────────────────────────────────────────────────
  const [payTarget,    setPayTarget]    = useState(null);
  const [payForm,      setPayForm]      = useState({ amount: "", date: getLocalDateInputValue(), method: "cash", payerName: "", payerContact: "", receiverName: "", receiverContact: "" });
  const [savingPay,    setSavingPay]    = useState(false);
  const [addSellTarget, setAddSellTarget] = useState(null);
  const [savingSell,    setSavingSell]    = useState(false);

  // ── Quick Return Modal State ─────────────────────────────────────────────────
  const [returnTarget, setReturnTarget] = useState(null);
  const [returnForm,   setReturnForm]   = useState({ description: "", qty: "", rate: "", productId: "", variantId: "", variantLabel: "", variantUnit: "", maxQty: 0 });
  const [savingReturn, setSavingReturn] = useState(false);

  // ── Invoice Actions dropdown ─────────────────────────────────────────────────
  const [openMenuId,   setOpenMenuId]   = useState(null);
  const [menuPos,      setMenuPos]      = useState({ top: 0, left: 0 });
  const invMenuRef = useRef(null);
  useEffect(() => {
    function handler(e) { if (invMenuRef.current && !invMenuRef.current.contains(e.target)) setOpenMenuId(null); }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);
  // ── Monthly invoice-per-customer usage ──────────────────────────────────────
  const [monthlyInvCount,   setMonthlyInvCount]   = useState(null);
  const [invPerCustLimitVal, setInvPerCustLimitVal] = useState(null);
  
  // ★ Customer payments history
  const [customerPayments, setCustomerPayments] = useState([]);
  const [paymentsLoading, setPaymentsLoading] = useState(true);
  const [showHistoryModal, setShowHistoryModal] = useState(null); // null=closed, "all"=full history, invoiceId=that invoice only
  
  // ★ Sweet Alert State
  const [alert, setAlert] = useState({ show: false, type: "", title: "", message: "" });
  
  // ★ Add to Inventory Dialog State
  const [nonInventoryDialog, setNonInventoryDialog] = useState({ show: false, items: [], costPrices: [], formData: null });

  useEffect(() => {
    if (!uid || !customer.id) return;
    const unsub = onSnapshot(
      query(
        collection(db, "users", uid, "customers", customer.id, "invoices"),
        orderBy("createdAt", "desc")
      ),
      snap => { setCustInvoices(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(i => !i.deleted)); setInvLoading(false); },
      () => setInvLoading(false)
    );
    return () => unsub();
  }, [uid, customer.id]);

  // ── Monthly invoice-per-customer count ──────────────────────────────────────
  useEffect(() => {
    if (!uid || !customer.id) return;
    const plan = userDoc?.plan || "starter";
    loadPlansFromFirestore().then(fsPlans => {
      const limits = getLimits(plan, fsPlans);
      const effective = getEffectiveLimit(
        limits.invoicesPerCustomerPerMonth ?? null,
        "invoicesPerCustomerPerMonth",
        userDoc?.extraLimits,
        userDoc?.extraLimitsExpiresAt
      );
      setInvPerCustLimitVal(effective);
    });
    import("@/lib/planLimits").then(({ countThisMonth }) => {
      import("firebase/firestore").then(({ collection: col }) => {
        import("@/lib/firebase").then(({ db: fdb }) => {
          countThisMonth(col(fdb, "users", uid, "customers", customer.id, "invoices"), userDoc?.activeFrom)
            .then(c => setMonthlyInvCount(c));
        });
      });
    });
  }, [uid, customer.id, userDoc?.plan, userDoc?.extraLimits, userDoc?.extraLimitsExpiresAt]);
  useEffect(() => {
    if (!uid || !customer.id) return;
    const unsub = onSnapshot(
      query(
        collection(db, "users", uid, "payments"),
        orderBy("createdAt", "desc")
      ),
      snap => {
        const allPayments = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        // Build a set of invoice IDs belonging to THIS customer
        const custInvoiceIds = new Set(custInvoices.map(inv => inv.id));
        // Keep only payments that belong to this specific customer
        const custPayments = allPayments.filter(p =>
          p.customerId === customer.id ||
          (p.invoiceId && custInvoiceIds.has(p.invoiceId))
        );
        setCustomerPayments(custPayments);
        setPaymentsLoading(false);
      },
      () => setPaymentsLoading(false)
    );
    return () => unsub();
  }, [uid, customer.id, custInvoices]);

  // ── computed ──────────────────────────────────────────────────────────────
  // Helper: get actual balance of an invoice (excluding previous-balance carry-forward items)
  // Also subtracts goods returns from payments collection
  const isPrevBalItem = it => (it.description || "").startsWith("Previous Balance · INV-");
  const getActualBalance = inv => {
    return getInvoiceBalance(inv, customerPayments, getVarMult);
  };

  // Find invoice IDs whose balance has been carried forward into a newer invoice
  // These should NOT be counted in totalBalance to avoid double-counting
  const carriedForwardIds = new Set();
  custInvoices.forEach(inv => {
    (inv.items || []).forEach(it => {
      const desc = it.description || "";
      if (desc.startsWith("Previous Balance · INV-")) {
        const suffix = desc.replace("Previous Balance · INV-", "").trim().slice(0, 4).toUpperCase();
        const matched = custInvoices.find(i => (i.id || "").slice(-4).toUpperCase() === suffix);
        if (matched) carriedForwardIds.add(matched.id);
      }
    });
  });

  // Only count actual product amounts — no double-counting regardless of carry-forwards
  // Also subtract goods returns from total business
  // Only count returns that are linked to an actual invoice of this customer (by invoiceId)
  // to avoid counting orphaned or mislinked returns
  const custInvoiceIdSet = new Set(custInvoices.map(i => i.id));
  const totalReturns = customerPayments
    .filter(p => p.type === "return" && p.invoiceId && custInvoiceIdSet.has(p.invoiceId))
    .reduce((s, p) => s + (Number(p.returnAmount) || 0), 0);

  const totalBusiness = custInvoices.reduce(
    (sum, invoice) =>
      sum +
      getInvoiceBaseAmount(invoice, customerPayments, getVarMult) +
      getInvoicePurchaseTotal(invoice.id, customerPayments),
    0
  ) - totalReturns;
  const totalPaid = custInvoices.reduce((sum, invoice) => sum + (Number(invoice.amountPaid) || 0), 0) +
    customerPayments.reduce((sum, payment) =>
      sum + (payment.type === "received"
        ? (Number(payment.creditAmount) || 0) - (Number(payment.creditApplied) || 0)
        : 0),
    0);

  // Total balance = sum of actual balances per invoice (avoids double-counting carry-forwards)
  const totalBalance = custInvoices.reduce((s, i) => s + getActualBalance(i), 0);
  const customerCreditBalance = Math.max(0, Number(customer.creditBalance) || 0);
  const paidCount     = custInvoices.filter(i => i.status === "Paid").length;

  // ── generate invoice with prev balance carried forward ───────────────────
  function openNewInvoice() {
    // Carry forward the TOTAL outstanding balance across ALL unpaid/partial invoices
    // isPrevBalItem and getActualBalance are defined in computed section above

    const pendingInvoices = custInvoices.filter(inv => getActualBalance(inv) > 0);

    // Sort by createdAt descending — latest first
    const sorted = [...pendingInvoices].sort((a, b) => {
      const aTime = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : new Date(a.createdAt || 0).getTime();
      const bTime = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : new Date(b.createdAt || 0).getTime();
      return bTime - aTime;
    });
    const latestPending = sorted[0];

    // Sum balances of ALL pending invoices for the carry-forward row
    const totalPendingBalance = sorted.reduce((sum, inv) => sum + getActualBalance(inv), 0);

    const prevBalItems = latestPending ? [{
      description: `Previous Balance · ${latestPending.invoiceNumber || ("INV-" + (latestPending.id || "").slice(-4).toUpperCase())}`,
      qty:         1,
      unitPrice:   String(totalPendingBalance),
      productId:   "",
      variantId:   "",
      variantLabel: "",
      variantUnit:  "",
      stock:       "",
      locked:      true, // mark as read-only
    }] : [];

    const prefilled = {
      ...EMPTY_FORM,
      customerName: customer.name,
      phone:        customer.phone || "",
      email:        customer.email || "",
      address:      customer.address || (customer.city ? `${customer.city}` : ""),
      items: prevBalItems.length > 0
        ? [...prevBalItems, { description: "", qty: 1, unitPrice: "", productId: "", variantId: "", variantLabel: "", variantUnit: "", stock: "" }]
        : [{ description: "", qty: 1, unitPrice: "", productId: "", variantId: "", variantLabel: "", variantUnit: "", stock: "" }],
      note: latestPending
        ? `Includes total outstanding balance of Rs. ${totalPendingBalance.toLocaleString("en-PK")} from ${sorted.length} pending invoice(s).`
        : "",
    };
    setEditInv(null);
    setShowInvModal({ prefilled });
  }

  // ── Quick Pay handler (customer invoices) ────────────────────────────────
  async function handleQuickPayCustomer() {
    if (!payTarget || savingPay) return;
    const paymentAmount = Number(payForm.amount) || 0;
    if (paymentAmount <= 0) return;
    const paymentDate = parseLocalPaymentDate(payForm.date);
    if (!paymentDate) {
      setAlert({ show: true, type: "error", title: "Invalid Payment Date", message: "Please select a valid payment date." });
      return;
    }

    const inv = payTarget;
    const invActualAmt = getInvoiceBaseAmount(inv, customerPayments, getVarMult) +
      getInvoicePurchaseTotal(inv.id, customerPayments);
    const currentPaid     = Number(inv.amountPaid) || 0;
    const previousBalance = getInvoiceBalance(inv, customerPayments, getVarMult);
    const appliedToInvoice = Math.min(paymentAmount, previousBalance);
    const creditAmount     = Math.max(0, paymentAmount - appliedToInvoice);
    const newTotalPaid     = currentPaid + appliedToInvoice;
    const newBalance       = Math.max(0, previousBalance - appliedToInvoice);
    const newStatus       = newBalance === 0 ? "Paid" : newTotalPaid > 0 ? "Partial" : "Unpaid";

    setSavingPay(true);
    try {
      const updatePayload = {
        amountPaid:    newTotalPaid,
        balance:       newBalance,
        status:        newStatus,
        lastPaymentAt: paymentDate,
        updatedAt:     serverTimestamp(),
      };
      const customerRef = doc(db, "users", uid, "customers", customer.id);
      const invoiceRef = doc(db, "users", uid, "customers", customer.id, "invoices", inv.id);
      const paymentRef = doc(collection(db, "users", uid, "payments"));
      const paymentRecord = {
        type: "received",
        amount: previousBalance,
        paid: paymentAmount,
        appliedToInvoice,
        creditAmount,
        balance: newBalance,
        historyBalance: newBalance,
        invoiceActualAmount: invActualAmt,
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber || `INV-${inv.id.slice(-4).toUpperCase()}`,
        customerId: customer.id,
        customer: customer.name,
        payerName: payForm.payerName || customer.name,
        payerContact: payForm.payerContact || customer.phone || "",
        receiverName: payForm.receiverName || "",
        receiverContact: payForm.receiverContact || "",
        description: `Payment for invoice ${inv.invoiceNumber || inv.id.slice(-4).toUpperCase()} from ${customer.name}`,
        method: payForm.method || "cash",
        status: newStatus,
        createdAt: paymentDate,
      };

      await runTransaction(db, async transaction => {
        const [customerSnapshot, invoiceSnapshot] = await Promise.all([
          transaction.get(customerRef),
          transaction.get(invoiceRef),
        ]);
        if (!customerSnapshot.exists() || !invoiceSnapshot.exists()) {
          throw new Error("Customer or invoice could not be found.");
        }
        if (creditAmount > 0) {
          const currentCredit = Math.max(0, Number(customerSnapshot.data().creditBalance) || 0);
          transaction.update(customerRef, {
            creditBalance: currentCredit + creditAmount,
            updatedAt: serverTimestamp(),
          });
        }
        transaction.update(invoiceRef, updatePayload);
        transaction.set(paymentRef, paymentRecord);
      });

      // Mirror to global invoices
      await updateDoc(
        doc(db, "users", uid, "invoices", inv.id),
        updatePayload
      ).catch(() => {});

      setAlert({
        show: true, type: "success",
        title: "Payment Collected! 💰",
        message: creditAmount > 0
          ? `${formatRs(paymentAmount)} collect ho gaya. ${formatRs(creditAmount)} customer credit mein add hua, jo next sale par automatically apply hoga.`
          : `${formatRs(paymentAmount)} collect ho gaya. New status: ${newStatus}.`,
      });
      setPayTarget(null);
      setPayForm({ amount: "", date: getLocalDateInputValue(), method: "cash", payerName: "", payerContact: "", receiverName: "", receiverContact: "" });
    } catch (err) {
      setAlert({ show: true, type: "error", title: "Payment Failed", message: err.message || "Kuch masla hua." });
    }
    setSavingPay(false);
  }

  // ── Add a sale to an existing customer invoice ────────────────────────────
  async function handleAddSell({ date, item }) {
    if (!addSellTarget || savingSell || !uid) return;
    const quantity = Number(item?.qty);
    const unitPrice = Number(item?.unitPrice);
    const saleDate = parseLocalPaymentDate(date);
    if (!item?.description?.trim() || !saleDate || !Number.isInteger(quantity) || quantity < 1 ||
        !Number.isFinite(unitPrice) || unitPrice < 0) {
      setAlert({ show: true, type: "error", title: "Invalid Sale", message: "Please check the item, quantity, price, and sale date." });
      return;
    }

    const inv = addSellTarget;
    const saleAmount = quantity * unitPrice;
    const balanceBefore = getInvoiceBalance(inv, customerPayments, getVarMult);
    const invoiceNumber = inv.invoiceNumber || `INV-${inv.id.slice(-4).toUpperCase()}`;
    const paymentRef = doc(collection(db, "users", uid, "payments"));
    const customerRef = doc(db, "users", uid, "customers", customer.id);
    let creditApplied = 0;
    let newBalance = balanceBefore + saleAmount;

    setSavingSell(true);
    try {
      await runTransaction(db, async transaction => {
        const customerSnapshot = await transaction.get(customerRef);
        if (!customerSnapshot.exists()) throw new Error("The customer record could not be found.");
        let productRef = null;
        let product = null;
        if (item.productId) {
          productRef = doc(db, "users", uid, "products", item.productId);
          const productSnapshot = await transaction.get(productRef);
          if (!productSnapshot.exists()) {
            throw new Error("The selected product is no longer available.");
          }
          product = productSnapshot.data();
        }

        const customerData = customerSnapshot.data();
        const availableCredit = Math.max(0, Number(customerData.creditBalance) || 0);
        creditApplied = Math.min(availableCredit, saleAmount);
        newBalance = Math.max(0, balanceBefore + saleAmount - creditApplied);
        const status = newBalance > 0
          ? (Number(inv.amountPaid) > 0 || creditApplied > 0 ? "Partial" : "Unpaid")
          : "Paid";

        if (productRef && product) {
          const variants = Array.isArray(product.variants) ? product.variants : [];
          if (variants.length > 0) {
            if (!item.variantId) throw new Error("Select a product variant before adding the sale.");
            const variantIndex = variants.findIndex((variant, index) =>
              (variant.id || `var_${index}`) === item.variantId
            );
            if (variantIndex < 0) throw new Error("The selected product variant is no longer available.");
            const stock = Number(variants[variantIndex].stock) || 0;
            if (quantity > stock) throw new Error(`Not enough stock. Only ${stock} unit(s) are available.`);
            const updatedVariants = variants.map((variant, index) =>
              index === variantIndex ? { ...variant, stock: stock - quantity } : variant
            );
            transaction.update(productRef, { variants: updatedVariants, updatedAt: serverTimestamp() });
          } else {
            const stock = Number(product.stock) || 0;
            if (quantity > stock) throw new Error(`Not enough stock. Only ${stock} unit(s) are available.`);
            transaction.update(productRef, { stock: stock - quantity, updatedAt: serverTimestamp() });
          }
        }

        if (creditApplied > 0) {
          transaction.update(customerRef, {
            creditBalance: availableCredit - creditApplied,
            updatedAt: serverTimestamp(),
          });
        }

        transaction.set(paymentRef, {
          type: "purchase",
          independentPurchase: true,
          purchaseAmount: saleAmount,
          creditApplied,
          amount: saleAmount,
          paid: creditApplied,
          balance: newBalance,
          historyBalance: newBalance,
          balanceBefore,
          invoiceId: inv.id,
          invoiceNumber,
          customerId: customer.id,
          customer: customer.name,
          description: `Additional sale on invoice ${invoiceNumber}`,
          items: [{ ...item, qty: quantity, unitPrice: String(unitPrice) }],
          status,
          createdAt: saleDate,
        });
      });

      setAlert({
        show: true,
        type: "success",
        title: "Sale Added",
        message: creditApplied > 0
          ? `${item.description} — ${formatRs(saleAmount)} added. ${formatRs(creditApplied)} customer credit applied; new balance: ${formatRs(newBalance)}.`
          : `${item.description} — ${formatRs(saleAmount)} added to ${invoiceNumber}. New balance: ${formatRs(newBalance)}.`,
      });
      setAddSellTarget(null);
    } catch (err) {
      setAlert({ show: true, type: "error", title: "Sale Failed", message: err.message || "Could not add this sale." });
    } finally {
      setSavingSell(false);
    }
  }

  // ── Quick Return handler (customer invoices) ──────────────────────────────
  async function handleQuickReturnCustomer() {
    if (!returnTarget || savingReturn) return;
    const { description, qty, rate, productId, variantId, variantLabel, variantUnit } = returnForm;
    if (!description || !Number(qty) || !Number(rate)) return;

    const inv = returnTarget;
    const retVarMult   = (!productId && variantLabel && parseFloat(variantLabel) > 0)
      ? parseFloat(variantLabel) : 1;
    const returnAmount = (Number(qty) || 0) * retVarMult * (Number(rate) || 0);

    setSavingReturn(true);
    try {
      // Recalculate invoice amounts
      const isPrevBalItem = it => (it.description || "").startsWith("Previous Balance · INV-");
      const invReturnsTotal = customerPayments
        .filter(p => p.type === "return" && p.invoiceId === inv.id)
        .reduce((s, p) => s + (Number(p.returnAmount) || 0), 0);
      const currentActual = inv.actualAmount != null
        ? Number(inv.actualAmount)
        : (inv.items || []).filter(it => !isPrevBalItem(it))
            .reduce((s, it) => s + (Number(it.qty) || 0) * getVarMult(it) * (Number(it.unitPrice) || 0), 0)
          || Number(inv.amount) || 0;
      const newActual     = Math.max(0, currentActual - returnAmount);
      const newFullAmount = Math.max(0, (Number(inv.amount) || currentActual) - returnAmount);
      const currentPaid   = Number(inv.amountPaid) || 0;
      const newBalance    = Math.max(0, newActual - currentPaid);
      const newStatus     = newBalance === 0 && newActual > 0 ? "Paid" : currentPaid > 0 ? "Partial" : "Unpaid";

      const returnPayload = {
        amount:       newFullAmount,
        actualAmount: newActual,
        balance:      newBalance,
        status:       newStatus,
        updatedAt:    serverTimestamp(),
      };
      // Update customer subcollection invoice
      await updateDoc(
        doc(db, "users", uid, "customers", customer.id, "invoices", inv.id),
        returnPayload
      );
      // Mirror to global invoices
      await updateDoc(
        doc(db, "users", uid, "invoices", inv.id),
        returnPayload
      ).catch(() => {});

      // ★ Restore stock for returned item (if from inventory)
      if (productId) {
        try {
          const productRef = doc(db, "users", uid, "products", productId);
          // For inventory products (productId exists), qty is already the unit count - no multiplier
          const qtyToRestore = Number(qty);
          
          // Read fresh product data from Firestore
          const { getDoc } = await import("firebase/firestore");
          const productSnap = await getDoc(productRef);
          
          if (productSnap.exists()) {
            const freshProduct = productSnap.data();
            
            if (variantId && freshProduct.variants?.length > 0) {
              // Variant product - restore to specific variant
              const updatedVariants = freshProduct.variants.map(v => {
                const varId = v.id || `var_${freshProduct.variants.indexOf(v)}`;
                if (varId === variantId) {
                  const currentStock = Number(v.stock) || 0;
                  const newStock = currentStock + qtyToRestore;
                  return { ...v, stock: newStock };
                }
                return v;
              });
              await updateDoc(productRef, { 
                variants: updatedVariants, 
                updatedAt: serverTimestamp() 
              });
            } else if (!variantId) {
              // Simple product - restore to main stock
              const currentStock = Number(freshProduct.stock) || 0;
              const newStock = currentStock + qtyToRestore;
              await updateDoc(productRef, {
                stock: newStock,
                updatedAt: serverTimestamp(),
              });
            }
          }
        } catch (err) {
          console.error('⚠️ Stock restore failed for return:', description, err);
        }
      }

      // Create return record in payments collection
      await addDoc(collection(db, "users", uid, "payments"), {
        type:          "return",
        returnAmount,
        qty:           Number(qty),
        rate:          Number(rate),
        productId:     productId || "",          // ✅ Save productId
        variantId:     variantId || "",          // ✅ Save variantId
        variantLabel:  variantLabel || "",
        variantUnit:   variantUnit  || "",
        variantMult:   retVarMult,
        description,
        balanceBefore: Math.max(0, currentActual - currentPaid),
        historyBalance: newBalance,
        balance:        newBalance,
        invoiceId:      inv.id,
        invoiceNumber:  inv.invoiceNumber || `INV-${inv.id.slice(-4).toUpperCase()}`,
        customerId:     customer.id,
        customer:       customer.name,
        status:         newStatus,
        createdAt:      serverTimestamp(),
      });

      setAlert({
        show: true, type: "success",
        title: "Goods Return Recorded! ↩️",
        message: `${description} — ${formatRs(returnAmount)} balance se minus ho gaya. New balance: ${formatRs(newBalance)}.`,
      });
      setReturnTarget(null);
      setReturnForm({ description: "", qty: "", rate: "", productId: "", variantId: "", variantLabel: "", variantUnit: "", maxQty: 0 });
    } catch (err) {
      setAlert({ show: true, type: "error", title: "Return Failed", message: err.message || "Kuch masla hua." });
    }
    setSavingReturn(false);
  }

  // ── save invoice to customer subcollection + global invoices ─────────────
  async function handleSaveInv(formData) {
    if (!uid || savingInv) return;
    
    // ★ Check for non-inventory items (items without productId, only on create)
    if (!editInv) {
      const isPrevBalItem = it => (it.description || "").startsWith("Previous Balance");
      const nonInvItems = (formData.items || []).filter(it =>
        it.description && 
        it.description.trim() && 
        !it.productId && 
        !isPrevBalItem(it) && 
        it.qty && 
        it.unitPrice
      );
      
      console.log('🔍 Non-inventory check:', {
        totalItems: formData.items?.length,
        nonInvItems: nonInvItems.map(it => ({ 
          desc: it.description, 
          productId: it.productId, 
          qty: it.qty, 
          price: it.unitPrice 
        }))
      });
      
      if (nonInvItems.length > 0) {
        setNonInventoryDialog({ show: true, items: nonInvItems, costPrices: nonInvItems.map(() => ""), formData });
        return;
      }
    }
    
    await saveInvoiceToFirebase(formData);
  }
  
  // ★ actual save logic (after optional inventory add)
  async function saveInvoiceToFirebase(formData) {
    if (!uid || savingInv) return;
    setSavingInv(true);
    try {
      const { subtotal, discount, afterDiscount, paid, balance } = calcTotals(formData);

      // Calculate actual amount excluding "Previous Balance · INV-" carry-forward items
      // These items are bookkeeping only — history should show real sale amount
      const isPrevBalItem = it => (it.description || "").startsWith("Previous Balance · INV-");
      const actualItems   = (formData.items || []).filter(it => !isPrevBalItem(it));
      const actualAmount  = actualItems.reduce(
        (s, it) => s + (Number(it.qty) || 0) * getVarMult(it) * (Number(it.unitPrice) || 0), 0
      );
      // Apply same discount ratio to actual amount
      const discountVal = formData.discountType === "percent"
        ? actualAmount * (Number(formData.discountValue) || 0) / 100
        : Math.min(Number(formData.discountValue) || 0, actualAmount);
      const actualAmountAfterDiscount = Math.max(actualAmount - discountVal, 0);

      const payload = {
        logoDataUrl:          formData.logoDataUrl || "",
        customerId:           customer.id,
        customerName:         customer.name,
        customer:             customer.name,
        address:              formData.address,
        phone:                formData.phone,
        email:                formData.email,
        // snapshot costPriceAtTime on each item so future price changes don't affect old invoices
        items: (formData.items || []).map(item => {
          if (!item.productId) return item;
          const prod = products.find(p => p.id === item.productId);
          if (!prod) return item;
          let cp = 0;
          if (prod.variants?.length > 0) {
            let v = null;
            if (item.variantId) {
              v = prod.variants.find(vr => vr.id === item.variantId);
              if (!v) { const idx = Number(item.variantId); if (!isNaN(idx)) v = prod.variants[idx]; }
            }
            if (!v && item.variantLabel) {
              v = prod.variants.find(vr => (vr.label || "").toLowerCase() === (item.variantLabel || "").toLowerCase());
              if (!v) { const n = parseFloat(item.variantLabel); if (!isNaN(n)) v = prod.variants.find(vr => parseFloat(vr.label) === n); }
            }
            if (!v && prod.variants.length === 1) v = prod.variants[0];
            cp = v ? (Number(v.costPrice) || 0) : (Number(prod.costPrice) || 0);
          } else {
            cp = Number(prod.costPrice) || 0;
          }
          return { ...item, costPriceAtTime: cp };
        }),
        discountType:         formData.discountType,
        discountValue:        Number(formData.discountValue) || 0,
        subtotal,
        discount,
        amount:               afterDiscount,
        // actualAmount = only the real sold items, no prev balance carry-forward
        // used in history to show what was actually sold in this invoice
        actualAmount:         actualAmountAfterDiscount,
        amountPaid:           paid,
        balance,
        status:               balance === 0 && afterDiscount > 0 ? "Paid" : paid > 0 ? "Partial" : "Unpaid",
        invoiceDate:          formData.invoiceDate,
        dueDate:              formData.dueDate || "",
        earlyDiscountDays:    Number(formData.earlyDiscountDays) || 0,
        earlyDiscountPercent: Number(formData.earlyDiscountPercent) || 0,
        note:                 formData.note || "",
      };

      if (editInv) {
        // ── Handle additional items (new purchase on existing invoice) ──────────
        const newItems = (formData.additionalItems || []).filter(
          it => it.description.trim() && Number(it.qty) > 0 && Number(it.unitPrice) >= 0
        );
        const hasNewItems = newItems.length > 0;
        const newPurchaseAmount = newItems.reduce(
          (s, it) => s + (Number(it.qty) || 0) * getVarMult(it) * (Number(it.unitPrice) || 0), 0
        );

        if (hasNewItems) {
          // Merge new items into existing items array
          const existingItems = [...(formData.items || [])];
          const mergedItems = [...existingItems];
          newItems.forEach(newIt => {
            // Always push as a new separate row — never merge qty into existing row
            mergedItems.push(newIt);
          });

          // Recalculate totals with merged items
          const isPrevBalItem = it => (it.description || "").startsWith("Previous Balance · INV-");
          const mergedSubtotal = mergedItems.reduce(
            (s, it) => s + (Number(it.qty) || 0) * getVarMult(it) * (Number(it.unitPrice) || 0), 0
          );
          const mergedDiscount = formData.discountType === "percent"
            ? mergedSubtotal * (Number(formData.discountValue) || 0) / 100
            : Number(formData.discountValue) || 0;
          const mergedAfterDiscount = Math.max(mergedSubtotal - mergedDiscount, 0);
          const currentAmountPaid = Number(formData.amountPaid) || 0;
          const mergedBalance = Math.max(mergedAfterDiscount - currentAmountPaid, 0);
          const mergedStatus = mergedBalance === 0 ? "Paid" : currentAmountPaid > 0 ? "Partial" : "Unpaid";

          // ★ IMPORTANT: Keep actualAmount as ORIGINAL invoice amount (don't add new purchase)
          // actualAmount = only the FIRST invoice items (no additional purchases)
          // This ensures totalBusiness stat doesn't double-count additional purchases
          // (additional purchases are tracked separately in payments collection with type: purchase)
          const originalInvoice = custInvoices.find(invoice => invoice.id === editInv.id);
          const originalActualAmount = getInvoiceBaseAmount(
            { ...originalInvoice, ...formData, id: editInv.id, items: formData.items },
            customerPayments,
            getVarMult
          );

          const mergedPayload = {
            ...payload,
            items: mergedItems,
            subtotal: mergedSubtotal,
            discount: mergedDiscount,
            amount: mergedAfterDiscount,
            actualAmount: payload.actualAmount,
            amountPaid: currentAmountPaid,
            balance: mergedBalance,
            status: mergedStatus,
          };

          // Update invoice with merged items + new totals
          await updateDoc(
            doc(db, "users", uid, "customers", customer.id, "invoices", editInv.id),
            { ...mergedPayload, updatedAt: serverTimestamp() }
          );
          await updateDoc(
            doc(db, "users", uid, "invoices", editInv.id),
            { ...mergedPayload, updatedAt: serverTimestamp() }
          ).catch(() => {});

          // Deduct stock for new items
          for (const item of newItems) {
            if (item.productId && item.qty) {
              const productRef = doc(db, "users", uid, "products", item.productId);
              const product = products.find(p => p.id === item.productId);
              if (product) {
                const qtyToDeduct = Number(item.qty) || 0;
                if (item.variantId && product.variants?.length > 0) {
                  const updatedVariants = product.variants.map(v => {
                    const varId = v.id || `var_${product.variants.indexOf(v)}`;
                    if (varId === item.variantId) {
                      return { ...v, stock: Math.max(0, (Number(v.stock) || 0) - qtyToDeduct) };
                    }
                    return v;
                  });
                  await updateDoc(productRef, { variants: updatedVariants, updatedAt: serverTimestamp() });
                } else {
                  await updateDoc(productRef, {
                    stock: Math.max(0, (Number(product.stock) || 0) - qtyToDeduct),
                    updatedAt: serverTimestamp(),
                  });
                }
              }
            }
          }

          // Create purchase history record
          // Balance calculation: original actualAmount + new purchase amount
          // (using the originalActualAmount variable defined above)
          const previousPurchaseAmount = getInvoicePurchaseTotal(editInv.id, customerPayments);
          const prevActualBalance = Math.max(0, originalActualAmount + previousPurchaseAmount - currentAmountPaid);
          const newActualBalance  = Math.max(0, originalActualAmount + previousPurchaseAmount + newPurchaseAmount - currentAmountPaid);
          await addDoc(collection(db, "users", uid, "payments"), {
            type: "purchase",
            purchaseAmount: newPurchaseAmount,   // new items ka total
            amount: prevActualBalance,            // balance before (for Amount col in history)
            paid: 0,                             // no payment — purchase record
            balance: newActualBalance,            // new balance after purchase
            historyBalance: newActualBalance,
            invoiceId: editInv.id,
            invoiceNumber: editInv.invoiceNumber || `INV-${editInv.id.slice(-4).toUpperCase()}`,
            customerId: customer.id,
            customer: customer.name,
            description: `Additional purchase on invoice ${editInv.invoiceNumber || editInv.id.slice(-4).toUpperCase()}: ${newItems.map(it => `${it.description} x${it.qty}`).join(", ")}`,
            items: newItems,
            status: mergedStatus,
            createdAt: serverTimestamp(),
          });

          // Show success or email confirm for additional purchase
          const emailAddr = formData.email || customer.email;
          if (emailAddr?.trim()) {
            onEmailConfirm({
              show: true,
              invoice: { ...mergedPayload, id: editInv.id, email: emailAddr },
              isUpdate: true,
              documentType: "invoice"
            });
          } else {
            setAlert({
              show: true, type: "success",
              title: "Invoice Updated! 🛍️",
              message: `${formatRs(newPurchaseAmount)} worth of new items added. Balance: ${formatRs(mergedBalance)}.`,
            });
          }

          setShowInvModal(false);
          setEditInv(null);
          setSavingInv(false);
          return; // done — skip rest of edit logic
        }

        // ── Handle Goods Return ──────────────────────────────────────────────
        const retData = formData.returnItem;
        if (retData && retData.description && Number(retData.qty) > 0 && Number(retData.rate) > 0) {
          // Variant multiplier for return items (inventory or non-inventory)
          // e.g. 0.5 kg variant → multiplier = 0.5, so returnAmount = qty × 0.5 × rate
          const retVarMult = retData.variantLabel
            ? (() => { const n = parseFloat(retData.variantLabel); return (!isNaN(n) && n > 0) ? n : 1; })()
            : 1;

          // Server-side max qty guard — cannot return more than invoice qty minus past returns
          const invoiceItem = (formData.items || []).find(it => it.description === retData.description);
          if (invoiceItem) {
            const pastReturnedQty = (formData._pastReturns || [])
              .filter(r => r.description === retData.description)
              .reduce((s, r) => s + (Number(r.qty) || 0), 0);
            const maxReturnQty = Math.max(0, (Number(invoiceItem.qty) || 0) - pastReturnedQty);
            if (Number(retData.qty) > maxReturnQty) {
              setAlert({
                show: true, type: "error",
                title: "Return Qty Exceeded! ⚠️",
                message: `You can only return up to ${maxReturnQty} units of "${retData.description}".`,
              });
              setSavingInv(false);
              return;
            }
          }

          const returnAmount  = Number(retData.qty) * retVarMult * Number(retData.rate);
          const currentPaid   = Number(formData.amountPaid) || 0;
          // Use Firestore's current stored amounts (already reduced by previous returns)
          // NOT payload.amount/actualAmount which recalculates from raw items every time
          const currentActual = formData._actualAmount != null
            ? Number(formData._actualAmount)
            : (payload.actualAmount || actualAmountAfterDiscount);
          const currentFullAmount = formData._amount != null
            ? Number(formData._amount)
            : payload.amount;
          const newActual     = Math.max(0, currentActual - returnAmount);
          const newFullAmount = Math.max(0, currentFullAmount - returnAmount);
          const newBalance    = Math.max(0, newFullAmount - currentPaid);
          const newStatus     = newBalance === 0 ? "Paid" : currentPaid > 0 ? "Partial" : "Unpaid";

          // Update invoice with reduced amounts
          const returnPayload = {
            amount:       newFullAmount,
            actualAmount: newActual,
            balance:      newBalance,
            status:       newStatus,
            updatedAt:    serverTimestamp(),
          };
          await updateDoc(
            doc(db, "users", uid, "customers", customer.id, "invoices", editInv.id),
            returnPayload
          );
          await updateDoc(
            doc(db, "users", uid, "invoices", editInv.id),
            returnPayload
          ).catch((err) => console.error("Failed to update global invoice on return:", err));

          // ★ Restore stock for returned item (if from inventory) - with fresh Firestore data
          if (retData.productId) {
            try {
              const productRef = doc(db, "users", uid, "products", retData.productId);
              // For inventory products (productId exists), qty is already the unit count - no multiplier
              const qtyToRestore = Number(retData.qty);
              
              // Read fresh product data from Firestore
              const { getDoc } = await import("firebase/firestore");
              const productSnap = await getDoc(productRef);
              
              if (productSnap.exists()) {
                const freshProduct = productSnap.data();
                
                if (retData.variantId && freshProduct.variants?.length > 0) {
                  // Variant product - restore to specific variant
                  const updatedVariants = freshProduct.variants.map(v => {
                    const varId = v.id || `var_${freshProduct.variants.indexOf(v)}`;
                    if (varId === retData.variantId) {
                      const currentStock = Number(v.stock) || 0;
                      const newStock = currentStock + qtyToRestore;
                      return { ...v, stock: newStock };
                    }
                    return v;
                  });
                  await updateDoc(productRef, { 
                    variants: updatedVariants, 
                    updatedAt: serverTimestamp() 
                  });
                } else if (!retData.variantId) {
                  // Simple product - restore to main stock
                  const currentStock = Number(freshProduct.stock) || 0;
                  const newStock = currentStock + qtyToRestore;
                  await updateDoc(productRef, {
                    stock: newStock,
                    updatedAt: serverTimestamp(),
                  });
                }
              }
            } catch (err) {
              console.error('⚠️ Stock restore failed for return:', retData.description, err);
            }
          }

          // Create return record in payments collection
          await addDoc(collection(db, "users", uid, "payments"), {
            type:           "return",
            returnAmount,
            qty:            Number(retData.qty),
            rate:           Number(retData.rate),
            productId:      retData.productId     || "",  // ✅ Save productId
            variantId:      retData.variantId     || "",  // ✅ Save variantId
            variantLabel:   retData.variantLabel  || "",
            variantUnit:    retData.variantUnit   || "",
            variantMult:    retVarMult,
            description:    retData.description,
            balanceBefore:  Math.max(0, currentActual - currentPaid),
            historyBalance: Math.max(0, newActual - currentPaid),
            balance:        newBalance,
            invoiceId:      editInv.id,
            invoiceNumber:  editInv.invoiceNumber || `INV-${editInv.id.slice(-4).toUpperCase()}`,
            customerId:     customer.id,
            customer:       customer.name,
            status:         newStatus,
            createdAt:      serverTimestamp(),
          });

          // Show success or email confirm for return
          const retEmailAddr = formData.email || customer.email;
          if (retEmailAddr?.trim()) {
            onEmailConfirm({
              show: true,
              invoice: { ...payload, id: editInv.id, amount: newFullAmount, actualAmount: newActual, balance: newBalance, status: newStatus, email: retEmailAddr },
              isUpdate: true,
              documentType: "return"
            });
          } else {
            const retQtyDisplay = retVarMult !== 1
              ? `${retData.qty} × ${retData.variantLabel} = ${(Number(retData.qty) * retVarMult).toFixed(2).replace(/\.?0+$/, "")} ${retData.variantUnit}`
              : `${retData.qty}`;
            setAlert({
              show: true, type: "success",
              title: "Goods Return Recorded! ↩️",
              message: `${retData.description} × ${retQtyDisplay} returned. ${formatRs(returnAmount)} deducted. New balance: ${formatRs(newBalance)}.`,
            });
          }

          setShowInvModal(false);
          setEditInv(null);
          setSavingInv(false);
          return;
        }

        // update invoice details (items, discount, dates, note etc.)
        // If a new payment is being added, we will update amountPaid/balance/status
        // in a separate targeted update below — so exclude them from this payload update
        const hasNewPayment = formData.newPaymentAmount && Number(formData.newPaymentAmount) > 0;
        const detailsPayload = hasNewPayment
          ? (({ amountPaid, balance, status, ...rest }) => rest)(payload)
          : payload;

        // update in customer subcollection
        await updateDoc(
          doc(db, "users", uid, "customers", customer.id, "invoices", editInv.id),
          { ...detailsPayload, updatedAt: serverTimestamp() }
        );
        // also update global
        await updateDoc(
          doc(db, "users", uid, "invoices", editInv.id),
          { ...detailsPayload, updatedAt: serverTimestamp() }
        ).catch(() => {}); // ignore if not in global
        
        // ★ Handle payment collection if provided
        if (formData.newPaymentAmount && Number(formData.newPaymentAmount) > 0) {
          const paymentAmount = Number(formData.newPaymentAmount);
          // Use actualAmount (excluding prev balance carry-forward) for payment calculation
          // This ensures paying this invoice's products doesn't require paying old balances too
          const invActualAmount = payload.actualAmount || actualAmountAfterDiscount;
          const currentPaid = Number(formData.amountPaid) || 0;
          // previousBalance = actual balance BEFORE this payment (based on actual products only)
          const previousBalance = Math.max(0, invActualAmount - currentPaid);
          const newTotalPaid = currentPaid + paymentAmount;
          const newBalance = Math.max(0, invActualAmount - newTotalPaid);
          const newStatus = newBalance === 0 ? "Paid" : newTotalPaid > 0 ? "Partial" : "Unpaid";
          
          // Update ONLY amountPaid/balance/status on invoice — do NOT re-apply full payload
          // so the invoice row's items/amounts stay exactly as they were
          await updateDoc(
            doc(db, "users", uid, "customers", customer.id, "invoices", editInv.id),
            {
              amountPaid: newTotalPaid,
              balance: newBalance,
              status: newStatus,
              lastPaymentAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }
          );
          
          // Update global invoice too (same minimal fields only)
          await updateDoc(
            doc(db, "users", uid, "invoices", editInv.id),
            {
              amountPaid: newTotalPaid,
              balance: newBalance,
              status: newStatus,
              lastPaymentAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }
          ).catch(() => {});
          
          // Create payment record with:
          // amount  = previousBalance (jo pehle tha)
          // paid    = jo abhi diya
          // balance = jo bacha
          // status  = Partial / Paid
          // historyBalance = balance based on actualAmount only (excludes prev balance carry-forward)
          const historyBalance = newBalance; // newBalance is already actualAmount-based
          await addDoc(collection(db, "users", uid, "payments"), {
            type: "received",
            amount: previousBalance,          // pehle wala balance (Amount col)
            paid: paymentAmount,              // jo abhi diya (Paid col)
            balance: newBalance,              // jo bacha (Balance col)
            historyBalance,                   // same — actualAmount based balance
            invoiceActualAmount: invActualAmount, // actual purchase amount (no prev bal)
            invoiceId: editInv.id,
            invoiceNumber: editInv.invoiceNumber || `INV-${editInv.id.slice(-4).toUpperCase()}`,
            customerId: customer.id,
            customer: formData.customerName || customer.name,
            payerName: formData.payerName || formData.customerName || customer.name,
            payerContact: formData.payerContact || formData.phone || customer.phone,
            receiverName: formData.receiverName || "",
            receiverContact: formData.receiverContact || "",
            description: `Payment for invoice ${editInv.invoiceNumber || editInv.id.slice(-4).toUpperCase()} from ${customer.name}`,
            method: formData.paymentMethod || "cash",
            status: newStatus,               // Partial / Paid
            createdAt: serverTimestamp(),
          });
          
          // Show success or email confirm for payment
          const payEmailAddr = formData.email || customer.email;
          if (payEmailAddr?.trim()) {
            onEmailConfirm({
              show: true,
              invoice: { ...payload, id: editInv.id, amountPaid: newTotalPaid, balance: newBalance, status: newStatus, email: payEmailAddr },
              isUpdate: true,
              documentType: "invoice"
            });
          } else {
            setAlert({
              show: true, type: "success",
              title: "Payment Collected! 💰",
              message: `Payment of ${formatRs(paymentAmount)} collected from ${formData.payerName || customer.name}. Status: ${newStatus}.`,
            });
          }
        } else {
          // Show success or email confirm for plain edit
          const editEmailAddr = formData.email || customer.email;
          if (editEmailAddr?.trim()) {
            onEmailConfirm({
              show: true,
              invoice: { ...payload, id: editInv.id, email: editEmailAddr },
              isUpdate: true,
              documentType: "invoice"
            });
          } else {
            setAlert({
              show: true, type: "success",
              title: "Invoice Updated! ✓",
              message: `Invoice has been updated successfully.`,
            });
          }
        }
      } else {
        // ── Monthly per-customer invoice limit check ────────────────────────
        const plan        = userDoc?.plan || "starter";
        const fsPlans     = await loadPlansFromFirestore();
        const limits      = getLimits(plan, fsPlans);
        if (limits.invoicesPerCustomerPerMonth !== null) {
          const { allowed, current, limit } = await checkMonthlyLimit(
            collection(db, "users", uid, "customers", customer.id, "invoices"),
            limits.invoicesPerCustomerPerMonth,
            userDoc?.activeFrom,
            userDoc?.extraLimits?.invoicesPerCustomerPerMonth,
            userDoc?.extraLimitsExpiresAt
          );
          if (!allowed) {
            setAlert({
              show: true, type: "error",
              title: "Customer Invoice Limit Reached 🚫",
              message: `Is customer ke liye aapne is mahine ${current} invoices bana liye hain. ${plan.charAt(0).toUpperCase()+plan.slice(1)} plan ki limit ${limit}/month per customer hai. Aglay mahine phir bana sakte hain ya plan upgrade karein.`,
            });
            setSavingInv(false);
            return;
          }
        }

        // add to customer subcollection first to get the id
        const invoiceNumber = await getNextCustomerInvoiceNumber();
        const ref = doc(collection(db, "users", uid, "customers", customer.id, "invoices"));
        const customerRef = doc(db, "users", uid, "customers", customer.id);
        const initialPaymentRef = doc(collection(db, "users", uid, "payments"));
        let invoicePayload = payload;
        let creditApplied = 0;
        let cashCredit = 0;
        await runTransaction(db, async transaction => {
          const customerSnapshot = await transaction.get(customerRef);
          if (!customerSnapshot.exists()) throw new Error("The customer record could not be found.");

          const availableCredit = Math.max(0, Number(customerSnapshot.data().creditBalance) || 0);
          const cashReceived = Math.max(0, Number(paid) || 0);
          const invoiceTotal = Math.max(0, Number(afterDiscount) || 0);
          const cashApplied = Math.min(cashReceived, invoiceTotal);
          cashCredit = Math.max(0, cashReceived - cashApplied);
          creditApplied = Math.min(availableCredit, invoiceTotal - cashApplied);
          const newPaid = cashApplied + creditApplied;
          const newBalance = Math.max(0, invoiceTotal - newPaid);
          const newStatus = newBalance === 0 && Number(payload.amount) > 0
            ? "Paid"
            : newPaid > 0 ? "Partial" : "Unpaid";
          invoicePayload = {
            ...payload,
            amountPaid: newPaid,
            balance: newBalance,
            status: newStatus,
          };

          transaction.set(ref, {
            ...invoicePayload,
            invoiceNumber,
            originalAmountPaid: 0,
            originalBalance: newBalance,
            originalStatus: newStatus,
            originalAmount: payload.actualAmount,
            createdAt: serverTimestamp(),
          });
          if (creditApplied > 0 || cashCredit > 0) {
            transaction.update(customerRef, {
              creditBalance: availableCredit - creditApplied + cashCredit,
              updatedAt: serverTimestamp(),
            });
          }
          if (cashReceived > 0 || creditApplied > 0) {
            transaction.set(initialPaymentRef, {
              type: "received",
              amount: Number(payload.actualAmount || payload.amount) || 0,
              paid: cashReceived,
              appliedToInvoice: cashApplied + creditApplied,
              creditApplied,
              creditAmount: cashCredit,
              balance: newBalance,
              historyBalance: newBalance,
              invoiceActualAmount: Number(payload.actualAmount || payload.amount) || 0,
              invoiceId: ref.id,
              invoiceNumber,
              customerId: customer.id,
              customer: payload.customerName || customer.name,
              payerName: formData.payerName || payload.customerName || customer.name,
              payerContact: formData.payerContact || payload.phone || customer.phone,
              receiverName: formData.receiverName || "",
              receiverContact: formData.receiverContact || "",
              description: `Initial payment for invoice ${invoiceNumber} from ${customer.name}`,
              method: formData.paymentMethod || "cash",
              status: newStatus,
              createdAt: serverTimestamp(),
            });
          }
        });

        // mirror to global invoices with same id
        await updateDoc(
          doc(db, "users", uid, "invoices", ref.id),
          {
            ...invoicePayload,
            invoiceNumber,
            originalAmountPaid: 0,
            originalBalance:    invoicePayload.balance,
            originalStatus:     invoicePayload.status,
            originalAmount:     payload.actualAmount,
            createdAt: serverTimestamp(),
          }
        ).catch(async () => {
          const { setDoc } = await import("firebase/firestore");
          await setDoc(
            doc(db, "users", uid, "invoices", ref.id),
            {
              ...invoicePayload,
              invoiceNumber,
              originalAmountPaid: 0,
              originalBalance:    invoicePayload.balance,
              originalStatus:     invoicePayload.status,
              originalAmount:     payload.actualAmount,
              createdAt: serverTimestamp(),
            }
          );
        });

        // ★ Deduct stock for all items in the new invoice
        // Exclude "Previous Balance" items - they're bookkeeping only, not real products
        const isPrevBalItem = it => (it.description || "").startsWith("Previous Balance");
        const itemsToDeduct = (formData.items || []).filter(it => !isPrevBalItem(it));
        
        for (const item of itemsToDeduct) {
          if (!item.productId || !item.qty) continue;
          
          try {
            const productRef = doc(db, "users", uid, "products", item.productId);
            const qtyToDeduct = Number(item.qty) || 0;
            
            // ★ Read fresh data from Firestore to avoid race conditions
            const { getDoc } = await import("firebase/firestore");
            const productSnap = await getDoc(productRef);
            
            if (!productSnap.exists()) {
              console.warn('⚠️ Product not found in Firestore:', item.productId);
              continue;
            }
            
            const freshProduct = productSnap.data();
            
            if (item.variantId && freshProduct.variants?.length > 0) {
              // Variant product - deduct from specific variant
              const updatedVariants = freshProduct.variants.map(v => {
                const varId = v.id || `var_${freshProduct.variants.indexOf(v)}`;
                if (varId === item.variantId) {
                  const currentStock = Number(v.stock) || 0;
                  const newStock = Math.max(0, currentStock - qtyToDeduct);
                  return { ...v, stock: newStock };
                }
                return v;
              });
              await updateDoc(productRef, { 
                variants: updatedVariants, 
                updatedAt: serverTimestamp() 
              });
            } else if (!item.variantId) {
              // Simple product - deduct from main stock
              const currentStock = Number(freshProduct.stock) || 0;
              const newStock = Math.max(0, currentStock - qtyToDeduct);
              await updateDoc(productRef, {
                stock: newStock,
                updatedAt: serverTimestamp(),
              });
            }
          } catch (err) {
            console.error('❌ Stock deduction failed for', item.description, err);
          }
        }

        // Only show alert if no email will be sent
        const createEmailAddr = formData.email || customer.email;
        if (!createEmailAddr?.trim()) {
          setAlert({
            show: true,
            type: "success",
            title: "Invoice Created! 🧾",
            message: creditApplied > 0
              ? `New invoice for ${customer.name} created. ${formatRs(creditApplied)} customer credit applied automatically.`
              : `New invoice for ${customer.name} has been created successfully.`,
          });
        }

        // ── Auto-email new customer invoice ──────────────────────────────────
        if (createEmailAddr?.trim()) {
          onEmailConfirm({
            show: true,
            invoice: { ...invoicePayload, id: ref.id, email: createEmailAddr },
            isUpdate: false,
            documentType: "invoice"
          });
        }
      }
      setShowInvModal(false);
      setEditInv(null);
    } catch (err) { 
      setAlert({
        show: true,
        type: "error",
        title: "Failed to Save Invoice",
        message: err.message || "Something went wrong. Please try again.",
      });
    }
    setSavingInv(false);
  }
  
  // ★ Handle adding non-inventory items to inventory
  async function handleAddToInventory() {
    // Validate — all cost prices must be filled
    const missing = nonInventoryDialog.costPrices.some(cp => !cp || isNaN(Number(cp)) || Number(cp) < 0);
    if (missing) {
      setAlert({ show: true, type: "error", title: "Cost Price Required", message: "Please enter cost price for all items before saving." });
      return;
    }
    
    try {
      const { items, costPrices, formData } = nonInventoryDialog;
      const updatedItems = [...(formData.items || [])];
      let nonInvIdx = 0;
      
      for (let i = 0; i < updatedItems.length; i++) {
        const item = updatedItems[i];
        if (item.productId) continue;
        
        const shouldAdd = items.some(ni => ni.description === item.description);
        if (!shouldAdd) continue;
        
        const cp = Number(costPrices[nonInvIdx]) || 0;
        const sp = Number(item.unitPrice) || 0;
        nonInvIdx++;
        
        // Map variantUnit to proper variantType
        let variantType = "none";
        if (item.variantLabel) {
          const unit = (item.variantUnit || "").toLowerCase();
          if (unit === "kg") variantType = "weight";
          else if (unit === "l" || unit === "ltr" || unit === "liter") variantType = "volume";
          else if (unit === "m" || unit === "mtr" || unit === "meter") variantType = "length";
          else variantType = "custom";
        }
        
        const productData = {
          name: item.description,
          description: `Added from invoice on ${new Date().toLocaleDateString()}`,
          variantType,
          costPrice: cp,
          sellingPrice: sp,
          price: sp,
          stock: 0,
          createdAt: serverTimestamp(),
        };
        
        if (item.variantLabel) {
          productData.variantType = variantType;
          productData.variants = [{
            label: item.variantLabel,
            costPrice: cp,
            sellingPrice: sp,
            price: sp,
            stock: 0,
          }];
          delete productData.stock;
        }
        
        const newProductRef = await addDoc(collection(db, `users/${uid}/products`), productData);
        updatedItems[i] = { ...item, productId: newProductRef.id };
      }
      
      setNonInventoryDialog({ show: false, items: [], costPrices: [], formData: null });
      await saveInvoiceToFirebase({ ...formData, items: updatedItems });
    } catch (err) {
      setAlert({
        show: true,
        type: "error",
        title: "Failed to Add Products",
        message: err.message || "Could not add products to inventory.",
      });
      setNonInventoryDialog({ show: false, items: [], costPrices: [], formData: null });
    }
  }
  
  // ★ Skip inventory — save invoice as-is
  function handleSkipInventory() {
    const { formData } = nonInventoryDialog;
    setNonInventoryDialog({ show: false, items: [], costPrices: [], formData: null });
    saveInvoiceToFirebase(formData);
  }

  async function handleDeleteInv(id) {
    try {
      const deletedAt = serverTimestamp();
      
      // ★ Get invoice data to restore stock
      const invoice = custInvoices.find(inv => inv.id === id);
      if (invoice) {
        // Get all returns for this invoice
        const invoiceReturns = customerPayments.filter(p => 
          p.type === "return" && p.invoiceId === id
        );
        
        const isPrevBalItem = it => (it.description || "").startsWith("Previous Balance");
        const itemsToRestore = (invoice.items || []).filter(it => 
          !isPrevBalItem(it) && it.productId && it.qty
        );
        
        // Restore stock for all items (minus any returns)
        for (const item of itemsToRestore) {
          try {
            // Calculate how much was actually sold (original qty - returned qty)
            const returnedQty = invoiceReturns
              .filter(r => 
                r.description === item.description &&
                (r.variantId || '') === (item.variantId || '') &&
                (r.variantLabel || '') === (item.variantLabel || '')
              )
              .reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
            
            const qtyToRestore = Math.max(0, (Number(item.qty) || 0) - returnedQty);
            
            if (qtyToRestore === 0) continue;
            
            const productRef = doc(db, "users", uid, "products", item.productId);
            
            // Read fresh product data from Firestore
            const { getDoc } = await import("firebase/firestore");
            const productSnap = await getDoc(productRef);
            
            if (!productSnap.exists()) continue;
            
            const freshProduct = productSnap.data();
            
            if (item.variantId && freshProduct.variants?.length > 0) {
              // Variant product - restore to specific variant
              const updatedVariants = freshProduct.variants.map(v => {
                const varId = v.id || `var_${freshProduct.variants.indexOf(v)}`;
                if (varId === item.variantId) {
                  const currentStock = Number(v.stock) || 0;
                  const newStock = currentStock + qtyToRestore;
                  return { ...v, stock: newStock };
                }
                return v;
              });
              await updateDoc(productRef, { 
                variants: updatedVariants, 
                updatedAt: serverTimestamp() 
              });
            } else if (!item.variantId) {
              // Simple product - restore to main stock
              const currentStock = Number(freshProduct.stock) || 0;
              const newStock = currentStock + qtyToRestore;
              await updateDoc(productRef, {
                stock: newStock,
                updatedAt: serverTimestamp(),
              });
            }
          } catch (err) {
            console.error('⚠️ Stock restore failed for', item.description, err);
          }
        }
      }
      
      // Soft delete in customer subcollection
      await updateDoc(doc(db, "users", uid, "customers", customer.id, "invoices", id), {
        deleted: true, deletedAt,
      });
      // Soft delete in global invoices collection
      await updateDoc(doc(db, "users", uid, "invoices", id), {
        deleted: true, deletedAt,
      }).catch(() => {});

      setAlert({
        show: true,
        type: "success",
        title: "Invoice Deleted! 🗑️",
        message: "Stock has been restored and invoice moved to trash.",
      });
    } catch (err) { 
      setAlert({
        show: true,
        type: "error",
        title: "Failed to Delete Invoice",
        message: err.message || "Something went wrong. Please try again.",
      });
    }
    setDeleteInvId(null);
  }

  function docToForm(inv, pastReturns = []) {
    return {
      logoDataUrl:          inv.logoDataUrl || "",
      customerName:         inv.customerName || customer.name,
      address:              inv.address || "",
      phone:                inv.phone || customer.phone || "",
      email:                inv.email || customer.email || "",
      items:                inv.items?.length
        ? getInvoiceOriginalItems(inv, customerPayments)
        : [{ description: "", qty: 1, unitPrice: "", productId: "" }],
      discountType:         inv.discountType || "percent",
      discountValue:        inv.discountValue != null ? String(inv.discountValue) : "",
      amountPaid:           inv.amountPaid != null ? String(inv.amountPaid) : "",
      invoiceDate:          inv.invoiceDate || new Date().toISOString().slice(0, 10),
      dueDate:              inv.dueDate || "",
      earlyDiscountDays:    inv.earlyDiscountDays ? String(inv.earlyDiscountDays) : "",
      earlyDiscountPercent: inv.earlyDiscountPercent ? String(inv.earlyDiscountPercent) : "",
      note:                 inv.note || "",
      // ── snapshot fields so InvoiceModal can show correct balance & past returns ──
      _amount:              inv.amount,        // current reduced total (after all returns)
      _actualAmount:        inv.actualAmount,  // current reduced actual amount
      _pastReturns:         pastReturns,       // [{description, qty, rate, returnAmount, createdAt}]
    };
  }

  const cardS = { background: "rgba(255,255,255,0.025)", border: "1px solid rgba(255,255,255,0.07)" };

  return (
    <>
    {/* Sweet Alert */}
    <SweetAlert
      show={alert.show}
      type={alert.type}
      title={alert.title}
      message={alert.message}
      onClose={() => setAlert({ ...alert, show: false })}
    />
    
    <div className="flex flex-col gap-5">

      {/* Professional Top Nav */}
      <div className="relative overflow-hidden rounded-xl p-5" style={{ background: "linear-gradient(135deg, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0.02) 100%)", border: "1px solid rgba(255,255,255,0.1)", backdropFilter: "blur(12px)" }}>
        <div className="absolute inset-0 bg-gradient-to-r from-orange-500/5 via-pink-500/5 to-purple-500/5" />
        <div className="relative z-10 flex items-center justify-between flex-wrap gap-3">
          <button onClick={onBack}
            className="flex items-center gap-2 text-sm font-semibold transition-colors group"
            style={{ color: "#9ca3af" }}>
            <span className="group-hover:-translate-x-1 transition-transform duration-300">←</span>
            <span className="group-hover:text-white">Back to Customers</span>
          </button>
          <div className="flex gap-2 flex-wrap">
            {/* Generate Invoice */}
            <button onClick={openNewInvoice}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition-all hover:scale-105 shadow-lg"
              style={{ background: "linear-gradient(135deg,#F59E0B,#D97706)", color: "#000" }}>
              🧾 Generate Invoice
            </button>
            
            {/* View History - full customer history */}
            <button 
              onClick={() => setShowHistoryModal("all")}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition-all hover:scale-105 shadow-lg"
              style={{ background: "linear-gradient(135deg,#8B5CF6,#7C3AED)", color: "#fff" }}>
              📊 View History
            </button>
            
            {/* ★ Edit - Permission based */}
            {canEdit ? (
              <button onClick={onEdit}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-all hover:scale-105"
                style={{ background: "rgba(37,99,235,0.1)", border: "1px solid rgba(37,99,235,0.25)", color: "#60A5FA" }}>
                ✏️ Edit
              </button>
            ) : (
              <button disabled title="No edit permission"
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold opacity-40 cursor-not-allowed"
                style={{ background: "rgba(107,114,128,0.1)", border: "1px solid rgba(107,114,128,0.2)", color: "#6b7280" }}>
                🔒 Edit
              </button>
            )}
            
            {/* ★ Delete - Permission based */}
            {canDelete ? (
              <button onClick={onDelete}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-all hover:scale-105"
                style={{ background: "rgba(248,113,113,0.1)", border: "1px solid rgba(248,113,113,0.25)", color: "#f87171" }}>
                🗑 Delete
              </button>
            ) : (
              <button disabled title="No delete permission"
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold opacity-40 cursor-not-allowed"
                style={{ background: "rgba(107,114,128,0.1)", border: "1px solid rgba(107,114,128,0.2)", color: "#6b7280" }}>
                🔒 Delete
              </button>
            )}
          </div>
        </div>
      </div>

      {/* profile card */}
      <div className="rounded-2xl p-6 flex flex-col sm:flex-row items-start sm:items-center gap-5" style={cardS}>
        <div className="w-16 h-16 rounded-2xl flex items-center justify-center text-xl font-black text-white flex-shrink-0"
          style={{ background: avatarColor(customer.id), boxShadow: "0 8px 24px rgba(0,0,0,0.3)" }}>
          {initials(customer.name)}
        </div>
        <div className="flex-1">
          <h2 className="text-white font-black text-xl leading-none mb-1">{customer.name}</h2>
          <div className="flex items-center gap-2 flex-wrap mb-1">
            {customer.customerNumber && (
              <p className="text-[11px] font-semibold whitespace-nowrap" style={{ color: "#60A5FA" }}>{customer.customerNumber}</p>
            )}
            {/* Staff Created By Badge - Show role (Manager/Cashier) and name */}
            {customer.createdByRole && customer.createdByRole !== "admin" && customer.createdByName && (
              <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-md whitespace-nowrap" 
                style={{ background: "rgba(168,85,247,0.12)", border: "1px solid rgba(168,85,247,0.25)", color: "#c084fc" }}>
                👨‍💼 {customer.createdByRole} ({customer.createdByName})
              </span>
            )}
          </div>
          {customer.shopName && <p className="text-amber-400 text-sm font-semibold mb-2">{customer.shopName}</p>}
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-gray-400">
            {customer.phone   && <span>📞 {customer.phone}</span>}
            {customer.email   && <span>✉️ {customer.email}</span>}
            {customer.city    && <span>📍 {customer.city}</span>}
            {customer.address && <span>🏠 {customer.address}</span>}
          </div>
          {customer.notes && <p className="text-gray-500 text-xs mt-2 leading-relaxed">{customer.notes}</p>}
        </div>
        <div className="flex-shrink-0 text-right">
          <span className="text-[10px] font-bold px-2.5 py-1 rounded-full"
            style={{ background: customer.status === "inactive" ? "rgba(248,113,113,0.1)" : "rgba(52,211,153,0.1)",
              color: customer.status === "inactive" ? "#f87171" : "#34d399",
              border: `1px solid ${customer.status === "inactive" ? "rgba(248,113,113,0.25)" : "rgba(52,211,153,0.25)"}` }}>
            {customer.status === "inactive" ? "Inactive" : "Active"}
          </span>
          <p className=" text-[10px] mt-1">Since {fmtDate(customer.createdAt)}</p>
        </div>
      </div>

      {/* stats */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          { label: "Total Business", val: formatRs(totalBusiness), icon: "💼", color: "#fff"     },
          { label: "Total Paid",     val: formatRs(totalPaid),     icon: "✅", color: "#34d399"  },
          { label: "Balance Due",    val: formatRs(totalBalance),  icon: "⏳",
            color: totalBalance > 0 ? "#f87171" : "#34d399" },
          { label: "Customer Credit", val: formatRs(customerCreditBalance), icon: "💳", color: "#34d399" },
          { label: "Invoices",       val: `${custInvoices.length} · ${paidCount} paid`, icon: "🧾", color: "#60A5FA" },
        ].map(s => (
          <div key={s.label} className="rounded-2xl p-4" style={cardS}>
            <div className="flex items-center gap-2 mb-2">
              <span>{s.icon}</span>
              <p className="text-[10px] font-bold uppercase tracking-widest text-gray-300">{s.label}</p>
            </div>
            <p className="font-black text-base" style={{ color: s.color }}>{s.val}</p>
          </div>
        ))}
      </div>

      {/* prev balance banner */}
      {totalBalance > 0 && (
        <div className="rounded-2xl px-5 py-4 flex items-center justify-between flex-wrap gap-3"
          style={{ background: "rgba(248,113,113,0.06)", border: "1px solid rgba(248,113,113,0.2)" }}>
          <div>
            <p className="text-sm font-bold" style={{ color: "#f87171" }}>
              ⚠️ Outstanding Balance: {formatRs(totalBalance)}
            </p>
            <p className="text-xs text-gray-500 mt-0.5">
              This balance will be carried forward to the next invoice automatically.
            </p>
          </div>
          <button onClick={openNewInvoice}
            className="px-4 py-2 rounded-xl text-xs font-bold transition-all hover:scale-105 flex-shrink-0"
            style={{ background: "linear-gradient(135deg,#F59E0B,#D97706)", color: "#000" }}>
            Generate Invoice →
          </button>
        </div>
      )}
      {customerCreditBalance > 0 && (
        <div className="rounded-2xl px-5 py-4"
          style={{ background: "rgba(52,211,153,0.06)", border: "1px solid rgba(52,211,153,0.2)" }}>
          <p className="text-sm font-bold text-emerald-400">
            Customer Credit: {formatRs(customerCreditBalance)}
          </p>
          <p className="text-xs text-gray-500 mt-0.5">
            This credit will be automatically applied to the next sale or invoice.
          </p>
        </div>
      )}

      {/* Monthly invoice-per-customer usage bar */}
      {(() => {
        const limit = invPerCustLimitVal;
        if (limit === null || monthlyInvCount === null) return null;
        const used   = monthlyInvCount;
        const pct    = Math.min(100, Math.round((used / limit) * 100));
        const left   = limit - used;
        const isWarn = pct >= 80;
        const isFull = pct >= 100;
        return (
          <div className="rounded-xl px-4 py-3 flex items-center gap-4"
            style={{
              background: isFull ? "rgba(239,68,68,0.08)" : isWarn ? "rgba(251,191,36,0.08)" : "rgba(37,99,235,0.06)",
              border: `1px solid ${isFull ? "rgba(239,68,68,0.3)" : isWarn ? "rgba(251,191,36,0.3)" : "rgba(37,99,235,0.2)"}`,
            }}>
            <span className="text-xl flex-shrink-0">{isFull ? "🚫" : isWarn ? "⚠️" : "🧾"}</span>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between mb-1">
                <p className="text-xs font-semibold" style={{ color: isFull ? "#f87171" : isWarn ? "#fbbf24" : "#93c5fd" }}>
                  {isFull ? "Monthly invoice limit reached for this customer!" : `This month: ${used} / ${limit} invoices for this customer`}
                </p>
                <span className="text-xs font-bold" style={{ color: isFull ? "#f87171" : isWarn ? "#fbbf24" : "#60a5fa" }}>
                  {isFull ? "0 left" : `${left} left`}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full" style={{ background: "rgba(255,255,255,0.06)" }}>
                <div className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${pct}%`,
                    background: isFull ? "#ef4444" : isWarn ? "linear-gradient(90deg,#fbbf24,#f97316)" : "linear-gradient(90deg,#2563eb,#60a5fa)",
                  }} />
              </div>
            </div>
          </div>
        );
      })()}

      {/* invoice history */}
      <div className="rounded-2xl overflow-hidden" style={cardS}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
          <h3 className="text-white font-bold text-sm">Invoice History</h3>
          <button onClick={openNewInvoice}
            className="text-xs font-semibold transition-colors" style={{ color: "#F59E0B" }}
            onMouseEnter={e => e.currentTarget.style.color = "#FCD34D"}
            onMouseLeave={e => e.currentTarget.style.color = "#F59E0B"}>
            + New Invoice
          </button>
        </div>

        {invLoading ? (
          [...Array(3)].map((_, i) => (
            <div key={i} className="px-5 py-4 animate-pulse flex gap-3 border-b border-white/[0.04]">
              <div className="w-8 h-8 rounded-xl bg-white/5 flex-shrink-0" />
              <div className="flex-1 flex flex-col gap-2 py-1">
                <div className="h-3 bg-white/5 rounded w-40" />
                <div className="h-2 bg-white/5 rounded w-24" />
              </div>
            </div>
          ))
        ) : custInvoices.length === 0 ? (
          <div className="py-12 text-center">
            <p className="text-3xl mb-2">🧾</p>
            <p className="text-gray-500 text-sm">No invoices yet for this customer.</p>
            <button onClick={openNewInvoice}
              className="mt-3 text-xs font-semibold" style={{ color: "#F59E0B" }}>
              Generate first invoice →
            </button>
          </div>
        ) : (
          <div>
            {/* Desktop column header */}
            <div className="hidden md:flex px-5 py-3 text-[10px] font-bold uppercase tracking-widest border-b border-white/[0.05]" style={{ color: "#6b7280" }}>
              <span className="flex-1 min-w-0">Invoice</span>
              <span style={{ width: 120, textAlign: "right", flexShrink: 0 }}>Amount</span>
              <span style={{ width: 110, textAlign: "right", flexShrink: 0 }}>Paid</span>
              <span style={{ width: 110, textAlign: "right", flexShrink: 0 }}>Return</span>
              <span style={{ width: 110, textAlign: "right", flexShrink: 0 }}>Balance</span>
              <span style={{ width: 90, textAlign: "center", flexShrink: 0 }}>Status</span>
              <span style={{ width: 150, textAlign: "right", flexShrink: 0 }}>Actions</span>
            </div>

            {custInvoices.map(inv => {
              // Actual purchase amount — exclude "Previous Balance · INV-" carry-forward items
              const isPrevBalItem = it => (it.description || "").startsWith("Previous Balance · INV-");
              const displayAmount =
                getInvoiceBaseAmount(inv, customerPayments, getVarMult) +
                getInvoicePurchaseTotal(inv.id, customerPayments);
              const amtPaid = (Number(inv.amountPaid) || 0) +
                getInvoicePurchaseCreditApplied(inv.id, customerPayments);
              // Include goods returns from payments for accurate balance
              const invReturnsTotal = customerPayments
                .filter(p => p.type === "return" && p.invoiceId === inv.id)
                .reduce((s, p) => s + (Number(p.returnAmount) || 0), 0);
              const displayBalance = getInvoiceBalance(inv, customerPayments, getVarMult);

              // Recalculate status from actualAmount — don't trust stored status (may be stale)
              const effectiveStatus = displayBalance === 0 && displayAmount > 0
                ? "Paid"
                : amtPaid > 0
                  ? "Partial"
                  : "Unpaid";

              const st = STATUS_STYLE[effectiveStatus] || STATUS_STYLE["Unpaid"];
              const dateStr = inv.createdAt?.toDate
                ? inv.createdAt.toDate().toLocaleDateString("en-PK", { day: "2-digit", month: "short", year: "numeric" })
                : inv.invoiceDate || "—";
              const isOverdue = inv.dueDate && new Date(inv.dueDate) < new Date() && effectiveStatus !== "Paid";
              const num = (inv.id || "").slice(-4).toUpperCase();
              const invNum = inv.invoiceNumber || `INV-${num}`;
              const badgeNum = inv.invoiceNumber
                ? inv.invoiceNumber.replace("CUS-INV-", "").replace("INV-", "").slice(0, 2)
                : num;

              // Only show real product items (no prev balance entries)
              const realItems = (inv.items || []).filter(it => it.description && !isPrevBalItem(it));

              // Shared dropdown menu content
              const dropdownMenu = (
                <div ref={invMenuRef}
                  className="rounded-xl overflow-hidden"
                  style={{ position: "fixed", top: menuPos.top, left: menuPos.left, zIndex: 9999, background: "#0d1117", border: "1px solid rgba(255,255,255,0.12)", boxShadow: "0 8px 32px rgba(0,0,0,0.6)", minWidth: 160 }}>
                  {/* History */}
                  <button onClick={() => { setOpenMenuId(null); setShowHistoryModal(inv.id); }}
                    className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-sm font-semibold transition-colors hover:bg-white/[0.05]"
                    style={{ color: "#a78bfa" }}>
                    📊 History
                  </button>
                  {/* Edit */}
                  {canEdit ? (
                    <button onClick={() => {
                        setOpenMenuId(null);
                        const invReturns = customerPayments.filter(p => p.type === "return" && p.invoiceId === inv.id);
                        setEditInv({ id: inv.id, invoiceNumber: inv.invoiceNumber, form: docToForm(inv, invReturns) });
                        setShowInvModal(true);
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-sm font-semibold transition-colors hover:bg-white/[0.05]"
                      style={{ color: "#60A5FA" }}>
                      ✏️ Edit
                    </button>
                  ) : (
                    <div className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-sm font-semibold opacity-40 cursor-not-allowed"
                      style={{ color: "#6b7280" }} title="You don't have permission to edit invoices">
                      🔒 Edit
                    </div>
                  )}
                  {canEdit && (
                    <button onClick={() => {
                        setOpenMenuId(null);
                        setAddSellTarget(inv);
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-sm font-semibold transition-colors hover:bg-white/[0.05]"
                      style={{ color: "#f59e0b" }}>
                      🛍️ Add Sell
                    </button>
                  )}
                  {/* Pay — only when balance > 0 */}
                  {displayBalance > 0 && (
                    <button onClick={() => {
                        setOpenMenuId(null);
                        setPayForm({ amount: "", date: getLocalDateInputValue(), method: "cash", payerName: customer.name || "", payerContact: customer.phone || "", receiverName: "", receiverContact: "" });
                        setPayTarget(inv);
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-sm font-semibold transition-colors hover:bg-white/[0.05]"
                      style={{ color: "#34d399" }}>
                      💰 Pay
                    </button>
                  )}
                  {/* Return — only when real items exist */}
                  {realItems.length > 0 && (
                    <button onClick={() => {
                        setOpenMenuId(null);
                        const firstItem = realItems[0];
                        const invReturnsForItem = customerPayments
                          .filter(p => p.type === "return" && p.invoiceId === inv.id && p.description === firstItem.description)
                          .reduce((s, p) => s + (Number(p.qty) || 0), 0);
                        const maxQty = Math.max(0, (Number(firstItem.qty) || 0) - invReturnsForItem);
                        setReturnForm({
                          description: firstItem.description,
                          qty: maxQty > 0 ? String(maxQty) : "",
                          rate: firstItem.unitPrice || "",
                          productId: firstItem.productId || "",
                          variantId: firstItem.variantId || "",
                          variantLabel: firstItem.variantLabel || "",
                          variantUnit: firstItem.variantUnit || "",
                          maxQty,
                        });
                        setReturnTarget(inv);
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-sm font-semibold transition-colors hover:bg-white/[0.05]"
                      style={{ color: "#f87171" }}>
                      ↩️ Return
                    </button>
                  )}
                  {/* Divider */}
                  <div style={{ borderTop: "1px solid rgba(255,255,255,0.07)" }} />
                  {/* Delete */}
                  {canDelete ? (
                    <button onClick={() => { setOpenMenuId(null); setDeleteInvId(inv.id); }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-sm font-semibold transition-colors hover:bg-white/[0.05]"
                      style={{ color: "#f87171" }}>
                      🗑️ Delete
                    </button>
                  ) : (
                    <div className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-sm font-semibold opacity-40 cursor-not-allowed"
                      style={{ color: "#6b7280" }} title="You don't have permission to delete invoices">
                      🔒 Delete
                    </div>
                  )}
                </div>
              );

              return (
                <div key={inv.id} className="border-b border-white/[0.04] last:border-0 hover:bg-white/[0.02] transition-colors">

                  {/* ── Mobile (< md) ── stacked card */}
                  <div className="flex flex-col px-4 py-3 gap-2 md:hidden">
                    {/* Row 1: avatar + invoice ID + date + status */}
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-xl flex items-center justify-center text-[10px] font-black flex-shrink-0"
                        style={{ background: "rgba(37,99,235,0.1)", border: "1px solid rgba(37,99,235,0.2)", color: "#60A5FA" }}>
                        {badgeNum}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-white text-sm font-medium whitespace-nowrap">{invNum}</p>
                          {isOverdue && (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full"
                              style={{ background: "rgba(248,113,113,0.12)", color: "#f87171" }}>OVERDUE</span>
                          )}
                        </div>
                        <p className="text-gray-400 text-[10px] whitespace-nowrap">{dateStr}{inv.dueDate ? ` · Due ${inv.dueDate}` : ""}</p>
                        {realItems.length > 0 && (
                          <p className="text-gray-400 text-[10px] mt-0.5 truncate">
                            📦 {realItems.map(it => it.description).join(", ")}
                          </p>
                        )}
                      </div>
                      <span className="text-[10px] font-bold px-2.5 py-1 rounded-full flex-shrink-0"
                        style={{ background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>
                        {effectiveStatus}
                      </span>
                    </div>
                    {/* Row 2: amounts */}
                    <div className="flex items-center gap-4 pl-12">
                      <div>
                        <p className="text-white text-sm font-bold">{formatRs(displayAmount)}</p>
                        {displayBalance > 0 && (
                          <p className="text-[10px] font-semibold" style={{ color: "#f87171" }}>Bal: {formatRs(displayBalance)}</p>
                        )}
                      </div>
                      {amtPaid > 0 && (
                        <p className="text-[10px]" style={{ color: "#34d399" }}>Paid: {formatRs(amtPaid)}</p>
                      )}
                      {invReturnsTotal > 0 && (
                        <p className="text-[10px]" style={{ color: "#fb923c" }}>Return: {formatRs(invReturnsTotal)}</p>
                      )}
                    </div>
                    {/* Row 3: buttons */}
                    <div className="flex items-center gap-1.5 pl-12">
                      <button onClick={() => setPdfInv(inv)}
                        title="View Invoice"
                        className="flex items-center gap-1 px-2.5 h-7 rounded-lg text-[11px] font-bold transition-all hover:scale-105 whitespace-nowrap"
                        style={{ background: "rgba(52,211,153,0.08)", border: "1px solid rgba(52,211,153,0.25)", color: "#34d399" }}>
                        👁 View
                      </button>
                      <div className="relative">
                        <button
                          onClick={(e) => {
                            if (openMenuId === inv.id) { setOpenMenuId(null); return; }
                            const rect = e.currentTarget.getBoundingClientRect();
                            const spaceBelow = window.innerHeight - rect.bottom;
                            const dropdownH = 220;
                            const top = spaceBelow >= dropdownH ? rect.bottom + 4 : rect.top - dropdownH - 4;
                            setMenuPos({ top, left: rect.left });
                            setOpenMenuId(inv.id);
                          }}
                          title="More Actions"
                          className="flex items-center gap-0.5 px-2 h-7 rounded-lg text-[11px] font-bold transition-all hover:scale-105 whitespace-nowrap"
                          style={{ background: "rgba(245,158,11,0.1)", color: "#f59e0b", border: "1px solid rgba(245,158,11,0.3)" }}>
                          ⚡ Actions ▾
                        </button>
                        {openMenuId === inv.id && dropdownMenu}
                      </div>
                    </div>
                  </div>

                  {/* ── Desktop (≥ md) ── horizontal aligned row */}
                  <div className="hidden md:flex items-center px-5 py-3.5">
                    {/* Invoice info — flex-1 */}
                    <div className="flex items-center gap-3 min-w-0 flex-1 pr-3">
                      <div className="w-8 h-8 rounded-xl flex items-center justify-center text-[10px] font-black flex-shrink-0"
                        style={{ background: "rgba(37,99,235,0.1)", border: "1px solid rgba(37,99,235,0.2)", color: "#60A5FA" }}>
                        {badgeNum}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-white text-sm font-semibold whitespace-nowrap">{invNum}</p>
                          {isOverdue && (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full"
                              style={{ background: "rgba(248,113,113,0.12)", color: "#f87171" }}>OVERDUE</span>
                          )}
                        </div>
                        <p className="text-gray-500 text-[10px]">{dateStr}{inv.dueDate ? ` · Due ${inv.dueDate}` : ""}</p>
                        {realItems.length > 0 && (
                          <p className="text-gray-500 text-[10px] truncate">
                            📦 {realItems.map(it => it.description).join(", ")}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Amount */}
                    <p className="text-white text-sm font-bold text-right flex-shrink-0" style={{ width: 120 }}>
                      {formatRs(displayAmount)}
                    </p>

                    {/* Paid */}
                    <p className="text-right text-sm font-semibold flex-shrink-0" style={{ width: 110, color: amtPaid > 0 ? "#34d399" : "#6b7280" }}>
                      {amtPaid > 0 ? formatRs(amtPaid) : "—"}
                    </p>

                    {/* Return */}
                    <p className="text-right text-sm font-semibold flex-shrink-0" style={{ width: 110, color: invReturnsTotal > 0 ? "#fb923c" : "#6b7280" }}>
                      {invReturnsTotal > 0 ? formatRs(invReturnsTotal) : "—"}
                    </p>

                    {/* Balance */}
                    <p className="text-right text-sm font-semibold flex-shrink-0" style={{ width: 110, color: displayBalance > 0 ? "#f87171" : "#34d399" }}>
                      {formatRs(displayBalance)}
                    </p>

                    {/* Status */}
                    <div className="flex items-center justify-center flex-shrink-0" style={{ width: 90 }}>
                      <span className="text-[10px] font-bold px-2.5 py-1 rounded-full whitespace-nowrap"
                        style={{ background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>
                        {effectiveStatus}
                      </span>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center justify-end gap-1.5 flex-shrink-0" style={{ width: 150 }}>
                      <button onClick={() => setPdfInv(inv)}
                        title="View Invoice"
                        className="flex items-center gap-1 px-2.5 h-7 rounded-lg text-[11px] font-bold transition-all hover:scale-105 whitespace-nowrap"
                        style={{ background: "rgba(52,211,153,0.08)", border: "1px solid rgba(52,211,153,0.25)", color: "#34d399" }}>
                        👁 View
                      </button>
                      <div className="relative">
                        <button
                          onClick={(e) => {
                            if (openMenuId === inv.id) { setOpenMenuId(null); return; }
                            const rect = e.currentTarget.getBoundingClientRect();
                            const spaceBelow = window.innerHeight - rect.bottom;
                            const dropdownH = 220;
                            const top = spaceBelow >= dropdownH ? rect.bottom + 4 : rect.top - dropdownH - 4;
                            setMenuPos({ top, left: rect.left });
                            setOpenMenuId(inv.id);
                          }}
                          title="More Actions"
                          className="flex items-center gap-0.5 px-2 h-7 rounded-lg text-[11px] font-bold transition-all hover:scale-105 whitespace-nowrap"
                          style={{ background: "rgba(245,158,11,0.1)", color: "#f59e0b", border: "1px solid rgba(245,158,11,0.3)" }}>
                          ⚡ Actions ▾
                        </button>
                        {openMenuId === inv.id && dropdownMenu}
                      </div>
                    </div>
                  </div>

                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>

    {/* Invoice Modal */}
    {showInvModal && (
      <InvoiceModal
        onClose={() => { setShowInvModal(false); setEditInv(null); }}
        onSave={handleSaveInv}
        saving={savingInv}
        initial={editInv ? editInv.form : null}
        defaultValues={!editInv ? (showInvModal?.prefilled || null) : null}
        products={products}
        settingsLogo={userDoc?.logoDataUrl || ""}
        customerTotalBalance={editInv ? totalBalance : null}
      />
    )}

    {/* Saving Invoice Popup */}
    {savingInv && (
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4"
        style={{ background: "rgba(0,0,0,0.85)", backdropFilter: "blur(8px)" }}>
        <div className="w-full max-w-sm rounded-2xl p-8 flex flex-col items-center gap-4"
          style={{ background: "linear-gradient(135deg, #1e293b 0%, #0f172a 100%)", border: "1px solid rgba(251,191,36,0.3)", boxShadow: "0 24px 64px rgba(0,0,0,0.9)" }}>
          {/* Animated Loader */}
          <div className="relative w-16 h-16">
            <div className="absolute inset-0 rounded-full border-4 border-t-amber-400 border-r-transparent border-b-transparent border-l-transparent animate-spin" />
            <div className="absolute inset-2 rounded-full border-4 border-t-transparent border-r-orange-400 border-b-transparent border-l-transparent animate-spin" style={{ animationDirection: "reverse", animationDuration: "1s" }} />
          </div>
          
          <div className="text-center">
            <h3 className="text-white font-bold text-lg mb-1">Saving Invoice...</h3>
            <p className="text-gray-400 text-sm">Please wait, processing your request</p>
          </div>
          
          {/* Progress dots */}
          <div className="flex gap-2">
            <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" style={{ animationDelay: "0ms" }} />
            <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" style={{ animationDelay: "150ms" }} />
            <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" style={{ animationDelay: "300ms" }} />
          </div>
        </div>
      </div>
    )}

    {/* PDF Modal */}
    {pdfInv && (
      <InvoicePDFModal
        inv={pdfInv}
        userDoc={userDoc}
        payments={customerPayments.filter(p => p.invoiceId === pdfInv.id)}
        customerTotalBalance={totalBalance}
        onClose={() => setPdfInv(null)}
      />
    )}

    {/* Delete Invoice Confirm */}
    {deleteInvId && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ background: "rgba(0,0,0,0.75)", backdropFilter: "blur(4px)" }}>
        <div className="w-full max-w-sm rounded-2xl p-6 flex flex-col gap-4 text-center"
          style={{ background: "#0d1117", border: "1px solid rgba(248,113,113,0.3)" }}>
          <p className="text-3xl">🗑️</p>
          <h3 className="text-white font-bold text-base">Delete Invoice?</h3>
          <p className="text-gray-400 text-sm">This cannot be undone.</p>
          <div className="flex gap-3">
            <button onClick={() => setDeleteInvId(null)}
              className="flex-1 py-2.5 rounded-xl text-sm font-semibold"
              style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#9ca3af" }}>
              Cancel
            </button>
            <button onClick={() => handleDeleteInv(deleteInvId)}
              className="flex-1 py-2.5 rounded-xl text-sm font-bold"
              style={{ background: "rgba(248,113,113,0.15)", border: "1px solid rgba(248,113,113,0.4)", color: "#f87171" }}>
              Delete
            </button>
          </div>
        </div>
      </div>
    )}

    {/* ── Add Sell Modal ── */}
    {addSellTarget && (
      <CustomerAddSellModal
        products={products || []}
        defaultDate={getLocalDateInputValue()}
        availableCredit={customerCreditBalance}
        saving={savingSell}
        onClose={() => setAddSellTarget(null)}
        onSave={handleAddSell}
      />
    )}

    {/* ── Quick Pay Modal ── */}
    {payTarget && (() => {
      const inv = payTarget;
      const maxPayable  = getInvoiceBalance(inv, customerPayments, getVarMult);
      const payAmt      = Number(payForm.amount) || 0;
      const newBal      = Math.max(0, maxPayable - payAmt);
      const newCredit   = Math.max(0, payAmt - maxPayable);
      const num         = inv.id.slice(-4).toUpperCase();
      const paymentStatus = maxPayable === 0 ? "Paid" : Number(inv.amountPaid) > 0 ? "Partial" : "Unpaid";

      return (
        <div className="fixed inset-0 z-50 flex items-start justify-center p-3 sm:p-4 overflow-y-auto"
          style={{ background: "rgba(0,0,0,0.8)", backdropFilter: "blur(8px)" }}>
          <div className="w-full max-w-md my-3 sm:my-6 rounded-2xl overflow-hidden"
            style={{ background: "#0d1117", border: "1px solid rgba(52,211,153,0.3)", boxShadow: "0 24px 64px rgba(0,0,0,0.6)" }}>

            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4"
              style={{ borderBottom: "1px solid rgba(52,211,153,0.12)", background: "linear-gradient(135deg, rgba(52,211,153,0.08), rgba(16,185,129,0.04))" }}>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl flex items-center justify-center text-xl"
                  style={{ background: "rgba(52,211,153,0.15)", border: "1px solid rgba(52,211,153,0.3)" }}>💰</div>
                <div>
                  <h3 className="text-white font-black text-base">Collect Payment</h3>
                  <p className="text-gray-500 text-xs">{inv.invoiceNumber || `INV-${num}`} · {customer.name}</p>
                </div>
              </div>
              <button onClick={() => setPayTarget(null)}
                className="w-8 h-8 rounded-xl flex items-center justify-center text-gray-500 hover:text-white hover:bg-white/10 transition-colors">✕</button>
            </div>

            <div className="p-5 flex flex-col gap-4">
              {/* Balance info */}
              <div className="rounded-xl px-4 py-3 flex items-center justify-between"
                style={{ background: "rgba(248,113,113,0.06)", border: "1px solid rgba(248,113,113,0.2)" }}>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-widest text-gray-500">Outstanding Balance</p>
                  <p className="text-white font-black text-lg">{formatRs(maxPayable)}</p>
                </div>
                <span className="text-[10px] font-bold px-2.5 py-1 rounded-full"
                  style={{ background: "rgba(248,113,113,0.12)", color: "#f87171", border: "1px solid rgba(248,113,113,0.3)" }}>
                  {paymentStatus}
                </span>
              </div>

              {/* Payer name */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">Payer Name</label>
                <input type="text" placeholder="e.g. Ali Ahmed" value={payForm.payerName}
                  onChange={e => setPayForm(p => ({ ...p, payerName: e.target.value }))}
                  className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5"
                  style={{ background: "rgba(255,255,255,0.05)", border: "1.5px solid rgba(255,255,255,0.1)" }} />
              </div>

              {/* Receiver name */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">Receiver Name</label>
                <input type="text" placeholder="e.g. Muhammad Salman" value={payForm.receiverName}
                  onChange={e => setPayForm(p => ({ ...p, receiverName: e.target.value }))}
                  className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5"
                  style={{ background: "rgba(255,255,255,0.05)", border: "1.5px solid rgba(255,255,255,0.1)" }} />
              </div>

              {/* Payment date */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">Payment Date</label>
                <input type="date" required value={payForm.date}
                  onChange={e => setPayForm(p => ({ ...p, date: e.target.value }))}
                  className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5"
                  style={{ colorScheme: "dark", background: "rgba(255,255,255,0.05)", border: "1.5px solid rgba(255,255,255,0.1)" }} />
              </div>

              {/* Amount */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">
                  Payment Amount
                </label>
                <input type="number" inputMode="decimal" min="0" placeholder="0"
                  value={payForm.amount}
                  onChange={e => setPayForm(p => ({ ...p, amount: e.target.value }))}
                  className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5 text-right font-bold"
                  style={{ background: "rgba(52,211,153,0.05)", border: `1.5px solid ${payAmt > 0 ? "rgba(52,211,153,0.4)" : "rgba(255,255,255,0.1)"}` }} />
              </div>

              {/* Payment Method */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">Payment Method</label>
                <div className="flex gap-2">
                  {[{ id: "cash", label: "💵 Cash" }, { id: "online", label: "📱 Online" }, { id: "cheque", label: "🏦 Cheque" }].map(m => (
                    <button key={m.id} type="button"
                      onClick={() => setPayForm(p => ({ ...p, method: m.id }))}
                      className="flex-1 py-2 rounded-xl text-xs font-bold transition-all"
                      style={{
                        background: payForm.method === m.id ? "rgba(52,211,153,0.2)" : "rgba(255,255,255,0.04)",
                        border: `1.5px solid ${payForm.method === m.id ? "rgba(52,211,153,0.5)" : "rgba(255,255,255,0.08)"}`,
                        color: payForm.method === m.id ? "#34d399" : "#6b7280",
                      }}>
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Preview */}
              {payAmt > 0 && (
                <div className="rounded-xl px-4 py-3"
                  style={{ background: "rgba(52,211,153,0.06)", border: "1px solid rgba(52,211,153,0.2)" }}>
                  <p className="text-xs text-green-300 font-semibold mb-1">✓ Payment Preview</p>
                  <p className="text-xs text-gray-400">
                    Amount: <span className="text-white font-bold">{formatRs(payAmt)}</span>
                    &nbsp;·&nbsp; New Balance: <span className="font-bold" style={{ color: newBal > 0 ? "#f87171" : "#34d399" }}>{formatRs(newBal)}</span>
                  </p>
                  {newCredit > 0 && (
                    <p className="text-xs text-emerald-400 mt-1">
                      Extra {formatRs(newCredit)} will be saved as customer credit for the next sale.
                    </p>
                  )}
                </div>
              )}

              {/* Buttons */}
              <div className="flex gap-3 mt-1">
                <button onClick={() => setPayTarget(null)}
                  className="flex-1 py-3 rounded-2xl text-sm font-semibold"
                  style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#9ca3af" }}>
                  Cancel
                </button>
                <button onClick={handleQuickPayCustomer} disabled={savingPay || payAmt <= 0}
                  className="flex-1 py-3 rounded-2xl text-sm font-black transition-all hover:scale-[1.02]"
                  style={{
                    background: payAmt > 0 ? "linear-gradient(135deg,#34d399,#10b981)" : "rgba(52,211,153,0.2)",
                    color: payAmt > 0 ? "#000" : "#6b7280",
                    opacity: savingPay ? 0.7 : 1,
                    cursor: (savingPay || payAmt <= 0) ? "not-allowed" : "pointer",
                  }}>
                  {savingPay ? "Saving..." : "💰 Collect Payment →"}
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    })()}

    {/* Saving Payment Popup */}
    {savingPay && (
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4"
        style={{ background: "rgba(0,0,0,0.85)", backdropFilter: "blur(8px)" }}>
        <div className="w-full max-w-sm rounded-2xl p-8 flex flex-col items-center gap-4"
          style={{ background: "linear-gradient(135deg, #1e293b 0%, #0f172a 100%)", border: "1px solid rgba(52,211,153,0.3)", boxShadow: "0 24px 64px rgba(0,0,0,0.9)" }}>
          {/* Animated Loader */}
          <div className="relative w-16 h-16">
            <div className="absolute inset-0 rounded-full border-4 border-t-green-400 border-r-transparent border-b-transparent border-l-transparent animate-spin" />
            <div className="absolute inset-2 rounded-full border-4 border-t-transparent border-r-emerald-400 border-b-transparent border-l-transparent animate-spin" style={{ animationDirection: "reverse", animationDuration: "1s" }} />
          </div>
          
          <div className="text-center">
            <h3 className="text-white font-bold text-lg mb-1">Processing Payment...</h3>
            <p className="text-gray-400 text-sm">Please wait, recording your payment</p>
          </div>
          
          {/* Progress dots */}
          <div className="flex gap-2">
            <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse" style={{ animationDelay: "0ms" }} />
            <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse" style={{ animationDelay: "150ms" }} />
            <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse" style={{ animationDelay: "300ms" }} />
          </div>
        </div>
      </div>
    )}

    {/* ── Quick Return Modal ── */}
    {returnTarget && (() => {
      const inv = returnTarget;
      const num = inv.id.slice(-4).toUpperCase();
      // Check for previous balance items - both old and new formats
      const isPrevBalItem = it => {
        const desc = (it.description || "").trim();
        return desc.startsWith("Previous Balance · INV-") || 
               desc.startsWith("Previous Balance · CUS-INV-") ||
               desc.startsWith("Previous Balance");
      };
      
      // Get unique items only (no duplicates, no previous balance)
      const allRealItems = (inv.items || []).filter(it => it.description && !isPrevBalItem(it));
      const uniqueItems = [];
      const seen = new Set();
      
      allRealItems.forEach(item => {
        // Create unique key: description + variantLabel (or variantId if available)
        const uniqueKey = `${item.description}|${item.variantLabel || item.variantId || 'no-variant'}`;
        if (!seen.has(uniqueKey)) {
          seen.add(uniqueKey);
          uniqueItems.push(item);
        }
      });
      
      const realItemsList = uniqueItems;

      function getMaxQtyForItem(it) {
        // Match by description AND variant (if exists)
        const alreadyReturned = customerPayments
          .filter(p => 
            p.type === "return" && 
            p.invoiceId === inv.id && 
            p.description === it.description &&
            (p.variantLabel || '') === (it.variantLabel || '') &&
            (p.variantId || '') === (it.variantId || '')
          )
          .reduce((s, p) => s + (Number(p.qty) || 0), 0);
        
        // Find ALL matching items in invoice (same product + variant)
        const matchingItems = allRealItems.filter(invItem =>
          invItem.description === it.description &&
          (invItem.variantLabel || '') === (it.variantLabel || '') &&
          (invItem.variantId || '') === (it.variantId || '')
        );
        
        const totalQty = matchingItems.reduce((sum, invItem) => sum + (Number(invItem.qty) || 0), 0);
        return Math.max(0, totalQty - alreadyReturned);
      }

      const retVarMult  = (!returnForm.productId && returnForm.variantLabel && parseFloat(returnForm.variantLabel) > 0)
        ? parseFloat(returnForm.variantLabel) : 1;
      const returnTotal = (Number(returnForm.qty) || 0) * retVarMult * (Number(returnForm.rate) || 0);
      // Check if selected item is a previous balance item - if yes, don't allow return
      const isSelectedPrevBal = returnForm.description && isPrevBalItem({ description: returnForm.description });
      const canSave     = returnForm.description && Number(returnForm.qty) > 0 && Number(returnForm.rate) > 0 && !isSelectedPrevBal;

      return (
        <div className="fixed inset-0 z-50 flex items-start justify-center p-3 sm:p-4 overflow-y-auto"
          style={{ background: "rgba(0,0,0,0.8)", backdropFilter: "blur(8px)" }}>
          <div className="w-full max-w-md my-3 sm:my-6 rounded-2xl overflow-hidden"
            style={{ background: "#0d1117", border: "1px solid rgba(248,113,113,0.3)", boxShadow: "0 24px 64px rgba(0,0,0,0.6)" }}>

            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4"
              style={{ borderBottom: "1px solid rgba(248,113,113,0.12)", background: "linear-gradient(135deg, rgba(248,113,113,0.08), rgba(239,68,68,0.04))" }}>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl flex items-center justify-center text-xl"
                  style={{ background: "rgba(248,113,113,0.15)", border: "1px solid rgba(248,113,113,0.3)" }}>↩️</div>
                <div>
                  <h3 className="text-white font-black text-base">Goods Return</h3>
                  <p className="text-gray-500 text-xs">{inv.invoiceNumber || `INV-${num}`} · {customer.name}</p>
                </div>
              </div>
              <button onClick={() => setReturnTarget(null)}
                className="w-8 h-8 rounded-xl flex items-center justify-center text-gray-500 hover:text-white hover:bg-white/10 transition-colors">✕</button>
            </div>

            <div className="p-5 flex flex-col gap-4">
              {/* Product selector pills */}
              {realItemsList.length > 1 && (
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-2">Select Item</label>
                  <div className="flex flex-wrap gap-2">
                    {realItemsList.map((it, idx) => {
                      const mq = getMaxQtyForItem(it);
                      // Use the same isPrevBalItem function that filters the list
                      const isPrevBal = isPrevBalItem(it);
                      // Match by description AND variant
                      const sel = returnForm.description === it.description &&
                                  (returnForm.variantLabel || '') === (it.variantLabel || '') &&
                                  (returnForm.variantId || '') === (it.variantId || '');
                      return (
                        <button key={idx} type="button"
                          disabled={mq === 0 || isPrevBal}
                          onClick={() => {
                            if (isPrevBal) return; // Extra safety check
                            setReturnForm(f => ({
                              ...f,
                              description: it.description,
                              qty: mq > 0 ? String(mq) : "",
                              rate: it.unitPrice || "",
                              productId: it.productId || "",
                              variantId: it.variantId || "",
                              variantLabel: it.variantLabel || "",
                              variantUnit: it.variantUnit || "",
                              maxQty: mq,
                            }));
                          }}
                          className="px-3 py-1.5 rounded-xl text-xs font-semibold transition-all"
                          style={{
                            background: isPrevBal ? "rgba(107,114,128,0.1)" : sel ? "rgba(248,113,113,0.15)" : "rgba(255,255,255,0.04)",
                            border: `1px solid ${isPrevBal ? "rgba(107,114,128,0.2)" : sel ? "rgba(248,113,113,0.4)" : "rgba(255,255,255,0.08)"}`,
                            color: isPrevBal || mq === 0 ? "#4b5563" : sel ? "#f87171" : "#9ca3af",
                            cursor: (mq === 0 || isPrevBal) ? "not-allowed" : "pointer",
                            opacity: isPrevBal ? 0.5 : 1,
                          }}>
                          {it.description}
                          {it.variantLabel && <span className="text-[10px] opacity-70"> · {it.variantLabel}</span>}
                          {isPrevBal ? " (cannot return)" : mq === 0 ? " (fully returned)" : ` (max ${mq})`}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Selected item info */}
              {returnForm.description && (
                <div className="rounded-xl px-4 py-3"
                  style={{ background: isSelectedPrevBal ? "rgba(239,68,68,0.08)" : "rgba(255,255,255,0.03)", border: `1px solid ${isSelectedPrevBal ? "rgba(239,68,68,0.3)" : "rgba(255,255,255,0.08)"}` }}>
                  <p className="text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1">Selected Item</p>
                  <p className="text-white text-sm font-semibold">{returnForm.description}</p>
                  {returnForm.variantLabel && (
                    <p className="text-gray-400 text-xs">Variant: {returnForm.variantLabel} {returnForm.variantUnit}</p>
                  )}
                  {isSelectedPrevBal && (
                    <p className="text-red-400 text-xs font-bold mt-2">⚠️ Previous Balance cannot be returned</p>
                  )}
                </div>
              )}

              {/* Qty + Rate */}
              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">
                    Qty (Max: {returnForm.maxQty})
                  </label>
                  <input type="number" inputMode="decimal" min="1" max={returnForm.maxQty} placeholder="0"
                    value={returnForm.qty}
                    disabled={isSelectedPrevBal}
                    onChange={e => {
                      const v = Number(e.target.value) || 0;
                      if (v <= returnForm.maxQty) setReturnForm(f => ({ ...f, qty: e.target.value }));
                    }}
                    className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5 text-right font-bold"
                    style={{ background: "rgba(248,113,113,0.05)", border: "1.5px solid rgba(248,113,113,0.2)", opacity: isSelectedPrevBal ? 0.5 : 1, cursor: isSelectedPrevBal ? "not-allowed" : "text" }} />
                </div>
                <div className="flex-1">
                  <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">Rate (Rs.)</label>
                  <input type="number" inputMode="decimal" min="0" placeholder="0"
                    value={returnForm.rate}
                    disabled={isSelectedPrevBal}
                    onChange={e => setReturnForm(f => ({ ...f, rate: e.target.value }))}
                    className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5 text-right font-bold"
                    style={{ background: "rgba(248,113,113,0.05)", border: "1.5px solid rgba(248,113,113,0.2)", opacity: isSelectedPrevBal ? 0.5 : 1, cursor: isSelectedPrevBal ? "not-allowed" : "text" }} />
                </div>
              </div>

              {/* Return preview */}
              {returnTotal > 0 && (
                <div className="rounded-xl px-4 py-3"
                  style={{ background: "rgba(248,113,113,0.06)", border: "1px solid rgba(248,113,113,0.2)" }}>
                  <p className="text-xs font-semibold mb-1" style={{ color: "#f87171" }}>↩️ Return Preview</p>
                  <p className="text-xs text-gray-400">
                    Return Amount: <span className="text-white font-bold">{formatRs(returnTotal)}</span>
                  </p>
                </div>
              )}

              {/* Buttons */}
              <div className="flex gap-3 mt-1">
                <button onClick={() => setReturnTarget(null)}
                  className="flex-1 py-3 rounded-2xl text-sm font-semibold"
                  style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#9ca3af" }}>
                  Cancel
                </button>
                <button onClick={handleQuickReturnCustomer} disabled={savingReturn || !canSave}
                  className="flex-1 py-3 rounded-2xl text-sm font-black transition-all hover:scale-[1.02]"
                  style={{
                    background: canSave ? "linear-gradient(135deg,#f87171,#ef4444)" : "rgba(248,113,113,0.2)",
                    color: canSave ? "#fff" : "#6b7280",
                    opacity: savingReturn ? 0.7 : 1,
                    cursor: (savingReturn || !canSave) ? "not-allowed" : "pointer",
                  }}>
                  {savingReturn ? "Saving..." : "↩️ Record Return →"}
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    })()}

    {/* Saving Return Popup */}
    {savingReturn && (
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4"
        style={{ background: "rgba(0,0,0,0.85)", backdropFilter: "blur(8px)" }}>
        <div className="w-full max-w-sm rounded-2xl p-8 flex flex-col items-center gap-4"
          style={{ background: "linear-gradient(135deg, #1e293b 0%, #0f172a 100%)", border: "1px solid rgba(248,113,113,0.3)", boxShadow: "0 24px 64px rgba(0,0,0,0.9)" }}>
          {/* Animated Loader */}
          <div className="relative w-16 h-16">
            <div className="absolute inset-0 rounded-full border-4 border-t-red-400 border-r-transparent border-b-transparent border-l-transparent animate-spin" />
            <div className="absolute inset-2 rounded-full border-4 border-t-transparent border-r-orange-400 border-b-transparent border-l-transparent animate-spin" style={{ animationDirection: "reverse", animationDuration: "1s" }} />
          </div>
          
          <div className="text-center">
            <h3 className="text-white font-bold text-lg mb-1">Recording Return...</h3>
            <p className="text-gray-400 text-sm">Please wait, processing goods return</p>
          </div>
          
          {/* Progress dots */}
          <div className="flex gap-2">
            <div className="w-2 h-2 rounded-full bg-red-400 animate-pulse" style={{ animationDelay: "0ms" }} />
            <div className="w-2 h-2 rounded-full bg-red-400 animate-pulse" style={{ animationDelay: "150ms" }} />
            <div className="w-2 h-2 rounded-full bg-red-400 animate-pulse" style={{ animationDelay: "300ms" }} />
          </div>
        </div>
      </div>
    )}

    {/* Saving Add Sell Popup */}
    {savingSell && (
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4"
        style={{ background: "rgba(0,0,0,0.85)", backdropFilter: "blur(8px)" }}>
        <div className="w-full max-w-sm rounded-2xl p-8 flex flex-col items-center gap-4"
          style={{ background: "linear-gradient(135deg, #1e293b 0%, #0f172a 100%)", border: "1px solid rgba(245,158,11,0.3)", boxShadow: "0 24px 64px rgba(0,0,0,0.9)" }}>
          {/* Animated Loader */}
          <div className="relative w-16 h-16">
            <div className="absolute inset-0 rounded-full border-4 border-t-amber-400 border-r-transparent border-b-transparent border-l-transparent animate-spin" />
            <div className="absolute inset-2 rounded-full border-4 border-t-transparent border-r-orange-400 border-b-transparent border-l-transparent animate-spin" style={{ animationDirection: "reverse", animationDuration: "1s" }} />
          </div>
          
          <div className="text-center">
            <h3 className="text-white font-bold text-lg mb-1">Adding Sale...</h3>
            <p className="text-gray-400 text-sm">Please wait, recording your sale</p>
          </div>
          
          {/* Progress dots */}
          <div className="flex gap-2">
            <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" style={{ animationDelay: "0ms" }} />
            <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" style={{ animationDelay: "150ms" }} />
            <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" style={{ animationDelay: "300ms" }} />
          </div>
        </div>
      </div>
    )}

    {/* ★ Customer Activity History Modal */}
    {showHistoryModal && (
      <CustomerHistoryModal
        customer={customer}
        invoices={showHistoryModal === "all" ? custInvoices : custInvoices.filter(i => i.id === showHistoryModal)}
        payments={showHistoryModal === "all" ? customerPayments : customerPayments.filter(p => p.invoiceId === showHistoryModal)}
        onClose={() => setShowHistoryModal(null)}
        userDoc={userDoc}
        singleInvoiceId={showHistoryModal !== "all" ? showHistoryModal : null}
      />
    )}
    
    {/* ★ Add to Inventory Dialog */}
    {nonInventoryDialog.show && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ background: "rgba(0,0,0,0.85)", backdropFilter: "blur(8px)" }}>
        <div className="w-full max-w-md rounded-2xl overflow-hidden"
          style={{ background: "#0d1117", border: "1px solid rgba(255,255,255,0.12)", boxShadow: "0 24px 64px rgba(0,0,0,0.6)" }}>
          
          {/* Header */}
          <div className="px-6 py-5 flex items-start gap-4"
            style={{ borderBottom: "1px solid rgba(255,255,255,0.08)", background: "linear-gradient(135deg, rgba(245,158,11,0.08), rgba(251,191,36,0.04))" }}>
            <div className="w-12 h-12 rounded-xl flex items-center justify-center text-2xl flex-shrink-0"
              style={{ background: "rgba(245,158,11,0.15)", border: "1px solid rgba(245,158,11,0.3)" }}>
              📦
            </div>
            <div className="flex-1">
              <h3 className="text-white font-black text-lg leading-tight">Add to Inventory?</h3>
              <p className="text-gray-500 text-xs mt-1">
                {nonInventoryDialog.items.length} item{nonInventoryDialog.items.length !== 1 ? "s are" : " is"} not in your inventory. Enter cost price for each.
              </p>
            </div>
          </div>
          
          {/* Items with cost price inputs */}
          <div className="p-5 max-h-[60vh] overflow-y-auto flex flex-col gap-3">
            {nonInventoryDialog.items.map((item, idx) => (
              <div key={idx} className="rounded-xl overflow-hidden"
                style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
                {/* Item name row */}
                <div className="flex items-center gap-2.5 px-4 py-3"
                  style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                  <span className="text-base">📌</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-white text-sm font-semibold truncate">{item.description}</p>
                    {item.variantLabel && (
                      <p className="text-gray-500 text-[10px]">{item.variantLabel}</p>
                    )}
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className="text-[9px] text-gray-600 uppercase tracking-widest">Selling</p>
                    <p className="text-amber-400 text-xs font-bold">Rs. {item.unitPrice}</p>
                  </div>
                </div>
                {/* Cost price input */}
                <div className="px-4 py-3 flex items-center gap-3">
                  <div className="flex-1">
                    <label className="text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5 block">
                      💰 Cost Price (Aapko kitna parta hai?)
                    </label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      placeholder="e.g. 120"
                      autoFocus={idx === 0}
                      value={nonInventoryDialog.costPrices[idx] || ""}
                      onChange={e => {
                        const updated = [...nonInventoryDialog.costPrices];
                        updated[idx] = e.target.value;
                        setNonInventoryDialog(prev => ({ ...prev, costPrices: updated }));
                      }}
                      className="w-full rounded-lg text-white text-sm outline-none"
                      style={{
                        background: "rgba(255,255,255,0.05)",
                        border: `1.5px solid ${nonInventoryDialog.costPrices[idx] ? "rgba(52,211,153,0.4)" : "rgba(255,255,255,0.12)"}`,
                        padding: "8px 12px",
                        transition: "border-color 0.2s",
                      }}
                      onKeyDown={e => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const inputs = document.querySelectorAll("[data-inv-cost-input]");
                          if (inputs[idx + 1]) inputs[idx + 1].focus();
                        }
                      }}
                      data-inv-cost-input
                    />
                  </div>
                  {/* Margin preview */}
                  {nonInventoryDialog.costPrices[idx] && Number(nonInventoryDialog.costPrices[idx]) > 0 && (
                    <div className="text-right flex-shrink-0 pt-5">
                      <p className="text-[9px] text-gray-600 uppercase tracking-widest">Margin</p>
                      <p className="text-xs font-bold"
                        style={{ color: Number(item.unitPrice) > Number(nonInventoryDialog.costPrices[idx]) ? "#34d399" : "#f87171" }}>
                        Rs. {(Number(item.unitPrice) - Number(nonInventoryDialog.costPrices[idx])).toFixed(0)}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            ))}
            
            {/* Info note */}
            <div className="px-4 py-3 rounded-xl"
              style={{ background: "rgba(96,165,250,0.06)", border: "1px solid rgba(96,165,250,0.12)" }}>
              <p className="text-blue-400 text-xs leading-relaxed">
                ℹ️ Stock <strong>zero</strong> se start hoga. Inventory section se baad mein update kar sakte hain.
              </p>
            </div>
          </div>
          
          {/* Actions */}
          <div className="px-5 pb-5 flex gap-3 pt-2"
            style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
            <button onClick={handleSkipInventory}
              className="flex-1 py-3 rounded-xl text-sm font-semibold transition-all hover:bg-white/10"
              style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#9ca3af" }}>
              No, Skip
            </button>
            <button
              onClick={handleAddToInventory}
              disabled={nonInventoryDialog.costPrices.some(cp => !cp || Number(cp) < 0)}
              className="flex-1 py-3 rounded-xl text-sm font-black transition-all"
              style={{
                background: nonInventoryDialog.costPrices.every(cp => cp && Number(cp) >= 0)
                  ? "linear-gradient(135deg, #F59E0B, #D97706)"
                  : "rgba(245,158,11,0.3)",
                color: nonInventoryDialog.costPrices.every(cp => cp && Number(cp) >= 0) ? "#000" : "#9ca3af",
                cursor: nonInventoryDialog.costPrices.some(cp => !cp || Number(cp) < 0) ? "not-allowed" : "pointer",
              }}>
              ✓ Add to Inventory
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}

// ★ Customer History & Activity Report Modal ──────────────────────────────────
function CustomerHistoryModal({ customer, invoices, payments, onClose, userDoc, singleInvoiceId }) {
  const [filter, setFilter] = useState("all"); // all, invoices, payments
  const [showPDF, setShowPDF] = useState(false);
  
  // Combine invoices and payments into timeline
  const timeline = [];
  
  // Add invoices to timeline
  invoices.forEach(inv => {
    const date = inv.createdAt?.toDate ? inv.createdAt.toDate() : new Date(inv.createdAt);
    timeline.push({
      type: "invoice",
      date,
      timestamp: date.getTime(),
      data: inv,
    });
  });
  
  // Add payments to timeline
  payments.forEach(pay => {
    const date = pay.createdAt?.toDate ? pay.createdAt.toDate() : new Date(pay.createdAt);
    timeline.push({
      type: "payment",
      date,
      timestamp: date.getTime(),
      data: pay,
    });
  });
  
  // Sort by date (newest first)
  timeline.sort((a, b) => b.timestamp - a.timestamp);
  
  // Filter timeline
  const filtered = filter === "all"
    ? timeline
    : filter === "invoices"
      ? timeline.filter(item => item.type === "invoice")
      : filter === "purchases"
        ? timeline.filter(item => item.type === "payment" && item.data?.type === "purchase")
        : filter === "returns"
          ? timeline.filter(item => item.type === "payment" && item.data?.type === "return")
          : timeline.filter(item => item.type === "payment" && item.data?.type !== "purchase" && item.data?.type !== "return");

  // Calculate totals — always from invoices (source of truth)
  // For totalInvoiced: use actualAmount (excludes prev balance carry-forward items)
  function getActualAmount(inv) {
    return getInvoiceBaseAmount(inv, payments, getVarMult);
  }
  const totalInvoices  = invoices.length;
  const totalPayments  = payments.filter(p => p.type !== "purchase" && p.type !== "return").length;
  const totalPurchases = payments.filter(p => p.type === "purchase").length;
  const totalReturns   = payments.filter(p => p.type === "return").length;
  const totalInvoiced  = invoices.reduce(
    (sum, inv) => sum + getActualAmount(inv) + getInvoicePurchaseTotal(inv.id, payments),
    0
  );
  const totalPaid      = invoices.reduce((sum, inv) => sum + (Number(inv.amountPaid) || 0), 0) +
    payments.reduce((sum, payment) =>
      sum + (payment.type === "received"
        ? (Number(payment.creditAmount) || 0) - (Number(payment.creditApplied) || 0)
        : 0),
    0);
  const totalBalance   = invoices.reduce(
    (sum, inv) => sum + getInvoiceBalance(inv, payments, getVarMult),
    0
  );
  
  // Pre-compute running balance for return rows per invoice (stored historyBalance may be stale)
  const returnRunningBalances = {};
  invoices.forEach(inv => {
    const isPrevBal = (desc) => (desc || "").startsWith("Previous Balance · INV-");
    const invActual = getActualAmount(inv);
    const invReturns = payments
      .filter(p => p.type === "return" && p.invoiceId === inv.id)
      .slice()
      .sort((a, b) => {
        const aT = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : new Date(a.createdAt || 0).getTime();
        const bT = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : new Date(b.createdAt || 0).getTime();
        return aT - bT;
      });
    let runningBal = Math.max(0, invActual - (Number(inv.originalAmountPaid) || 0));
    invReturns.forEach(r => {
      runningBal = Math.max(0, runningBal - (Number(r.returnAmount) || 0));
      if (!returnRunningBalances[inv.id]) returnRunningBalances[inv.id] = {};
      returnRunningBalances[inv.id][r.id] = runningBal;
    });
  });

  function formatDate(date) {
    return date.toLocaleDateString("en-PK", { 
      day: "2-digit", 
      month: "short", 
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  }
  
  function handlePrint() {
    window.print();
  }
  
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center p-2 sm:p-4 overflow-y-auto animate-fadeIn"
      style={{ background: "rgba(0,0,0,0.85)", backdropFilter: "blur(8px)" }}>
      <div className="w-full max-w-4xl my-2 sm:my-4 flex flex-col rounded-2xl overflow-hidden animate-scaleIn"
        style={{ background: "#0d1117", border: "1px solid rgba(139,92,246,0.3)", boxShadow: "0 20px 60px rgba(139,92,246,0.3)" }}>
        
        {/* Header */}
        <div className="relative overflow-hidden px-4 sm:px-6 py-4 sm:py-5 border-b border-white/10">
          <div className="absolute inset-0 bg-gradient-to-r from-purple-500/10 via-pink-500/10 to-blue-500/10" />
          <div className="relative z-10 flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-white font-black text-base sm:text-xl mb-1 leading-tight">
                📊 {singleInvoiceId
                  ? `${invoices.find(i => i.id === singleInvoiceId)?.invoiceNumber || ("INV-" + singleInvoiceId.slice(-4).toUpperCase())} · History`
                  : "Activity History"
                }
              </h2>
              <p className="text-gray-400 text-xs truncate">
                <span className="text-purple-400 font-semibold">{customer.name}</span>
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button onClick={() => setShowPDF(true)}
                className="px-3 py-2 rounded-lg text-xs font-bold transition-all hover:scale-105"
                style={{ background: "linear-gradient(135deg,#F59E0B,#D97706)", color: "#000" }}>
                📄 PDF
              </button>
              <button onClick={handlePrint}
                className="px-3 py-2 rounded-lg text-xs font-semibold transition-all hover:scale-105"
                style={{ background: "rgba(139,92,246,0.15)", border: "1px solid rgba(139,92,246,0.3)", color: "#a78bfa" }}>
                🖨️
              </button>
              <button onClick={onClose}
                className="w-9 h-9 rounded-lg flex items-center justify-center text-gray-500 hover:text-white hover:bg-white/5 transition-all text-xl font-bold flex-shrink-0">
                ×
              </button>
            </div>
          </div>
        </div>
        
        {/* Summary Stats */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2 p-3 sm:p-4 border-b border-white/10">
          {[
            { label: "Invoices",   value: totalInvoices,           icon: "🧾", color: "#60A5FA" },
            { label: "Invoiced",   value: formatRs(totalInvoiced), icon: "💼", color: "#F59E0B" },
            { label: "Purchases",  value: totalPurchases,          icon: "🛍️", color: "#f59e0b" },
            { label: "Returns",    value: totalReturns,            icon: "↩️", color: "#f87171" },
            { label: "Total Paid", value: formatRs(totalPaid),     icon: "✅", color: "#10b981" },
            { label: "Balance",    value: formatRs(totalBalance),  icon: "⏳", color: totalBalance > 0 ? "#f87171" : "#34d399" },
            { label: "Customer Credit", value: formatRs(customer.creditBalance), icon: "💳", color: "#34d399" },
          ].map((stat, i) => (
            <div key={i} className="rounded-lg p-2.5 sm:p-3" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
              <div className="flex items-center gap-1 mb-1">
                <span className="text-xs">{stat.icon}</span>
                <p className="text-[9px] font-bold uppercase tracking-wide text-gray-500 truncate">{stat.label}</p>
              </div>
              <p className="text-sm font-bold" style={{ color: stat.color }}>{stat.value}</p>
            </div>
          ))}
        </div>
        
        {/* Filter Tabs — scrollable on mobile */}
        <div className="flex gap-2 px-3 sm:px-4 py-3 border-b border-white/10 overflow-x-auto"
          style={{ scrollbarWidth: "none", msOverflowStyle: "none" }}>
          {[
            { id: "all",       label: "All",      icon: "📋", count: timeline.length },
            { id: "invoices",  label: "Invoices", icon: "🧾", count: totalInvoices },
            { id: "purchases", label: "Purchases",icon: "🛍️", count: totalPurchases },
            { id: "returns",   label: "Returns",  icon: "↩️", count: totalReturns },
            { id: "payments",  label: "Payments", icon: "💰", count: totalPayments },
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setFilter(tab.id)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all duration-300 flex-shrink-0"
              style={{
                background: filter === tab.id 
                  ? "linear-gradient(135deg, #8B5CF6, #7C3AED)"
                  : "rgba(255,255,255,0.05)",
                border: `1px solid ${filter === tab.id ? "#8B5CF6" : "rgba(255,255,255,0.1)"}`,
                color: filter === tab.id ? "#fff" : "#9ca3af",
              }}>
              <span>{tab.icon}</span>
              {tab.label}
              <span className="ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold"
                style={{ background: filter === tab.id ? "rgba(255,255,255,0.2)" : "rgba(255,255,255,0.1)" }}>
                {tab.count}
              </span>
            </button>
          ))}
        </div>
        
        {/* Timeline */}
        <div className="overflow-y-auto p-3 sm:p-4" style={{ maxHeight: "50vh" }}>
          {filtered.length === 0 ? (
            <div className="text-center py-16">
              <div className="text-5xl mb-3">
                {filter === "payments" ? "💳" : filter === "invoices" ? "🧾" : "📭"}
              </div>
              <p className="text-white font-semibold text-base mb-1">
                {filter === "payments"
                  ? "No Payments Yet"
                  : filter === "invoices"
                  ? "No Invoices Yet"
                  : "No History Yet"}
              </p>
              <p className="text-gray-500 text-sm">
                {filter === "payments"
                  ? `No payment records found for ${customer.name}.`
                  : filter === "invoices"
                  ? `No invoices have been created for ${customer.name} yet.`
                  : `No transactions or activity found for ${customer.name} yet.`}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filtered.map((item, idx) => {
                const invoiceBalance = item.type === "invoice"
                  ? getInvoiceBalance(item.data, payments, getVarMult)
                  : 0;
                const invoiceAmount = item.type === "invoice"
                  ? getInvoiceBaseAmount(item.data, payments, getVarMult) +
                    getInvoicePurchaseTotal(item.data.id, payments)
                  : 0;
                const invoicePaid = item.type === "invoice"
                  ? (Number(item.data.amountPaid) || 0) +
                    getInvoicePurchaseCreditApplied(item.data.id, payments)
                  : 0;
                const invoiceStatus = invoiceBalance === 0 && invoiceAmount > 0
                  ? "Paid"
                  : invoicePaid > 0 ? "Partial" : "Unpaid";
                return (
                <div key={idx} 
                  className="group relative rounded-lg p-4 transition-all duration-300 hover:scale-[1.01]"
                  style={{ 
                    background: item.type === "invoice"
                      ? "rgba(37,99,235,0.05)"
                      : item.data?.type === "purchase"
                        ? "rgba(245,158,11,0.05)"
                        : item.data?.type === "return"
                          ? "rgba(248,113,113,0.05)"
                          : "rgba(16,185,129,0.05)",
                    border: `1px solid ${
                      item.type === "invoice"
                        ? "rgba(37,99,235,0.2)"
                        : item.data?.type === "purchase"
                          ? "rgba(245,158,11,0.2)"
                          : item.data?.type === "return"
                            ? "rgba(248,113,113,0.2)"
                            : "rgba(16,185,129,0.2)"
                    }` 
                  }}>
                  
                  {/* Timeline dot */}
                  <div className="absolute left-0 top-6 w-2 h-2 rounded-full -translate-x-1/2"
                    style={{ background: item.type === "invoice" ? "#60A5FA" : item.data?.type === "purchase" ? "#f59e0b" : item.data?.type === "return" ? "#f87171" : "#10b981" }} />
                  
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-start gap-3 flex-1 min-w-0">
                      {/* Icon */}
                      <div className={`w-10 h-10 rounded-lg flex items-center justify-center text-lg font-bold flex-shrink-0`}
                        style={{ 
                          background: item.type === "invoice" 
                            ? "rgba(37,99,235,0.15)" 
                            : item.data?.type === "purchase"
                              ? "rgba(245,158,11,0.15)"
                              : item.data?.type === "return"
                                ? "rgba(248,113,113,0.15)"
                                : "rgba(16,185,129,0.15)",
                          border: `1px solid ${item.type === "invoice" ? "rgba(37,99,235,0.3)" : item.data?.type === "purchase" ? "rgba(245,158,11,0.3)" : item.data?.type === "return" ? "rgba(248,113,113,0.3)" : "rgba(16,185,129,0.3)"}`,
                          color: item.type === "invoice" ? "#60A5FA" : item.data?.type === "purchase" ? "#f59e0b" : item.data?.type === "return" ? "#f87171" : "#10b981"
                        }}>
                        {item.type === "invoice" ? "🧾" : item.data?.type === "purchase" ? "🛍️" : item.data?.type === "return" ? "↩️" : "💰"}
                      </div>
                      
                      {/* Content */}
                      <div className="flex-1 min-w-0">
                        {item.type === "invoice" ? (
                          <>
                            <div className="flex items-center gap-2 mb-1">
                              <p className="text-white text-sm font-bold">
                                Invoice #{item.data.invoiceNumber || item.data.id.slice(-4).toUpperCase()}
                              </p>
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                                style={{ 
                                  background: invoiceStatus === "Paid" ? "rgba(52,211,153,0.1)" :
                                             invoiceStatus === "Partial" ? "rgba(251,191,36,0.1)" : "rgba(248,113,113,0.1)",
                                  color: invoiceStatus === "Paid" ? "#34d399" :
                                         invoiceStatus === "Partial" ? "#fbbf24" : "#f87171",
                                  border: `1px solid ${invoiceStatus === "Paid" ? "rgba(52,211,153,0.25)" :
                                                       invoiceStatus === "Partial" ? "rgba(251,191,36,0.25)" : "rgba(248,113,113,0.25)"}`
                                }}>
                                {invoiceStatus}
                              </span>
                            </div>
                            <p className="text-gray-400 text-xs mb-2">
                              📅 {formatDate(item.date)}
                              {(() => {
                                const realItems = (item.data.items || []).filter(it => !(it.description || "").startsWith("Previous Balance · INV-"));
                                return realItems.length > 0 ? ` · ${realItems.length} item(s)` : "";
                              })()}
                            </p>
                            <div className="flex flex-wrap gap-3 text-xs">
                              <span className="text-white font-semibold">
                                Purchase: <span className="text-amber-400">{formatRs(getActualAmount(item.data))}</span>
                              </span>
                              <span className="text-white font-semibold">
                                Paid: <span className={invoicePaid > 0 ? "text-green-400" : "text-gray-500"}>
                                {invoicePaid > 0 ? formatRs(invoicePaid) : "No payment yet"}
                                </span>
                              </span>
                              <span className="text-white font-semibold">
                              Balance: <span style={{ color: invoiceBalance > 0 ? "#f87171" : "#34d399" }}>
                                  {(() => {
                                  return invoiceBalance > 0 ? formatRs(invoiceBalance) : "Cleared ✓";
                                  })()}
                                </span>
                              </span>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="flex items-center gap-2 mb-1">
                              <p className="text-white text-sm font-bold">
                                {item.data.type === "purchase"
                                  ? "🛍️ Additional Purchase"
                                  : item.data.type === "return"
                                    ? "↩️ Goods Return"
                                    : Number(item.data.creditApplied) > 0 && !(Number(item.data.paid) > 0)
                                      ? "💳 Customer Credit Applied"
                                      : Number(item.data.creditAmount) > 0
                                        ? "💰 Payment · Credit Added"
                                        : "💰 Payment Received"}
                              </p>
                            </div>
                            <p className="text-gray-400 text-xs mb-2">
                              📅 {formatDate(item.date)}
                              {(() => {
                                const linkedInvoice = invoices.find(invoice => invoice.id === item.data.invoiceId);
                                const invoiceNumber = linkedInvoice?.invoiceNumber || item.data.invoiceNumber;
                                return invoiceNumber ? ` · Ref: ${invoiceNumber}` : "";
                              })()}
                            </p>
                            {item.data.type === "purchase" ? (
                              <div className="flex flex-wrap gap-3 text-xs">
                                <span className="text-white font-semibold">
                                  Purchased: <span className="text-amber-400">{formatRs(item.data.purchaseAmount)}</span>
                                </span>
                                {Number(item.data.creditApplied) > 0 && (
                                  <span className="text-white font-semibold">
                                    Credit applied: <span className="text-emerald-400">{formatRs(item.data.creditApplied)}</span>
                                  </span>
                                )}
                                <span className="text-white font-semibold">
                                  New Balance: <span style={{ color: Number(item.data.historyBalance ?? item.data.balance) > 0 ? "#f87171" : "#34d399" }}>
                                    {formatRs(item.data.historyBalance ?? item.data.balance)}
                                  </span>
                                </span>
                                {item.data.items?.length > 0 && (
                                  <span className="text-gray-400">
                                    Items: <span className="text-white">{item.data.items.map(it => `${it.description} x${it.qty}`).join(", ")}</span>
                                  </span>
                                )}
                              </div>
                            ) : item.data.type === "return" ? (
                              <div className="flex flex-wrap gap-3 text-xs">
                                <span className="text-white font-semibold">
                                  Item: <span className="text-red-400">{item.data.description}</span>
                                </span>
                                <span className="text-white font-semibold">
                                  Qty: <span className="text-red-400">{item.data.qty}</span>
                                </span>
                                <span className="text-white font-semibold">
                                  Returned: <span className="text-red-400">- {formatRs(item.data.returnAmount)}</span>
                                </span>
                                <span className="text-white font-semibold">
                                  New Balance: <span style={{ color: (() => { const computed = item.data.invoiceId && returnRunningBalances[item.data.invoiceId]?.[item.data.id]; const bal = computed != null ? computed : (item.data.historyBalance ?? item.data.balance); return Number(bal) > 0 ? "#f87171" : "#34d399"; })() }}>
                                    {(() => {
                                      const computed = item.data.invoiceId && returnRunningBalances[item.data.invoiceId]?.[item.data.id];
                                      const bal = computed != null ? computed : (item.data.historyBalance ?? item.data.balance);
                                      return Number(bal) > 0 ? formatRs(bal) : "Cleared ✓";
                                    })()}
                                  </span>
                                </span>
                              </div>
                            ) : (
                              <div className="flex flex-wrap gap-3 text-xs">
                                <span className="text-white font-semibold">
                                  Paid: <span className="text-green-400">{formatRs(item.data.paid ?? item.data.amount)}</span>
                                </span>
                                {Number(item.data.creditAmount) > 0 && (
                                  <span className="text-white font-semibold">
                                    Credit added: <span className="text-emerald-400">{formatRs(item.data.creditAmount)}</span>
                                  </span>
                                )}
                                {Number(item.data.creditApplied) > 0 && (
                                  <span className="text-white font-semibold">
                                    Credit applied: <span className="text-emerald-400">{formatRs(item.data.creditApplied)}</span>
                                  </span>
                                )}
                                <span className="text-white font-semibold">
                                  Balance After: <span style={{ color: Number(item.data.historyBalance ?? item.data.balance) > 0 ? "#f87171" : "#34d399" }}>
                                    {(() => {
                                      const bal = item.data.historyBalance ?? item.data.balance;
                                      return bal != null
                                        ? (Number(bal) > 0 ? formatRs(bal) : "Cleared ✓")
                                        : "—";
                                    })()}
                                  </span>
                                </span>
                                {item.data.method && (
                                  <span className="text-gray-400">
                                    via <span className="text-white capitalize">{item.data.method}</span>
                                  </span>
                                )}
                                {item.data.payerName && (
                                  <span className="text-gray-400">
                                    From: <span className="text-white">{item.data.payerName}</span>
                                  </span>
                                )}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
                );
              })}
            </div>
          )}
        </div>
        
        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/10 flex items-center justify-between">
          <p className="text-gray-500 text-xs">
            Generated on {new Date().toLocaleDateString("en-PK", { day: "2-digit", month: "long", year: "numeric" })}
          </p>
          <button onClick={onClose}
            className="px-6 py-2 rounded-lg text-sm font-semibold transition-all hover:scale-105"
            style={{ background: "rgba(139,92,246,0.15)", border: "1px solid rgba(139,92,246,0.3)", color: "#a78bfa" }}>
            Close
          </button>
        </div>
      </div>
      
      {/* PDF Export Modal */}
      {showPDF && (
        <CustomerHistoryPDFModal
          customer={customer}
          invoices={invoices}
          payments={payments}
          timeline={timeline}
          userDoc={userDoc}
          onClose={() => setShowPDF(false)}
        />
      )}
      
      <style jsx>{`
        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes scaleIn {
          from { transform: scale(0.95); opacity: 0; }
          to { transform: scale(1); opacity: 1; }
        }
        .animate-fadeIn {
          animation: fadeIn 0.3s ease-out;
        }
        .animate-scaleIn {
          animation: scaleIn 0.3s ease-out;
        }
        
        @media print {
          @page {
            margin: 1cm;
          }
          body * {
            visibility: hidden;
          }
          .print\\:block {
            visibility: visible !important;
            position: absolute;
            left: 0;
            top: 0;
          }
        }
      `}</style>
    </div>
  );
}

// ── Main CustomersView ────────────────────────────────────────────────────────
export default function CustomersView({ uid, customers, invoices, loading, products, userDoc, staffContext = null }) {
  // ═══════════════════════════════════════════════════════════════════════════
  // ★ STAFF PERMISSIONS HELPER FUNCTIONS
  // ═══════════════════════════════════════════════════════════════════════════
  const isStaff = !!staffContext;
  const staffPerms = isStaff ? (staffContext?.staffDoc?.permissions?.customers || {}) : null;
  
  // Check if staff can view a customer
  const canViewCustomer = (customer) => {
    if (!isStaff) return true; // Admin can view all
    if (staffPerms?.view === "all") return true;
    if (staffPerms?.view === "own") {
      // Only show customers created by this staff member
      if (!customer.createdBy) return false; // Old customers without createdBy → hide from staff
      return customer.createdBy === staffContext?.staffDoc?.uid;
    }
    return false; // No view permission
  };
  
  // Check permissions
  const canCreate = !isStaff || (staffPerms?.create === true || staffPerms?.create === "true");
  const canEdit   = !isStaff || (staffPerms?.edit === true || staffPerms?.edit === "true");
  const canDelete = !isStaff || (staffPerms?.delete === true || staffPerms?.delete === "true");
  
  const router       = useRouter();
  const searchParams = useSearchParams();

  const [showModal,    setShowModal]    = useState(false);
  const [editTarget,   setEditTarget]   = useState(null);
  const [saving,       setSaving]       = useState(false);
  const [deleteConf,   setDeleteConf]   = useState(null);
  const [search,       setSearch]       = useState("");
  const [detailCust,   setDetailCust]   = useState(null);
  const [statusFilter, setStatusFilter] = useState("All");
  // map: customerId → { balance, invoiceCount } — from subcollection (same as CustomerDetail)
  const [customerBalances, setCustomerBalances] = useState({});
  // ── Monthly usage tracking ──────────────────────────────────────────────────
  const [monthlyCustomerCount, setMonthlyCustomerCount] = useState(null);
  const [customersLimitVal,    setCustomersLimitVal]    = useState(null);
  
  // Sweet Alert State
  const [alert, setAlert] = useState({ show: false, type: "", title: "", message: "" });
  
  // Email Confirmation Dialog State
  const [emailConfirm, setEmailConfirm] = useState({ show: false, invoice: null, isUpdate: false, documentType: "invoice" });

  // ── Real-time balance per customer from subcollection (same source as CustomerDetail) ──
  useEffect(() => {
    if (!uid || customers.length === 0) return;

    const unsubs = customers.map(c => {
      let custInvs = [];
      let custPays = [];

      function recalc() {
        const balance = custInvs.reduce((s, inv) => {
          return s + getInvoiceBalance(inv, custPays, getVarMult);
        }, 0);
        setCustomerBalances(prev => ({ ...prev, [c.id]: { balance, invoiceCount: custInvs.length } }));
      }

      const unsubInv = onSnapshot(
        collection(db, "users", uid, "customers", c.id, "invoices"),
        (snap) => {
          custInvs = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(i => !i.deleted);
          recalc();
        }
      );

      const unsubPay = onSnapshot(
        query(collection(db, "users", uid, "payments"), where("customerId", "==", c.id)),
        (snap) => {
          custPays = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          recalc();
        }
      );

      return () => { unsubInv(); unsubPay(); };
    });

    return () => unsubs.forEach(u => u());
  }, [uid, customers]);

  // ── Monthly customer usage ──────────────────────────────────────────────────
  useEffect(() => {
    if (!uid) return;
    const plan = userDoc?.plan || "starter";
    loadPlansFromFirestore().then(fsPlans => {
      const limits = getLimits(plan, fsPlans);
      const effective = getEffectiveLimit(
        limits.customersPerMonth ?? null,
        "customersPerMonth",
        userDoc?.extraLimits,
        userDoc?.extraLimitsExpiresAt
      );
      setCustomersLimitVal(effective);
    });
    import("@/lib/planLimits").then(({ countThisMonth }) => {
      import("firebase/firestore").then(({ collection: col }) => {
        import("@/lib/firebase").then(({ db: fdb }) => {
          countThisMonth(col(fdb, "users", uid, "customers"), userDoc?.activeFrom)
            .then(c => setMonthlyCustomerCount(c));
        });
      });
    });
  }, [uid, userDoc?.plan, userDoc?.extraLimits, userDoc?.extraLimitsExpiresAt]);

  // ── Restore detailCust from URL on load / refresh ──────────────────────────
  useEffect(() => {
    const cid = searchParams.get("customerId");
    if (cid && customers.length > 0) {
      const found = customers.find(c => c.id === cid);
      if (found) setDetailCust(found);
    }
  }, [searchParams, customers]);

  // ── Sync URL when detailCust changes ──────────────────────────────────────
  function openCustomer(c) {
    const params = new URLSearchParams(window.location.search);
    params.set("customerId", c.id);
    router.push(`${window.location.pathname}?${params.toString()}`, { scroll: false });
    setDetailCust(c);
  }

  function closeCustomer() {
    const params = new URLSearchParams(window.location.search);
    params.delete("customerId");
    router.push(`${window.location.pathname}?${params.toString()}`, { scroll: false });
    setDetailCust(null);
  }

  // sync detailCust when customers list updates (e.g. after edit)
  useEffect(() => {
    if (detailCust) {
      const updated = customers.find(c => c.id === detailCust.id);
      if (updated) setDetailCust(updated);
    }
  }, [customers]);

  async function handleSave(form) {
    if (!uid || saving) return;
    setSaving(true);
    try {
      if (editTarget) {
        await updateDoc(doc(db, "users", uid, "customers", editTarget.id), {
          name: form.name, shopName: form.shopName || "",
          phone: form.phone, email: form.email || "",
          address: form.address || "", city: form.city || "",
          notes: form.notes || "", updatedAt: serverTimestamp(),
        });
        
        // Show update success alert
        setAlert({
          show: true,
          type: "success",
          title: "Customer Updated! ✓",
          message: `${form.name}'s information has been updated successfully.`,
        });
      } else {
        // ── Monthly customer limit check ────────────────────────────────────
        const plan        = userDoc?.plan || "starter";
        const fsPlans     = await loadPlansFromFirestore();
        const limits      = getLimits(plan, fsPlans);
        if (limits.customersPerMonth !== null) {
          const { allowed, current, limit } = await checkMonthlyLimit(
            collection(db, "users", uid, "customers"),
            limits.customersPerMonth,
            userDoc?.activeFrom,
            userDoc?.extraLimits?.customersPerMonth,
            userDoc?.extraLimitsExpiresAt
          );
          if (!allowed) {
            setAlert({
              show: true, type: "error",
              title: "Monthly Limit Reached 🚫",
              message: `Aapne is mahine ${current} customers add kar liye hain. ${plan.charAt(0).toUpperCase()+plan.slice(1)} plan ki limit ${limit}/month hai. Aglay mahine phir add kar sakte hain ya plan upgrade karein.`,
            });
            setSaving(false);
            return;
          }
        }
        const customerNumber = await getNextCustomerNumber();
        await addDoc(collection(db, "users", uid, "customers"), {
          name: form.name, shopName: form.shopName || "",
          phone: form.phone, email: form.email || "",
          address: form.address || "", city: form.city || "",
          notes: form.notes || "", status: "active",
          customerNumber,
          createdBy:       isStaff ? staffContext.staffDoc.uid : (userDoc?.uid || uid),
          createdByName:   isStaff ? staffContext.staffDoc.name : (userDoc?.name || "Admin"),
          createdByRole:   isStaff ? (staffContext.staffDoc.role || "Staff") : "admin",
          createdAt: serverTimestamp(),
        });
        
        // Show create success alert
        setAlert({
          show: true,
          type: "success",
          title: "Customer Added! 👥",
          message: `${form.name} has been added to your customer list successfully.`,
        });
      }
      setShowModal(false); setEditTarget(null);
    } catch (err) { 
      setAlert({
        show: true,
        type: "error",
        title: "Failed to Save Customer",
        message: err.message || "Something went wrong. Please try again.",
      });
    }
    setSaving(false);
  }

  async function handleDelete(id) {
    try {
      // Soft delete: customer + all their invoices + payments
      const deletedAt = serverTimestamp();

      // 1. Soft delete all invoices in customer subcollection
      const subInvSnap = await getDocs(
        collection(db, "users", uid, "customers", id, "invoices")
      );
      await Promise.all(subInvSnap.docs.map(d =>
        updateDoc(d.ref, { deleted: true, deletedAt })
      ));

      // 2. Soft delete matching global invoices
      const globalInvSnap = await getDocs(
        query(collection(db, "users", uid, "invoices"), where("customerId", "==", id))
      );
      await Promise.all(globalInvSnap.docs.map(d =>
        updateDoc(d.ref, { deleted: true, deletedAt })
      ));

      // 3. Soft delete matching payments
      const paySnap = await getDocs(
        query(collection(db, "users", uid, "payments"), where("customerId", "==", id))
      );
      await Promise.all(paySnap.docs.map(d =>
        updateDoc(d.ref, { deleted: true, deletedAt })
      ));

      // 4. Soft delete the customer doc itself
      await updateDoc(doc(db, "users", uid, "customers", id), {
        deleted: true, deletedAt,
      });

      if (detailCust?.id === id) closeCustomer();

      setAlert({
        show: true,
        type: "success",
        title: "Customer Deleted! 🗑️",
        message: "Customer moved to trash. You can restore them from the Trash section.",
      });
    } catch (err) {
      setAlert({
        show: true,
        type: "error",
        title: "Failed to Delete Customer",
        message: err.message || "Something went wrong. Please try again.",
      });
    }
    setDeleteConf(null);
  }

  // ★ Filter customers by staff permission before calculating stats
  const permissionFilteredCustomers = customers.filter(c => canViewCustomer(c));

  // stats — sirf existing AND permission-filtered customers ki invoices
  const existingCustomerIds = new Set(permissionFilteredCustomers.map(c => c.id));
  const custLinkedInvoices = invoices.filter(i => i.customerId && existingCustomerIds.has(i.customerId) && !i.deleted);
  const activeCount  = permissionFilteredCustomers.filter(c => c.status !== "inactive").length;
  const totalRevenue = custLinkedInvoices.filter(i => i.status === "Paid").reduce((s, i) => s + (Number(i.amount) || 0), 0);
  const totalPaid    = custLinkedInvoices.reduce((s, i) => s + (Number(i.amountPaid) || 0), 0);

  // totalBalance = sum of customerBalances for permission-filtered customers only
  const totalBalance = Object.entries(customerBalances)
    .filter(([custId]) => existingCustomerIds.has(custId))
    .reduce((s, [, b]) => s + (b.balance || 0), 0);

  const filtered = permissionFilteredCustomers.filter(c => {
    const matchStatus = statusFilter === "All" || c.status === statusFilter || (!c.status && statusFilter === "active");
    const q = search.toLowerCase();
    return matchStatus && (!q ||
      (c.name || "").toLowerCase().includes(q) ||
      (c.shopName || "").toLowerCase().includes(q) ||
      (c.phone || "").includes(q) ||
      (c.city || "").toLowerCase().includes(q));
  });

  const cardS = { background: "rgba(255,255,255,0.025)", border: "1px solid rgba(255,255,255,0.07)" };

  // ── Professional Loader ───────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="relative">
          <div className="w-20 h-20 rounded-full border-4 border-t-amber-500 border-r-purple-500 border-b-blue-500 border-l-pink-500 animate-spin" />
          <div className="absolute inset-0 flex items-center justify-center text-3xl animate-pulse">👥</div>
        </div>
      </div>
    );
  }

  // detail view
  if (detailCust) {
    return (
      <>
        <CustomerDetail
          customer={detailCust} uid={uid}
          products={products || []} userDoc={userDoc}
          onBack={() => closeCustomer()}
          onEdit={() => { setEditTarget(detailCust); setShowModal(true); }}
          onDelete={() => setDeleteConf(detailCust.id)}
          onEmailConfirm={(conf) => setEmailConfirm(conf)}
        />
        {showModal && (
          <CustomerModal
            initial={{ name: editTarget.name, shopName: editTarget.shopName || "",
              phone: editTarget.phone || "", email: editTarget.email || "",
              address: editTarget.address || "", city: editTarget.city || "", notes: editTarget.notes || "" }}
            onClose={() => { setShowModal(false); setEditTarget(null); }}
            onSave={handleSave} saving={saving} />
        )}
        {deleteConf && (
          <DeleteConfirm name={customers.find(c => c.id === deleteConf)?.name}
            onConfirm={() => handleDelete(deleteConf)} onCancel={() => setDeleteConf(null)} />
        )}

        {/* ── SweetAlert for invoice/email results (CustomersView level) ── */}
        <SweetAlert
          show={alert.show}
          type={alert.type}
          title={alert.title}
          message={alert.message}
          onClose={() => setAlert({ ...alert, show: false })}
        />

        {/* ── Email / WhatsApp Confirmation Dialog ── */}
        <EmailConfirmationDialog
          show={emailConfirm.show}
          recipientEmail={emailConfirm.invoice?.email}
          recipientPhone={emailConfirm.invoice?.phone}
          invoice={emailConfirm.invoice}
          userDoc={userDoc}
          isUpdate={emailConfirm.isUpdate}
          documentType={emailConfirm.documentType}
          getInvoiceImageFn={emailConfirm.invoice ? async () => {
            const { generateInvoiceImageBase64 } = await import("@/lib/emailUtils");
            const invPayments = await fetchInvoicePayments(db, uid, emailConfirm.invoice.id);
            return generateInvoiceImageBase64(emailConfirm.invoice, userDoc, invPayments);
          } : undefined}
          onConfirm={async () => {
            if (emailConfirm.invoice) {
              try {
                const invPayments = await fetchInvoicePayments(db, uid, emailConfirm.invoice.id);
                const pdfBase64 = await generateInvoicePdfBase64(emailConfirm.invoice, userDoc, invPayments);
                const result    = await sendInvoiceEmail(emailConfirm.invoice, userDoc, pdfBase64, uid, emailConfirm.isUpdate, invPayments);
                if (result.success) {
                  const docType = emailConfirm.isUpdate ? "Updated" : "Created";
                  const docTypeText = emailConfirm.documentType === "return" ? "Return Recorded" : `Invoice ${docType}`;
                  setAlert({
                    show: true, type: "success",
                    title: `${docTypeText} & Emailed! ${emailConfirm.documentType === "return" ? "↩️📧" : "🧾📧"}`,
                    message: `${emailConfirm.documentType === "return" ? "Return" : "Invoice"} emailed to ${emailConfirm.invoice.email}.`,
                  });
                } else {
                  setAlert({ show: true, type: "warning", title: `Saved ✓ (Email Failed)`, message: `Saved successfully, but email could not be sent: ${result.error}` });
                }
              } catch (e) {
                setAlert({ show: true, type: "error", title: "Email Failed", message: "An error occurred while sending the email." });
              }
            }
            setEmailConfirm({ show: false, invoice: null, isUpdate: false, documentType: "invoice" });
          }}
          onCancel={(reason) => {
            const docType = emailConfirm.isUpdate ? "Updated" : "Created";
            const docTypeText = emailConfirm.documentType === "return" ? "Return Recorded" : `Invoice ${docType}`;
            if (reason === "whatsapp") {
              setAlert({ show: true, type: "success", title: `${docTypeText}! 💬`, message: `Saved successfully. WhatsApp khul gaya — message bhej dein.` });
            } else if (reason === "both") {
              setAlert({ show: true, type: "success", title: `${docTypeText}! 📧💬`, message: `Email bhej di gayi aur WhatsApp khul gaya.` });
            } else {
              setAlert({ show: true, type: "success", title: `${docTypeText}! ${emailConfirm.documentType === "return" ? "↩️" : "🧾"}`, message: `${emailConfirm.documentType === "return" ? "Return" : "Invoice"} ${docType.toLowerCase()} ho gayi. Koi notification nahi bheja.` });
            }
            setEmailConfirm({ show: false, invoice: null, isUpdate: false, documentType: "invoice" });
          }}
        />
      </>
    );
  }

  return (
    <div className="flex flex-col gap-5 w-full">
      {/* Sweet Alert */}
      <SweetAlert
        show={alert.show}
        type={alert.type}
        title={alert.title}
        message={alert.message}
        onClose={() => setAlert({ ...alert, show: false })}
      />
      
      {/* Professional Header */}
      <div className="relative overflow-hidden rounded-xl p-6" style={{ background: "linear-gradient(135deg, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0.02) 100%)", border: "1px solid rgba(255,255,255,0.1)", backdropFilter: "blur(12px)" }}>
        <div className="absolute inset-0 bg-gradient-to-r from-orange-500/5 via-pink-500/5 to-purple-500/5 animate-gradient-x" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold mb-1 bg-gradient-to-r from-amber-400 via-pink-500 to-purple-500 bg-clip-text text-transparent">
              Customer Management
            </h2>
            <p className="text-gray-400 text-xs">Manage your customer base and relationships</p>
          </div>
          
          {/* ★ Only show Add Customer button if staff has permission */}
          {canCreate && (
            <button onClick={() => { setEditTarget(null); setShowModal(true); }}
              className="group relative px-5 py-2.5 rounded-lg font-semibold text-sm transition-all duration-300 hover:scale-105 overflow-hidden shadow-lg">
              <div className="absolute inset-0 bg-gradient-to-r from-amber-500 to-orange-600 transition-transform group-hover:scale-105" />
              <div className="absolute inset-0 bg-gradient-to-r from-pink-500 to-purple-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
              <span className="relative z-10 flex items-center gap-2 text-black font-bold">
                <span className="text-base group-hover:rotate-90 transition-transform duration-300">+</span>
                Add Customer
              </span>
            </button>
          )}
          
          {/* ★ Show message if staff doesn't have create permission */}
          {!canCreate && (
            <div className="flex items-center gap-2 px-4 py-2 rounded-lg"
              style={{ background: "rgba(251,191,36,0.1)", border: "1px solid rgba(251,191,36,0.25)" }}>
              <span className="text-lg">🔒</span>
              <span className="text-amber-400 text-xs font-semibold">No create permission</span>
            </div>
          )}
        </div>
      </div>

      {/* Professional Stats */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
          {[
            { label: "Total Customers", value: permissionFilteredCustomers.length, icon: "👥", color: "from-orange-500 to-amber-600" },
            { label: "Active Customers", value: activeCount, icon: "✅", color: "from-pink-500 to-purple-600" },
            { label: "Total Revenue", value: formatRs(totalRevenue), icon: "💰", color: "from-amber-500 to-orange-600" },
            { label: "Total Paid", value: formatRs(totalPaid), icon: "💵", color: "from-green-500 to-emerald-600" },
            { label: "Balance Due", value: formatRs(totalBalance), icon: "⏳", color: totalBalance > 0 ? "from-rose-500 to-red-600" : "from-green-500 to-emerald-600" },
          ].map((stat, i) => (
            <div key={i} 
              className="group relative rounded-lg p-4 overflow-hidden transition-all duration-300 hover:scale-[1.02] hover:-translate-y-1 cursor-pointer"
              style={{ background: "linear-gradient(135deg, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0.02) 100%)", border: "1px solid rgba(255,255,255,0.1)", backdropFilter: "blur(12px)" }}>
              <div className={`absolute inset-0 bg-gradient-to-br ${stat.color} opacity-5 group-hover:opacity-10 transition-opacity duration-300`} />
              <div className="relative z-10">
                <div className="flex items-start justify-between mb-3">
                  <div className="text-2xl font-bold group-hover:scale-110 transition-all duration-300">
                    {stat.icon}
                  </div>
                  <div className={`px-2 py-0.5 rounded-md text-[10px] font-semibold bg-gradient-to-r ${stat.color} text-white`}>
                    Live
                  </div>
                </div>
                <p className="text-gray-300 text-[10px] font-semibold uppercase tracking-wide mb-1">{stat.label}</p>
                <p className="text-white font-bold text-2xl">{typeof stat.value === 'number' ? stat.value : stat.value}</p>
              </div>
              <div className={`absolute bottom-0 left-0 right-0 h-1 bg-gradient-to-r ${stat.color} opacity-50`} />
            </div>
          ))}
        </div>

      {/* Monthly Customers Usage Bar */}
      {(() => {
        const limit = customersLimitVal;
        if (limit === null || monthlyCustomerCount === null) return null;
        const used   = monthlyCustomerCount;
        const pct    = Math.min(100, Math.round((used / limit) * 100));
        const left   = limit - used;
        const isWarn = pct >= 80;
        const isFull = pct >= 100;
        return (
          <div className="rounded-xl px-4 py-3 flex items-center gap-4"
            style={{
              background: isFull ? "rgba(239,68,68,0.08)" : isWarn ? "rgba(251,191,36,0.08)" : "rgba(37,99,235,0.06)",
              border: `1px solid ${isFull ? "rgba(239,68,68,0.3)" : isWarn ? "rgba(251,191,36,0.3)" : "rgba(37,99,235,0.2)"}`,
            }}>
            <span className="text-xl flex-shrink-0">{isFull ? "🚫" : isWarn ? "⚠️" : "👥"}</span>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between mb-1">
                <p className="text-xs font-semibold" style={{ color: isFull ? "#f87171" : isWarn ? "#fbbf24" : "#93c5fd" }}>
                  {isFull ? "Monthly customer limit reached!" : `This month: ${used} / ${limit} customers added`}
                </p>
                <span className="text-xs font-bold" style={{ color: isFull ? "#f87171" : isWarn ? "#fbbf24" : "#60a5fa" }}>
                  {isFull ? "0 left" : `${left} left`}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full" style={{ background: "rgba(255,255,255,0.06)" }}>
                <div className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${pct}%`,
                    background: isFull ? "#ef4444" : isWarn ? "linear-gradient(90deg,#fbbf24,#f97316)" : "linear-gradient(90deg,#2563eb,#60a5fa)",
                  }} />
              </div>
            </div>
          </div>
        );
      })()}

      {/* Search & Filter */}
      <div className="flex flex-col lg:flex-row gap-3">
        <div className="flex-1 relative group">
          <div className="absolute inset-0 bg-gradient-to-r from-orange-500 to-pink-500 rounded-lg opacity-0 group-hover:opacity-10 blur-xl transition-opacity duration-300" />
          <input
            type="text"
            placeholder="🔍 Search by name, shop, phone, city..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="relative w-full px-4 py-2.5 pl-10 rounded-lg text-sm text-white outline-none transition-all duration-300"
            style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)" }}
          />
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-base">🔍</span>
        </div>

        <div className="flex flex-wrap gap-2">
          {[
            { id: "All", label: "All", icon: "📋", count: permissionFilteredCustomers.length },
            { id: "active", label: "Active", icon: "✅", count: activeCount },
            { id: "inactive", label: "Inactive", icon: "❌", count: permissionFilteredCustomers.length - activeCount },
          ].map(f => (
            <button
              key={f.id}
              onClick={() => setStatusFilter(f.id)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-all duration-300 ${
                statusFilter === f.id ? "scale-105 shadow-lg" : "hover:scale-105"
              }`}
              style={{
                background: statusFilter === f.id 
                  ? "linear-gradient(135deg, #F59E0B, #D97706)"
                  : "rgba(255,255,255,0.05)",
                border: `1px solid ${statusFilter === f.id ? "#F59E0B" : "rgba(255,255,255,0.1)"}`,
                color: statusFilter === f.id ? "#000" : "#9ca3af",
              }}>
              <span className="text-sm font-bold">{f.icon}</span>
              {f.label} ({f.count})
            </button>
          ))}
        </div>
      </div>

      {/* Customers Grid */}
      {filtered.length === 0 ? (
        <div className="rounded-xl p-16 text-center relative overflow-hidden" style={{ background: "linear-gradient(135deg, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0.02) 100%)", border: "1px solid rgba(255,255,255,0.1)", backdropFilter: "blur(12px)" }}>
          <div className="absolute inset-0 bg-gradient-to-br from-purple-500/5 via-pink-500/5 to-blue-500/5" />
          <div className="relative z-10">
            <div className="text-4xl mb-4 font-bold">{search ? "🔍" : "👥"}</div>
            <h3 className="text-white font-bold text-xl mb-2">
              {search ? "No matches found" : "No customers yet"}
            </h3>
            <p className="text-gray-400 text-sm mb-6 max-w-md mx-auto">
              {search 
                ? `No customers match "${search}"`
                : "Start by adding your first customer"
              }
            </p>
            {!search && (
              <button onClick={() => setShowModal(true)}
                className="px-6 py-3 rounded-lg text-sm font-semibold transition-all duration-300 hover:scale-105 shadow-lg"
                style={{ background: "linear-gradient(135deg, #F59E0B, #D97706)", color: "#000" }}>
                + Create First Customer
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filtered.map((c, idx) => {
            // Use subcollection-based balance — exact same source as CustomerDetail
            const balData = customerBalances[c.id];
            const custBal = balData?.balance ?? 0;
            const custInvLen = balData?.invoiceCount ?? 0;
            return (
              <div key={c.id}
                onClick={() => openCustomer(c)}
                className="customer-card group relative rounded-lg overflow-hidden transition-all duration-300 hover:scale-[1.02] hover:-translate-y-1 cursor-pointer"
                style={{ 
                  background: "linear-gradient(135deg, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0.02) 100%)", 
                  border: "1px solid rgba(255,255,255,0.1)", 
                  backdropFilter: "blur(12px)",
                  animationDelay: `${idx * 0.05}s`,
                }}>
                
                {/* Gradient Overlay */}
                <div className="absolute inset-0 bg-gradient-to-br from-orange-500/5 via-pink-500/5 to-purple-500/5 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                
                {/* Status Badge */}
                <div className="absolute top-3 right-3 z-20">
                  <div className={`px-2 py-1 rounded-md text-[10px] font-semibold backdrop-blur-lg transition-all duration-300 group-hover:scale-110 ${
                    c.status === "inactive" 
                      ? "bg-red-500/20 text-red-300 border border-red-400/40" 
                      : "bg-green-500/20 text-green-300 border border-green-400/40"
                  }`}>
                    {c.status === "inactive" ? "Inactive" : "Active"}
                  </div>
                </div>

                {/* Avatar */}
                <div className="relative p-4 pb-0">
                  <div className="w-16 h-16 mx-auto rounded-2xl flex items-center justify-center text-xl font-black text-white mb-3 transition-transform duration-300 group-hover:scale-110"
                    style={{ background: avatarColor(c.id), boxShadow: "0 8px 24px rgba(0,0,0,0.3)" }}>
                    {initials(c.name)}
                  </div>
                </div>

                {/* Content */}
                <div className="relative p-4 pt-2 space-y-2.5">
                  
                  {/* Name & Shop */}
                  <div className="text-center">
                    <h3 className="text-white font-bold text-base line-clamp-1 group-hover:text-amber-400 transition-colors">
                      {c.name}
                    </h3>
                    {/* Customer Number & Badge - centered and stacked if needed */}
                    <div className="flex flex-col items-center gap-1 mt-1">
                      {c.customerNumber && (
                        <p className="text-[10px] font-semibold" style={{ color: "#60A5FA" }}>{c.customerNumber}</p>
                      )}
                      {/* Staff Created By Badge */}
                      {c.createdByRole && c.createdByRole !== "admin" && c.createdByName && (
                        <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-md whitespace-nowrap" 
                          style={{ background: "rgba(168,85,247,0.12)", border: "1px solid rgba(168,85,247,0.25)", color: "#c084fc" }}>
                          👨‍💼 {c.createdByRole} ({c.createdByName})
                        </span>
                      )}
                    </div>
                    {c.shopName && (
                      <p className="text-amber-400 text-sm font-semibold line-clamp-1 mt-1">{c.shopName}</p>
                    )}
                  </div>

                  {/* Contact Info */}
                  <div className="flex flex-col gap-1 text-center">
                    {c.phone && <p className="text-gray-300 text-xs">📞 {c.phone}</p>}
                    {c.city && <p className="text-gray-300 text-xs">📍 {c.city}</p>}
                  </div>

                  {/* Stats */}
                  <div className="flex items-center justify-between pt-3 border-t border-white/5">
                    <div className="text-left">
                      <p className="text-[10px] text-gray-300 uppercase font-semibold tracking-wide">Invoices</p>
                      <p className="text-white font-bold text-sm">{custInvLen}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-[10px] text-gray-300 uppercase font-semibold tracking-wide">Balance</p>
                      {custBal > 0 ? (
                        <p className="text-rose-400 font-bold text-sm">{formatRs(custBal).replace('Rs. ', '₨')}</p>
                      ) : custInvLen > 0 ? (
                        <p className="text-emerald-400 font-bold text-sm">Cleared ✓</p>
                      ) : (
                        <p className="text-gray-600 font-bold text-sm">—</p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showModal && (
        <CustomerModal
          initial={editTarget ? { name: editTarget.name, shopName: editTarget.shopName || "",
            phone: editTarget.phone || "", email: editTarget.email || "",
            address: editTarget.address || "", city: editTarget.city || "", notes: editTarget.notes || "" } : null}
          onClose={() => { setShowModal(false); setEditTarget(null); }}
          onSave={handleSave} saving={saving} />
      )}
      {deleteConf && (
        <DeleteConfirm name={customers.find(c => c.id === deleteConf)?.name}
          onConfirm={() => handleDelete(deleteConf)} onCancel={() => setDeleteConf(null)} />
      )}

      {/* ── Email / WhatsApp Confirmation Dialog ── */}
      <EmailConfirmationDialog
        show={emailConfirm.show}
        recipientEmail={emailConfirm.invoice?.email}
        recipientPhone={emailConfirm.invoice?.phone}
        invoice={emailConfirm.invoice}
        userDoc={userDoc}
        isUpdate={emailConfirm.isUpdate}
        documentType={emailConfirm.documentType}
        getInvoiceImageFn={emailConfirm.invoice ? async () => {
          const { generateInvoiceImageBase64 } = await import("@/lib/emailUtils");
          const invPayments = await fetchInvoicePayments(db, uid, emailConfirm.invoice.id);
          return generateInvoiceImageBase64(emailConfirm.invoice, userDoc, invPayments);
        } : undefined}
        onConfirm={async () => {
          if (emailConfirm.invoice) {
            try {
              const invPayments = await fetchInvoicePayments(db, uid, emailConfirm.invoice.id);
              const pdfBase64 = await generateInvoicePdfBase64(emailConfirm.invoice, userDoc, invPayments);
              const result    = await sendInvoiceEmail(emailConfirm.invoice, userDoc, pdfBase64, uid, emailConfirm.isUpdate, invPayments);
              if (result.success) {
                const docType = emailConfirm.isUpdate ? "Updated" : "Created";
                const docTypeText = emailConfirm.documentType === "return" ? "Return Recorded" : `Invoice ${docType}`;
                setAlert({
                  show: true, type: "success",
                  title: `${docTypeText} & Emailed! ${emailConfirm.documentType === "return" ? "↩️📧" : "🧾📧"}`,
                  message: `${emailConfirm.documentType === "return" ? "Return" : "Invoice"} emailed to ${emailConfirm.invoice.email}.`,
                });
              } else {
                setAlert({ show: true, type: "warning", title: `Saved ✓ (Email Failed)`, message: `Saved successfully, but email could not be sent: ${result.error}` });
              }
            } catch (e) {
              setAlert({ show: true, type: "error", title: "Email Failed", message: "An error occurred while sending the email." });
            }
          }
          setEmailConfirm({ show: false, invoice: null, isUpdate: false, documentType: "invoice" });
        }}
        onCancel={(reason) => {
          const docType = emailConfirm.isUpdate ? "Updated" : "Created";
          const docTypeText = emailConfirm.documentType === "return" ? "Return Recorded" : `Invoice ${docType}`;
          if (reason === "whatsapp") {
            setAlert({ show: true, type: "success", title: `${docTypeText}! 💬`, message: `Saved successfully. WhatsApp khul gaya — message bhej dein.` });
          } else if (reason === "both") {
            setAlert({ show: true, type: "success", title: `${docTypeText}! 📧💬`, message: `Email bhej di gayi aur WhatsApp khul gaya.` });
          } else {
            setAlert({ show: true, type: "success", title: `${docTypeText}! ${emailConfirm.documentType === "return" ? "↩️" : "🧾"}`, message: `${emailConfirm.documentType === "return" ? "Return" : "Invoice"} ${docType.toLowerCase()} ho gayi. Koi notification nahi bheja.` });
          }
          setEmailConfirm({ show: false, invoice: null, isUpdate: false, documentType: "invoice" });
        }}
      />

      <style jsx global>{`
        @keyframes gradient-x {
          0%, 100% { background-position: 0% 50%; }
          50% { background-position: 100% 50%; }
        }
        .animate-gradient-x {
          background-size: 200% 200%;
          animation: gradient-x 5s ease infinite;
        }
        @keyframes fadeInUp {
          from {
            opacity: 0;
            transform: translateY(20px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
        .customer-card {
          animation: fadeInUp 0.4s ease-out both;
        }
      `}</style>
    </div>
  );
}
