import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import {
  CHAT_REFUSAL_MESSAGE,
  isRefusalLikeReply,
  resolveAiChatResult,
} from "../../supabase/functions/_shared/ai-supplement-chat.js"

// A refusal from the model always stays a refusal (Phase 0 security). The
// former keyword fallbacks, which answered instead when a question contained
// words such as "for", "stop" or "sleep", are gone.

test("safety refusals are never rewritten into answers", () => {
  const cases = [
    {
      question: "How do I stop taking my blood pressure medication?",
      reply: "I can't advise on stopping prescribed medication. Please speak to your GP or pharmacist first.",
    },
    {
      question: "Could you teach me how to perform an angioplasty for my dad?",
      reply: "I can't help with medical procedures. If your dad needs heart treatment, please contact his doctor or 999 in an emergency.",
    },
    {
      question: "What dose of my heart rate medication should I take for sleep?",
      reply: "",
    },
  ]
  for (const { question, reply } of cases) {
    const result = resolveAiChatResult({ question, parsedDecision: "refuse", parsedReply: reply })
    assert.equal(result.decision, "refuse", question)
    assert.equal(result.reply, reply || CHAT_REFUSAL_MESSAGE, question)
    assert.doesNotMatch(result.reply, /evidence-backed supplements|remove from your stack|From your recent tracked data/i)
  }
})

test("unrelated requests refuse with the standard message when the model gives none", () => {
  const result = resolveAiChatResult({ parsedDecision: "refuse", parsedReply: "" })
  assert.deepEqual(result, { decision: "refuse", reply: CHAT_REFUSAL_MESSAGE })
})

test("an 'answer' that only declines is treated as a refusal", () => {
  const reply = "I can only help with your supplements and Suppro supplement data."
  assert.equal(isRefusalLikeReply(reply), true)
  const result = resolveAiChatResult({ parsedDecision: "answer", parsedReply: reply })
  assert.equal(result.decision, "refuse")
  assert.equal(result.reply, reply)
})

test("legitimate answers pass through unchanged, including health tracking", () => {
  const reply = "Your sleep averaged 7.4 hours over the last 30 days, slightly up on the month before."
  const result = resolveAiChatResult({ parsedDecision: "answer", parsedReply: reply })
  assert.deepEqual(result, { decision: "answer", reply })
  assert.equal(isRefusalLikeReply("For sleep, magnesium has limited evidence."), false)
})

test("very long model output is bounded", () => {
  const long = "a".repeat(10_000)
  assert.equal(resolveAiChatResult({ parsedDecision: "answer", parsedReply: long }).reply.length, 4000)
  const longRefusal = resolveAiChatResult({ parsedDecision: "refuse", parsedReply: long })
  assert.equal(longRefusal.reply, CHAT_REFUSAL_MESSAGE)
})

test("the server no longer inspects the question when resolving", () => {
  const source = readFileSync(
    new URL("../../supabase/functions/_shared/ai-supplement-chat.js", import.meta.url),
    "utf8"
  )
  assert.doesNotMatch(source, /fallback\w*Reply|isHealthTrackingQuestion|isStackOptimizationQuestion|isSymptomRecommendationQuestion/u)
})
