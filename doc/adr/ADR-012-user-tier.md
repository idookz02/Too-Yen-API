# ADR-012: User tier from total recipe likes

**Status:** Accepted (2026-07-09)

## Context

ต้องการระดับ (tier) ของ user คำนวณจากยอดไลก์รวมทุกสูตรของ user โดยมี master กำหนดแต่ละระดับ

## Decision

- **`master_tier`** (tier_id, name unique, `min_likes` unique, is_active, created_at) — user อยู่ tier สูงสุดที่ `min_likes ≤ ยอดไลก์รวม`; Admin จัดการ + soft delete เหมือน master อื่น (ADR-003)
- **`users.tier_id`** FK nullable — denormalize เพราะยอดรวมข้ามทุกสูตรคำนวณสดแพง (ต่างจาก like count ต่อโพสต์ใน ADR-008 ที่ COUNT สด)
- **DB triggers บน Supabase อัปเดตอัตโนมัติ**: like/unlike (`recipe_like`), ลบสูตร (`recipe`), สมัครใหม่ (`users`) → เรียก `recalc_user_tier()`
- นับไลก์จาก**ทุกสูตรที่ยังอยู่ ทุกสถานะ** (draft/published/private); สูตรที่ลบ ไลก์หายตาม CASCADE → tier ลดลงได้
- Applied แล้ว: migration `add_user_tier`

## Consequences

- `tier_id` เป็น NULL ได้ถ้า `master_tier` ยังว่าง — ควร seed tier ฐาน `min_points = 0` ให้ user ใหม่ติด tier ทันที
- Admin แก้/เพิ่ม/ปิด tier ใน master_tier **ไม่ recalc user เดิมอัตโนมัติ** — ต้องรัน `select recalc_user_tier(user_id) from users` หลังแก้
- Trigger เป็น `security definer` — ทำงานได้แม้ RLS เปิด

## Amendment (2026-07-30): เกณฑ์เป็น "คะแนน" ไม่ใช่ยอดไลก์ล้วน

ไลก์อย่างเดียวให้เครดิตเฉพาะสูตรที่ดัง — คนที่ลงสูตรสม่ำเสมอแต่ยังไม่มีคนตามไม่ขยับเลย จึงเปลี่ยนเกณฑ์เป็นคะแนนรวมจาก 3 แหล่ง (migration `010_tier_points.sql`)

```
points = 50 × สูตรที่ status='published'
       + 10 × like ที่ได้รับจาก "คนอื่น" (สูตรทุกสถานะ)
       + 10 × favorite ที่ได้รับจาก "คนอื่น" (สูตรทุกสถานะ)
```

- **`master_tier.min_likes` → `min_points`** (rename); threshold ใหม่ Rookie 0 / Commis Chef 500 / Sous Chef 1500 / Master Chef 4000 — ตัวเลขเดิม (0/51/101/251) คนละหน่วย ใช้ต่อไม่ได้
- **`users.tier_points`** denormalize เพิ่ม — `recalc_user_tier()` เขียนพร้อม `tier_id` จากตัวแปรเดียวกัน สองคอลัมน์จึงไม่มีวันขัดกัน; `GET /users/me` ส่งออกเป็น `tier_points`
- **ยัง state-based เหมือนเดิม** — ไม่มีตาราง ledger, ทุกพจน์เป็น COUNT สด ดังนั้นถอน publish หรือลบสูตร คะแนนลด และ `select recalc_user_tier(user_id) from users` สร้างค่าจริงขึ้นใหม่ได้เสมอ
- **ไม่นับ self-engagement** (`rl.user_id <> r.user_id`) — เจ้าของกด like/favorite สูตรตัวเองได้ตาม API แต่ไม่ควรปั๊มคะแนนตัวเอง; `total_likes_received` ใน `GET /users/me` ตัด self ออกด้วยเพื่อให้ตรงกัน
- **trigger เพิ่ม**: `recipe_favorite` (insert/delete), `recipe` insert, `recipe` update เฉพาะตอน `status` เปลี่ยน (publish/unpublish); ของเดิมบน `recipe_like` / `recipe` delete / `users` insert คงไว้
- ค่า 10/10/50 **hardcode ในฟังก์ชัน** ไม่ทำตาราง config — เปลี่ยนทีต้อง recalc ทั้งระบบอยู่แล้ว เหมือน min_points; ทำเป็น config ทีหลังได้โดยไม่กระทบ interface `recalc_user_tier(user_id)`
- ผลข้างเคียงที่รับไว้: สูตรที่ถอน publish เสีย 50 คะแนน แต่ยังเก็บคะแนนไลก์/favorite ที่เคยได้ — ชื่อเสียงที่หามาได้ไม่หายเพราะเจ้าของซ่อนสูตร

## Amendment (2026-07-30 #2): เพิ่มคะแนนจากการทำสำเร็จ — ดู [ADR-014](ADR-014-cook-mode-completion-points.md)

`recipe_cook_progress` เพิ่ม 2 เทอมเข้าสูตร (migration `011_cook_progress.sql`) รวมเป็น 5 แหล่ง:

```
       + 30 × completion บนสูตรของฉัน โดยคนอื่น    (เจ้าของสูตร)
       + 30 × completion ที่ฉันเป็นคนทำ บนสูตรคนอื่น (คนทำ)
```

- ยัง state-based: นับ row ที่ `completed_at is not null`, ลบ row แล้วคะแนนลดตาม
- self-completion ไม่ได้คะแนนทั้งสองฝั่ง (กฎเดียวกับ self-like/self-favorite)
- threshold ไม่ปรับ
- **แก้กับดักที่ amendment #1 ทิ้งไว้**: `recipe_delete_tier` recalc แค่เจ้าของ — trigger ใหม่บน `recipe_cook_progress` recalc **คนทำด้วย** (ผ่าน `old.user_id` ซึ่งมีค่าแม้ recipe ถูกลบไปแล้ว) ไม่งั้นคะแนนฝั่งคนทำค้างเกินจริงเมื่อ recipe ถูกลบ
