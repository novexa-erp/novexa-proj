"use client";
import { useMemo, useState } from "react";

function formatRs(value) {
  return "Rs. " + Number(value || 0).toLocaleString("en-PK");
}

export default function CustomerAddSellModal({ products, defaultDate, availableCredit = 0, saving, onClose, onSave }) {
  const [query, setQuery] = useState("");
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [variantId, setVariantId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [unitPrice, setUnitPrice] = useState("");
  const [date, setDate] = useState(defaultDate);
  const [showSuggestions, setShowSuggestions] = useState(false);

  const variants = selectedProduct?.variants || [];
  const hasVariants = variants.length > 0;
  const selectedVariant = variants.find((variant, index) =>
    (variant.id || `var_${index}`) === variantId
  );
  const availableStock = selectedProduct
    ? hasVariants
      ? Number(selectedVariant?.stock) || 0
      : Number(selectedProduct.stock) || 0
    : null;
  const itemTotal = (Number(quantity) || 0) * (Number(unitPrice) || 0);
  const creditUsed = Math.min(Number(availableCredit) || 0, itemTotal);
  const suggestions = useMemo(() => {
    const search = query.trim().toLowerCase();
    if (!search || selectedProduct) return [];
    return (products || [])
      .filter(product =>
        !product.deleted &&
        ((product.name || "").toLowerCase().startsWith(search) ||
          (product.name || "").toLowerCase().includes(search))
      )
      .slice(0, 8);
  }, [products, query, selectedProduct]);

  function chooseProduct(product) {
    setSelectedProduct(product);
    setQuery(product.name || "");
    setVariantId("");
    setUnitPrice(product.variants?.length ? "" : String(product.sellingPrice || product.price || ""));
    setShowSuggestions(false);
  }

  function handleProductChange(value) {
    setQuery(value);
    setSelectedProduct(null);
    setVariantId("");
    setUnitPrice("");
    setShowSuggestions(true);
  }

  function handleSubmit(event) {
    event.preventDefault();
    const qty = Number(quantity);
    const rate = Number(unitPrice);
    if (!query.trim() || !date || !Number.isInteger(qty) || qty < 1 || !Number.isFinite(rate) || rate < 0) return;
    if (selectedProduct && hasVariants && !selectedVariant) return;
    if (selectedProduct && qty > availableStock) return;

    const variantUnit = selectedProduct
      ? ({ weight: "kg", volume: "L", length: "m" }[selectedProduct.variantType] || "")
      : "";
    onSave({
      date,
      item: {
        description: query.trim(),
        qty,
        unitPrice: String(rate),
        productId: selectedProduct?.id || "",
        locationId: selectedProduct?.locationId || "",
        variantId,
        variantLabel: selectedVariant?.label || "",
        variantUnit,
      },
    });
  }

  const canSave = query.trim() &&
    date &&
    Number.isInteger(Number(quantity)) &&
    Number(quantity) > 0 &&
    unitPrice !== "" &&
    Number.isFinite(Number(unitPrice)) &&
    Number(unitPrice) >= 0 &&
    (!selectedProduct || !hasVariants || Boolean(selectedVariant)) &&
    (!selectedProduct || Number(quantity) <= availableStock);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.82)", backdropFilter: "blur(7px)" }}
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl overflow-visible"
        style={{ background: "#0d1117", border: "1px solid rgba(245,158,11,0.3)", boxShadow: "0 24px 64px rgba(0,0,0,0.6)" }}
      >
        <div className="flex items-center justify-between px-5 py-4 rounded-t-2xl"
          style={{ borderBottom: "1px solid rgba(245,158,11,0.15)", background: "rgba(245,158,11,0.05)" }}>
          <div>
            <h3 className="text-white font-black text-base">Add Sell</h3>
            <p className="text-gray-500 text-xs">Add a sale to this customer invoice</p>
          </div>
          <button type="button" onClick={onClose}
            className="w-8 h-8 rounded-xl text-gray-500 hover:text-white hover:bg-white/10">✕</button>
        </div>

        <div className="p-5 flex flex-col gap-4">
          <div className="relative">
            <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">
              Product
            </label>
            <input
              type="text"
              required
              autoComplete="off"
              value={query}
              placeholder="Search product or enter item name..."
              onChange={event => handleProductChange(event.target.value)}
              onFocus={() => setShowSuggestions(true)}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 120)}
              className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5"
              style={{ background: "rgba(255,255,255,0.05)", border: "1.5px solid rgba(255,255,255,0.1)" }}
            />
            {showSuggestions && suggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-20 rounded-xl overflow-hidden"
                style={{ background: "#111827", border: "1px solid rgba(255,255,255,0.12)", boxShadow: "0 12px 30px rgba(0,0,0,0.65)" }}>
                {suggestions.map(product => {
                  const hasProductVariants = product.variants?.length > 0;
                  const stock = hasProductVariants
                    ? product.variants.reduce((sum, variant) => sum + (Number(variant.stock) || 0), 0)
                    : Number(product.stock) || 0;
                  return (
                    <button
                      key={product.id}
                      type="button"
                      onMouseDown={event => event.preventDefault()}
                      onClick={() => chooseProduct(product)}
                      className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-white/[0.05] border-b border-white/[0.05] last:border-0"
                    >
                      <span className="text-white text-sm">{product.name}</span>
                      <span className="text-right shrink-0">
                        <span className="block text-amber-400 text-xs font-bold">
                          {hasProductVariants ? `${product.variants.length} variants` : formatRs(product.sellingPrice || product.price)}
                        </span>
                        <span className="block text-gray-500 text-[10px]">Stock: {stock}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {selectedProduct && hasVariants && (
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">
                Variant
              </label>
              <select
                required
                value={variantId}
                onChange={event => {
                  const nextId = event.target.value;
                  const variant = variants.find((item, index) => (item.id || `var_${index}`) === nextId);
                  setVariantId(nextId);
                  setUnitPrice(variant ? String(variant.sellingPrice || variant.price || "") : "");
                }}
                className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5"
                style={{ colorScheme: "dark", background: "#151a21", border: "1.5px solid rgba(255,255,255,0.1)" }}
              >
                <option value="">Select variant</option>
                {variants.map((variant, index) => {
                  const id = variant.id || `var_${index}`;
                  return (
                    <option key={id} value={id}>
                      {variant.label || `Variant ${index + 1}`} · {formatRs(variant.sellingPrice || variant.price)} · Stock: {variant.stock || 0}
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">Qty</label>
              <input type="number" min="1" step="1" required value={quantity}
                onChange={event => setQuantity(event.target.value)}
                className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5 text-center"
                style={{ background: "rgba(255,255,255,0.05)", border: "1.5px solid rgba(255,255,255,0.1)" }} />
              {selectedProduct && (
                <p className={`text-[10px] mt-1 ${Number(quantity) > availableStock ? "text-red-400" : "text-gray-500"}`}>
                  Stock available: {availableStock}
                </p>
              )}
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">Unit Price</label>
              <input type="number" min="0" step="0.01" required value={unitPrice}
                onChange={event => setUnitPrice(event.target.value)}
                className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5 text-right"
                style={{ background: "rgba(255,255,255,0.05)", border: "1.5px solid rgba(255,255,255,0.1)" }} />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl px-4 py-3"
            style={{ background: "rgba(245,158,11,0.07)", border: "1px solid rgba(245,158,11,0.2)" }}>
            <span className="text-gray-400 text-sm font-semibold">Total</span>
            <span className="text-amber-400 text-lg font-black">{formatRs(itemTotal)}</span>
          </div>
          {creditUsed > 0 && (
            <p className="text-xs text-emerald-400 -mt-2">
              Customer credit applied: {formatRs(creditUsed)} · Due after credit: {formatRs(itemTotal - creditUsed)}
            </p>
          )}

          <div>
            <label className="block text-[10px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">
              Sale Date
            </label>
            <input type="date" required value={date} onChange={event => setDate(event.target.value)}
              className="w-full rounded-xl text-white text-sm outline-none px-3 py-2.5"
              style={{ colorScheme: "dark", background: "rgba(255,255,255,0.05)", border: "1.5px solid rgba(255,255,255,0.1)" }} />
          </div>

          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose}
              className="flex-1 py-3 rounded-xl text-sm font-semibold"
              style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#9ca3af" }}>
              Cancel
            </button>
            <button type="submit" disabled={!canSave || saving}
              className="flex-1 py-3 rounded-xl text-sm font-black"
              style={{ background: canSave ? "linear-gradient(135deg,#F59E0B,#D97706)" : "rgba(245,158,11,0.15)", color: canSave ? "#000" : "#6b7280", opacity: saving ? 0.7 : 1 }}>
              {saving ? "Saving..." : "Add Sell"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
