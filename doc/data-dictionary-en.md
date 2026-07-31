# Too-Yen — Data Dictionary (English)

References: `too-yen-erd.mermaid`, ADR-001 – ADR-012 | Last updated 2026-07-09
Status: deployed on Supabase project `too-yen` (22 tables — `recipe_cook_progress` added by `011_cook_progress.sql`, `cart_item` by `012_cart_item.sql`, `quote` + `daily_roll` by `013_daily_roll.sql`) — migrations: `init_too_yen_schema`, `enable_rls_all_tables`, `replace_cooking_time_master_with_minutes`, `add_recipe_description`, `add_user_tier`

Conventions: PK = Primary Key, FK = Foreign Key, UK = Unique | FK ON DELETE behavior noted per table

---

## 1. users — User accounts

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| user_id | BIGINT | NO | PK | User ID |
| email | VARCHAR(255) | NO | UK | Email, used for signup and password recovery |
| username | VARCHAR(100) | NO | UK | Login name, immutable after signup |
| password_hash | VARCHAR(255) | NO | | Hashed password (app-managed auth, not Supabase Auth) |
| display_name | VARCHAR(100) | NO | | Name shown to the community on posts and comments |
| profile_picture_path | VARCHAR(500) | YES | | Supabase Storage object path, optional (ADR-009) |
| role | ENUM('user','admin') | NO | | Access role; admin can access the Master Data console |
| tier_id | BIGINT | YES | FK → master_tier | User tier from total points, trigger-maintained (ADR-012) |
| tier_points | INT | NO | | Denormalized tier score: 50 per published recipe + 10 per like + 10 per favorite received from others |
| created_at | DATETIME | NO | | Account creation time |
| updated_at | DATETIME | NO | | Last updated, stamped by the `set_updated_at()` BEFORE UPDATE trigger |

Constraints: UNIQUE(email), UNIQUE(username)
FK behavior: tier_id RESTRICT (master_tier uses soft delete) | trigger `user_insert_tier` assigns the base tier on signup (ADR-012)

---

## 2. master_skill_level / master_cooking_method / master_category / master_equipment — 4 master data tables (ADR-003, ADR-004, ADR-011)

Identical structure across all 4 tables; only the PK name differs (`skill_level_id`, `cooking_method_id`, `category_id`, `equipment_id`). Cooking time is no longer master data (ADR-011).

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| {x}_id | BIGINT | NO | PK | Entry ID |
| name | VARCHAR(100) | NO | UK | Entry name, unique per type |
| is_active | BOOLEAN | NO | | Soft delete — FALSE hides the entry from selection lists while existing recipe references stay intact (ADR-003) |
| icon_path | VARCHAR(500) | YES | | Optional icon, object path in the `master-icons` bucket (ADR-009) |
| created_at | DATETIME | NO | | Created time |
| updated_at | DATETIME | NO | | Last updated, stamped by the `set_updated_at()` BEFORE UPDATE trigger |

Constraints: UNIQUE(name) per table | Admin "Delete" sets `is_active = FALSE`; rows are never physically removed

---

## 2.1 master_tier — User tiers (ADR-012)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| tier_id | BIGINT | NO | PK | Tier ID |
| name | VARCHAR(100) | NO | UK | Tier name, e.g. Rookie, Commis Chef, Sous Chef, Master Chef |
| min_points | INT | NO | UK | Minimum tier-points threshold — a user holds the highest tier whose threshold they meet |
| is_active | BOOLEAN | NO | | Soft delete, same convention as other masters (ADR-003) |
| icon_path | VARCHAR(500) | YES | | Optional icon, object path in the `master-icons` bucket (ADR-009) |
| created_at | DATETIME | NO | | Created time |
| updated_at | DATETIME | NO | | Last updated, stamped by the `set_updated_at()` BEFORE UPDATE trigger |

Constraints: UNIQUE(name), UNIQUE(min_points) | `users.tier_id` and `users.tier_points` are maintained by triggers on recipe_like (insert/delete), recipe_favorite (insert/delete), recipe (insert / status-change update / delete), and users (insert) via `recalc_user_tier()` — score = 50 per published recipe + 10 per like + 10 per favorite received from other users, across the user's recipes in any status (ADR-012 amendment)

---

