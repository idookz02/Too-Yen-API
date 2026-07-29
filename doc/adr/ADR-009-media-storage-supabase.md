# ADR-009: Media files on Supabase Storage, DB stores paths only

**Status:** Accepted (2026-07-09)

## Context

ไม่ต้องการเก็บ image/video ใน DB โดยตรง — ไฟล์จริงอยู่ Supabase Storage และขยายสเปคจากเดิม (cover 1 รูป + video 1 ไฟล์) เป็นหลายรูป + รูปประกอบต่อ cooking step

## Decision

- **DB เก็บ `bucket` + `object_path`** ไม่เก็บ full URL — สร้าง public URL ที่ app layer ย้าย project/CDN ได้โดยไม่ migrate ข้อมูล
- **Public bucket** ยอมรับ risk: คนที่เคยมี URL ยังเปิดไฟล์ของโพสต์ Draft/Private ได้ แต่หน้าโพสต์ถูกซ่อนตามสิทธิ์ปกติ (เหมาะ MVP; ถ้าต้องการปิดจริงค่อยย้ายเป็น private + signed URL)
- **ตาราง `recipe_media`** (media_id, recipe_id, media_type image|video, bucket, object_path, is_cover, sort_order) แทนคอลัมน์ picture_url / video_url เดิม — รองรับ gallery หลายรูป; video ยังจำกัด 1 ไฟล์ต่อสูตร และ is_cover TRUE ได้รูปเดียว (บังคับที่ app)
- **`cooking_step.image_path`** (nullable) รูปประกอบต่อขั้นตอน ใช้ bucket เดียวกับ recipe_media
- **`users.profile_picture_path`** เปลี่ยนจาก URL เป็น object path ให้สอดคล้องกัน
- **`comment.image_path`** (nullable) — comment แนบรูปได้ 1 รูป bucket เดียวกัน

### Amendment (2026-07-29): icon ของ master data

- **`icon_path`** (nullable, VARCHAR(500)) เพิ่มในตาราง master ทั้ง 7 ตัว — `master_skill_level`, `master_cooking_method`, `master_category`, `master_equipment`, `master_tier`, `ingredient`, `unit`
- ใช้ bucket ใหม่ **`master-icons`** (public เหมือน bucket อื่น) path = `{type}/{id}/{uuid}.webp` — prefix `{type}` จำเป็นเพราะ id ซ้ำกันข้ามตาราง (category 3 กับ unit 3 มีทั้งคู่)
- upload ผ่าน `PUT /admin/master/{type}/{id}/icon`, ลบผ่าน `DELETE .../icon` — upload ซ้ำจะแทนที่ไฟล์เดิมและลบไฟล์เก่าทิ้ง; ย่อเป็น WebP ด้านยาว 256 px
- API ตอบ `icon_url` (public URL หรือ `null`) ทั้งฝั่ง admin และ dropdown สาธารณะ — DB ยังเก็บ path เท่านั้นตามหลักเดิม

## Consequences

- ลบ recipe (hard delete) → row ใน recipe_media หายตาม CASCADE แต่**ไฟล์บน Supabase ไม่หายเอง** ต้องมี cleanup job/trigger เรียก Storage API ลบไฟล์
- เอกสาร create-new-recipe ต้องเพิ่ม field อัปโหลดรูป (gallery + ต่อ step) — สเปคเดิมมีแค่ video
