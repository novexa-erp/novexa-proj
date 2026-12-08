"use client";
import { useState, useEffect, useRef } from "react";
import SweetAlert from "./SweetAlert";

// ── helpers ───────────────────────────────────────────────────────────────────
export function formatRs(n) {
  if (!n && n !== 0) return "Rs. 0";
  return "Rs. " + Number(n).toLocaleString("en-PK");
}

export const EMPTY_FORM = {
  logoDataUrl: "",
  customerName: "", address: "", phone: "", email: "",
  items: [{ description: "", qty: 1, unitPrice: "", productId: "", variantId: "", variantLabel: "", variantUnit: "", stock: "" }],
  discountType: "percent",
  discountValue: "",
  amountPaid: "",
  invoiceDate: new Date().toISOString().slice(0, 10),
  dueDate: "",
  earlyDiscountDays: "", earlyDiscountPercent: "",
  note: "",
};

export function calcTotals(form) {
  // Helper to identify previous balance carry-forward items
  // Check both "Previous Balance · " and "Previous Balance" patterns
  const isPrevBal = it => {
    const desc = (it.description || "").trim();
    // Check for exact match with middle dot, colon, or just "Previous Balance"
    return desc.startsWith("Previous Balance · INV-") || 
           desc.startsWith("Previous Balance · CUS-INV-") ||
           desc.startsWith("Previous Balance: INV-") ||
           desc.startsWith("Previous Balance: CUS-INV-") ||
           desc.startsWith("Previous Balance -");
  };
  
  const subtotal = form.items.reduce(
    (s, it) => {
      const varMult = it.variantLabel ? getVariantMultiplier(it.variantLabel, !!it.productId) : 1;
      return s + (Number(it.qty) || 0) * varMult * (Number(it.unitPrice) || 0);
    }, 0
  );
  const discount =
    form.discountType === "percent"
      ? subtotal * (Number(form.discountValue) || 0) / 100
      : Number(form.discountValue) || 0;
  const afterDiscount = Math.max(subtotal - discount, 0);
  const paid = Number(form.amountPaid) || 0;
  const balance = Math.max(afterDiscount - paid, 0);

  // actualBalance = balance excluding previous balance carry-forward items
  // This is used for payment collection — user only pays for their own products
  const actualSubtotal = form.items
    .filter(it => !isPrevBal(it))
    .reduce((s, it) => {
      const varMult = it.variantLabel ? getVariantMultiplier(it.variantLabel, !!it.productId) : 1;
      return s + (Number(it.qty) || 0) * varMult * (Number(it.unitPrice) || 0);
    }, 0);
  
  const actualDiscount = form.discountType === "percent"
    ? actualSubtotal * (Number(form.discountValue) || 0) / 100
    : Math.min(Number(form.discountValue) || 0, actualSubtotal);
  const actualAfterDiscount = Math.max(actualSubtotal - actualDiscount, 0);
  const actualBalance = Math.max(actualAfterDiscount - paid, 0);

  return { subtotal, discount, afterDiscount, paid, balance, actualBalance, actualAfterDiscount };
}

// ── shared input styles ───────────────────────────────────────────────────────
const base = {
  width: "100%", outline: "none",
  background: "rgba(255,255,255,0.04)",
  borderWidth: "1.5px",
  borderStyle: "solid",
  borderColor: "rgba(255,255,255,0.09)",
  borderRadius: 10, padding: "9px 13px",
  color: "#fff", fontSize: 13,
  transition: "border-color .2s, background .2s",
};
const focused = {
  background: "rgba(37,99,235,0.07)",
  borderWidth: "1.5px",
  borderStyle: "solid",
  borderColor: "rgba(37,99,235,0.5)",
  boxShadow: "0 0 0 3px rgba(37,99,235,0.08)",
};
const lbl = {
  display: "block", color: "#9ca3af", fontSize: 11,
  fontWeight: 700, textTransform: "uppercase",
  letterSpacing: "0.07em", marginBottom: 5,
};

function FInput({ label, req, children, cls }) {
  return (
    <div className={cls}>
      {label && (
        <label style={lbl}>
          {label}{req && <span style={{ color: "#f87171" }}> *</span>}
        </label>
      )}
      {children}
    </div>
  );
}

function StyledInput({ type = "text", placeholder, value, onChange, req, min, step, sx, autoComplete, disabled, inputMode }) {
  const [isFocused, setF] = useState(false);
  return (
    <input type={type} placeholder={placeholder} value={value} onChange={onChange}
      required={req} min={min} step={step} autoComplete={autoComplete || "off"}
      disabled={disabled}
      inputMode={inputMode}
      className="invoice-input"
      onFocus={() => setF(true)} onBlur={() => setF(false)}
      style={{
        ...base,
        ...(isFocused && !disabled ? focused : {}),
        ...sx,
        ...(disabled ? { opacity: 0.45, cursor: "not-allowed", pointerEvents: "none", userSelect: "none" } : {}),
      }} />
  );
}

function StyledSelect({ value, onChange, children }) {
  const [isFocused, setF] = useState(false);
  return (
    <select value={value} onChange={onChange}
      className="invoice-input"
      onFocus={() => setF(true)} onBlur={() => setF(false)}
      style={{ ...base, ...(isFocused ? focused : {}), cursor: "pointer" }}>
      {children}
    </select>
  );
}

function StyledTextarea({ placeholder, value, onChange, rows = 2 }) {
  const [isFocused, setF] = useState(false);
  return (
    <textarea placeholder={placeholder} value={value} onChange={onChange} rows={rows}
      className="invoice-input"
      onFocus={() => setF(true)} onBlur={() => setF(false)}
      style={{ ...base, ...(isFocused ? focused : {}), resize: "vertical" }} />
  );
}

// ── Location icon helper ──────────────────────────────────────────────────────
function getLocIcon(type) {
  if (type === "shop")      return "🏪";
  if (type === "warehouse") return "🏭";
  return "📍";
}

// ── Product picker modal ──────────────────────────────────────────────────────
function ProductPickerModal({ products, locations = [], onSelect, onClose }) {
  const [search, setSearch] = useState("");
  const filtered = products.filter(p =>
    (p.name || "").toLowerCase().includes(search.toLowerCase())
  );

  // Group by name so same-name products from different locations appear together
  const grouped = {};
  filtered.forEach(p => {
    const key = (p.name || "").toLowerCase().trim();
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(p);
  });

  const activeLocations = (locations || []).filter(l => !l.deleted);

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.8)", backdropFilter: "blur(4px)" }}>
      <div className="w-full max-w-md rounded-2xl flex flex-col"
        style={{ background: "#0d1117", border: "1px solid rgba(255,255,255,0.12)", maxHeight: "70vh" }}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.07]">
          <h3 className="text-white font-bold text-base">Select Product</h3>
          <button onClick={onClose} className="text-gray-500 hover:text-white text-lg">✕</button>
        </div>
        <div className="px-4 py-3 border-b border-white/[0.05]">
          <input type="search" placeholder="Search products..." value={search}
            onChange={e => setSearch(e.target.value)} autoFocus
            style={{ ...base, padding: "8px 12px" }} />
        </div>
        <div className="overflow-y-auto flex-1">
          {filtered.length === 0 ? (
            <p className="text-gray-500 text-sm text-center py-8">No products found.</p>
          ) : (
            Object.values(grouped).map(group => {
              // Multiple products with same name (different locations) — show all
              return group.map(p => {
                const hasVariants = p.variantType !== "none" && p.variants?.length > 0;
                const totalStock = hasVariants
                  ? p.variants.reduce((sum, v) => sum + (parseInt(v.stock) || 0), 0)
                  : (p.stock || 0);
                const loc = activeLocations.find(l => l.id === p.locationId);

                return (
                  <button key={p.id} type="button"
                    onClick={() => onSelect(p)}
                    className="w-full flex items-center justify-between px-5 py-3 text-left border-b border-white/[0.04] hover:bg-white/[0.03] transition-colors">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-white text-sm font-medium">
                          {p.name}
                        </p>
                        {hasVariants && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400 font-semibold">
                            {p.variants.length} variants
                          </span>
                        )}
                        {/* Location badge */}
                        {loc ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.25)", color: "#fbbf24" }}>
                            {getLocIcon(loc.type)} {loc.name}
                          </span>
                        ) : (
                          <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.25)", color: "#fbbf24" }}>
                            🏪 Shop
                          </span>
                        )}
                      </div>
                      <p className="text-gray-500 text-xs mt-0.5">
                        Stock: <span style={{ color: totalStock <= (Number(p.lowStockThreshold) || 10) ? "#fbbf24" : "#34d399" }}>
                          {totalStock}
                        </span>
                      </p>
                    </div>
                    <div className="text-right flex-shrink-0 ml-4">
                      <p className="text-amber-400 font-bold text-sm">
                        {hasVariants ? "Select →" : formatRs(p.price)}
                      </p>
                    </div>
                  </button>
                );
              });
            })
          )}
        </div>
      </div>
    </div>
  );
}

// ── Variant type config for inline use in invoice ────────────────────────────
const VARIANT_TYPES_INV = [
  { id: "none",   label: "No Variant",  icon: "📦", unit: "",   presets: [] },
  { id: "weight", label: "Weight (kg)", icon: "⚖️", unit: "kg", presets: ["0.25","0.5","0.75","1","2","5","10"] },
  { id: "volume", label: "Volume (L)",  icon: "🧴", unit: "L",  presets: ["0.25","0.5","0.75","1","2","5","10"] },
  { id: "length", label: "Length (m)",  icon: "📏", unit: "m",  presets: ["1","2","3","5","10"] },
  { id: "size",   label: "Size",        icon: "👕", unit: "",   presets: ["XS","S","M","L","XL","XXL"] },
  { id: "custom", label: "Custom",      icon: "⚙️", unit: "",   presets: [] },
];

// Helper: extract numeric multiplier from variantLabel (e.g. "0.5 kg" → 0.5, "XL" → 1)
// ONLY used for custom (non-inventory) variants where user enters price-per-unit
// and the label contains the quantity multiplier (e.g. "0.5 kg" at Rs.600/kg = Rs.300).
// For inventory product variants, price is already fixed — multiplier must be 1.
function getVariantMultiplier(variantLabel, hasProductId) {
  // If this item comes from inventory (productId set), price is fixed — never multiply
  if (hasProductId) return 1;
  if (!variantLabel) return 1;
  const num = parseFloat(variantLabel);
  return (!isNaN(num) && num > 0) ? num : 1;
}

