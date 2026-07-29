# ADR-001: Normalize Ingredient into a shared table

**Status:** Accepted (2026-07-09) · Amended (2026-07-29) — ส่วน quantity free-text ถูกแทนด้วย amount + unit ใน ADR-007; semantic ของ filter ดู [Amendment](#amendment-2026-07-29-advanced-search-filter-เป็น-or--match-percentage)

## Context

เอกสาร create-new-recipe ระบุ ingredient เป็น autocomplete free-text และไม่อยู่ใน Admin master data แต่ advanced-search ต้อง filter ตาม ingredient ได้ ถ้าเก็บเป็น text ล้วน การ filter จะเพี้ยนจากการสะกดต่างกัน

## Decision

สร้างตาราง `ingredient` กลาง (โตจากที่ user พิมพ์ผ่าน autocomplete, ชื่อ unique) และ junction `recipe_ingredient` เก็บลำดับ (`sort_order`) กับปริมาณ (`quantity` เป็น free text, nullable — เอกสารไม่บังคับ)

## Consequences

- Advanced Search filter ด้วย `ingredient_id` ได้แม่นยำ
- Autocomplete ดึงจากตาราง `ingredient` ตรงตามสเปค
- ต้องมี logic dedupe ชื่อ ingredient ตอน insert (case-insensitive)

## Amendment (2026-07-29): advanced search ทุกเกณฑ์เป็น soft + match percentage

**Change:** `GET /api/v1/search/recipes` เดิมทุก filter เป็น hard AND — `ingredient_ids` ต้องมีครบทุก id (ALL), `equipment_ids` แบบ ANY, ส่วน `q`/`max_cook_time`/`skill_level_id`/`category_id` ตัดทิ้งถ้าไม่ตรง — เปลี่ยนเป็น **soft ทั้งหมด**: กรอกช่องเดียวก็ search ได้ กรอกเพิ่มไม่ตัดผลลัพธ์ แค่เปลี่ยนอันดับ recipe ที่ไม่ตรงสักเกณฑ์เดียวเท่านั้นที่ถูกตัด (`match_pct > 0`)

**Why:** AND ตัดผลลัพธ์แรงเกินไป — user ที่มี "ไข่ + กระทะ" ไม่ได้ต้องการ recipe ที่ใช้ทั้งสองอย่างพอดี และคนที่กรอก keyword + ระดับความยากก็ไม่ได้อยากให้เมนูที่ใช่แต่ยากหายไปเงียบๆ ที่ต้องการคือ "ทำอะไรได้บ้าง เรียงตามตรงมากสุด" การมี percentage ทำให้ UI จัดอันดับและอธิบายเหตุผลได้เองโดยไม่ต้องยิงหลายรอบ

**Details:**
- **น้ำหนักราย field** — แต่ละ *ช่องที่กรอก* หนักเท่ากัน กัน ingredient list ยาวๆ กลบ keyword:
  - `q` = สัดส่วน token ที่ตรง (multi-word ไม่ใช่ AND แล้ว)
  - `items` = `ingredient_ids` + `equipment_ids` รวมเป็นช่องเดียว, matched ÷ id ที่ส่ง
  - `skill_level` / `category` / `cook_time` = 100 หรือ 0
  - `match_pct` = เฉลี่ยของช่องที่กรอก (**query coverage** — วัดกับสิ่งที่ผู้ใช้ขอ)
- response เพิ่ม `criteria_match` ต่อ card บอก score ราย field (null = ไม่ได้กรอก)
- เพิ่ม `min_match` (0–100) และ `sort=match` (default เมื่อกรอกอะไรก็ตาม)
- `POST /search/by-image` **คงพฤติกรรมเดิม** — ยิง keyword แบบ hard AND ผ่าน flag ภายใน `strictKeyword` เพราะต้องเจอ "เมนูนี้" จริงๆ ไม่ใช่ทุกเมนูที่ชื่อมีคำร่วมกัน
- `/search/match` (pantry match) **ไม่เปลี่ยน** — ยังเป็น recipe coverage (matched ÷ สิ่งที่ recipe ต้องใช้) เพราะตอบคนละคำถาม
- สเปคเต็มใน [doc/api/05-search.md](../api/05-search.md)
