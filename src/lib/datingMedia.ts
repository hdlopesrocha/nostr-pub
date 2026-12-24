/**
 * Client-side image validation and re-encoding for Dating profile photos,
 * message attachments and optional report evidence.
 *
 * Uploads never publish the original file. Images are decoded, dimension/bounds
 * checked, re-encoded through a canvas (stripping metadata/scripts), producing a
 * preview and a thumbnail data URL that are then encrypted with AES-GCM before
 * being chunked onto relays. SVG and non-image payloads are rejected; magic
 * bytes must match the declared image format.
 */
export const DATING_MAX_UPLOAD_BYTES = 5 * 1024 * 1024
export const DATING_MAX_IMAGE_DIMENSION = 12_000
export const DATING_PREVIEW_MAX_DIM = 900
export const DATING_PREVIEW_MAX_CHARS = 180_000
export const DATING_THUMB_MAX_DIM = 240
export const DATING_MESSAGE_ATTACHMENT_MAX_CHARS = 40_000

export interface PreparedDatingImage {
  previewDataUrl: string
  thumbDataUrl: string
  previewMime: string
  thumbMime: string
  width: number
  height: number
  originalMime: string
  originalSize: number
}

const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

/** Check file signature magic bytes against the declared allowed image MIME. */
export function detectImageMimeFromBytes(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

export async function validateDatingImageFile(file: File, maxBytes = DATING_MAX_UPLOAD_BYTES): Promise<string> {
  if (!file || !(file instanceof Blob)) throw new Error('Choose an image file')
  const declared = (file.type || '').toLowerCase()
  if (!ALLOWED_MIMES.has(declared)) {
    throw new Error('Only JPEG, PNG, WebP or GIF images are supported (SVG and other files are rejected)')
  }
  if (file.size <= 0) throw new Error('Image file is empty')
  if (file.size > maxBytes) {
    throw new Error(`Image is too large (max ${Math.round(maxBytes / (1024 * 1024))} MB)`)
  }
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const detected = detectImageMimeFromBytes(head)
  if (!detected || detected !== declared) {
    throw new Error('File contents do not match a valid image type')
  }
  return detected
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not decode this image'))
    }
    img.src = url
  })
}

async function renderVariant(
  img: HTMLImageElement,
  maxDim: number,
  maxChars: number,
  initialQuality = 0.72,
): Promise<{ dataUrl: string; mime: string; width: number; height: number }> {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is unavailable in this browser')
  let dim = maxDim
  let quality = initialQuality
  for (let attempt = 0; attempt < 12; attempt++) {
    const scale = Math.min(1, dim / Math.max(img.naturalWidth, img.naturalHeight))
    const width = Math.max(1, Math.round(img.naturalWidth * scale))
    const height = Math.max(1, Math.round(img.naturalHeight * scale))
    canvas.width = width
    canvas.height = height
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = '#09090b'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)
    let dataUrl = canvas.toDataURL('image/webp', quality)
    let mime = 'image/webp'
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = canvas.toDataURL('image/jpeg', quality)
      mime = 'image/jpeg'
    }
    if (dataUrl.length <= maxChars) return { dataUrl, mime, width, height }
    if (quality > 0.42) quality = Math.max(0.4, quality - 0.08)
    else dim = Math.max(80, Math.round(dim * 0.78))
  }
  throw new Error('Image is too large even after compression — choose a smaller image')
}

export async function prepareDatingImage(
  file: File,
  opts: { maxBytes?: number; previewMaxDim?: number; previewMaxChars?: number; thumbMaxDim?: number } = {},
): Promise<PreparedDatingImage> {
  const declared = await validateDatingImageFile(file, opts.maxBytes ?? DATING_MAX_UPLOAD_BYTES)
  const img = await loadImageElement(file)
  if (!img.naturalWidth || !img.naturalHeight) throw new Error('Image has no dimensions')
  if (img.naturalWidth > DATING_MAX_IMAGE_DIMENSION || img.naturalHeight > DATING_MAX_IMAGE_DIMENSION) {
    throw new Error('Image dimensions are too large')
  }
  const preview = await renderVariant(
    img,
    opts.previewMaxDim ?? DATING_PREVIEW_MAX_DIM,
    opts.previewMaxChars ?? DATING_PREVIEW_MAX_CHARS,
    0.72,
  )
  const thumb = await renderVariant(img, opts.thumbMaxDim ?? DATING_THUMB_MAX_DIM, 32_000, 0.66)
  return {
    previewDataUrl: preview.dataUrl,
    thumbDataUrl: thumb.dataUrl,
    previewMime: preview.mime,
    thumbMime: thumb.mime,
    width: preview.width,
    height: preview.height,
    originalMime: declared,
    originalSize: file.size,
  }
}

export async function prepareDatingMessageAttachment(file: File): Promise<PreparedDatingImage> {
  return prepareDatingImage(file, {
    maxBytes: 3 * 1024 * 1024,
    previewMaxDim: 720,
    previewMaxChars: DATING_MESSAGE_ATTACHMENT_MAX_CHARS,
    thumbMaxDim: 180,
  })
}

export async function prepareDatingEvidenceImage(file: File): Promise<PreparedDatingImage> {
  return prepareDatingImage(file, {
    maxBytes: 4 * 1024 * 1024,
    previewMaxDim: 1000,
    previewMaxChars: 200_000,
    thumbMaxDim: 240,
  })
}

/** Coarsen coordinates to ~11 km precision (1 decimal degree) for approximate distance matching. */
export function coarsenGeo(lat: number, lng: number, decimals = 1): { lat: number; lng: number; precision: 'coarse' } | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  const factor = 10 ** Math.max(0, Math.min(2, Math.floor(decimals)))
  return {
    lat: Math.round(lat * factor) / factor,
    lng: Math.round(lng * factor) / factor,
    precision: 'coarse',
  }
}
