import { store, normalizeDoc, usedImageIds } from './state.js';

const MAX_DIM = 4096; // keeps textures within GPU limits and save files reasonable

const MAX_VIDEO_MB = 25;

/** Read a short looping video (MP4 / WebM) for an LED screen -> { src (dataURL), w, h, name, kind:'video' }. */
export function readVideoFile(file) {
  return new Promise((resolve, reject) => {
    if (!/^video\/(mp4|webm)$/.test(file.type)) { reject(new Error('Please choose an MP4 or WebM video.')); return; }
    if (file.size > MAX_VIDEO_MB * 1024 * 1024) { reject(new Error(`That video is ${(file.size / 1048576).toFixed(0)} MB. Keep LED loops under ${MAX_VIDEO_MB} MB (a short, compressed MP4 works well).`)); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.onload = () => {
      const v = document.createElement('video');
      v.preload = 'metadata'; v.muted = true;
      v.onerror = () => reject(new Error('That video could not be opened — try an H.264 MP4.'));
      v.onloadedmetadata = () => resolve({ src: reader.result, w: v.videoWidth, h: v.videoHeight, name: file.name, kind: 'video' });
      v.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/** Image or video, by file type. */
export const readMediaFile = (file) => (file.type.startsWith('video/') ? readVideoFile(file) : readImageFile(file));

/** Read an image file -> { src (dataURL), w, h, name }. Oversized images are downscaled. */
export function readImageFile(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { reject(new Error('Please choose a JPG or PNG image.')); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('That image could not be opened.'));
      img.onload = () => {
        let { naturalWidth: w, naturalHeight: h } = img;
        const longest = Math.max(w, h);
        if (longest <= MAX_DIM) { resolve({ src: reader.result, w, h, name: file.name }); return; }
        const k = MAX_DIM / longest;
        const c = document.createElement('canvas');
        c.width = Math.round(w * k); c.height = Math.round(h * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve({ src: file.type === 'image/png' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.92), w: c.width, h: c.height, name: file.name, downscaled: true });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export function download(filename, href) {
  const a = document.createElement('a');
  a.href = href; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
}

const slug = (s) => (s || 'booth').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'booth';

/** Drop images no face references, then download the project as JSON. */
export function saveProject() {
  const { doc } = store;
  const used = usedImageIds(doc);
  const images = Object.fromEntries(Object.entries(doc.images).filter(([id]) => used.has(id)));
  const out = { ...doc, defaults: { ...doc.defaults, wallHeight: store.ui.newWallHeight }, images };
  const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  download(`${slug(doc.name)}.booth.json`, url);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function loadProjectFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error('Could not read that file.'));
    r.onload = () => {
      try { resolve(normalizeDoc(JSON.parse(r.result))); } catch { reject(new Error('That does not look like a booth project file.')); }
    };
    r.readAsText(file);
  });
}

export function exportPNG(engine) {
  const url = engine.exportPNG(2);
  download(`${slug(store.doc.name)}.png`, url);
}

export { normalizeDoc };
