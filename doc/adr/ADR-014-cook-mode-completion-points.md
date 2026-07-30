# ADR-014: Cook mode + คะแนนจากการทำสำเร็จ

**Status:** Accepted (2026-07-30) — amends [ADR-012](ADR-012-user-tier.md)

## Context

ต้องการให้ user เปิดสูตรแล้วทำตามทีละ step แล้วกด "ยืนยันว่าทำเสร็จแล้ว" โดยการยืนยันให้คะแนนกับเจ้าของสูตร

ข้อจำกัดที่กำหนดรูปของทางออก: `users.tier_points` เป็น **state-based** ล้วน — `recalc_user_tier()` เป็น COUNT สดจาก row ที่มีอยู่ และ `select recalc_user_tier(user_id) from users` ต้องให้ผลเดิมเสมอ (ADR-012 amendment). การ `update users set tier_points = tier_points + 30` จึงใช้ไม่ได้: recalc ครั้งถัดไปลบคะแนนนั้นหายทันที ⇒ **คะแนนต้องเป็น row ที่นับได้**

## Decision

**ตาราง `recipe_cook_progress`** (ตารางที่ 18) — PK ร่วม `(recipe_id, user_id)`, FK cascade ทั้งคู่
- `steps_viewed integer not null default 0` — **ordinal** (ลำดับที่ 1, 2, 3… เรียงตาม `step_number` asc) **ไม่ใช่ `step_number` ดิบ**: `cooking_step` บังคับแค่ unique ต่อ recipe ([recipes.dto.ts](../../src/modules/recipes/dto/recipes.dto.ts) เช็คแค่ `>= 1` + ไม่ซ้ำ) ไม่มีอะไรบังคับ 1..N ต่อเนื่อง — ถ้า gate ด้วย `step_number` ดิบ สูตรที่เลข `1,2,5` จะ **complete ไม่ได้ตลอดกาล** (ตัวถัดไปที่ถูกกฎคือ 3 ซึ่งไม่มี) และไม่มีใครได้คะแนนจากสูตรนั้นเลย
- `completed_at nullable` — จบแล้วเมื่อไม่ null; PK ทำให้ได้คะแนน **ครั้งเดียวต่อ (คน, สูตร)** ทำซ้ำไม่ฟาร์มคะแนน
- `started_at` = เวลา mark step แรก (GET ไม่สร้าง row)
- partial index บน `(recipe_id)` และ `(user_id)` where `completed_at is not null` — สองเทอมใหม่ของสูตรคะแนนอ่านตรงนี้

**คะแนน 30/30** — เพิ่ม 2 เทอมใน `recalc_user_tier()` ([011_cook_progress.sql](../supabase/011_cook_progress.sql))
```
+ 30 × count(completion บน recipe ของฉัน โดย cook ≠ เจ้าของ)   -- เจ้าของสูตร
+ 30 × count(completion ที่ฉันเป็น cook บน recipe ≠ ของฉัน)      -- คนทำ
```
- **self-completion ไม่ได้คะแนนทั้งสองฝั่ง** — สอดคล้องกับที่ 010 ตัด self-like/self-favorite ออก (เจ้าของทำสูตรตัวเองได้ progress ยังบันทึก แต่ไม่มีแต้ม)
- ยังเป็น state-based: ลบ progress row แล้วคะแนนลดตาม, recalc ทำซ้ำได้
- **เกณฑ์ tier (500/1500/4000) ไม่ปรับ** — completion ต้องลงแรงจริง คาดว่าเกิดน้อยกว่า like/favorite มาก จะปรับต้องมีข้อมูลจริงก่อน

**ต้องดูครบทุก step ก่อนยืนยันได้** — `PUT .../cook/steps/{n}` รับเฉพาะ step ถัดไปที่ยังไม่ดู (`ordinal <= steps_viewed + 1`) ไม่งั้น `400 STEP_SKIPPED`; `complete` ต้อง `steps_viewed >= count(steps)` ไม่งั้น `400 STEPS_INCOMPLETE`

> **ช่องโหว่ที่รับรู้และยอมรับ**: คะแนนฝั่งเจ้าของต้องมีคนอื่นมากด แต่ **คะแนนฝั่งคนทำไม่ต้องพึ่งใครเลย** — นี่คือแหล่งคะแนนแรกในระบบที่ user ปั๊มเองได้ (รูดทุก step ของ 100 สูตร = 3000 แต้ม) การบังคับดูครบทุก step ทำให้แพงขึ้น (N request ต่อสูตร) แต่ไม่ได้ปิด. ทางปิดจริงที่พิจารณาแล้ว **ไม่เอา**: เพดานต่อวัน (ทำให้ `tier_points` ไม่ใช่ pure function ของ state อีก ขัด ADR-012 ตรง ๆ) และเวลาขั้นต่ำระหว่าง `started_at` กับ complete (บล็อกคนทำเร็วจริงผิด ๆ) ถ้าเจอการฟาร์มจริง ทางที่กระทบ ADR-012 น้อยสุดคือลด/ตัดคะแนนฝั่งคนทำ ไม่ใช่ใส่เพดาน

