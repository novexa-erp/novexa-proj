const isPreviousBalanceItem = item =>
  (item.description || "").startsWith("Previous Balance");

function isSamePurchaseItem(invoiceItem, purchaseItem) {
  return (
    (invoiceItem.description || "") === (purchaseItem.description || "") &&
    (invoiceItem.productId || "") === (purchaseItem.productId || "") &&
    (invoiceItem.variantId || "") === (purchaseItem.variantId || "") &&
    (invoiceItem.variantLabel || "") === (purchaseItem.variantLabel || "") &&
    (Number(invoiceItem.unitPrice) || 0) === (Number(purchaseItem.unitPrice) || 0) &&
    (Number(invoiceItem.qty) || 0) === (Number(purchaseItem.qty) || 0)
  );
}

export function getInvoiceOriginalItems(invoice, payments = []) {
  const items = (invoice.items || []).map(item => ({ ...item }));
  const removedIndexes = new Set();
  const purchases = payments.filter(
    payment =>
      payment.type === "purchase" &&
      payment.invoiceId === invoice.id &&
      !payment.independentPurchase
  );

  purchases.forEach(purchase => {
    (purchase.items || []).forEach(purchaseItem => {
      for (let index = items.length - 1; index >= 0; index -= 1) {
        if (
          !removedIndexes.has(index) &&
          !isPreviousBalanceItem(items[index]) &&
          isSamePurchaseItem(items[index], purchaseItem)
        ) {
          removedIndexes.add(index);
          break;
        }
      }
    });
  });

  return items.filter((_, index) => !removedIndexes.has(index));
}

export function getInvoiceBaseAmount(invoice, payments = [], getItemMultiplier = () => 1) {
  const items = getInvoiceOriginalItems(invoice, payments);
  if (items.length === 0) {
    return Number(invoice.actualAmount ?? invoice.originalAmount ?? invoice.amount) || 0;
  }

  const previousBalance = items
    .filter(isPreviousBalanceItem)
    .reduce(
      (sum, item) =>
        sum +
        (Number(item.qty) || 0) *
          getItemMultiplier(item) *
          (Number(item.unitPrice) || 0),
      0
    );
  const productsSubtotal = items
    .filter(item => !isPreviousBalanceItem(item))
    .reduce(
      (sum, item) =>
        sum +
        (Number(item.qty) || 0) *
          getItemMultiplier(item) *
          (Number(item.unitPrice) || 0),
      0
    );
  const discount = invoice.discountType === "percent"
    ? productsSubtotal * (Number(invoice.discountValue) || 0) / 100
    : Math.min(Number(invoice.discountValue) || 0, productsSubtotal);

  // Return only actual sold items amount (exclude previous balance)
  // Previous balance is tracked separately for balance calculation but not for revenue
  return Math.max(0, productsSubtotal - discount);
}

export function getInvoicePurchaseTotal(invoiceId, payments = []) {
  return payments
    .filter(payment => payment.type === "purchase" && payment.invoiceId === invoiceId)
    .reduce((sum, payment) => sum + (Number(payment.purchaseAmount) || 0), 0);
}

export function getInvoicePurchaseCreditApplied(invoiceId, payments = []) {
  return payments
    .filter(payment => payment.type === "purchase" && payment.invoiceId === invoiceId)
    .reduce((sum, payment) => sum + (Number(payment.creditApplied) || 0), 0);
}

export function getInvoiceBalance(invoice, payments = [], getItemMultiplier) {
  const returnsTotal = payments
    .filter(payment => payment.type === "return" && payment.invoiceId === invoice.id)
    .reduce((sum, payment) => sum + (Number(payment.returnAmount) || 0), 0);
  return Math.max(
    0,
    getInvoiceBaseAmount(invoice, payments, getItemMultiplier) +
      getInvoicePurchaseTotal(invoice.id, payments) -
      getInvoicePurchaseCreditApplied(invoice.id, payments) -
      (Number(invoice.amountPaid) || 0) -
      returnsTotal
  );
}
