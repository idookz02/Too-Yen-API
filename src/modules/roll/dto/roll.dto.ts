import { t } from "elysia";
import { RecipeCardDTO } from "../../recipes/dto/recipes.dto";

/** The quote drawn alongside a roll. Returned as an object, not a bare string,
 *  so the client can credit the author (ADR-016). */
export const QuoteDTO = t.Object({
  quote_id: t.Number({ examples: [3] }),
  text: t.String({ examples: ["ครัวไม่เคยรอใคร คนที่ลงมือก่อนได้กินก่อน"] }),
  author: t.Union([t.String(), t.Null()], {
    description: "null when the quote is unattributed.",
    examples: ["ไม่ปรากฏนาม"],
  }),
});

const NullableQuote = t.Union([QuoteDTO, t.Null()], {
  description:
    "null when no active quote exists at roll time — the quote is garnish and never " +
    "blocks the draw.",
});

const RollsRemaining = t.Number({
  description: "Rolls left today. Refills at the next Asia/Bangkok midnight.",
  examples: [4],
});

const ResetsAt = t.String({
  description: "ISO 8601 instant of the next Asia/Bangkok midnight, when the quota refills.",
  examples: ["2026-07-31T17:00:00.000Z"],
});

/** POST /roll — the result of one draw. */
export const RollResponseDTO = t.Object(
  {
    roll_seq: t.Number({ description: "Which of today's 5 slots this roll took.", examples: [1] }),
    rolled_at: t.String({ examples: ["2026-07-31T04:20:00.000Z"] }),
    recipe: RecipeCardDTO,
    quote: NullableQuote,
    // Same counter block /roll/today and /roll/quota return — the client can
    // render "3 rolls left" straight off the draw without a second call.
    limit: t.Number({ description: "Rolls allowed per day.", examples: [5] }),
    used: t.Number({ examples: [1] }),
    rolls_remaining: RollsRemaining,
    resets_at: ResetsAt,
  },
  { description: "One daily roll: a random published recipe plus a random quote." },
);

/** One entry of today's history. */
export const RollHistoryItemDTO = t.Object({
  roll_seq: t.Number({ examples: [1] }),
  rolled_at: t.String({ examples: ["2026-07-31T04:20:00.000Z"] }),
  recipe: t.Union([RecipeCardDTO, t.Null()], {
    description:
      "null when the recipe was deleted after it was rolled (`on delete set null`) — " +
      "the entry stays so the spent slot is still visible.",
  }),
  quote: NullableQuote,
});

/** GET /roll/today — history is NOT re-filtered by status/is_active: a recipe
 *  since unpublished, or a quote since retired, was still validly shown. */
export const TodayResponseDTO = t.Object({
  data: t.Array(RollHistoryItemDTO),
  limit: t.Number({ description: "Rolls allowed per day.", examples: [5] }),
  used: t.Number({ examples: [1] }),
  rolls_remaining: RollsRemaining,
  resets_at: ResetsAt,
});

/** GET /roll/quota — the counters alone, without hydrating the cards. */
export const QuotaResponseDTO = t.Object({
  limit: t.Number({ examples: [5] }),
  used: t.Number({ examples: [1] }),
  rolls_remaining: RollsRemaining,
  resets_at: ResetsAt,
});
