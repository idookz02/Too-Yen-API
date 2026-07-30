# ADR-013: Recommended feed (`GET /recipes?sort=recommended`)

**Status:** Accepted (2026-07-30)

## Context

Feed เดิมมี sort 3 แบบ (`newest`, `most_liked`, `most_favorited`) ซึ่งเหมือนกันทุก user ต้องการ sort ที่ personalize ตามพฤติกรรมของ user เอง

โจทย์ตั้งต้นเสนอให้ใช้ `recent_search` + ประวัติการสร้าง recipe แต่ `recent_search` เก็บแค่ keyword free-text (unique ต่อ user+keyword) และมีแค่ `/search/recipes?q=` ที่เขียนลงตาราง — ค้นด้วยรูป (`/search/by-image`) และค้นด้วยวัตถุดิบ (`/search/match`) ไม่เขียน ⇒ coverage ไม่ทั่ว และเทียบได้แค่ ILIKE กับ text

## Decision

**สัญญาณ (signal) = structured เท่านั้น ไม่ใช้ `recent_search`**

- Seed = recipe ที่ user แสดงความสนใจ, ล่าสุดก่อน, cap ต่อ source, ไม่มี recency decay (cap ทำหน้าที่แทน + ผลลัพธ์ deterministic เทสได้):

  | source | cap | weight |
  |---|---|---|
  | recipe ของตัวเอง สถานะ `published` + `private` (**ไม่นับ `draft`** — ยังไม่เสร็จ) | 10 | 3 |
  | favorite | 20 | 2 |
  | like | 20 | 1 |

- recipe ที่มาจากหลาย source นับ **ครั้งเดียวที่ weight สูงสุด** ไม่ใช่ผลรวม

**Affinity profile** = weighted master id 3 มิติ: `ingredient`, `cooking_method`, `category` (ทิ้ง `equipment` เพราะกระทะ/หม้ออยู่แทบทุก recipe = noise, ทิ้ง `skill_level`/`cook_time` เพราะเป็น ordinal ควรวัดความใกล้ ไม่ใช่ overlap)

- `affinity = 0.5*ingredient_sim + 0.3*cooking_method_sim + 0.2*category_sim`
- `*_sim` = ผลรวม weight ของ profile ในมิตินั้นที่ candidate ชน **หารด้วยผลรวม weight ทั้งมิติ** (0..1) — ตัวหารเป็นค่าคงที่ต่อ request ไม่ใช่ max ของหน้า จึงเทียบข้ามหน้าได้
- ingredient ถ่วง IDF: `weight *= ln(1 + N_published/max(df,1))` โดย `df` = จำนวน recipe **published** ที่มี ingredient นั้น — master ingredient มีแค่ ~77 แถว ถ้านับ overlap ดิบ กระเทียม/น้ำปลาจะทำให้ทุก candidate ได้คะแนนเท่ากันจนอันดับพัง. คิด IDF เฉพาะ ingredient ที่อยู่ใน profile

**Score รวม** = `0.6*affinity + 0.3*freshness + 0.1*engagement` ทุกเทอมอยู่ 0..1

- `freshness = 1/(1 + age_days/14)`, `age` จาก `coalesce(published_at, created_at)` — `published_at` เป็น nullable (บังคับที่ระดับแอป ไม่ใช่ DB) และ NULL เดียวจะทำ **ทั้ง** weighted sum เป็น NULL ซึ่งลอยขึ้นหัวของ DESC
- `engagement = likes/(likes + 10)` — bounded และไม่ผูกกับหน้า

**Candidate set** = published ทั้งหมด **หัก** recipe ของ caller เอง และ recipe ที่ caller favorite ไว้แล้ว (อยู่ใน `GET /users/me/saved-recipes` แล้ว); recipe ที่ like แล้วยังโผล่ได้ (like ≠ จะทำ). query นับ `total` ใช้ predicate ชุดเดียวกันเป๊ะ

**Affinity เป็นตัวจัดอันดับ ไม่ใช่ตัวกรอง** — user ใหม่ที่ไม่มีสัญญาณเลยได้ profile ว่าง, affinity = 0 ทุกแถว, score ยุบเหลือ freshness+engagement และยังได้ผลเต็มหน้า ไม่มี code path พิเศษ

