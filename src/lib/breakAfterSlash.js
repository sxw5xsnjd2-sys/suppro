// Lets "Lymphatic/swelling support" move to a new line after the slash. Without
// it the pair counts as one long word and is split wherever the line ends.
export function breakAfterSlash(label) {
  return String(label ?? "").replace(/\/(?=\S)/g, "/​");
}
