// Keep image data and colour/format headers. Drop all APP metadata and
// comments, including between progressive scans, and reject trailing data.
export function stripLabelPhotoMetadata(dataUrl) {
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl)
  if (!match) return null
  let binary
  try { binary = atob(match[1]) } catch { return null }
  const byte = (offset) => binary.charCodeAt(offset)
  if (byte(0) !== 255 || byte(1) !== 216) return null
  const output = [binary.slice(0, 2)]
  let offset = 2
  let scanning = false
  let hasScan = false
  while (offset < binary.length) {
    if (scanning) {
      const start = offset
      for (; offset < binary.length; offset++) {
        if (byte(offset) !== 255) continue
        const marker = byte(offset + 1)
        if (marker === 0 || (marker >= 208 && marker <= 215)) {
          offset++
          continue
        }
        if (marker === 255) continue
        break
      }
      output.push(binary.slice(start, offset))
      scanning = false
    }
    if (byte(offset) !== 255) return null
    const start = offset++
    while (byte(offset) === 255) offset++
    const marker = byte(offset++)
    if (marker === 217) {
      if (!hasScan || offset !== binary.length) return null
      output.push(binary.slice(start, offset))
      return `data:image/jpeg;base64,${btoa(output.join(""))}`
    }
    if (marker < 192 || marker === 216 || (marker >= 208 && marker <= 215)) return null
    const length = byte(offset) * 256 + byte(offset + 1)
    const end = offset + length
    if (!Number.isFinite(end) || length < 2 || end > binary.length) return null
    if ((marker < 224 || marker > 239) && marker !== 254) output.push(binary.slice(start, end))
    if (marker === 218) scanning = hasScan = true
    offset = end
  }
  return null
}

// Reduce incidental contact details in OCR sent to a second provider.
// Images can still contain visible text, so the separate permission applies.
export function omitPersonalLabelLines(text) {
  return String(text ?? "").split("\n").filter((line) =>
    !/(?:[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:patient|prescription|rx no|telephone|shipping address|deliver to)\b|\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b)/i.test(line)
  ).join("\n")
}