## 3. recipe — Recipes / posts (ADR-005)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| recipe_id | BIGINT | NO | PK | Recipe ID |
| user_id | BIGINT | NO | FK → users | Owner |
| recipe_name | VARCHAR(255) | YES | | Recipe name, nullable while draft |
| description | TEXT | YES | | Recipe description, optional (not gated at publish) |
| skill_level_id | BIGINT | YES | FK → master_skill_level | Skill level |
| cook_time_minutes | INT | YES | | Cooking time in minutes, user-entered, range-filterable in search (ADR-011) |
| servings | INT | YES | | How many servings the recipe yields, user-entered |
| category_id | BIGINT | YES | FK → master_category | Category |
| status | ENUM('draft','published','private') | NO | | Post status (ADR-005) |
| published_at | DATETIME | YES | | Publish time, feed sort key |
| created_at | DATETIME | NO | | Created time |
| updated_at | DATETIME | NO | | Last updated |

FK behavior: user_id RESTRICT (no user-deletion flow in spec); all master FKs RESTRICT (soft delete instead)
Notes: attribute FKs may be NULL only while draft — completeness enforced at publish in the app layer | Delete is a hard delete; all child tables CASCADE

---

## 4. ingredient — Shared ingredient list (ADR-001) — also an admin master (2026-07-13)

Grown from free-text on recipe save (find-or-create, ADR-001) **and** managed via admin master CRUD (`{type}=ingredients`); soft-deleted rows reactivate on reuse and are hidden from autocomplete/dropdowns.

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| ingredient_id | BIGINT | NO | PK | Ingredient ID |
| name | VARCHAR(150) | NO | UK | Ingredient name, grown from user autocomplete input |
| is_active | BOOLEAN | NO | | Soft delete (ADR-003) — hidden from selection, existing recipe references stay intact |
| icon_path | VARCHAR(500) | YES | | Optional icon, object path in the `master-icons` bucket (ADR-009) |
| created_at | DATETIME | NO | | Created time |
| updated_at | DATETIME | NO | | Last updated, stamped by the `set_updated_at()` BEFORE UPDATE trigger |

Constraints: UNIQUE(lower(name)) — case-insensitive dedupe on insert

---

## 5. unit — Measurement units (ADR-007) — also an admin master (2026-07-13)

Grown from free-text on recipe save (find-or-create, ADR-007) **and** managed via admin master CRUD (`{type}=units`); soft-deleted rows reactivate on reuse and are hidden from autocomplete/dropdowns.

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| unit_id | BIGINT | NO | PK | Unit ID |
| name | VARCHAR(100) | NO | UK | Unit name (tbsp, gram, ...) — shared list across all ingredients, grown from autocomplete |
| is_active | BOOLEAN | NO | | Soft delete (ADR-003) — hidden from selection, existing recipe references stay intact |
| icon_path | VARCHAR(500) | YES | | Optional icon, object path in the `master-icons` bucket (ADR-009) |
| created_at | DATETIME | NO | | Created time |
| updated_at | DATETIME | NO | | Last updated, stamped by the `set_updated_at()` BEFORE UPDATE trigger |

Constraints: UNIQUE(lower(name))

---

## 6. recipe_ingredient — Ingredients per recipe (junction, ADR-001/007)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| recipe_id | BIGINT | NO | PK, FK → recipe | Recipe |
| ingredient_id | BIGINT | NO | PK, FK → ingredient | Ingredient |
| amount | DECIMAL(10,2) | YES | | Amount; NULL when unspecified (e.g. "to taste") |
| unit_id | BIGINT | YES | FK → unit | Unit |
| sort_order | INT | NO | | Display order as entered by the owner |

Constraints: PK(recipe_id, ingredient_id)
FK behavior: recipe_id CASCADE; ingredient_id RESTRICT; unit_id RESTRICT

---

## 7. recipe_equipment — Equipment per recipe (junction, ADR-002)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| recipe_id | BIGINT | NO | PK, FK → recipe | Recipe |
| equipment_id | BIGINT | NO | PK, FK → master_equipment | Equipment; many per recipe |

Constraints: PK(recipe_id, equipment_id)
FK behavior: recipe_id CASCADE; equipment_id RESTRICT

---

## 7b. recipe_cooking_method — Cooking methods per recipe (junction, 2026-07-17)

