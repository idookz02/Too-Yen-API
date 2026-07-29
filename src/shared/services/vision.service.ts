/**
 * Food-photo analysis via OpenAI GPT-4o-mini (decision 2026-07-10 — the user
 * chose GPT-4o-mini over Claude for cost). Raw fetch, no SDK dependency.
 *
 * The feature degrades gracefully: without OPENAI_API_KEY the endpoint
 * returns 503 FEATURE_DISABLED — nothing else in the app depends on it.
 */
import { env } from "../../config/environment";
import { AppError } from "../utils/errors";

/** Dish + ingredient/equipment names in both languages so DB matching can try each. */
export type DishAnalysis = {
  dish: { th: string; en: string } | null;
  ingredients: { th: string; en: string }[];
  equipment: { th: string; en: string }[];
};

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const MODEL = "gpt-4o-mini";

/** Per-mode caps (decision 2026-07-29) — a basket of photos holds more things. */
const LIMITS = {
  single: { ingredients: 12, equipment: 6, maxTokens: 500 },
  basket: { ingredients: 25, equipment: 10, maxTokens: 900 },
} as const;

const SHAPE = `Reply with ONLY a JSON object in this exact shape:
{"dish": {"th": "ชื่อเมนูภาษาไทย", "en": "Dish name in English"} | null,
 "ingredients": [{"th": "ชื่อวัตถุดิบไทย", "en": "Ingredient in English"}],
 "equipment": [{"th": "ชื่ออุปกรณ์ไทย", "en": "Equipment in English"}]}`;

/**
 * One photo — the caller is showing us a dish, so inferring the ingredients
 * that dish is known to contain is helpful.
 */
const SINGLE_PROMPT = `You identify food in photos for a Thai recipe-sharing app.
${SHAPE}
Rules:
- "dish" is null when no recognizable prepared dish is visible (e.g. a photo of raw ingredients only).
- "ingredients": every ingredient clearly visible in the photo, plus the core ingredients the dish is known to contain. Base/common items (water, salt) excluded. Max ${LIMITS.single.ingredients}.
- "equipment": cooking equipment visible in the photo, plus what the dish typically requires (pot, pan, wok, oven, steamer, blender, grill...). Utensils for eating (spoon, plate, bowl for serving) excluded. Max ${LIMITS.single.equipment}.
- Use the most common name in each language.`;

/**
 * Several photos — one basket of separate things (decision 2026-07-29). The
 * answer feeds a pantry match, so guessing at items that are not in frame
 * would credit the user with food they do not have. Hence: no inference, and
 * no dish.
 */
const BASKET_PROMPT = `You inventory food photos for a Thai recipe-sharing app.
The images are DIFFERENT things the user has on hand — not several angles of one dish.
${SHAPE}
Rules:
- "dish" MUST be null. Do not name a dish, even if one of the photos shows a prepared dish.
- "ingredients": ONLY ingredients actually visible in the photos, pooled across all of them and deduplicated. Never add an ingredient you cannot see because a dish "usually" contains it. Base/common items (water, salt) excluded. Max ${LIMITS.basket.ingredients}.
- "equipment": ONLY cooking equipment actually visible in the photos. Never add equipment a dish "usually" needs. Utensils for eating (spoon, plate, bowl for serving) excluded. Max ${LIMITS.basket.equipment}.
- Use the most common name in each language.`;

/** Plain signature (not `typeof fetch`) so tests can inject a simple mock. */
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class VisionService {
  constructor(private readonly fetchFn: FetchLike = fetch) {}

  available(): boolean {
    return Boolean(env.OPENAI_API_KEY);
  }

  /**
   * Analyze one or more (pre-compressed) food photos in a single API call.
   * One image keeps the original dish-recognition behaviour; two or more are
   * treated as one basket of separate items, which suppresses the dish and
   * forbids inference (decision 2026-07-29).
   * Throws AppError on config/API errors.
   */
  async analyzeFood(images: File[]): Promise<DishAnalysis> {
    if (!this.available()) {
      throw new AppError(
        503,
        "Image search is not configured on this server (missing OPENAI_API_KEY)",
        "FEATURE_DISABLED",
      );
    }
    if (images.length === 0) {
      throw new AppError(400, "At least one image is required", "VALIDATION_ERROR");
    }

    const basket = images.length > 1;
    const limits = basket ? LIMITS.basket : LIMITS.single;
    const parts = await Promise.all(
      images.map(async (image) => ({
        type: "image_url" as const,
        image_url: {
          url: `data:${image.type};base64,${Buffer.from(await image.arrayBuffer()).toString("base64")}`,
        },
      })),
    );

    const res = await this.fetchFn(OPENAI_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: limits.maxTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: basket ? BASKET_PROMPT : SINGLE_PROMPT },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: basket
                  ? `These ${images.length} photos are separate things the user has. List only what you can see.`
                  : "Identify the dish and its ingredients.",
              },
              ...parts,
            ],
          },
        ],
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.error(`[vision] OpenAI error ${res.status}:`, detail.slice(0, 300));
      throw new AppError(502, "Image analysis failed — try again later", "VISION_API_ERROR");
    }

    const payload = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const raw = payload.choices?.[0]?.message?.content;
    if (!raw) throw new AppError(502, "Image analysis returned no content", "VISION_API_ERROR");

    let parsed: { dish?: unknown; ingredients?: unknown };
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new AppError(502, "Image analysis returned malformed data", "VISION_API_ERROR");
    }

    const dish =
      parsed.dish && typeof parsed.dish === "object"
        ? {
            th: String((parsed.dish as Record<string, unknown>).th ?? ""),
            en: String((parsed.dish as Record<string, unknown>).en ?? ""),
          }
        : null;
    const names = (value: unknown, max: number) =>
      Array.isArray(value)
        ? value
            .filter((i): i is Record<string, unknown> => !!i && typeof i === "object")
            .map((i) => ({ th: String(i.th ?? ""), en: String(i.en ?? "") }))
            .filter((i) => i.th || i.en)
            .slice(0, max)
        : [];

    return {
      // basket mode has no dish — enforced here as well as in the prompt, so a
      // model that ignores the instruction can't smuggle a 100% card in
      dish: !basket && dish && (dish.th || dish.en) ? dish : null,
      ingredients: names(parsed.ingredients, limits.ingredients),
      equipment: names((parsed as Record<string, unknown>).equipment, limits.equipment),
    };
  }
}

export const visionService = new VisionService();