**ไม่มี route reset progress** — complete แล้วได้แต้มครั้งเดียวถาวร reset จึงมีค่าแค่ UX ซึ่ง client ทำเองได้; ถ้ามี `DELETE` ที่ล้าง row จริงจะเปิดช่อง ลบ→ทำใหม่→ได้แต้มซ้ำไม่จำกัด

**Trigger** — บน `recipe_cook_progress` (insert ที่ `completed_at` ไม่ null / update ที่ `completed_at` เปลี่ยน / delete ที่เคย complete) recalc **ทั้งคนทำและเจ้าของ**
- ตอน DELETE ใช้ `old.user_id` สำหรับคนทำ (มีค่าแน่นอน) และ lookup เจ้าของแบบ guard null เพราะ recipe อาจถูกลบไปแล้ว (cascade)
- นี่ปิดกับดักที่ 010 ทิ้งไว้: `recipe_delete_tier` recalc แค่เจ้าของ ⇒ ถ้าไม่มี trigger ฝั่ง child คะแนน "completion ที่ฉันทำ" ของ cook จะค้างเกินจริงเมื่อ recipe ถูกลบ

**Endpoint** (module `recipes`; กฎการมองเห็นเดียวกับ `GET /recipes/{id}` — published หรือของตัวเอง ไม่งั้น 403)
| route | หมายเหตุ |
|---|---|
| `GET /recipes/{id}/cook` | header + ingredients + steps + progress; **ไม่สร้าง row** (ปฏิเสธ GET ที่เขียน state — client prefetch จะได้แต้มฟรี) |
| `PUT /recipes/{id}/cook/steps/{n}` | idempotent, `greatest()` กัน progress ถอยหลัง |
| `POST /recipes/{id}/cook/complete` | กดซ้ำ = `200` no-op + `points_awarded: 0` (network retry ไม่ควรได้ 409) |

`points_awarded` มาจากค่าคงที่ `COOK_COMPLETION_POINTS` ([cook.ts](../../src/modules/recipes/cook.ts)) + predicate self-completion ที่ service ตัดสิน — **ไม่** คำนวณจาก delta ของ `tier_points` เพราะ like ที่เข้ามาพร้อมกันจะทำให้เพี้ยน. เลข 30 จึงปรากฏ 2 ที่: **SQL คือแหล่งจริง**, TS มีไว้บอก client เท่านั้น (บันทึกแบบเดียวกับ `composeScore` ใน ADR-013)

## Consequences

- ต้อง migration จริง (ต่างจาก ADR-013 ที่ไม่ต้อง): [011_cook_progress.sql](../supabase/011_cook_progress.sql) — ตาราง → `create or replace recalc_user_tier()` → trigger → `select recalc_user_tier(user_id) from users` ปิดท้าย
- สูตรคะแนนย้ายจาก 3 แหล่งเป็น 5 แหล่ง ⇒ ทุกคนที่มี completion จะขยับขึ้นทันทีตอน recalc statement สุดท้าย
- คะแนนพิสูจน์ได้ที่ DB เท่านั้น (trigger + recalc เป็น SQL): unit test คุมได้แค่ validation/idempotency/self-award ผ่าน mock repo; `bun run smoke` ยิง DB จริง อ่าน `tier_points` ตรงจาก SQL assert +30/+30 แล้วลบ row assert คะแนนกลับเท่าเดิม
- **ผลตรวจหลัง apply (2026-07-30)**: recalc ทั้งระบบหลัง migration ให้ค่าเดิมทุกคน (9 users / 590 points, fingerprint ไม่เปลี่ยน) ⇒ เทอมใหม่ไม่กระทบของเดิม; smoke 89 passed / 0 failed — `cook 50 → 80, author 260 → 290` แล้วลบ progress row กลับเป็น 50/260; **ยืนยันด้วยการทดลองแยก schema แล้วว่า cascade delete ยิง row-level AFTER DELETE trigger ของตาราง child จริงบน PG 17** ⇒ trigger `cook_progress_delete_tier` ครอบเคสลบ recipe ได้จริง ไม่ใช่แค่สมมติฐาน
- `recipe_cook_progress` ให้ระบบ resume ฟรี (`resume_step_number`) ซึ่ง UI ใช้ได้ทันที
- **ยังไม่ทำ (แยก PR ได้ทั้งหมด)**: completion เป็น signal ของ `recommended` feed (ต้องแก้ ADR-013 + วัดผลใหม่), `cooked_count`/`cooked_by_me` บน recipe card (แตะ `cardSelect` ที่ 6 query path ใช้ร่วมกัน), ลิสต์ "สูตรที่ฉันทำแล้ว" ใน profile