Replaces the old single `recipe.cooking_method_id` FK: a recipe can carry more than one cooking method. Migration `doc/supabase/007_recipe_cooking_method.sql`.

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| recipe_id | BIGINT | NO | PK, FK → recipe | Recipe |
| cooking_method_id | BIGINT | NO | PK, FK → master_cooking_method | Cooking method; many per recipe |

Constraints: PK(recipe_id, cooking_method_id)
FK behavior: recipe_id CASCADE; cooking_method_id RESTRICT

---

## 8. cooking_step — Cooking steps

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| step_id | BIGINT | NO | PK | Step ID |
| recipe_id | BIGINT | NO | FK → recipe | Recipe |
| step_number | INT | NO | UK* | Sequential step number |
| instruction | TEXT | NO | | Step instruction |
| duration_minutes | INT | YES | | Optional time for this step, in minutes; independent of recipe.cook_time_minutes |
| image_path | VARCHAR(500) | YES | | One image per step, Supabase object path (ADR-009) |

Constraints: *UNIQUE(recipe_id, step_number)
FK behavior: recipe_id CASCADE

---

## 9. recipe_media — Recipe images and video (ADR-009)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| media_id | BIGINT | NO | PK | Media ID |
| recipe_id | BIGINT | NO | FK → recipe | Recipe |
| media_type | ENUM('image','video') | NO | | File type — max 1 video per recipe (app-enforced) |
| bucket | VARCHAR(100) | NO | | Supabase Storage bucket (public) |
| object_path | VARCHAR(500) | NO | | Object key in the bucket — URLs are built at the app layer |
| is_cover | BOOLEAN | NO | | Cover image; only one TRUE per recipe (app-enforced) |
| sort_order | INT | NO | | Gallery order |
| created_at | DATETIME | NO | | Upload time |
| updated_at | DATETIME | NO | | Last updated, stamped by the `set_updated_at()` BEFORE UPDATE trigger |

Video (like the cover) can be attached in the same POST/PATCH /recipes multipart request via the `video` field; on PATCH it replaces the existing video (max 1 per recipe).
FK behavior: recipe_id CASCADE — files on Supabase Storage are NOT removed automatically; a cleanup job is required

---

## 10. comment — Post comments (ADR-006, ADR-008)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| comment_id | BIGINT | NO | PK | Comment ID |
| recipe_id | BIGINT | NO | FK → recipe | Post |
| user_id | BIGINT | NO | FK → users | Author; post owners may comment on their own posts |
| comment_text | TEXT | NO | | Comment text |
| image_path | VARCHAR(500) | YES | | One attached image, Supabase object path (ADR-009) |
| is_deleted | BOOLEAN | NO | | Soft delete by the comment owner — every query must filter FALSE (ADR-008) |
| created_at | DATETIME | NO | | Post time; list ordered DESC |
| updated_at | DATETIME | YES | | Set on edit; NULL = never edited |

FK behavior: recipe_id CASCADE; user_id RESTRICT | Flat — no reply threading

---

## 11. recipe_like — Likes (ADR-006, ADR-008)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| recipe_id | BIGINT | NO | PK, FK → recipe | Post |
| user_id | BIGINT | NO | PK, FK → users | Liker; one like per user, toggleable |
| created_at | DATETIME | NO | | Like time |

Constraints: PK(recipe_id, user_id) | like count = COUNT over this table (not denormalized) | insert/delete fires the tier recalc trigger (ADR-012)
FK behavior: recipe_id CASCADE; user_id CASCADE

---

## 12. recipe_favorite — Saved recipes (ADR-006)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| recipe_id | BIGINT | NO | PK, FK → recipe | Post |
| user_id | BIGINT | NO | PK, FK → users | Saver |
| created_at | DATETIME | NO | | Save time; orders the saved list DESC |

Constraints: PK(recipe_id, user_id) | private posts are filtered out of other users' saved lists at query level
FK behavior: recipe_id CASCADE; user_id CASCADE

---

## 13. recent_search — Recent search keywords (ADR-006)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| search_id | BIGINT | NO | PK | Search ID |
| user_id | BIGINT | NO | FK → users | Owner |
| keyword | VARCHAR(255) | NO | UK* | Keyword; removable individually |
| searched_at | DATETIME | NO | | Last searched; updated on repeat search |

Constraints: *UNIQUE(user_id, keyword)
FK behavior: user_id CASCADE

---

