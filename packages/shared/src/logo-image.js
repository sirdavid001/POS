/* global document, FileReader, Image */
// Turns the logo a store owner picks into a small image for receipts and
// staff ID cards, in the website and the POS app alike.
//
// The file is read with FileReader into a data: URL. Both apps' security
// policies allow data: images, while the website's does not allow blob:
// URLs, so URL.createObjectURL would make every logo fail to load there.

export const LOGO_MAX_SIDE = 240;
export const LOGO_MAX_FILE_BYTES = 10 * 1024 * 1024;
// Kept under the API's 300 KB logo limit (shared/src/store-profile.js).
const LOGO_MAX_DATA_URL = 240000;
const LOGO_TYPES = /^image\/(?:png|jpeg|webp)$/;
const LOGO_FILE_NAMES = /\.(?:png|jpe?g|webp)$/i;
const UNREADABLE = 'That image could not be opened. Save it again as a PNG or JPG and try once more.';

// Some phones and file managers leave the file type empty; the name decides then.
export function isLogoFile(file) {
  if (!file) return false;
  if (LOGO_TYPES.test(file.type || '')) return true;
  return !file.type && LOGO_FILE_NAMES.test(file.name || '');
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(UNREADABLE));
    reader.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(UNREADABLE));
    image.src = src;
  });
}

// Resolves to a PNG, WebP or JPEG data: URL no wider or taller than 240px.
export async function prepareLogo(file) {
  if (!isLogoFile(file)) throw new Error('Choose a PNG, JPG or WebP image.');
  if (file.size > LOGO_MAX_FILE_BYTES) throw new Error('Choose an image under 10 MB.');

  const image = await loadImage(await readAsDataUrl(file));
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (!width || !height) throw new Error(UNREADABLE);

  const scale = Math.min(1, LOGO_MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  // WebP keeps transparency and stays small. Safari cannot make WebP and
  // returns PNG instead.
  let dataUrl = canvas.toDataURL('image/webp', 0.9);
  if (!dataUrl.startsWith('data:image/webp')) dataUrl = canvas.toDataURL('image/png');
  if (dataUrl.length > LOGO_MAX_DATA_URL) {
    // A detailed photo as PNG can be too big: use JPEG on white instead.
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  }
  if (dataUrl.length > LOGO_MAX_DATA_URL) throw new Error('That logo is too detailed. Try a simpler or smaller image.');
  return dataUrl;
}