**Default sort ยังเป็น `newest`** — ไม่เปลี่ยนพฤติกรรม client ที่ไม่ส่ง `sort` และไม่ให้ทุก request จ่ายค่า profile query

**การแบ่งชั้น** — profile สร้างในแอป (pure function `src/modules/recipes/recommend.ts`, unit-test ได้); SQL คิด **component** ทั้งสาม (`affinity`/`freshness`/`engagement`) และ `ORDER BY` ด้วย weighted sum ของ component เหล่านั้น เพื่อให้ ordering + `LIMIT/OFFSET` อยู่ที่ DB (pagination ถูก, `total` ถูก) ส่วนตัวเลข `score` ที่คืนถึง service มาจาก `composeScore()` ใน TS ที่ใช้ค่าคงที่ชุดเดียวกับ ORDER BY — น้ำหนักถูกประกาศครั้งเดียวใน `recommend.ts` แต่ปรากฏสองที่ (SQL สำหรับเรียง, TS สำหรับค่าที่ log/smoke อ่าน). ไม่ cache — profile เปลี่ยนได้ทุกครั้งที่ user กด like

**Ordering ต้อง total** — `score DESC, coalesce(published_at, created_at) DESC, recipe_id DESC`. `SORT_ORDER` เดิมทั้ง 3 แบบ, saved list, own-recipe list และ ordering ของ search module เติม `recipe_id DESC` ท้ายด้วยทั้งหมด: key นำที่ไม่ unique ทำให้ row ซ้ำหรือหลุดระหว่างหน้า

## Consequences

- ค่าคงที่ทั้งหมด (weight, cap, `FRESHNESS_SCALE_DAYS`, `ENGAGEMENT_K`) อยู่ที่ `src/modules/recipes/recommend.ts` ที่เดียว
- สูตรอยู่ใน SQL ⇒ unit test คุมได้แค่ profile building (`tests/recommend.test.ts`) + envelope/exclusion ผ่าน mock repo. การตรวจสูตรจริงอยู่ใน `bun run smoke` ซึ่ง print `score/affinity/freshness/engagement` ของ top 20
- **ช่วงจริงของ affinity (วัดจาก smoke 2026-07-30 บน seed data)**: max affinity = **0.4339** สำหรับ user ที่มี 1 favorite + 3 like บน recipe คนอื่น (profile 6 ingredients / 2 methods / 2 categories) — ไม่ตันแถว 0.1 อย่างที่กลัว น้ำหนัก 0.6 มีผลต่ออันดับจริง (recipe อันดับ 1 ชนะด้วย affinity 0.43 ทั้งที่ engagement ต่ำกว่าอันดับ 3). ยังต้องวัดซ้ำเมื่อ corpus โตขึ้นมาก เพราะ IDF ขึ้นกับ `N_published`
- ไม่ต้อง migration: index ที่ต้องใช้มีอยู่แล้ว (`idx_recipe_ingredient_reverse`, `idx_recipe_cooking_method_reverse`, `idx_favorite_user`, `idx_recipe_feed`)
- 1 request = 4 query (seeds, ingredient frequency, page, count) เทียบกับ 2 query ของ sort เดิม
- ordering เป็น global ⇒ ทุก published recipe ถูกคิดคะแนน ไม่ใช่แค่หน้าที่ขอ. component (3 มิติ + like count) คิดใน inner select แล้วประกอบ weighted sum ข้างนอก จึงคิดครั้งเดียวต่อ candidate (ถ้าเขียน sum ซ้ำ inline จะคิดสองครั้ง) — ถ้าโตขึ้นจนช้า ทางแก้ถัดไปคือ precompute `user_affinity` (ตอนตัดสินใจถือว่าเกินจำเป็น)
- ถ้าภายหลังจะเก็บ criteria search แบบ structured (ingredient/category ที่ user เคยเลือก) ค่อยเพิ่มเป็น source ที่ 4 ของ profile ได้โดยไม่แตะสูตร
