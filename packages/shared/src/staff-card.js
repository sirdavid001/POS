// One staff ID card design for the POS app and the website: the store's logo,
// name and contact details, the staff member's photo, role and number, and
// the register barcode on the back. Credit-card size (85.6 x 54 mm).
// Each app imports staff-card.css alongside this module.

export const STAFF_ROLE_TITLES = Object.freeze({ admin: 'Store admin', manager: 'Manager', cashier: 'Cashier' });

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ENTITIES[character]);

function safeImage(value) {
  const text = String(value || '');
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(text)) return text;
  if (/^https:\/\/[^\s"'<>]+$/i.test(text)) return text;
  return '';
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts.at(-1)[0] : (parts[0] || '?').slice(0, 2)).toUpperCase();
}

export function staffNumber(profile, store) {
  return `${String(store?.id ?? 0).padStart(2, '0')}-${String(profile?.id ?? 0).padStart(4, '0')}`;
}

function issuedOn(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function staffCardMarkup({ profile, store }) {
  const logo = safeImage(store?.logo_url);
  const photo = safeImage(profile?.staff_photo);
  const role = STAFF_ROLE_TITLES[profile?.role] || 'Staff';
  const contact = [store?.phone, store?.email].filter(Boolean).map(escape).join('<span aria-hidden="true"> · </span>');
  return `
    <div class="qp-id-sheet">
      <section class="qp-id-card qp-id-front" aria-label="Front of staff ID card">
        <header class="qp-id-band">
          <span class="qp-id-logo">${logo ? `<img src="${escape(logo)}" alt="">` : ''}</span>
          <span class="qp-id-store"><strong${String(store?.name || '').length > 28 ? ' class="qp-id-long"' : ''}>${escape(store?.name)}</strong><span>Staff identity card</span></span>
        </header>
        <div class="qp-id-body">
          ${logo ? `<img class="qp-id-watermark" src="${escape(logo)}" alt="">` : ''}
          <span class="qp-id-photo">${photo ? `<img src="${escape(photo)}" alt="">` : `<span>${escape(initials(profile?.name))}</span>`}</span>
          <div class="qp-id-person">
            <strong class="qp-id-name">${escape(profile?.name)}</strong>
            <span class="qp-id-role">${escape(role)}</span>
            <dl class="qp-id-facts">
              <div><dt>Staff no.</dt><dd>${escape(staffNumber(profile, store))}</dd></div>
              <div><dt>Issued</dt><dd>${escape(issuedOn(profile?.staff_badge_issued_at))}</dd></div>
            </dl>
          </div>
        </div>
        <footer class="qp-id-foot">${contact}</footer>
      </section>
      <section class="qp-id-card qp-id-back" aria-label="Back of staff ID card">
        <header class="qp-id-back-head"><strong>Register access</strong><span>Scan at the register to sign in</span></header>
        <svg class="qp-id-barcode" data-staff-card-barcode role="img" aria-label="Staff badge barcode"></svg>
        <div class="qp-id-return">
          <p>This card belongs to <strong>${escape(store?.name)}</strong>. If found, please return it to:</p>
          <p class="qp-id-address">${escape(store?.address)}<br>${contact}</p>
        </div>
        <div class="qp-id-sign"><span></span>Authorised signature</div>
        <footer class="qp-id-terms">Not transferable. Report a lost card to your manager straight away.</footer>
      </section>
    </div>`;
}

// Fills `container` with both sides of the card and draws the barcode with the
// app's JsBarcode function.
export function renderStaffCard(container, { profile, store, badge, barcode }) {
  container.innerHTML = staffCardMarkup({ profile, store });
  const svg = container.querySelector('[data-staff-card-barcode]');
  barcode(svg, badge, { format: 'CODE128', displayValue: false, width: 2, height: 60, margin: 8, marginTop: 4, marginBottom: 4 });
  const size = [svg.getAttribute('width'), svg.getAttribute('height')].map(parseFloat);
  if (size.every(Number.isFinite)) svg.setAttribute('viewBox', `0 0 ${size.join(' ')}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  return container.querySelector('.qp-id-sheet');
}
