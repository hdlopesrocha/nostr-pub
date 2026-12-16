/**
 * Client-side image compression for store product photos.
 *
 * Images are published as separate addressable events (kind 30071) holding a
 * small data URL (WebP/JPEG). They are downscaled until they fit within
 * MAX_IMAGE_DATA_URL_CHARS so they stay under typical relay event size limits.
 */
export const MAX_IMAGE_DATA_URL_CHARS = 46_000
export const MAX_IMAGES_PER_PRODUCT = 4
export const MAX_IMAGES_PER_STORE = 24

export interface CompressedImage {
  mime: string
  dataUrl: string
  width: number
  height: number
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not read this image file'))
    }
    img.src = url
  })
}

export async function compressImageFile(file: File): Promise<CompressedImage> {
  if (!file.type.startsWith('image/')) throw new Error('Only image files can be published')
  if (file.size > 20 * 1024 * 1024) throw new Error('Image is larger than 20 MB')
  const img = await loadImage(file)
  if (!img.naturalWidth || !img.naturalHeight) throw new Error('Image has no dimensions')
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is unavailable in this browser')

  let maxDim = 720
  let quality = 0.72
  for (let attempt = 0; attempt < 10; attempt++) {
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight))
    const width = Math.max(1, Math.round(img.naturalWidth * scale))
    const height = Math.max(1, Math.round(img.naturalHeight * scale))
    canvas.width = width
    canvas.height = height
    ctx.clearRect(0, 0, width, height)
    // White background so transparent PNGs compress predictably as JPEG.
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)
    let dataUrl = canvas.toDataURL('image/webp', quality)
    if (!dataUrl.startsWith('data:image/webp')) dataUrl = canvas.toDataURL('image/jpeg', quality)
    if (dataUrl.length <= MAX_IMAGE_DATA_URL_CHARS) {
      const mime = dataUrl.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg'
      return { mime, dataUrl, width, height }
    }
    if (quality > 0.46) quality = Math.max(0.44, quality - 0.08)
    else maxDim = Math.max(96, Math.round(maxDim * 0.78))
  }
  throw new Error('Image is too large to publish on Nostr even after compression')
}