## 14. recipe_cook_progress — Cook mode progress + completion (ADR-014)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| recipe_id | BIGINT | NO | PK, FK → recipe | Recipe being cooked |
| user_id | BIGINT | NO | PK, FK → users | The cook |
| steps_viewed | INT | NO | | Steps viewed in ORDINAL order (by step_number asc), not raw step_number; high-water mark, never decreases |
| started_at | DATETIME | NO | | First step marked (the row is not created by reading cook mode) |
| updated_at | DATETIME | NO | | Shared set_updated_at() trigger |
| completed_at | DATETIME | YES | | Set on confirm; awards 30 tier points to the author and 30 to the cook (self-completion earns nothing) |

Constraints: PK(recipe_id, user_id) — the award is once per (recipe, user), so re-cooking cannot farm points | partial indexes on (recipe_id) and (user_id) WHERE completed_at IS NOT NULL feed recalc_user_tier()
FK behavior: recipe_id CASCADE; user_id CASCADE — a deleted completion takes its 30+30 with it (trigger recalcs both sides)

---

## 15. cart_item — Shopping cart of missing ingredients (ADR-015)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| user_id | BIGINT | NO | PK, FK → users | Cart owner; always the JWT subject, never a request field |
| recipe_id | BIGINT | NO | PK, FK → recipe | The recipe this item was added from — the cart stays grouped by it |
| ingredient_id | BIGINT | NO | PK, FK → ingredient | What to buy. No amount/unit column: quantities are joined live from recipe_ingredient at read time |
| created_at | DATETIME | NO | | When it was added |

Constraints: PK(user_id, recipe_id, ingredient_id) — makes "add to cart" idempotent and serves both read paths as a prefix scan; the same ingredient needed by two recipes is deliberately two rows | indexes on (recipe_id) for the cascade and (ingredient_id) for the RESTRICT check
FK behavior: user_id CASCADE; recipe_id CASCADE; ingredient_id RESTRICT — an ingredient sitting in someone's cart cannot be hard-deleted (masters soft-delete via is_active, ADR-003)

---

## 16. quote — Motivational quotes drawn with a daily roll (ADR-016)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| quote_id | BIGINT | NO | PK | Identity |
| text | VARCHAR(500) | NO | | The line itself. No unique index — two people may well say the same thing, and the seed guards on the table being empty instead |
| author | VARCHAR(100) | YES | | NULL when it is a proverb rather than a quotation |
| is_active | BOOLEAN | NO | | Retired quotes stay for history's sake; only active ones are drawn |
| created_at / updated_at | DATETIME | NO | | updated_at via the shared set_updated_at() trigger |

Constraints: partial index on (quote_id) WHERE is_active — the draw never scans retired rows
Not a master type: a quote is text + author, not a unique 100-char name, so ADR-003's reactivate-on-duplicate-name rule does not apply (ADR-016 §4)

---

## 17. daily_roll — One row per "what should I cook today?" draw (ADR-016)

| Column | Type | Null | Key | Description |
|--------|------|------|-----|-------------|
| roll_id | BIGINT | NO | PK | Identity |
| user_id | BIGINT | NO | FK → users | Who rolled; always the JWT subject |
| roll_date | DATE | NO | | Calendar day in **Asia/Bangkok**, computed app-side — not derived from rolled_at |
| roll_seq | SMALLINT | NO | | Slot 1..5 within the day. The cap lives here, not in application code |
| recipe_id | BIGINT | YES | FK → recipe | NULL once the recipe is hard-deleted — the spent slot is never refunded |
| quote_id | BIGINT | YES | FK → quote | NULL when no active quote existed; the quote never blocks a draw |
| rolled_at | DATETIME | NO | | When it was drawn |

Constraints: CHECK (roll_seq BETWEEN 1 AND 5) + UNIQUE (user_id, roll_date, roll_seq) — together these make a 6th roll unrepresentable, so two concurrent requests cannot both win the same slot (the loser gets 23505 and retries) | index on (user_id, roll_date) serves both the used-count and the "already rolled today" exclusion | indexes on (recipe_id) and (quote_id) for the SET NULL and RESTRICT checks
FK behavior: user_id CASCADE; recipe_id **SET NULL** (cascade would delete the log row and thereby refund a spent roll); quote_id RESTRICT (quotes retire via is_active, never delete)
No counter column: the used-count is a COUNT over these rows, per ADR-008