// ── Item row with autocomplete + variant support ─────────────────────────────
function ItemRow({ item, idx, products, locations = [], allItems = [], onChange, onRemove, canRemove, onOpenPicker, onStockError }) {
  // Custom variant state for non-inventory items
  const [showVariantSetup, setShowVariantSetup] = useState(false);
  const [customVarType,    setCustomVarType]    = useState("none");
  const [customVarLabel,   setCustomVarLabel]   = useState("");
  const [customVarPrice,   setCustomVarPrice]   = useState("");
  // size_range two-step: track which size is selected before showing colors
  const [srSelectedSize,   setSrSelectedSize]   = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [showSug, setShowSug] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const rowRef = useRef(null);
  
  // Out-of-stock confirmation modal state
  const [showOutOfStockModal, setShowOutOfStockModal] = useState(false);
  const [pendingVariant, setPendingVariant] = useState(null);

  // Find selected product
  const selectedProduct = item.productId ? products.find(p => p.id === item.productId) : null;
  const hasVariants = selectedProduct && selectedProduct.variantType !== "none" && selectedProduct.variants?.length > 0;
  // Is this a size+color product? (variants have _sizeLabel field)
  const isSizeColor = hasVariants && selectedProduct.variantType === "size_range" && selectedProduct.variants.some(v => v._sizeLabel);
  // For size+color: unique sorted sizes from variants
  const srUniqueSizes = isSizeColor
    ? [...new Set(selectedProduct.variants.map(v => v._sizeLabel).filter(Boolean))]
        .sort((a, b) => Number(a) - Number(b))
    : [];
  
  // ★ Calculate used quantities for each variant (client-side stock tracking)
  // This shows real-time available stock as user adds items to the invoice
  const usedVariantQty = {};
  if (selectedProduct && hasVariants) {
    allItems.forEach((formItem, formIdx) => {
      // Skip current row to avoid counting itself
      if (formIdx === idx) return;
      // Only count items from same product
      if (formItem.productId === selectedProduct.id && formItem.variantId) {
        const qty = Number(formItem.qty) || 0;
        usedVariantQty[formItem.variantId] = (usedVariantQty[formItem.variantId] || 0) + qty;
      }
    });
  }
  
  // Colors available for currently selected size (with client-side stock deduction)
  const srColorsForSize = isSizeColor && srSelectedSize
    ? selectedProduct.variants
        .map((v, i) => {
          const varId = v.id || `var_${i}`;
          const originalStock = parseInt(v.stock) || 0;
          const usedQty = usedVariantQty[varId] || 0;
          const availableStock = Math.max(0, originalStock - usedQty);
          return { ...v, _idx: i, stock: availableStock, _originalStock: originalStock };
        })
        .filter(v => v._sizeLabel === srSelectedSize)
    : [];

  // filter products by description typed
  function handleDescChange(val) {
    onChange(idx, "description", val);
    onChange(idx, "productId", ""); // clear link when manually typing
    onChange(idx, "variantId", "");
    onChange(idx, "stock", "");
    onChange(idx, "locationId", "");

    if (val.trim().length > 0) {
      const matches = products.filter(p =>
        (p.name || "").toLowerCase().startsWith(val.toLowerCase()) ||
        (p.name || "").toLowerCase().includes(val.toLowerCase())
      ).slice(0, 8);
      setSuggestions(matches);
      setShowSug(matches.length > 0);
    } else {
      setSuggestions([]);
      setShowSug(false);
    }
  }

  function selectSuggestion(p) {
    onChange(idx, "description", p.name);
    onChange(idx, "productId", p.id);
    onChange(idx, "locationId", p.locationId || "");
    setSrSelectedSize(""); // reset size step when product changes

    // Check if product has variants
    if (p.variantType !== "none" && p.variants?.length > 0) {
      // Has variants - don't fill price/stock/label yet, wait for variant selection
      onChange(idx, "unitPrice",    "");
      onChange(idx, "variantId",    "");
      onChange(idx, "variantLabel", "");
      onChange(idx, "variantUnit",  "");
      onChange(idx, "stock",        "");
    } else {
      // No variants - fill price and stock directly
      onChange(idx, "unitPrice",    String(p.price || ""));
      onChange(idx, "stock",        String(p.stock || 0));
      onChange(idx, "variantId",    "");
      onChange(idx, "variantLabel", "");
      onChange(idx, "variantUnit",  "");
    }

    setSuggestions([]);
    setShowSug(false);
    setIsFocused(false);
  }

  // Handle variant selection
  function handleVariantChange(variantId) {
    onChange(idx, "variantId", variantId);
    
    if (variantId && selectedProduct) {
      // Find variant by ID or by index (for backwards compatibility)
      let variant = selectedProduct.variants.find(v => v.id === variantId);
      
      // If not found by ID, try to find by index (var_0, var_1, etc.)
      if (!variant && variantId.startsWith('var_')) {
        const vIdx = parseInt(variantId.split('_')[1]);
        variant = selectedProduct.variants[vIdx];
      }
      
      if (variant) {
        // sellingPrice is the new field; fall back to price for older variant records
        onChange(idx, "unitPrice",    String(variant.sellingPrice || variant.price || ""));
        onChange(idx, "stock",        String(variant.stock || 0));
        // Save variant label (e.g. "0.5 L") and unit (e.g. "L") for invoice PDF
        onChange(idx, "variantLabel", variant.label || "");
        // Derive unit from product variantType
        const varTypeUnit = {
          weight: "kg", volume: "L", length: "m",
        };
        const unit = varTypeUnit[selectedProduct.variantType] || "";
        onChange(idx, "variantUnit",  unit);
      }
    } else {
      onChange(idx, "unitPrice",    "");
      onChange(idx, "stock",        "");
      onChange(idx, "variantLabel", "");
      onChange(idx, "variantUnit",  "");
    }
  }

  // Handle quantity change with stock validation
  function handleQtyChange(value) {
    const qty = Number(value) || 0;
    const availableStock = Number(item.stock) || 0;
    
    // Check if quantity exceeds stock
    if (qty > availableStock && availableStock > 0) {
      // Show error alert
      onStockError(item.description || "Product", availableStock);
      // Set to max available stock
      onChange(idx, "qty", String(availableStock));
    } else {
      onChange(idx, "qty", value);
    }
  }

  // close on outside click
  useEffect(() => {
    function handler(e) {
      if (rowRef.current && !rowRef.current.contains(e.target)) {
        setShowSug(false);
        setIsFocused(false);
      }
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Reset size step when product changes (e.g. via ProductPickerModal)
  useEffect(() => {
    setSrSelectedSize("");
  }, [item.productId]);

  const variantMultiplier = item.variantLabel ? getVariantMultiplier(item.variantLabel, !!item.productId) : 1;
  const lineTotal = (Number(item.qty) || 0) * variantMultiplier * (Number(item.unitPrice) || 0);
  const stock = Number(item.stock) || 0;
  const qty = Number(item.qty) || 0;
  const stockStatus = qty > stock ? "low" : "ok";
  // Lock prev balance carry-forward rows completely
  const isRowLocked = !!item.locked;

  return (
    <>
    <div ref={rowRef} className="relative flex flex-col gap-2">
      {/* Main Row — on mobile: description full-width, then qty/price/total in a row below */}
      <div className="hidden sm:grid gap-2 items-center"
        style={{ gridTemplateColumns: "1fr 64px 110px 80px 36px" }}>

        {/* description + autocomplete */}
        <div className="relative">
          <input type="text" placeholder="Item / product name" value={item.description}
            onChange={e => isRowLocked ? undefined : handleDescChange(e.target.value)}
            onFocus={() => { 
              if (!isRowLocked) {
                setIsFocused(true);
                if (suggestions.length > 0) setShowSug(true);
              }
            }}
            onBlur={() => {
              // Delay blur to allow suggestion click to register
              setTimeout(() => {
                if (!showSug) setIsFocused(false);
              }, 150);
            }}
            readOnly={isRowLocked}
            autoComplete="off"
            className="invoice-input"
            style={{
              ...base, paddingRight: isRowLocked ? 12 : 32,
              opacity: isRowLocked ? 0.65 : 1,
              cursor: isRowLocked ? "default" : "text",
              background: isRowLocked ? "rgba(255,255,255,0.02)" : (isFocused ? focused.background : base.background),
              borderWidth: "1.5px",
              borderStyle: "solid",
              borderColor: isRowLocked ? "rgba(255,255,255,0.09)" : (isFocused ? focused.borderColor : base.borderColor),
              boxShadow: isFocused && !isRowLocked ? focused.boxShadow : "none",
              color: isRowLocked ? "#9ca3af" : "#fff",
            }} />
          {/* browse all button — hidden for locked rows */}
          {!isRowLocked && (
            <button type="button" onClick={() => onOpenPicker(idx)}
              title="Browse all products"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-amber-400 transition-colors text-sm">
              📦
            </button>
          )}

          {/* autocomplete dropdown */}
          {!isRowLocked && showSug && (
            <div className="absolute top-full left-0 right-0 mt-1 rounded-xl overflow-hidden z-30"
              style={{ background: "#0d1117", border: "1px solid rgba(255,255,255,0.12)",
                boxShadow: "0 8px 32px rgba(0,0,0,0.6)" }}>
              {suggestions.map(p => {
                const hasVars = p.variantType !== "none" && p.variants?.length > 0;
                const totalStock = hasVars
                  ? p.variants.reduce((sum, v) => sum + (parseInt(v.stock) || 0), 0)
                  : (p.stock || 0);
                const loc = (locations || []).find(l => l.id === p.locationId && !l.deleted);

                return (
                  <button key={p.id} type="button"
                    onMouseDown={() => selectSuggestion(p)}
                    className="w-full flex items-center justify-between px-3 py-2.5 text-left hover:bg-white/[0.04] transition-colors border-b border-white/[0.04] last:border-0">
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="text-white text-xs font-medium">
                          {p.name} {hasVars && <span className="text-gray-500 text-[10px]">({p.variants.length} variants)</span>}
                        </p>
                        {loc ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.25)", color: "#fbbf24" }}>
                            {getLocIcon(loc.type)} {loc.name}
                          </span>
                        ) : (
                          <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.25)", color: "#fbbf24" }}>
                            🏪 Shop
                          </span>
                        )}
                      </div>
                      <p className="text-gray-500 text-[10px]">Stock: {totalStock}</p>
                    </div>
                    <p className="text-amber-400 text-xs font-bold ml-2 flex-shrink-0">
                      {hasVars ? "Select variant →" : formatRs(p.price)}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <input type="number" inputMode="numeric" min="1" placeholder="1" value={item.qty}
          onChange={e => isRowLocked ? undefined : handleQtyChange(e.target.value)}
          readOnly={isRowLocked}
          max={item.stock || undefined}
          className="invoice-input"
          style={{ 
            ...base, 
            textAlign: "center", 
            padding: "9px 6px",
            borderColor: (qty > stock && stock > 0) ? "#f87171" : "rgba(255,255,255,0.09)",
            opacity: isRowLocked ? 0.65 : 1,
            cursor: isRowLocked ? "default" : "text",
            background: isRowLocked ? "rgba(255,255,255,0.02)" : base.background,
            color: isRowLocked ? "#9ca3af" : "#fff",
          }} />

        <input type="number" inputMode="decimal" min="0" placeholder={
          (!item.productId && item.variantLabel && item.variantUnit)
            ? `Price per ${item.variantUnit}`
            : "Unit price"
        } value={item.unitPrice}
          onChange={e => isRowLocked ? undefined : onChange(idx, "unitPrice", e.target.value)}
          readOnly={isRowLocked}
          disabled={!isRowLocked && (hasVariants && item.variantId)}
          className="invoice-input"
          style={{ 
            ...base, 
            textAlign: "right", 
            padding: "9px 10px",
            opacity: isRowLocked ? 0.65 : (hasVariants && item.variantId) ? 0.6 : 1,
            cursor: isRowLocked ? "default" : (hasVariants && item.variantId) ? "not-allowed" : "text",
            background: isRowLocked ? "rgba(255,255,255,0.02)" : (hasVariants && item.variantId) ? "rgba(255,255,255,0.02)" : base.background,
            color: isRowLocked ? "#9ca3af" : "#fff",
          }} />

        {/* line total */}
        <p className="text-xs font-semibold text-right flex-shrink-0 pr-1"
          style={{ color: lineTotal > 0 ? (isRowLocked ? "#6b7280" : "#fff") : "#4b5563" }}>
          {lineTotal > 0 ? formatRs(lineTotal) : "—"}
        </p>

        <button type="button" onClick={() => onRemove(idx)} disabled={!canRemove || isRowLocked}
          className="w-9 h-9 rounded-xl flex items-center justify-center transition-colors flex-shrink-0"
          style={{ color: "#f87171", background: "rgba(248,113,113,0.08)", opacity: (canRemove && !isRowLocked) ? 1 : 0.15 }}>
          ✕
        </button>
      </div>

      {/* Mobile layout — stacked: description full-width, then qty + price + total + remove in one row */}
      <div className="flex flex-col gap-1.5 sm:hidden">
        {/* Description */}
        <div className="relative">
          <input type="text" placeholder="Item / product name" value={item.description}
            onChange={e => isRowLocked ? undefined : handleDescChange(e.target.value)}
            onFocus={() => { 
              if (!isRowLocked) {
                setIsFocused(true);
                if (suggestions.length > 0) setShowSug(true);
              }
            }}
            onBlur={() => {
              // Delay blur to allow suggestion click to register
              setTimeout(() => {
                if (!showSug) setIsFocused(false);
              }, 150);
            }}
            readOnly={isRowLocked}
            autoComplete="off"
            className="invoice-input"
            style={{
              ...base, paddingRight: isRowLocked ? 12 : 32,
              opacity: isRowLocked ? 0.65 : 1,
              cursor: isRowLocked ? "default" : "text",
              background: isRowLocked ? "rgba(255,255,255,0.02)" : (isFocused ? focused.background : base.background),
              borderWidth: "1.5px",
              borderStyle: "solid",
              borderColor: isRowLocked ? "rgba(255,255,255,0.09)" : (isFocused ? focused.borderColor : base.borderColor),
              boxShadow: isFocused && !isRowLocked ? focused.boxShadow : "none",
              color: isRowLocked ? "#9ca3af" : "#fff",
            }} />
          {!isRowLocked && (
            <button type="button" onClick={() => onOpenPicker(idx)}
              title="Browse all products"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-amber-400 transition-colors text-sm">
              📦
            </button>
          )}
          {!isRowLocked && showSug && (
            <div className="absolute top-full left-0 right-0 mt-1 rounded-xl overflow-hidden z-30"
              style={{ background: "#0d1117", border: "1px solid rgba(255,255,255,0.12)", boxShadow: "0 8px 32px rgba(0,0,0,0.6)" }}>
              {suggestions.map(p => {
                const hasVars = p.variantType !== "none" && p.variants?.length > 0;
                const totalStock = hasVars ? p.variants.reduce((sum, v) => sum + (parseInt(v.stock) || 0), 0) : (p.stock || 0);
                const loc = (locations || []).find(l => l.id === p.locationId && !l.deleted);
                return (
                  <button key={p.id} type="button"
                    onMouseDown={() => selectSuggestion(p)}
                    className="w-full flex items-center justify-between px-3 py-2.5 text-left hover:bg-white/[0.04] transition-colors border-b border-white/[0.04] last:border-0">
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="text-white text-xs font-medium">{p.name} {hasVars && <span className="text-gray-500 text-[10px]">({p.variants.length} variants)</span>}</p>
                        {loc ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.25)", color: "#fbbf24" }}>
                            {getLocIcon(loc.type)} {loc.name}
                          </span>
                        ) : (
                          <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.25)", color: "#fbbf24" }}>
                            🏪 Shop
                          </span>
                        )}
                      </div>
                      <p className="text-gray-500 text-[10px]">Stock: {totalStock}</p>
                    </div>
                    <p className="text-amber-400 text-xs font-bold ml-2 flex-shrink-0">{hasVars ? "Select variant →" : formatRs(p.price)}</p>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {/* Qty + Unit Price + Total + Remove */}
        <div className="grid gap-1.5 items-center" style={{ gridTemplateColumns: "60px 1fr 72px 32px" }}>
          <input type="number" inputMode="numeric" min="1" placeholder="Qty" value={item.qty}
            onChange={e => isRowLocked ? undefined : handleQtyChange(e.target.value)}
            readOnly={isRowLocked}
            max={item.stock || undefined}
            className="invoice-input"
            style={{
              ...base, textAlign: "center", padding: "8px 4px", fontSize: 12,
              borderColor: (qty > stock && stock > 0) ? "#f87171" : "rgba(255,255,255,0.09)",
              opacity: isRowLocked ? 0.65 : 1,
              cursor: isRowLocked ? "default" : "text",
              background: isRowLocked ? "rgba(255,255,255,0.02)" : base.background,
              color: isRowLocked ? "#9ca3af" : "#fff",
            }} />
          <input type="number" inputMode="decimal" min="0" placeholder="Unit price" value={item.unitPrice}
            onChange={e => isRowLocked ? undefined : onChange(idx, "unitPrice", e.target.value)}
            readOnly={isRowLocked}
            disabled={!isRowLocked && (hasVariants && item.variantId)}
            className="invoice-input"
            style={{
              ...base, textAlign: "right", padding: "8px 8px", fontSize: 12,
              opacity: isRowLocked ? 0.65 : (hasVariants && item.variantId) ? 0.6 : 1,
              cursor: isRowLocked ? "default" : (hasVariants && item.variantId) ? "not-allowed" : "text",
              background: isRowLocked ? "rgba(255,255,255,0.02)" : (hasVariants && item.variantId) ? "rgba(255,255,255,0.02)" : base.background,
              color: isRowLocked ? "#9ca3af" : "#fff",
            }} />
          <p className="text-[11px] font-semibold text-right pr-0.5 flex-shrink-0"
            style={{ color: lineTotal > 0 ? (isRowLocked ? "#6b7280" : "#fff") : "#4b5563" }}>
            {lineTotal > 0 ? formatRs(lineTotal) : "—"}
          </p>
          <button type="button" onClick={() => onRemove(idx)} disabled={!canRemove || isRowLocked}
            className="w-8 h-8 rounded-xl flex items-center justify-center transition-colors flex-shrink-0"
            style={{ color: "#f87171", background: "rgba(248,113,113,0.08)", opacity: (canRemove && !isRowLocked) ? 1 : 0.15 }}>
            ✕
          </button>
        </div>
      </div>

      {/* Variant Selection Row (if product has variants) */}
      {hasVariants && (
        <div className="pl-2 pb-1 border-l-2 border-amber-500/20">

          {/* ── Size+Color two-step picker (size_range with colors) ── */}
          {isSizeColor ? (
            <div className="flex flex-col gap-2">

              {/* Step 1: Size chips */}
              <div className="flex items-start gap-2 flex-wrap">
                <span className="text-[10px] text-gray-500 font-semibold uppercase tracking-wide mt-1 min-w-[36px]">Size:</span>
                <div className="flex flex-wrap gap-1.5">
                  {srUniqueSizes.map(size => {
                    const totalForSize = selectedProduct.variants
                      .filter(v => v._sizeLabel === size)
                      .reduce((s, v) => s + (parseInt(v.stock) || 0), 0);
                    const isSelected = srSelectedSize === size;
                    return (
                      <button key={size} type="button"
                        onClick={() => {
                          setSrSelectedSize(size);
                          // clear any previously chosen color/variant
                          onChange(idx, "variantId",    "");
                          onChange(idx, "variantLabel", "");
                          onChange(idx, "stock",        "");
                          onChange(idx, "unitPrice",    "");
                        }}
                        className="px-2.5 py-1 rounded-lg text-xs font-bold transition-all"
                        style={{
                          background: isSelected ? "linear-gradient(135deg,#3b82f6,#2563eb)" : "rgba(59,130,246,0.08)",
                          border: `1px solid ${isSelected ? "#3b82f6" : "rgba(59,130,246,0.25)"}`,
                          color: isSelected ? "#fff" : "#93c5fd",
                          opacity: totalForSize === 0 ? 0.4 : 1,
                        }}>
                        {size}
                        {totalForSize === 0 && <span className="ml-1 text-[9px]">(out)</span>}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 2: Color chips (only after size picked) */}
              {srSelectedSize && (
                <div className="flex items-start gap-2 flex-wrap">
                  <span className="text-[10px] text-gray-500 font-semibold uppercase tracking-wide mt-1 min-w-[36px]">Color:</span>
                  <div className="flex flex-wrap gap-1.5">
                    {srColorsForSize.map(variant => {
                      const varId = variant.id || `var_${variant._idx}`;
                      const isChosen = item.variantId === varId;
                      const colorStock = parseInt(variant.stock) || 0;
                      
                      // Check if this variant is already used in other rows
                      // This helps show accurate available stock
                      const isOutOfStock = colorStock === 0;
                      
                      console.log('🎨 Color Button Render:', {
                        color: variant._colorLabel,
                        stock: colorStock,
                        isOutOfStock: isOutOfStock,
                        isChosen: isChosen
                      });
                      
                      return (
                        <button key={varId} type="button"
                          onClick={() => {
                            console.log('🖱️ Color Button Clicked:', {
                              color: variant._colorLabel,
                              stock: colorStock,
                              isOutOfStock: isOutOfStock,
                              isChosen: isChosen
                            });
                            
                            // If out of stock, show custom confirmation modal
                            if (isOutOfStock && !isChosen) {
                              console.log('⚠️ Showing out-of-stock confirmation modal');
                              setPendingVariant(variant);
                              setShowOutOfStockModal(true);
                              return;
                            }
                            
                            onChange(idx, "variantId",    varId);
                            onChange(idx, "variantLabel", variant.label || "");
                            onChange(idx, "unitPrice",    String(variant.sellingPrice || variant.price || ""));
                            onChange(idx, "stock",        String(colorStock));
                            onChange(idx, "variantUnit",  "");
                          }}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold transition-all"
                          style={{
                            background: isChosen ? "linear-gradient(135deg,#a855f7,#7c3aed)" : "rgba(168,85,247,0.08)",
                            border: `1px solid ${isChosen ? "#a855f7" : "rgba(168,85,247,0.25)"}`,
                            color: isChosen ? "#fff" : "#c084fc",
                            opacity: 1, // Always full opacity - allow selection even if stock is 0
                            cursor: "pointer",
                          }}>
                          🎨 {variant._colorLabel}
                          <span className="text-[9px] opacity-70">
                            ({colorStock === 0 ? "Out" : colorStock})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Stock status badge after full selection */}
              {item.variantId && (
                <div className="flex items-center gap-2">
                  <span className="text-[10px] px-2 py-1 rounded-md font-semibold"
                    style={{
                      background: stockStatus === "ok" ? "rgba(52,211,153,0.1)" : "rgba(248,113,113,0.1)",
                      color: stockStatus === "ok" ? "#34d399" : "#f87171",
                    }}>
                    {stockStatus === "low" ? `⚠ Only ${stock} available` : `✓ ${stock} in stock`}
                  </span>
                  <span className="text-[10px] text-amber-400 font-semibold">
                    {formatRs(Number(item.unitPrice))}
                  </span>
                  <button type="button"
                    onClick={() => {
                      setSrSelectedSize("");
                      onChange(idx, "variantId",    "");
                      onChange(idx, "variantLabel", "");
                      onChange(idx, "stock",        "");
                      onChange(idx, "unitPrice",    "");
                    }}
                    className="text-[10px] text-gray-600 hover:text-gray-400 underline">
                    Change
                  </button>
                </div>
              )}
            </div>

          ) : (
            /* ── Generic variant dropdown (all other variant types) ── */
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-gray-500 font-semibold uppercase tracking-wide min-w-[60px]">Variant:</span>
              <select
                value={item.variantId || ""}
                onChange={e => handleVariantChange(e.target.value)}
                style={{ 
                  ...base, 
                  fontSize: 12, 
                  padding: "6px 10px",
                  maxWidth: "200px",
                  background: "rgba(245,158,11,0.05)",
                  borderColor: item.variantId ? "rgba(245,158,11,0.3)" : "rgba(255,255,255,0.09)",
                }}
              >
                <option value="" style={{ background: "#0d1117" }}>Select variant...</option>
                {selectedProduct.variants.map((v, vIdx) => {
                  const varId = v.id || `var_${vIdx}`;
                  return (
                    <option key={varId} value={varId} style={{ background: "#0d1117" }}>
                      {v.label} - {formatRs(v.price)} (Stock: {v.stock || 0})
                    </option>
                  );
                })}
              </select>
              {item.variantId && (
                <span className="text-[10px] px-2 py-1 rounded-md font-semibold"
                  style={{
                    background: stockStatus === "ok" ? "rgba(52,211,153,0.1)" : "rgba(248,113,113,0.1)",
                    color: stockStatus === "ok" ? "#34d399" : "#f87171",
                  }}>
                  {stockStatus === "low" ? `⚠ Only ${stock} available` : `✓ ${stock} in stock`}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Stock indicator for non-variant products */}
      {!hasVariants && item.productId && stock >= 0 && (
        <div className="flex items-center gap-2 pl-2 text-[10px]">
          <span
            className="px-2 py-0.5 rounded-md font-semibold"
            style={{
              background: stockStatus === "ok" ? "rgba(52,211,153,0.1)" : "rgba(248,113,113,0.1)",
              color: stockStatus === "ok" ? "#34d399" : "#f87171",
            }}>
            {stockStatus === "low" ? `⚠ Only ${stock} available` : `✓ ${stock} in stock`}
          </span>
        </div>
      )}

      {/* ── Custom Variant Setup (for non-inventory items only, non-locked) ── */}
      {!item.productId && item.description && !hasVariants && !isRowLocked && (
        <div className="pl-2">
          {!showVariantSetup ? (
            <button type="button"
              onClick={() => setShowVariantSetup(true)}
              className="text-[10px] font-semibold px-2.5 py-1 rounded-lg transition-colors"
              style={{ color: "#a78bfa", background: "rgba(139,92,246,0.08)", border: "1px solid rgba(139,92,246,0.2)" }}>
              ⚙️ Add Variant (optional)
            </button>
          ) : (
            <div className="rounded-xl p-3 flex flex-col gap-2"
              style={{ background: "rgba(139,92,246,0.05)", border: "1px solid rgba(139,92,246,0.2)" }}>
              {/* Header */}
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: "#a78bfa" }}>
                  ⚙️ Variant Setup
                </span>
                <button type="button" onClick={() => {
                  setShowVariantSetup(false);
                  setCustomVarType("none");
                  setCustomVarLabel("");
                  setCustomVarPrice("");
                  onChange(idx, "variantLabel", "");
                  onChange(idx, "variantUnit", "");
                }} className="text-gray-500 hover:text-white text-xs">✕</button>
              </div>

              {/* Variant type pills */}
              <div className="flex flex-wrap gap-1.5">
                {VARIANT_TYPES_INV.map(vt => (
                  <button key={vt.id} type="button"
                    onClick={() => { setCustomVarType(vt.id); setCustomVarLabel(""); }}
                    className="text-[10px] font-semibold px-2 py-1 rounded-lg transition-all"
                    style={{
                      background: customVarType === vt.id ? "rgba(139,92,246,0.3)" : "rgba(255,255,255,0.04)",
                      border: `1px solid ${customVarType === vt.id ? "rgba(139,92,246,0.6)" : "rgba(255,255,255,0.08)"}`,
                      color: customVarType === vt.id ? "#c4b5fd" : "#9ca3af",
                    }}>
                    {vt.icon} {vt.label}
                  </button>
                ))}
              </div>

              {customVarType !== "none" && (() => {
                const vt = VARIANT_TYPES_INV.find(v => v.id === customVarType);
                return (
                  <div className="flex flex-col gap-2">
                    {/* Presets */}
                    {vt.presets.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {vt.presets.map(p => (
                          <button key={p} type="button"
                            onClick={() => {
                              const lbl = vt.unit ? `${p} ${vt.unit}` : p;
                              setCustomVarLabel(lbl);
                              onChange(idx, "variantLabel", lbl);
                              onChange(idx, "variantUnit", vt.unit);
                            }}
                            className="text-[10px] px-2 py-0.5 rounded-md font-semibold transition-all"
                            style={{
                              background: customVarLabel === (vt.unit ? `${p} ${vt.unit}` : p)
                                ? "rgba(245,158,11,0.25)" : "rgba(255,255,255,0.04)",
                              border: `1px solid ${customVarLabel === (vt.unit ? `${p} ${vt.unit}` : p)
                                ? "rgba(245,158,11,0.5)" : "rgba(255,255,255,0.08)"}`,
                              color: "#f59e0b",
                            }}>
                            {p}{vt.unit ? ` ${vt.unit}` : ""}
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Manual label input */}
                    <div className="flex gap-2 items-center">
                      <input
                        type="text"
                        placeholder={vt.unit ? `e.g. 1 ${vt.unit}` : "e.g. Medium"}
                        value={customVarLabel}
                        onChange={e => {
                          setCustomVarLabel(e.target.value);
                          onChange(idx, "variantLabel", e.target.value);
                          onChange(idx, "variantUnit", vt.unit);
                        }}
                        style={{ ...base, fontSize: 12, padding: "6px 10px", flex: 1 }}
                      />
                      <input
                        type="number" inputMode="decimal" min="0" placeholder="Price per unit"
                        value={customVarPrice}
                        onChange={e => {
                          setCustomVarPrice(e.target.value);
                          onChange(idx, "unitPrice", e.target.value);
                        }}
                        style={{ ...base, fontSize: 12, padding: "6px 10px", width: 120, textAlign: "right" }}
                      />
                    </div>

                    {customVarLabel && customVarPrice && (
                      <div className="text-[10px] px-2 py-1 rounded-lg"
                        style={{ background: "rgba(52,211,153,0.08)", border: "1px solid rgba(52,211,153,0.2)", color: "#34d399" }}>
                        ✓ <strong>{item.description}</strong> · {customVarLabel}
                        {vt.unit && <span style={{ color: "#9ca3af" }}> · Rs. {customVarPrice}/{vt.unit}</span>}
                        · Qty: {item.qty || 1}
                        · Total: {formatRs((Number(item.qty) || 1) * getVariantMultiplier(customVarLabel) * (Number(customVarPrice) || 0))}
                        {vt.unit && Number(item.qty) > 1 && <span style={{ color: "#6b7280" }}> ({(Number(item.qty) || 1) * getVariantMultiplier(customVarLabel)} {vt.unit} × Rs. {customVarPrice})</span>}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {/* Show saved custom variant label */}
      {!item.productId && item.variantLabel && (
        <div className="pl-2">
          <span className="text-[10px] px-2 py-0.5 rounded-md font-semibold"
            style={{ background: "rgba(139,92,246,0.1)", color: "#c4b5fd", border: "1px solid rgba(139,92,246,0.2)" }}>
            ⚙️ {item.variantLabel} · Rs. {item.unitPrice}/{item.variantUnit || "unit"}
            {item.variantUnit && variantMultiplier !== 1 && (
              <span style={{ color: "#9ca3af" }}> · {item.qty || 1} × {variantMultiplier} {item.variantUnit} = {(Number(item.qty) || 1) * variantMultiplier} {item.variantUnit} total</span>
            )}
          </span>
        </div>
      )}
    </div>
    
    {/* Out of Stock Confirmation Modal */}
    {showOutOfStockModal && pendingVariant && (
      <div className="fixed inset-0 z-[80] flex items-center justify-center p-4"
        style={{ background: "rgba(0,0,0,0.92)", backdropFilter: "blur(8px)" }}>
        <div className="w-full max-w-md rounded-2xl overflow-hidden"
          style={{ background: "linear-gradient(135deg, #1e1b4b 0%, #0f172a 100%)", border: "1px solid rgba(251,191,36,0.3)" }}>
          
          {/* Header */}
          <div className="px-6 py-4 border-b" style={{ borderColor: "rgba(251,191,36,0.2)" }}>
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-full flex items-center justify-center"
                style={{ background: "rgba(251,191,36,0.15)", border: "2px solid rgba(251,191,36,0.4)" }}>
                <span className="text-2xl">⚠️</span>
              </div>
              <div>
                <h3 className="text-white font-bold text-lg">Out of Stock</h3>
                <p className="text-amber-400 text-xs font-semibold mt-0.5">
                  {pendingVariant._colorLabel} • {selectedProduct?.name}
                </p>
              </div>
            </div>
          </div>
          
          {/* Body */}
          <div className="px-6 py-5 space-y-4">
            <div className="flex items-start gap-3 p-3 rounded-xl" style={{ background: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.2)" }}>
              <span className="text-lg flex-shrink-0">📦</span>
              <div className="flex-1">
                <p className="text-white text-sm font-semibold mb-1">Available Stock</p>
                <p className="text-gray-400 text-xs">
                  <span className="text-red-400 font-bold">0 pcs</span> (already added in rows above)
                </p>
              </div>
            </div>
            
            <div className="flex items-start gap-3 p-3 rounded-xl" style={{ background: "rgba(99,102,241,0.08)", border: "1px solid rgba(99,102,241,0.2)" }}>
              <span className="text-lg flex-shrink-0">💡</span>
              <div className="flex-1">
                <p className="text-white text-sm font-semibold mb-1">Do you still want to add?</p>
                <p className="text-gray-400 text-xs">
                  Stock will be automatically adjusted if you remove other rows.
                </p>
              </div>
            </div>
          </div>
          
          {/* Footer */}
          <div className="px-6 py-4 flex gap-3 border-t" style={{ borderColor: "rgba(255,255,255,0.05)" }}>
            <button type="button"
              onClick={() => {
                setShowOutOfStockModal(false);
                setPendingVariant(null);
              }}
              className="flex-1 px-4 py-2.5 rounded-xl font-semibold text-sm transition-all"
              style={{ background: "rgba(255,255,255,0.08)", color: "#9ca3af", border: "1px solid rgba(255,255,255,0.1)" }}>
              Cancel
            </button>
            <button type="button"
              onClick={() => {
                console.log('✅ User confirmed out-of-stock addition');
                const varId = pendingVariant.id || `var_${pendingVariant._idx}`;
                const colorStock = 0; // Already out of stock
                onChange(idx, "variantId",    varId);
                onChange(idx, "variantLabel", pendingVariant.label || "");
                onChange(idx, "unitPrice",    String(pendingVariant.sellingPrice || pendingVariant.price || ""));
                onChange(idx, "stock",        String(colorStock));
                onChange(idx, "variantUnit",  "");
                setShowOutOfStockModal(false);
                setPendingVariant(null);
              }}
              className="flex-1 px-4 py-2.5 rounded-xl font-bold text-sm transition-all"
              style={{ background: "linear-gradient(135deg, #fbbf24, #f59e0b)", color: "#000", boxShadow: "0 4px 12px rgba(251,191,36,0.3)" }}>
              Yes, Add Anyway
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}

// ── Main Modal ────────────────────────────────────────────────────────────────
export default function InvoiceModal({ onClose, onSave, saving, initial, defaultValues, products = [], locations = [], settingsLogo = "", customerTotalBalance = null, staffContext = null }) {
  // Debug: Check staffContext
  if (process.env.NODE_ENV === 'development') {
    console.log('[InvoiceModal] staffContext:', staffContext);
  }
  
  // filter out deleted products — they should not show in suggestions or picker
  const activeProducts = products.filter(p => !p.deleted);
  
  // Filter products by staff's assigned location
  // Empty string or "default" both mean shop/default location
  const filteredProducts = staffContext?.staffDoc
    ? activeProducts.filter(p => {
        const productLocation = p.locationId || "default";
        const assignedLocation = staffContext.staffDoc.assignedLocationId || "default";
        const shouldInclude = productLocation === assignedLocation;
        
        // Debug log
        if (process.env.NODE_ENV === 'development') {
          console.log('[InvoiceModal Filter]', {
            productName: p.name,
            productLocation,
            assignedLocation,
            shouldInclude
          });
        }
        
        return shouldInclude;
      })
    : activeProducts;
  
  // Debug: Log final filtered count
  if (process.env.NODE_ENV === 'development' && staffContext?.staffDoc) {
    const loc = staffContext.staffDoc.assignedLocationId || 'default';
    console.log('[InvoiceModal] Staff assigned to:', loc);
    console.log('[InvoiceModal] Total products:', activeProducts.length);
    console.log('[InvoiceModal] Filtered products:', filteredProducts.length);
  }

  // if no initial logo provided, use settingsLogo as default
  const defaultForm = settingsLogo
    ? { ...EMPTY_FORM, logoDataUrl: settingsLogo }
    : EMPTY_FORM;

  // new invoice: use defaultValues (prefilled) if provided, else defaultForm
  // edit invoice: use initial (existing invoice data)
  const startForm = initial || (defaultValues ? { ...defaultForm, ...defaultValues } : defaultForm);

  const [form, setForm]           = useState(startForm);
  const [pickerIdx, setPickerIdx] = useState(null);
  const overlayRef                = useRef(null);
  const logoInputRef              = useRef(null);
  
  // ── Additional items for edit mode (new purchase on existing invoice) ──────
  const [additionalItems, setAdditionalItems] = useState(
    [{ description: "", qty: 1, unitPrice: "", productId: "", variantId: "", stock: "" }]
  );
  const [addPickerIdx, setAddPickerIdx] = useState(null); // picker for additional items
  const [showAddPurchase, setShowAddPurchase] = useState(false); // toggle add more purchase row
  const [addSuggestions, setAddSuggestions] = useState([]); // autocomplete for add-more product input
  const [showAddSug,     setShowAddSug]     = useState(false);
  const [addSugPos,      setAddSugPos]      = useState({ top: 0, left: 0, width: 0 }); // fixed position for dropdown
  const addDescRef = useRef(null); // ref for outside-click on add-more autocomplete
  const addInputRef = useRef(null); // ref to the actual input for getBoundingClientRect

  // Sweet Alert State for stock validation
  const [alert, setAlert] = useState({ show: false, type: "", title: "", message: "" });

  useEffect(() => {
    if (initial) {
      // when editing: keep existing logo; if none, fall back to settingsLogo
      setForm({ ...initial, logoDataUrl: initial.logoDataUrl || settingsLogo || "" });
    }
  }, [initial, settingsLogo]);

  const set = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.value }));

  // ── logo upload ──────────────────────────────────────────────────────────────
  function handleLogoChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 500 * 1024) { alert("Logo too large — max 500 KB."); return; }
    const reader = new FileReader();
    reader.onload = (ev) => setForm(p => ({ ...p, logoDataUrl: ev.target.result }));
    reader.readAsDataURL(file);
  }

  // ── Close add-more autocomplete on outside click ─────────────────────────────
  useEffect(() => {
    function handler(e) {
      if (addDescRef.current && !addDescRef.current.contains(e.target)) {
        setShowAddSug(false);
      }
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // ── item helpers ─────────────────────────────────────────────────────────────
  function setItem(idx, k, v) {
    setForm(p => {
      const items = [...p.items];
      items[idx] = { ...items[idx], [k]: v };
      return { ...p, items };
    });
  }
  function addItem() {
    setForm(p => ({ ...p, items: [...p.items, { description: "", qty: 1, unitPrice: "", productId: "", variantId: "", variantLabel: "", variantUnit: "", stock: "" }] }));
  }
  function removeItem(idx) {
    setForm(p => ({ ...p, items: p.items.filter((_, i) => i !== idx) }));
  }

  // ── additional items helpers (edit mode — new purchase on existing invoice) ─
  function setAddItem(idx, k, v) {
    setAdditionalItems(prev => {
      const arr = [...prev];
      arr[idx] = { ...arr[idx], [k]: v };
      return arr;
    });
  }
  function addMoreItem() {
    setAdditionalItems(prev => [...prev, { description: "", qty: 1, unitPrice: "", productId: "", variantId: "", stock: "" }]);
  }
  function removeAddItem(idx) {
    setAdditionalItems(prev => prev.filter((_, i) => i !== idx));
  }
  function handleAddPickerSelect(p) {
    if (addPickerIdx === null) return;
    selectAddProduct(p);
    setAddPickerIdx(null);
  }

  // Shared: select a product into additionalItems[0]
  function selectAddProduct(p) {
    const hasVars = p.variantType !== "none" && p.variants?.length > 0;
    setAdditionalItems(prev => {
      const updated = [...prev];
      updated[0] = {
        ...updated[0],
        description:  p.name,
        productId:    p.id,
        locationId:   p.locationId || "",
        variantType:  p.variantType || "none",
        unitPrice:    hasVars ? "" : String(p.sellingPrice || p.price || ""),
        perKgRate:    hasVars ? "" : String(p.sellingPrice || p.price || ""),
        stock:        hasVars ? "" : String(p.stock || 0),
        variantId:    "",
        variantLabel: "",
        variantUnit:  "",
        qty:          "",
      };
      return updated;
    });
    setAddSuggestions([]);
    setShowAddSug(false);
  }

  // Autocomplete handler for add-more description input
  function handleAddDescChange(val, inputEl) {
    setAddItem(0, "description", val);
    // clear product link when user manually types
    setAddItem(0, "productId",    "");
    setAddItem(0, "variantId",    "");
    setAddItem(0, "stock",        "");
    setAddItem(0, "unitPrice",    "");
    setAddItem(0, "perKgRate",    "");
    setAddItem(0, "variantLabel", "");
    setAddItem(0, "variantUnit",  "");
    if (val.trim().length > 0) {
      const matches = filteredProducts.filter(p =>
        (p.name || "").toLowerCase().startsWith(val.toLowerCase()) ||
        (p.name || "").toLowerCase().includes(val.toLowerCase())
      ).slice(0, 8);
      setAddSuggestions(matches);
      if (matches.length > 0) {
        // Use the actual event target element for position — works regardless of which input is visible
        if (inputEl) {
          const rect = inputEl.getBoundingClientRect();
          setAddSugPos({
            top:   rect.bottom + 4,
            left:  rect.left,
            width: rect.width > 0 ? rect.width : 280,
          });
        }
        setShowAddSug(true);
      } else {
        setShowAddSug(false);
      }
    } else {
      setAddSuggestions([]);
      setShowAddSug(false);
    }
  }

  // Check if any additional items have been filled
  const hasAdditionalItems = additionalItems.some(
    it => it.description.trim() && (Number(it.qty) > 0) && (Number(it.unitPrice) > 0)
  );
  // Total amount of additional items
  const additionalTotal = additionalItems.reduce(
    (s, it) => s + (Number(it.qty) || 0) * (Number(it.unitPrice) || 0), 0
  );

  // Stock validation error handler
  function handleStockError(productName, availableStock) {
    setAlert({
      show: true,
      type: "warning",
      title: "Insufficient Stock! ⚠️",
      message: `You have only ${availableStock} units of "${productName}" in stock. Would you like to add more stock? Go to Inventory to increase stock levels.`,
    });
  }

  // select from picker modal (existing items)
  function handlePickerSelect(p) {
    if (pickerIdx === null) return;
    setItem(pickerIdx, "description", p.name);
    setItem(pickerIdx, "productId", p.id);
    setItem(pickerIdx, "locationId", p.locationId || "");
    if (p.variantType !== "none" && p.variants?.length > 0) {
      setItem(pickerIdx, "unitPrice",    "");
      setItem(pickerIdx, "variantId",    "");
      setItem(pickerIdx, "variantLabel", "");
      setItem(pickerIdx, "variantUnit",  "");
      setItem(pickerIdx, "stock",        "");
    } else {
      setItem(pickerIdx, "unitPrice",    String(p.price || ""));
      setItem(pickerIdx, "stock",        String(p.stock || 0));
      setItem(pickerIdx, "variantId",    "");
      setItem(pickerIdx, "variantLabel", "");
      setItem(pickerIdx, "variantUnit",  "");
    }
    setPickerIdx(null);
  }

  const { subtotal, discount, afterDiscount, paid, balance, actualBalance, actualAfterDiscount } = calcTotals(form);

  // Always use actualAfterDiscount (excludes Previous Balance carry-forward items)
  // This ensures Balance Due only shows the NEW items' balance, not previous balance
  // Previous balance is already tracked separately in the customer's total balance
  const totalPastReturns = (initial?._pastReturns || []).reduce((s, r) => s + (Number(r.returnAmount) || 0), 0);
  const baseAmount = actualAfterDiscount; // ★ Always exclude prev-bal items for Balance Due display
  const displayAfterDiscount = Math.max(0, baseAmount - totalPastReturns);
  const displayBalance = Math.max(displayAfterDiscount - paid, 0);
  const autoStatus = displayBalance === 0 && displayAfterDiscount > 0 ? "Paid" : paid > 0 ? "Partial" : "Unpaid";

  function handleSubmit(e) {
    e.preventDefault();
    // Pass additionalItems along so handleSaveInv can process them
    onSave({
      ...form,
      subtotal, discount,
      amount: afterDiscount,
      amountPaid: paid,
      balance: displayBalance,
      status: autoStatus,
      additionalItems: (initial && showAddPurchase) ? additionalItems : [],
    });
  }

  const sect = "text-xs font-bold uppercase tracking-widest mb-3 pb-2 border-b border-white/10";

  return (
    <>
    {/* Sweet Alert for Stock Validation */}
    <SweetAlert
      show={alert.show}
      type={alert.type}
      title={alert.title}
      message={alert.message}
      onClose={() => setAlert({ ...alert, show: false })}
    />
    
    <div ref={overlayRef}
      className="fixed inset-0 z-50 flex items-start justify-center p-2 sm:p-4 overflow-y-auto"
      style={{ background: "rgba(0,0,0,0.75)", backdropFilter: "blur(6px)" }}
      onClick={(e) => { if (e.target === overlayRef.current) onClose(); }}>

      <div className="relative w-full max-w-2xl my-2 sm:my-6 rounded-2xl flex flex-col"
        style={{ background: "#0d1117", border: "1px solid rgba(255,255,255,0.1)", overflow: "visible" }}>

        {/* ── Header ── */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 sm:py-5 border-b border-white/[0.07]">
          <div>
            <h2 className="text-white font-black text-xl">{initial ? "Edit Invoice" : "New Invoice"}</h2>
            <p className="text-gray-500 text-xs mt-0.5">{initial ? "Update invoice details" : "Fill in the details below"}</p>
          </div>
          <button onClick={onClose}
            className="w-8 h-8 rounded-xl flex items-center justify-center text-gray-500 hover:text-white hover:bg-white/10 transition-colors">
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-5 p-4 sm:p-6" style={{ overflow: "visible" }}>

          {/* ── Logo upload ── */}
          <div>
            <p className={sect} style={{ color: "#9ca3af" }}>Business Logo (optional)</p>
            <div className="flex items-center gap-4">
              <div className="w-16 h-16 rounded-xl flex items-center justify-center flex-shrink-0 overflow-hidden"
                style={{ background: "rgba(255,255,255,0.04)", border: "1.5px dashed rgba(255,255,255,0.15)" }}>
                {form.logoDataUrl ? (
                  <img src={form.logoDataUrl} alt="Logo" className="w-full h-full object-contain" />
                ) : (
                  <span className="text-2xl">🏢</span>
                )}
              </div>
              <div className="flex flex-col gap-2">
                <button type="button" onClick={() => logoInputRef.current?.click()}
                  className="px-4 py-2 rounded-xl text-xs font-semibold transition-colors"
                  style={{ background: "rgba(37,99,235,0.1)", border: "1px solid rgba(37,99,235,0.25)", color: "#60A5FA" }}>
                  {form.logoDataUrl ? "Change Logo" : "Upload Logo"}
                </button>
                {form.logoDataUrl && (
                  <button type="button" onClick={() => setForm(p => ({ ...p, logoDataUrl: "" }))}
                    className="px-4 py-2 rounded-xl text-xs font-semibold transition-colors"
                    style={{ background: "rgba(248,113,113,0.08)", border: "1px solid rgba(248,113,113,0.2)", color: "#f87171" }}>
                    Remove
                  </button>
                )}
                <p className="text-gray-600 text-[10px]">PNG, JPG · max 500 KB</p>
                {!form.logoDataUrl && settingsLogo && (
                  <p className="text-[10px]" style={{ color: "#fbbf24" }}>
                    ⚠ No logo set — add one in Settings
                  </p>
                )}
                {form.logoDataUrl && form.logoDataUrl === settingsLogo && (
                  <p className="text-[10px]" style={{ color: "#34d399" }}>
                    ✓ Using logo from Settings
                  </p>
                )}
              </div>
              <input ref={logoInputRef} type="file" accept="image/*" className="hidden"
                onChange={handleLogoChange} />
            </div>
          </div>

          {/* ── Customer Info ── */}
          <div>
            <p className={sect} style={{ color: "#F59E0B" }}>Customer Information</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FInput label="Customer Name" req cls="sm:col-span-2">
                <StyledInput placeholder="e.g. Ali Traders" value={form.customerName}
                  onChange={set("customerName")} req />
              </FInput>
              <FInput label="Phone Number" req>
                <StyledInput
                  type="tel"
                  inputMode="tel"
                  placeholder="+92 300 1234567"
                  value={form.phone}
                  onChange={e => {
                    let val = e.target.value;
                    // If user cleared the field, allow empty
                    if (val === "" || val === "+") {
                      set("phone")({ target: { value: "" } });
                      return;
                    }
                    // Strip any non-digit characters except leading +
                    val = val.replace(/[^+\d]/g, "");
                    // Ensure it starts with +
                    if (!val.startsWith("+")) val = "+" + val.replace(/^\+*/, "");
                    // Max 13 characters
                    if (val.length > 13) val = val.slice(0, 13);
                    set("phone")({ target: { value: val } });
                  }}
                  req
                />
              </FInput>
              <FInput label="Email" req>
                <StyledInput type="email" placeholder="customer@example.com" value={form.email} onChange={set("email")} req />
              </FInput>
              <FInput label="Address" cls="sm:col-span-2">
                <StyledInput placeholder="Street, City..." value={form.address} onChange={set("address")} />
              </FInput>
            </div>
          </div>

          {/* ── Items ── */}
          <div>
            <p className={sect} style={{ color: "#2563EB" }}>Items / Services</p>
            <div className="flex flex-col gap-2">
              {/* column headers — desktop only */}
              <div className="hidden sm:grid gap-2 text-[10px] font-bold uppercase tracking-widest text-gray-600 px-1"
                style={{ gridTemplateColumns: "1fr 64px 110px 80px 36px" }}>
                <span>Description {!initial && <span className="text-gray-700 normal-case font-normal">(type to search)</span>}</span>
                <span className="text-center">Qty</span>
                <span className="text-right">Unit Price</span>
                <span className="text-right">Total</span>
                <span />
              </div>
              {/* column headers — mobile only */}
              <div className="sm:hidden flex justify-between text-[10px] font-bold uppercase tracking-widest text-gray-600 px-1">
                <span>Description {!initial && <span className="text-gray-700 normal-case font-normal">(search)</span>}</span>
                <div className="flex gap-3">
                  <span style={{ width: 60, textAlign: "center" }}>Qty</span>
                  <span style={{ flex: 1, textAlign: "right" }}>Price</span>
                </div>
              </div>

              {/* Edit mode: all existing items fully locked (read-only display rows) */}
              {initial ? (
                form.items.map((item, idx) => {
                  const varMult = item.variantLabel ? getVariantMultiplier(item.variantLabel, !!item.productId) : 1;
                  const lineTotal = (Number(item.qty) || 0) * varMult * (Number(item.unitPrice) || 0);
                  return (
                    <div key={idx}>
                      {/* desktop */}
                      <div className="hidden sm:grid gap-2 items-center"
                        style={{ gridTemplateColumns: "1fr 64px 110px 80px 36px" }}>
                        <div className="px-3 py-2 rounded-xl text-sm text-gray-400 truncate"
                          style={{ background: "rgba(255,255,255,0.02)", border: "1.5px solid rgba(255,255,255,0.06)" }}>
                          {item.description || "—"}
                          {item.variantLabel && (
                            <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded"
                              style={{ background: "rgba(245,158,11,0.1)", color: "#f59e0b" }}>
                              {item.variantLabel}
                            </span>
                          )}
                        </div>
                        <div className="px-2 py-2 rounded-xl text-sm text-gray-400 text-center"
                          style={{ background: "rgba(255,255,255,0.02)", border: "1.5px solid rgba(255,255,255,0.06)" }}>
                          {item.qty}
                        </div>
                        <div className="px-2 py-2 rounded-xl text-sm text-gray-400 text-right"
                          style={{ background: "rgba(255,255,255,0.02)", border: "1.5px solid rgba(255,255,255,0.06)" }}>
                          {item.unitPrice}
                          {item.variantUnit && <span className="text-[10px] text-gray-600 ml-0.5">/{item.variantUnit}</span>}
                        </div>
                        <p className="text-xs font-semibold text-right pr-1" style={{ color: lineTotal > 0 ? "#9ca3af" : "#4b5563" }}>
                          {lineTotal > 0 ? formatRs(lineTotal) : "—"}
                        </p>
                        <div className="w-9 h-9" />
                      </div>
                      {/* mobile */}
                      <div className="sm:hidden flex flex-col gap-1">
                        <div className="px-3 py-2 rounded-xl text-sm text-gray-400 truncate"
                          style={{ background: "rgba(255,255,255,0.02)", border: "1.5px solid rgba(255,255,255,0.06)" }}>
                          {item.description || "—"}
                          {item.variantLabel && (
                            <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded"
                              style={{ background: "rgba(245,158,11,0.1)", color: "#f59e0b" }}>
                              {item.variantLabel}
                            </span>
                          )}
                        </div>
                        <div className="grid gap-1.5 items-center" style={{ gridTemplateColumns: "60px 1fr 72px" }}>
                          <div className="px-2 py-1.5 rounded-xl text-xs text-gray-400 text-center"
                            style={{ background: "rgba(255,255,255,0.02)", border: "1.5px solid rgba(255,255,255,0.06)" }}>
                            {item.qty}
                          </div>
                          <div className="px-2 py-1.5 rounded-xl text-xs text-gray-400 text-right"
                            style={{ background: "rgba(255,255,255,0.02)", border: "1.5px solid rgba(255,255,255,0.06)" }}>
                            {item.unitPrice}
                            {item.variantUnit && <span className="text-[10px] text-gray-600 ml-0.5">/{item.variantUnit}</span>}
                          </div>
                          <p className="text-xs font-semibold text-right pr-1" style={{ color: lineTotal > 0 ? "#9ca3af" : "#4b5563" }}>
                            {lineTotal > 0 ? formatRs(lineTotal) : "—"}
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })
              ) : (
                <>
                  {form.items.map((item, idx) => (
                    <ItemRow key={idx} item={item} idx={idx} products={filteredProducts}
                      locations={locations}
                      allItems={form.items}
                      onChange={setItem} onRemove={removeItem}
                      canRemove={form.items.length > 1}
                      onOpenPicker={(i) => setPickerIdx(i)}
                      onStockError={handleStockError}
                      locked={false} />
                  ))}
                  <button type="button" onClick={addItem}
                    className="flex items-center gap-2 text-xs font-semibold px-3 py-2 rounded-xl w-fit transition-colors mt-1"
                    style={{ color: "#60A5FA", background: "rgba(37,99,235,0.08)", border: "1px solid rgba(37,99,235,0.2)" }}>
                    ➕ Add Another Item
                  </button>
                </>
              )}
            </div>
          </div>

          {/* ── Add More Purchase (Edit mode only) ── */}
          {initial && (() => {
            // Derive linked product from whatever is currently in additionalItems[0]
            const addDesc = additionalItems[0]?.description || "";
            const addProductId = additionalItems[0]?.productId || "";
            const linkedProduct = addProductId
              ? activeProducts.find(p => p.id === addProductId)
              : null;
            const linkedVariants = linkedProduct?.variants || [];

            // Common variant presets (independent of inventory)
            const commonVariantPresets = ["0.25", "0.5", "0.75", "1", "2", "5", "10", "20", "50"];
            const variantUnit = linkedProduct
              ? ({ weight: "kg", volume: "L", length: "m" }[linkedProduct.variantType] || "")
              : (additionalItems[0]?.variantUnit || "");

            // Show variant mode only if selected product actually has variants
            const showVariantMode = linkedVariants.length > 0;

            // variantMultiplier: e.g. "0.5 kg" → 0.5
            const curVariantLabel = additionalItems[0]?.variantLabel || "";
            const curVariantUnit  = additionalItems[0]?.variantUnit  || variantUnit;
            const variantMultiplier = curVariantLabel ? (parseFloat(curVariantLabel) > 0 ? parseFloat(curVariantLabel) : 1) : 1;

            // perKgRate: editable by user (stored in a separate state key "perKgRate")
            // We store it in additionalItems[0].perKgRate
            const curPerKgRate  = additionalItems[0]?.perKgRate  ?? "";
            const curQty        = additionalItems[0]?.qty        ?? "";
            // per unit price = variantMultiplier × perKgRate (readonly)
            const perUnitPrice  = curPerKgRate !== "" ? (variantMultiplier * Number(curPerKgRate)).toFixed(2) : "";
            const lineTotal     = (Number(curQty) || 0) * (Number(perUnitPrice) || 0);

            // For normal (non-variant) mode
            const curUnitPrice  = additionalItems[0]?.unitPrice  ?? "";
            const normalTotal   = (Number(curQty) || 0) * (Number(curUnitPrice) || 0);

            return (
              <div>
                {!showAddPurchase ? (
                  <button type="button"
                    onClick={() => {
                      setAdditionalItems([{
                        description:  "",
                        qty:          "",
                        unitPrice:    "",
                        perKgRate:    "",
                        productId:    "",
                        variantId:    "",
                        variantLabel: "",
                        variantUnit:  "",
                        stock:        "",
                      }]);
                      setAddSuggestions([]);
                      setShowAddSug(false);
                      setShowAddPurchase(true);
                    }}
                    className="flex items-center gap-2 text-xs font-semibold px-4 py-2.5 rounded-xl transition-all hover:scale-105"
                    style={{ color: "#f59e0b", background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.25)" }}>
                    ➕ Add More Purchase
                  </button>
                ) : (
                  <div className="rounded-xl"
                    style={{ border: "1px solid rgba(245,158,11,0.3)", background: "rgba(245,158,11,0.04)", overflow: "visible" }}>
                    {/* Header */}
                    <div className="flex items-center justify-between px-4 py-3"
                      style={{ borderBottom: "1px solid rgba(245,158,11,0.15)" }}>
                      <p className="text-xs font-bold uppercase tracking-widest" style={{ color: "#f59e0b" }}>
                        ➕ Add More Purchase
                      </p>
                      <button type="button" onClick={() => setShowAddPurchase(false)}
                        className="text-gray-500 hover:text-white text-sm transition-colors">✕</button>
                    </div>

                    <div className="p-4 flex flex-col gap-3">
                      {showVariantMode ? (
                        /* ── Variant mode ── */
                        <>
                          {/* Desktop headers */}
                          <div className="hidden sm:grid gap-2 text-[10px] font-bold uppercase tracking-widest text-gray-600 px-1"
                            style={{ gridTemplateColumns: "1fr 80px 110px 110px 80px" }}>
                            <span>Product</span>
                            <span className="text-center">Units</span>
                            <span className="text-right">Per {curVariantUnit || "unit"} Rate</span>
                            <span className="text-right">Per Unit (calc)</span>
                            <span className="text-right">Total</span>
                          </div>
                          {/* Desktop row */}
                          <div className="hidden sm:grid gap-2 items-center"
                            style={{ gridTemplateColumns: "1fr 80px 110px 110px 80px" }}>
                            {/* Product — editable with autocomplete */}
                            <div ref={addDescRef} className="relative">
                              <input
                                ref={addInputRef}
                                type="text"
                                placeholder="Search product..."
                                value={additionalItems[0]?.description || ""}
                                onChange={e => handleAddDescChange(e.target.value, e.target)}
                                onFocus={() => {
                                  if (addSuggestions.length > 0) {
                                    if (addInputRef.current) {
                                      const rect = addInputRef.current.getBoundingClientRect();
                                      setAddSugPos({ top: rect.bottom + 4, left: rect.left, width: rect.width });
                                    }
                                    setShowAddSug(true);
                                  }
                                }}
                                onBlur={() => setTimeout(() => setShowAddSug(false), 150)}
                                autoComplete="off"
                                style={{ ...base, paddingRight: 32, fontSize: 13 }}
                              />
                              <button type="button" onClick={() => setAddPickerIdx(0)}
                                title="Browse all products"
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-amber-400 transition-colors text-sm">
                                📦
                              </button>
                              {showAddSug && addSuggestions.length > 0 && (
                                <div className="absolute top-full left-0 right-0 mt-1 rounded-xl overflow-hidden z-[9999]"
                                  style={{ background: "#0d1117", border: "1px solid rgba(255,255,255,0.12)", boxShadow: "0 8px 32px rgba(0,0,0,0.8)" }}>
                                  {addSuggestions.map(p => {
                                    const hasVars = p.variantType !== "none" && p.variants?.length > 0;
                                    const totalStock = hasVars ? p.variants.reduce((s,v) => s+(parseInt(v.stock)||0),0) : (p.stock||0);
                                    return (
                                      <button key={p.id} type="button"
                                        onMouseDown={() => selectAddProduct(p)}
                                        className="w-full flex items-center justify-between px-3 py-2.5 text-left hover:bg-white/[0.04] transition-colors border-b border-white/[0.04] last:border-0">
                                        <div>
                                          <p className="text-white text-xs font-medium">{p.name}{hasVars && <span className="text-gray-500 text-[10px] ml-1">({p.variants.length} variants)</span>}</p>
                                          <p className="text-gray-500 text-[10px]">Stock: {totalStock}</p>
                                        </div>
                                        <p className="text-amber-400 text-xs font-bold ml-2">{hasVars ? "Select →" : formatRs(p.sellingPrice || p.price)}</p>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                            {/* Units — how many units (integer) */}
                            <input
                              type="number" inputMode="numeric" min="1" step="1" placeholder="Units"
                              value={curQty}
                              onChange={e => setAddItem(0, "qty", e.target.value)}
                              style={{ width:"100%", outline:"none", background:"rgba(255,255,255,0.04)", border:"1.5px solid rgba(245,158,11,0.3)", borderRadius:10, padding:"9px 8px", color:"#fff", fontSize:13, textAlign:"center" }}
                            />
                            {/* Per Kg/unit rate — EDITABLE */}
                            <input
                              type="number" inputMode="decimal" min="0" placeholder={`Per ${curVariantUnit || "unit"}`}
                              value={curPerKgRate}
                              onChange={e => {
                                const r = e.target.value;
                                setAddItem(0, "perKgRate", r);
                                // also update unitPrice = multiplier × rate
                                const pu = r !== "" ? (variantMultiplier * Number(r)) : "";
                                setAddItem(0, "unitPrice", pu !== "" ? String(pu) : "");
                              }}
                              style={{ width:"100%", outline:"none", background:"rgba(255,255,255,0.04)", border:"1.5px solid rgba(245,158,11,0.25)", borderRadius:10, padding:"9px 10px", color:"#f59e0b", fontSize:13, textAlign:"right" }}
                            />
                            {/* Per unit price — READONLY (multiplier × perKgRate) */}
                            <div className="px-2 py-2 rounded-xl text-sm text-right"
                              style={{ background: "rgba(255,255,255,0.02)", border: "1.5px solid rgba(255,255,255,0.06)", color: "#9ca3af" }}>
                              {perUnitPrice !== "" ? formatRs(perUnitPrice) : "—"}
                            </div>
                            {/* Total */}
                            <p className="text-xs font-bold text-right pr-1"
                              style={{ color: lineTotal > 0 ? "#f59e0b" : "#4b5563" }}>
                              {lineTotal > 0 ? formatRs(lineTotal) : "—"}
                            </p>
                          </div>

                          {/* Variant quick-pick buttons (shown on all screen sizes) */}
                          {curVariantUnit && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              <span className="text-[10px] text-gray-600 font-semibold uppercase tracking-wide self-center mr-1">Variant:</span>
                              {commonVariantPresets.map((preset) => {
                                const isActive = curVariantLabel === preset || curVariantLabel === `${preset} ${curVariantUnit}`;
                                return (
                                  <button key={preset} type="button"
                                    onClick={() => {
                                      const mult = parseFloat(preset);
                                      const pu = curPerKgRate !== "" ? (mult * Number(curPerKgRate)) : "";
                                      setAddItem(0, "variantLabel", preset);
                                      setAddItem(0, "unitPrice",    pu !== "" ? String(pu) : "");
                                    }}
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all hover:scale-105"
                                    style={{
                                      background: isActive ? "rgba(245,158,11,0.25)" : "rgba(255,255,255,0.05)",
                                      color:      isActive ? "#f59e0b" : "#6b7280",
                                      border:     `1.5px solid ${isActive ? "rgba(245,158,11,0.5)" : "rgba(255,255,255,0.08)"}`,
                                    }}>
                                    {preset} {curVariantUnit}
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {/* ── Size+Color variant picker for inventory size_range products ── */}
                          {linkedVariants.length > 0 && (() => {
                            const isSC = linkedVariants.some(v => v._sizeLabel);
                            const curVarId = additionalItems[0]?.variantId || "";
                            const addSrSize = additionalItems[0]?._pickedSize || "";

                            if (isSC) {
                              // Two-step: size chips → color chips
                              const uniqueSizes = [...new Set(linkedVariants.map(v => v._sizeLabel).filter(Boolean))]
                                .sort((a,b) => Number(a)-Number(b));
                              const colorsForSize = addSrSize
                                ? linkedVariants.map((v,i)=>({...v,_vi:i})).filter(v => v._sizeLabel === addSrSize)
                                : [];
                              return (
                                <div className="flex flex-col gap-2 pt-1">
                                  <div className="flex items-start gap-2 flex-wrap">
                                    <span className="text-[10px] text-gray-500 font-semibold uppercase tracking-wide mt-1 min-w-[36px]">Size:</span>
                                    <div className="flex flex-wrap gap-1.5">
                                      {uniqueSizes.map(sz => {
                                        const tot = linkedVariants.filter(v=>v._sizeLabel===sz).reduce((s,v)=>s+(parseInt(v.stock)||0),0);
                                        const isSel = addSrSize === sz;
                                        return (
                                          <button key={sz} type="button"
                                            onClick={() => {
                                              setAddItem(0,"_pickedSize",sz);
                                              setAddItem(0,"variantId","");
                                              setAddItem(0,"variantLabel","");
                                              setAddItem(0,"unitPrice","");
                                              setAddItem(0,"stock","");
                                            }}
                                            className="px-2.5 py-1 rounded-lg text-xs font-bold transition-all"
                                            style={{
                                              background: isSel ? "linear-gradient(135deg,#3b82f6,#2563eb)" : "rgba(59,130,246,0.08)",
                                              border:`1px solid ${isSel?"#3b82f6":"rgba(59,130,246,0.25)"}`,
                                              color: isSel?"#fff":"#93c5fd",
                                              opacity: tot===0?0.4:1,
                                            }}>
                                            {sz}{tot===0&&<span className="ml-1 text-[9px]">(out)</span>}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>
                                  {addSrSize && (
                                    <div className="flex items-start gap-2 flex-wrap">
                                      <span className="text-[10px] text-gray-500 font-semibold uppercase tracking-wide mt-1 min-w-[36px]">Color:</span>
                                      <div className="flex flex-wrap gap-1.5">
                                        {colorsForSize.map(variant => {
                                          const vId = variant.id || `var_${variant._vi}`;
                                          const isChosen = curVarId === vId;
                                          const cs = parseInt(variant.stock)||0;
                                          return (
                                            <button key={vId} type="button"
                                              onClick={() => {
                                                setAddItem(0,"variantId",vId);
                                                setAddItem(0,"variantLabel",variant.label||"");
                                                setAddItem(0,"unitPrice",String(variant.sellingPrice||variant.price||""));
                                                setAddItem(0,"perKgRate",String(variant.sellingPrice||variant.price||""));
                                                setAddItem(0,"stock",String(cs));
                                                setAddItem(0,"variantUnit","");
                                              }}
                                              className="flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold transition-all"
                                              style={{
                                                background: isChosen?"linear-gradient(135deg,#a855f7,#7c3aed)":"rgba(168,85,247,0.08)",
                                                border:`1px solid ${isChosen?"#a855f7":"rgba(168,85,247,0.25)"}`,
                                                color: isChosen?"#fff":"#c084fc",
                                                opacity: cs===0?0.4:1,
                                              }}>
                                              🎨 {variant._colorLabel}<span className="text-[9px] opacity-70 ml-0.5">({cs})</span>
                                            </button>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  )}
                                  {curVarId && (
                                    <div className="flex items-center gap-2">
                                      <span className="text-[10px] px-2 py-0.5 rounded-md font-semibold"
                                        style={{background:"rgba(52,211,153,0.1)",color:"#34d399"}}>
                                        ✓ {additionalItems[0]?.stock||0} in stock
                                      </span>
                                      <span className="text-[10px] text-amber-400 font-semibold">
                                        {formatRs(Number(additionalItems[0]?.unitPrice||0))}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              );
                            }

                            // Generic inventory variants (size, weight, etc.) — simple select
                            return (
                              <div className="flex items-center gap-2 flex-wrap pt-1">
                                <span className="text-[10px] text-gray-500 font-semibold uppercase tracking-wide min-w-[60px]">Variant:</span>
                                <select
                                  value={curVarId}
                                  onChange={e => {
                                    const vId = e.target.value;
                                    const v = linkedVariants.find((v,i) => (v.id||`var_${i}`) === vId);
                                    if (v) {
                                      setAddItem(0,"variantId",vId);
                                      setAddItem(0,"variantLabel",v.label||"");
                                      setAddItem(0,"unitPrice",String(v.sellingPrice||v.price||""));
                                      setAddItem(0,"perKgRate",String(v.sellingPrice||v.price||""));
                                      setAddItem(0,"stock",String(parseInt(v.stock)||0));
                                    } else {
                                      setAddItem(0,"variantId","");
                                      setAddItem(0,"variantLabel","");
                                      setAddItem(0,"unitPrice","");
                                      setAddItem(0,"stock","");
                                    }
                                  }}
                                  style={{...base,fontSize:12,padding:"6px 10px",maxWidth:"200px",background:"rgba(245,158,11,0.05)",borderColor:curVarId?"rgba(245,158,11,0.3)":"rgba(255,255,255,0.09)"}}>
                                  <option value="" style={{background:"#0d1117"}}>Select variant…</option>
                                  {linkedVariants.map((v,i) => {
                                    const vId = v.id||`var_${i}`;
                                    return <option key={vId} value={vId} style={{background:"#0d1117"}}>{v.label} — {formatRs(v.sellingPrice||v.price)} (Stock: {v.stock||0})</option>;
                                  })}
                                </select>
                              </div>
                            );
                          })()}

                          {/* Mobile stacked */}
                          <div className="sm:hidden flex flex-col gap-3">
                            <div className="relative">
                              <input
                                ref={addInputRef}
                                type="text"
                                placeholder="Search product..."
                                value={additionalItems[0]?.description || ""}
                                onChange={e => handleAddDescChange(e.target.value, e.target)}
                                onFocus={() => {
                                  if (addSuggestions.length > 0 && addInputRef.current) {
                                    const r = addInputRef.current.getBoundingClientRect();
                                    setAddSugPos({ top: r.bottom + 4, left: r.left, width: r.width });
                                    setShowAddSug(true);
                                  }
                                }}
                                onBlur={() => setTimeout(() => setShowAddSug(false), 150)}
                                autoComplete="off"
                                style={{ ...base, paddingRight: 32, fontSize: 13, width: "100%" }}
                              />
                              <button type="button" onClick={() => setAddPickerIdx(0)}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-amber-400 text-sm">📦</button>
                              {showAddSug && addSuggestions.length > 0 && (
                                <div className="absolute top-full left-0 right-0 mt-1 rounded-xl overflow-hidden z-[9999]"
                                  style={{ background: "#0d1117", border: "1px solid rgba(255,255,255,0.12)", boxShadow: "0 8px 32px rgba(0,0,0,0.8)" }}>
                                  {addSuggestions.map(p => (
                                    <button key={p.id} type="button"
                                      onMouseDown={() => selectAddProduct(p)}
                                      className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-white/[0.04] border-b border-white/[0.04] last:border-0">
                                      <p className="text-white text-xs font-medium">{p.name}</p>
                                      <p className="text-amber-400 text-xs font-bold">{formatRs(p.sellingPrice || p.price)}</p>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                            <div className="grid gap-2" style={{ gridTemplateColumns: "1fr 1fr" }}>
                              <div>
                                <label style={lbl}>Units (Qty)</label>
                                <input
                                  type="number" inputMode="numeric" min="1" step="1" placeholder="Units"
                                  value={curQty}
                                  onChange={e => setAddItem(0, "qty", e.target.value)}
                                  style={{ width:"100%", outline:"none", background:"rgba(255,255,255,0.04)", border:"1.5px solid rgba(245,158,11,0.3)", borderRadius:10, padding:"9px 8px", color:"#fff", fontSize:13, textAlign:"center" }}
                                />
                              </div>
                              <div>
                                <label style={lbl}>Per {curVariantUnit || "unit"} Rate</label>
                                <input
                                  type="number" inputMode="decimal" min="0"
                                  placeholder={`Per ${curVariantUnit || "unit"}`}
                                  value={curPerKgRate}
                                  onChange={e => {
                                    const r = e.target.value;
                                    setAddItem(0, "perKgRate", r);
                                    const pu = r !== "" ? (variantMultiplier * Number(r)) : "";
                                    setAddItem(0, "unitPrice", pu !== "" ? String(pu) : "");
                                  }}
                                  style={{ width:"100%", outline:"none", background:"rgba(255,255,255,0.04)", border:"1.5px solid rgba(245,158,11,0.25)", borderRadius:10, padding:"9px 10px", color:"#f59e0b", fontSize:13, textAlign:"right" }}
                                />
                              </div>
                            </div>
                            <div className="flex justify-between items-center">
                              <span className="text-[10px] text-gray-500">
                                Per unit: <span style={{ color: "#9ca3af" }}>{perUnitPrice !== "" ? formatRs(perUnitPrice) : "—"}</span>
                              </span>
                              <p className="text-xs font-bold"
                                style={{ color: lineTotal > 0 ? "#f59e0b" : "#4b5563" }}>
                                {lineTotal > 0 ? `Total: ${formatRs(lineTotal)}` : "Total: —"}
                              </p>
                            </div>
                          </div>
                        </>
                      ) : (
                        /* ── Normal mode: product + qty + rate + total ── */
                        <>
                          <div className="hidden sm:grid gap-2 text-[10px] font-bold uppercase tracking-widest text-gray-600 px-1"
                            style={{ gridTemplateColumns: "1fr 90px 110px 90px" }}>
                            <span>Product</span>
                            <span className="text-center">Qty</span>
                            <span className="text-right">Rate</span>
                            <span className="text-right">Total</span>
                          </div>
                          {/* Desktop row */}
                          <div className="hidden sm:grid gap-2 items-center"
                            style={{ gridTemplateColumns: "1fr 90px 110px 90px" }}>
                            <div ref={addDescRef} className="relative">
                              <input
                                ref={addInputRef}
                                type="text"
                                placeholder="Search product..."
                                value={additionalItems[0]?.description || ""}
                                onChange={e => handleAddDescChange(e.target.value, e.target)}
                                onFocus={() => {
                                  if (addSuggestions.length > 0 && addInputRef.current) {
                                    const r = addInputRef.current.getBoundingClientRect();
                                    setAddSugPos({ top: r.bottom + 4, left: r.left, width: r.width });
                                    setShowAddSug(true);
                                  }
                                }}
                                onBlur={() => setTimeout(() => setShowAddSug(false), 150)}
                                autoComplete="off"
                                style={{ ...base, paddingRight: 32, fontSize: 13 }}
                              />
                              <button type="button" onClick={() => setAddPickerIdx(0)}
                                title="Browse all products"
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-amber-400 transition-colors text-sm">
                                📦
                              </button>
                              {showAddSug && addSuggestions.length > 0 && (
                                <div className="absolute top-full left-0 right-0 mt-1 rounded-xl overflow-hidden z-[9999]"
                                  style={{ background: "#0d1117", border: "1px solid rgba(255,255,255,0.12)", boxShadow: "0 8px 32px rgba(0,0,0,0.8)" }}>
                                  {addSuggestions.map(p => {
                                    const hasVars = p.variantType !== "none" && p.variants?.length > 0;
                                    const totalStock = hasVars ? p.variants.reduce((s,v) => s+(parseInt(v.stock)||0),0) : (p.stock||0);
                                    return (
                                      <button key={p.id} type="button"
                                        onMouseDown={() => selectAddProduct(p)}
                                        className="w-full flex items-center justify-between px-3 py-2.5 text-left hover:bg-white/[0.04] transition-colors border-b border-white/[0.04] last:border-0">
                                        <div>
                                          <p className="text-white text-xs font-medium">{p.name}{hasVars && <span className="text-gray-500 text-[10px] ml-1">({p.variants.length} variants)</span>}</p>
                                          <p className="text-gray-500 text-[10px]">Stock: {totalStock}</p>
                                        </div>
                                        <p className="text-amber-400 text-xs font-bold ml-2">{hasVars ? "Select →" : formatRs(p.sellingPrice || p.price)}</p>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                            <input
                              type="number" inputMode="numeric" min="1" placeholder="Qty"
                              value={curQty}
                              onChange={e => setAddItem(0, "qty", e.target.value)}
                              style={{ width:"100%", outline:"none", background:"rgba(255,255,255,0.04)", border:"1.5px solid rgba(255,255,255,0.09)", borderRadius:10, padding:"9px 8px", color:"#fff", fontSize:13, textAlign:"center" }}
                            />
                            <input
                              type="number" inputMode="decimal" min="0" placeholder="Rate"
                              value={curUnitPrice}
                              onChange={e => setAddItem(0, "unitPrice", e.target.value)}
                              style={{ width:"100%", outline:"none", background:"rgba(255,255,255,0.04)", border:"1.5px solid rgba(255,255,255,0.09)", borderRadius:10, padding:"9px 10px", color:"#fff", fontSize:13, textAlign:"right" }}
                            />
                            <p className="text-xs font-bold text-right pr-1"
                              style={{ color: lineTotal > 0 ? "#f59e0b" : "#4b5563" }}>
                              {lineTotal > 0 ? formatRs(lineTotal) : "—"}
                            </p>
                          </div>
                          {/* Mobile stacked */}
                          <div className="sm:hidden flex flex-col gap-2">
                            <div className="relative">
                              <input
                                ref={addInputRef}
                                type="text"
                                placeholder="Search product..."
                                value={additionalItems[0]?.description || ""}
                                onChange={e => handleAddDescChange(e.target.value, e.target)}
                                onFocus={() => {
                                  if (addSuggestions.length > 0 && addInputRef.current) {
                                    const r = addInputRef.current.getBoundingClientRect();
                                    setAddSugPos({ top: r.bottom + 4, left: r.left, width: r.width });
                                    setShowAddSug(true);
                                  }
                                }}
                                onBlur={() => setTimeout(() => setShowAddSug(false), 150)}
                                autoComplete="off"
                                style={{ ...base, paddingRight: 32, fontSize: 13, width: "100%" }}
                              />
                              <button type="button" onClick={() => setAddPickerIdx(0)}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-amber-400 text-sm">📦</button>
                              {showAddSug && addSuggestions.length > 0 && (
                                <div className="absolute top-full left-0 right-0 mt-1 rounded-xl overflow-hidden z-[9999]"
                                  style={{ background: "#0d1117", border: "1px solid rgba(255,255,255,0.12)", boxShadow: "0 8px 32px rgba(0,0,0,0.8)" }}>
                                  {addSuggestions.map(p => (
                                    <button key={p.id} type="button"
                                      onMouseDown={() => selectAddProduct(p)}
                                      className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-white/[0.04] border-b border-white/[0.04] last:border-0">
                                      <p className="text-white text-xs font-medium">{p.name}</p>
                                      <p className="text-amber-400 text-xs font-bold">{formatRs(p.sellingPrice || p.price)}</p>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                            <div className="grid gap-2 items-center" style={{ gridTemplateColumns: "1fr 1fr" }}>
                              <div>
                                <label style={lbl}>Qty</label>
                                <input
                                  type="number" inputMode="numeric" min="1" placeholder="Qty"
                                  value={curQty}
                                  onChange={e => setAddItem(0, "qty", e.target.value)}
                                  style={{ width:"100%", outline:"none", background:"rgba(255,255,255,0.04)", border:"1.5px solid rgba(255,255,255,0.09)", borderRadius:10, padding:"9px 8px", color:"#fff", fontSize:13, textAlign:"center" }}
                                />
                              </div>
                              <div>
                                <label style={lbl}>Rate</label>
                                <input
                                  type="number" inputMode="decimal" min="0" placeholder="Rate"
                                  value={curUnitPrice}
                                  onChange={e => setAddItem(0, "unitPrice", e.target.value)}
                                  style={{ width:"100%", outline:"none", background:"rgba(255,255,255,0.04)", border:"1.5px solid rgba(255,255,255,0.09)", borderRadius:10, padding:"9px 10px", color:"#fff", fontSize:13, textAlign:"right" }}
                                />
                              </div>
                            </div>
                            <p className="text-xs font-bold text-right"
                              style={{ color: lineTotal > 0 ? "#f59e0b" : "#4b5563" }}>
                              {lineTotal > 0 ? `Total: ${formatRs(lineTotal)}` : "Total: —"}
                            </p>
                          </div>
                        </>
                      )}

                      {/* Preview */}
                      {hasAdditionalItems && (
                        <div className="mt-1 px-3 py-2 rounded-lg text-xs"
                          style={{ background: "rgba(52,211,153,0.06)", border: "1px solid rgba(52,211,153,0.2)", color: "#34d399" }}>
                          ✓ Save hone par <strong>{formatRs(additionalTotal)}</strong> invoice mein add hoga — balance barh jaayega
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* ── Discount ── */}
          <div>
            <p className={sect} style={{ color: "#F59E0B" }}>Discount</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FInput label="Discount Type">
                <StyledSelect value={form.discountType} onChange={set("discountType")}>
                  <option value="percent" style={{ background: "#0d1117" }}>Percentage (%)</option>
                  <option value="rupees"  style={{ background: "#0d1117" }}>Fixed Amount (Rs.)</option>
                </StyledSelect>
              </FInput>
              <FInput label={form.discountType === "percent" ? "Discount %" : "Discount (Rs.)"}>
                <StyledInput type="number" inputMode="decimal" min="0" step="0.01"
                  placeholder={form.discountType === "percent" ? "e.g. 10" : "e.g. 500"}
                  value={form.discountValue} onChange={set("discountValue")} />
              </FInput>
            </div>
          </div>

          {/* ── Payment ── */}
          <div>
            <p className={sect} style={{ color: "#34d399" }}>Payment Details</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FInput label="Amount Already Paid (Rs.)">
                <StyledInput type="number" inputMode="decimal" min="0" placeholder="0"
                  value={form.amountPaid} onChange={set("amountPaid")}
                  disabled={!!initial} />
              </FInput>

              {/* Edit mode: show this invoice status + customer total balance */}
              {initial && customerTotalBalance != null ? (
                <div className="rounded-xl p-3 flex flex-col justify-center gap-1"
                  style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.1)" }}>

                  {/* This invoice status */}
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] font-bold uppercase tracking-widest" style={{ color: "#9ca3af" }}>
                      This Invoice
                    </p>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                      style={{
                        background: autoStatus === "Paid" ? "rgba(52,211,153,0.15)" : autoStatus === "Partial" ? "rgba(251,191,36,0.15)" : "rgba(248,113,113,0.15)",
                        color: autoStatus === "Paid" ? "#34d399" : autoStatus === "Partial" ? "#fbbf24" : "#f87171",
                        border: `1px solid ${autoStatus === "Paid" ? "rgba(52,211,153,0.3)" : autoStatus === "Partial" ? "rgba(251,191,36,0.3)" : "rgba(248,113,113,0.3)"}`,
                      }}>
                      {autoStatus}
                    </span>
                  </div>

                  {/* Paid amount */}
                  {paid > 0 && (
                    <div className="flex items-center justify-between">
                      <p className="text-[10px] text-gray-500">Paid</p>
                      <p className="text-[11px] font-semibold" style={{ color: "#34d399" }}>{formatRs(paid)}</p>
                    </div>
                  )}

                  {/* Returns */}
                  {(initial._pastReturns?.length > 0) && (
                    <div className="flex items-center justify-between">
                      <p className="text-[10px] text-gray-500">Returned</p>
                      <p className="text-[11px] font-semibold" style={{ color: "#f87171" }}>
                        - {formatRs(totalPastReturns)}
                      </p>
                    </div>
                  )}

                  {/* This invoice balance or paid */}
                  <div className="flex items-center justify-between mt-0.5 pt-1.5"
                    style={{ borderTop: "1px solid rgba(255,255,255,0.07)" }}>
                    <p className="text-[10px] text-gray-500">Invoice Balance</p>
                    <p className="text-[11px] font-bold" style={{ color: displayBalance > 0 ? "#f87171" : "#34d399" }}>
                      {displayBalance > 0 ? formatRs(displayBalance) : "Cleared ✓"}
                    </p>
                  </div>

                  {/* Divider + Customer total */}
                  <div className="mt-1 pt-1.5 flex items-center justify-between"
                    style={{ borderTop: "1px dashed rgba(248,113,113,0.3)" }}>
                    <p className="text-[10px] font-bold uppercase tracking-widest" style={{ color: "#f87171" }}>
                      Customer Balance
                    </p>
                    <p className="text-sm font-black" style={{ color: customerTotalBalance > 0 ? "#f87171" : "#34d399" }}>
                      {formatRs(customerTotalBalance)}
                    </p>
                  </div>
                </div>

              ) : (
                /* New invoice mode: simple balance */
                <div className="rounded-xl p-3 flex flex-col justify-center"
                  style={{ background: displayBalance > 0 ? "rgba(248,113,113,0.06)" : "rgba(52,211,153,0.06)",
                    border: `1px solid ${displayBalance > 0 ? "rgba(248,113,113,0.2)" : "rgba(52,211,153,0.2)"}` }}>
                  <p className="text-[10px] font-bold uppercase tracking-widest mb-0.5"
                    style={{ color: displayBalance > 0 ? "#f87171" : "#34d399" }}>
                    {displayBalance > 0 ? "Balance Due" : "Fully Paid ✓"}
                  </p>
                  <p className="text-white font-black text-base">{formatRs(displayBalance)}</p>
                  <p className="text-gray-500 text-[10px] mt-0.5">
                    Status: <span className="font-semibold" style={{
                      color: autoStatus === "Paid" ? "#34d399" : autoStatus === "Partial" ? "#fbbf24" : "#f87171"
                    }}>{autoStatus}</span>
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* ── Dates ── */}
          <div>
            <p className={sect} style={{ color: "#2563EB" }}>Dates & Terms</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FInput label="Invoice Date" req>
                <StyledInput type="date" value={form.invoiceDate} onChange={set("invoiceDate")} req />
              </FInput>
              <FInput label="Due Date (Payment Deadline)">
                <StyledInput type="date" value={form.dueDate} onChange={set("dueDate")} />
              </FInput>
            </div>
          </div>

          {/* ── Early Payment Condition ── */}
          <div>
            <p className={sect} style={{ color: "#fbbf24" }}>
              Early Payment Condition
              <span className="ml-2 text-gray-600 normal-case tracking-normal font-normal">(optional)</span>
            </p>
            <p className="text-gray-600 text-xs mb-3">Pay within X days → get Y% extra discount</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FInput label="Pay within (days)">
                <StyledInput type="number" inputMode="numeric" min="1" placeholder="e.g. 7"
                  value={form.earlyDiscountDays} onChange={set("earlyDiscountDays")} />
              </FInput>
              <FInput label="Bonus Discount (%)">
                <StyledInput type="number" inputMode="decimal" min="0" max="100" placeholder="e.g. 5"
                  value={form.earlyDiscountPercent} onChange={set("earlyDiscountPercent")} />
              </FInput>
            </div>
            {form.earlyDiscountDays && form.earlyDiscountPercent && (
              <div className="mt-2 px-3 py-2 rounded-xl text-xs font-medium"
                style={{ background: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.2)", color: "#fbbf24" }}>
                💡 Pay within {form.earlyDiscountDays} days → get extra {form.earlyDiscountPercent}% off
              </div>
            )}
          </div>

          {/* ── Note ── */}
          <FInput label="Note / Remarks (optional)">
            <StyledTextarea placeholder="Any additional remarks or terms..." value={form.note} onChange={set("note")} rows={2} />
          </FInput>

          {/* ── Summary bar ── */}
          <div className="rounded-2xl p-4 grid grid-cols-2 sm:grid-cols-4 gap-3"
            style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)" }}>
            {[
              { label: "Subtotal",  val: formatRs(subtotal),           color: "#fff"     },
              { label: "Discount",  val: `- ${formatRs(discount)}`,    color: "#fbbf24"  },
              { label: "Paid",      val: formatRs(paid),               color: "#34d399"  },
              {
                label: initial && customerTotalBalance != null ? "Cust. Balance" : "Balance",
                val:   formatRs(initial && customerTotalBalance != null ? customerTotalBalance : displayBalance),
                color: (initial && customerTotalBalance != null ? customerTotalBalance : displayBalance) > 0 ? "#f87171" : "#34d399",
              },
            ].map(s => (
              <div key={s.label} className="text-center">
                <p className="text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-0.5">{s.label}</p>
                <p className="font-black text-sm" style={{ color: s.color }}>{s.val}</p>
              </div>
            ))}
          </div>

          {/* ── Actions ── */}
          <div className="flex gap-3">
            <button type="button" onClick={onClose}
              className="flex-1 py-3 rounded-2xl text-sm font-semibold transition-colors"
              style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#9ca3af" }}>
              Cancel
            </button>
            <button type="submit" disabled={saving}
              className="flex-1 py-3 rounded-2xl text-sm font-black transition-all"
              style={{ background: "linear-gradient(135deg,#F59E0B,#D97706)",
                color: "#000", opacity: saving ? 0.7 : 1, cursor: saving ? "not-allowed" : "pointer" }}>
              {saving ? "Saving..." : initial ? "Update Invoice →" : "Save Invoice →"}
            </button>
          </div>

        </form>
      </div>
    </div>

    {/* product picker modal — for existing items */}
    {pickerIdx !== null && (
      <ProductPickerModal
        products={filteredProducts}
        locations={locations}
        onSelect={handlePickerSelect}
        onClose={() => setPickerIdx(null)}
      />
    )}
    {/* product picker modal — for additional items */}
    {addPickerIdx !== null && (
      <ProductPickerModal
        products={filteredProducts}
        locations={locations}
        onSelect={handleAddPickerSelect}
        onClose={() => setAddPickerIdx(null)}
      />
    )}
    </>
  );
}
