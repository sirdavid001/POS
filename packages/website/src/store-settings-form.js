// Store settings form for the website account: used on the Store settings
// page and as the "Store details" step before activation. Every field except
// tax rate is required, because they print on receipts and staff ID cards.
import {
  RECEIPT_EXAMPLES,
  STORE_CURRENCIES,
  currencyLabel,
  missingStoreDetails,
  storeProfileMessage,
} from '../../shared/src/store-profile.js';
import { errorText } from './user-errors.js';
import './store-settings-form.css';

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ENTITIES[character]);

const FIELD_NAMES = {
  name: 'name', logo_url: 'logo', email: 'email', phone: 'phone', address: 'address',
  currency: 'currency', receipt_header: 'receipt_header', receipt_footer: 'receipt_footer',
};

export function storeSettingsFields(store, idPrefix = 'store') {
  const currency = STORE_CURRENCIES.some(({ code }) => code === store?.currency) ? store.currency : 'NGN';
  const logo = store?.logo_url || '';
  return `
    <div class="span-2 store-logo-field" data-store-logo>
      <span class="store-logo-label" id="${idPrefix}-logo-label">Store logo</span>
      <div class="store-logo-row">
        <div class="store-logo-preview" data-store-logo-preview aria-labelledby="${idPrefix}-logo-label">
          ${logo ? `<img src="${escape(logo)}" alt="Store logo">` : '<span>No logo yet</span>'}
        </div>
        <div class="store-logo-actions">
          <label class="button button-secondary" for="${idPrefix}-logo">${logo ? 'Change logo' : 'Upload logo'}</label>
          <input class="store-logo-input" type="file" id="${idPrefix}-logo" name="logo" accept="image/png,image/jpeg,image/webp" aria-describedby="${idPrefix}-logo-help">
          <p id="${idPrefix}-logo-help">Required. PNG, JPG or WebP. It prints on receipts and staff ID cards.</p>
          <span class="store-logo-status" role="status"></span>
        </div>
      </div>
    </div>
    <label>Store name<input name="name" autocomplete="organization" value="${escape(store?.name)}" required minlength="2"></label>
    <label>Store email<input name="email" type="email" autocomplete="email" value="${escape(store?.email)}" required spellcheck="false"></label>
    <label>Phone number<input name="phone" type="tel" inputmode="tel" autocomplete="tel" value="${escape(store?.phone)}" required placeholder="+234 803 000 0000"></label>
    <label>Currency<select name="currency" required>
      ${STORE_CURRENCIES.map(({ code }) => `<option value="${code}"${code === currency ? ' selected' : ''}>${escape(currencyLabel(code))}</option>`).join('')}
    </select></label>
    <label class="span-2">Store address<input name="address" autocomplete="street-address" value="${escape(store?.address)}" required placeholder="Street, area and city"></label>
    <label>Tax rate (%) <span class="field-optional">optional</span><input name="tax_rate" type="number" min="0" max="100" step="0.01" value="${escape(store?.tax_rate ?? '')}"></label>
    <p class="span-2 store-receipt-help">Receipt messages are required. The grey text is an example: replace it with your own.</p>
    <label class="span-2">Receipt header<textarea name="receipt_header" rows="3" maxlength="500" required placeholder="Example: ${escape(RECEIPT_EXAMPLES.header)}">${escape(store?.receipt_header)}</textarea></label>
    <label class="span-2">Receipt footer<textarea name="receipt_footer" rows="3" maxlength="500" required placeholder="Example: ${escape(RECEIPT_EXAMPLES.footer)}">${escape(store?.receipt_footer)}</textarea></label>
  `;
}

// Shrinks the logo to at most 240px so it stays small to store and print.
async function resizeLogo(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Choose a PNG, JPG or WebP image.');
  if (file.size > 5 * 1024 * 1024) throw new Error('Choose an image under 5 MB.');
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('That image could not be read.'));
      img.src = url;
    });
    const scale = Math.min(1, 240 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    let dataUrl = canvas.toDataURL('image/webp', 0.9);
    if (!dataUrl.startsWith('data:image/webp')) dataUrl = canvas.toDataURL('image/png');
    if (dataUrl.length > 240000) throw new Error('That logo is too detailed. Try a simpler or smaller image.');
    return dataUrl;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Wires up the logo upload, checks every required field, and saves.
export function bindStoreSettingsForm(form, { api, store, submitLabel, onSaved, onError }) {
  if (!form) return;
  let logoUrl = store?.logo_url || '';
  const preview = form.querySelector('[data-store-logo-preview]');
  const input = form.querySelector('.store-logo-input');
  const status = form.querySelector('.store-logo-status');
  const button = form.querySelector('button[type="submit"]');

  input?.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    status.textContent = 'Preparing logo…';
    try {
      logoUrl = await resizeLogo(file);
      preview.replaceChildren(Object.assign(document.createElement('img'), { src: logoUrl, alt: 'Store logo' }));
      form.querySelector(`label[for="${input.id}"]`).textContent = 'Change logo';
      status.textContent = 'Logo ready. Save to keep it.';
    } catch (error) {
      status.textContent = errorText(error, 'That logo could not be used.');
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const payload = {
      name: String(data.get('name') || '').trim(),
      email: String(data.get('email') || '').trim(),
      phone: String(data.get('phone') || '').trim(),
      address: String(data.get('address') || '').trim(),
      currency: String(data.get('currency') || ''),
      receipt_header: String(data.get('receipt_header') || '').trim(),
      receipt_footer: String(data.get('receipt_footer') || '').trim(),
      logo_url: logoUrl,
    };
    const taxRate = String(data.get('tax_rate') || '').trim();
    if (taxRate) payload.tax_rate = Number(taxRate);

    const missing = missingStoreDetails(payload);
    if (missing.length) {
      onError(storeProfileMessage(missing, 'save them'));
      const first = form.elements[FIELD_NAMES[missing[0].field]];
      first?.focus();
      return;
    }

    button.disabled = true;
    button.textContent = 'Saving…';
    try {
      await api.patch('/account/store', payload);
      await onSaved();
    } catch (error) {
      onError(errorText(error, 'Could not update store settings'));
      button.disabled = false;
      button.textContent = submitLabel;
    }
  });
}
