function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

export function canonicalizeBarcodeType(barcodeType) {
  const lowered = trimString(barcodeType).toLowerCase()
  if (!lowered) return ""
  if (lowered.includes("ean13") || lowered.includes("ean-13")) return "ean13"
  if (lowered.includes("ean8") || lowered.includes("ean-8")) return "ean8"
  if (/upc[-_]?a/.test(lowered)) return "upc_a"
  if (/upc[-_]?e/.test(lowered)) return "upc_e"
  if (/code[-_]?128/.test(lowered)) return "code128"
  if (/code[-_]?39/.test(lowered)) return "code39"
  if (/code[-_]?93/.test(lowered)) return "code93"
  return lowered
}

// Preserve the identifier, including letters and significant leading zeroes.
// NIH sometimes prints retail codes with spaces or hyphens. A GTIN-12/13
// may also be returned in its zero-padded GTIN-14 representation.
function expandedUpcE(value) {
  // Six payload digits imply number system zero. Eight digits include
  // the number system and check digit. A seven-digit value is ambiguous.
  if (!/^\d{6}$|^[01]\d{7}$/.test(value)) return null
  const numberSystem = value.length === 8 ? value[0] : "0"
  const digits = value.length === 8 ? value.slice(1, 7) : value
  const [a, b, c, d, e, f] = digits
  const upc = numberSystem + (f <= "2" ? a + b + f + "0000" + c + d + e
    : f === "3" ? a + b + c + "00000" + d + e
    : f === "4" ? a + b + c + d + "00000" + e
    : a + b + c + d + e + "0000" + f)
  const sum = [...upc].reduce((total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 3 : 1), 0)
  const check = String((10 - sum % 10) % 10)
  return value.length === 8 && value[7] !== check ? null : upc + check
}

export function sameBarcode(left, right, barcodeType = "") {
  const type = canonicalizeBarcodeType(barcodeType)
  if (["code128", "code39", "code93"].includes(type)) return Boolean(trimString(left)) && trimString(left) === trimString(right)
  function identifier(value) {
    const raw = trimString(value)
    if (/^[0-9][0-9 -]*[0-9]$/.test(raw)) return raw.replace(/[ -]/g, "")
    return raw
  }
  const a = identifier(left)
  const b = identifier(right)
  if (!a || !b) return false
  if (a === b) return true
  const first = type === "upc_e" ? expandedUpcE(a) || a : a
  const second = type === "upc_e" ? expandedUpcE(b) || b : b
  return /^\d{12,14}$/.test(first) && /^\d{12,14}$/.test(second) &&
    first.padStart(14, "0") === second.padStart(14, "0")
}

export function catalogueBarcode(value, barcodeType = "") {
  const code = trimString(value)
  return canonicalizeBarcodeType(barcodeType) === "upc_e" ? expandedUpcE(code) || code : code
}

export function catalogueBarcodeCandidates(value, barcodeType = "") {
  const code = catalogueBarcode(value, barcodeType)
  if (["code128", "code39", "code93"].includes(canonicalizeBarcodeType(barcodeType)) || !/^\d{12,14}$/.test(code)) {
    return code ? [code] : []
  }
  const gtin = code.padStart(14, "0")
  const candidates = [code]
  if (gtin.startsWith("0")) candidates.push(gtin.slice(1))
  if (gtin.startsWith("00")) candidates.push(gtin.slice(2))
  candidates.push(gtin)
  return [...new Set(candidates)]
}

// Match a whole identifier read by OCR on the ingredient panel itself.
export function panelShowsBarcode(lines, barcode, barcodeType) {
  if (!Array.isArray(lines)) return false
  return lines.some((line) => {
    const value = trimString(line).replace(/^(?:UPC(?:-A|-E)?|EAN(?:-8|-13)?|GTIN(?:-14)?|barcode)\s*[:#]?\s+/i, "")
    return sameBarcode(value, barcode, barcodeType)
  })
}
