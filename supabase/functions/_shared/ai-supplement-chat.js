// Turns the model's structured chat result into the reply the app shows.
//
// A refusal always stays a refusal. Earlier versions rewrote refusals into
// answers when the question contained words such as "for", "stop" or
// "sleep", which could turn a correct safety refusal (for example about
// stopping prescribed medication) into supplement advice. Nothing here looks
// at the question any more.

export const CHAT_REFUSAL_MESSAGE =
  "I can help with supplements, nutrition, fitness, sleep, recovery and your SUPPRO data, but not with that. Is there something along those lines I can help with?"

const MAX_REPLY_LENGTH = 4000
const MAX_REFUSAL_LENGTH = 600

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

function normalizeText(value) {
  return trimString(value).toLowerCase().replace(/\s+/g, " ")
}

// A reply marked "answer" that only declines is treated as a refusal.
export function isRefusalLikeReply(reply) {
  const normalized = normalizeText(reply)
  if (!normalized) return true
  return (
    normalized.startsWith("i can only help") ||
    normalized.startsWith("i can only answer questions about")
  )
}

export function resolveAiChatResult({ parsedDecision, parsedReply }) {
  const reply = trimString(parsedReply)
  const refused = parsedDecision !== "answer" || isRefusalLikeReply(reply)

  if (refused) {
    // The model's own short, specific decline reads better than boilerplate;
    // fall back to the standard message when it gave none.
    const ownRefusal = (parsedDecision === "refuse" || parsedDecision === "answer") && reply.length <= MAX_REFUSAL_LENGTH ? reply : ""
    return { decision: "refuse", reply: ownRefusal || CHAT_REFUSAL_MESSAGE }
  }

  return { decision: "answer", reply: reply.slice(0, MAX_REPLY_LENGTH) }
}
