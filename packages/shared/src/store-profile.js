// The store details every QuickPOS store must complete before it can be
// activated. They print on receipts and on staff ID cards, so none of them is
// optional. Used by the API, the POS app and the website.

export const STORE_CURRENCIES = Object.freeze([
  Object.freeze({ code: 'NGN', symbol: '₦', name: 'Nigerian Naira' }),
  Object.freeze({ code: 'USD', symbol: '$', name: 'US Dollar' }),
]);

export const STORE_CURRENCY_CODES = Object.freeze(STORE_CURRENCIES.map(({ code }) => code));

export function currencyLabel(code) {
  const currency = STORE_CURRENCIES.find((item) => item.code === code);
  return currency ? `${currency.symbol} ${currency.name} (${currency.code})` : String(code || '');
}

// Shown as examples in the receipt fields. Owners replace them with their own.
export const RECEIPT_EXAMPLES = Object.freeze({
  header: 'Welcome to Mama Nkechi Supermarket. Open daily, 8am to 9pm.',
  footer: 'Thank you for shopping with us. Goods in good condition can be returned within 7 days with this receipt.',
});

export const STORE_LOGO_LIMIT = 300000;
const inlineLogo = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export function isStoreLogo(value) {
  const text = String(value || '');
  if (inlineLogo.test(text)) return text.length <= STORE_LOGO_LIMIT;
  return /^https:\/\/[^\s]+$/i.test(text) && text.length <= 2048;
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Each required detail, in the order the forms show them.
export const STORE_PROFILE_FIELDS = Object.freeze([
  Object.freeze({ field: 'name', label: 'store name', valid: (value) => String(value || '').trim().length >= 2 }),
  Object.freeze({ field: 'logo_url', label: 'store logo', valid: isStoreLogo }),
  Object.freeze({ field: 'email', label: 'store email', valid: (value) => emailPattern.test(String(value || '').trim()) }),
  Object.freeze({ field: 'phone', label: 'phone number', valid: (value) => String(value || '').replace(/\D/g, '').length >= 7 }),
  Object.freeze({ field: 'address', label: 'store address', valid: (value) => String(value || '').trim().length >= 5 }),
  Object.freeze({ field: 'currency', label: 'currency', valid: (value) => STORE_CURRENCY_CODES.includes(String(value || '')) }),
  Object.freeze({ field: 'receipt_header', label: 'receipt header', valid: (value) => String(value || '').trim().length >= 2 }),
  Object.freeze({ field: 'receipt_footer', label: 'receipt footer', valid: (value) => String(value || '').trim().length >= 2 }),
]);

// What a staff ID card prints from the store.
const ID_CARD_FIELDS = new Set(['name', 'logo_url', 'email', 'phone', 'address']);

export function missingStoreDetails(store, { forIdCard = false } = {}) {
  return STORE_PROFILE_FIELDS
    .filter(({ field }) => !forIdCard || ID_CARD_FIELDS.has(field))
    .filter(({ field, valid }) => !valid(store?.[field]))
    .map(({ field, label }) => ({ field, label }));
}

export function isStoreProfileComplete(store) {
  return missingStoreDetails(store).length === 0;
}

function listLabels(missing) {
  const labels = missing.map(({ label }) => label);
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}

export function storeProfileMessage(missing, action = 'activate QuickPOS') {
  if (!missing.length) return '';
  return `Complete your store settings to ${action}. Add your ${listLabels(missing)}.`;
}
