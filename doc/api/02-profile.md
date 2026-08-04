# Module 2: Profile

References: user-profile.md | Auth: Bearer

> **Implementation decisions (2026-07-10):** password policy = **min 8 chars** (same as signup) → `400 PASSWORD_POLICY_VIOLATION`; `GET /users/me/recipes` without `?status` returns **both** published + private; drafts sort by last edit, own posts by publish date.

## GET /users/me

Response `200`:

```json
{ "user_id": 1, "username": "sakkarin", "display_name": "Sak", "email": "a@b.com",
  "profile_picture_url": "https://.../avatars/1/avatar.jpg",
  "role": "user", "tier": { "tier_id": 2, "name": "Sous Chef", "min_points": 1500 },
  "tier_points": 1520,
  "total_likes_received": 152, "created_at": "2026-07-09T08:00:00Z" }
```

`tier_points` = the score the tier is derived from — 50 per published recipe + 10 per like + 10 per favorite received from **other** users (ADR-012 amendment). `total_likes_received` likewise excludes the user's own likes.

## PATCH /users/me

Edit display name / password (username is immutable — AC 6)

```json
{ "display_name": "Sak V2", "password": "newSecret" }
```

Both fields optional | Response `200`: user object
Errors: `400 PASSWORD_POLICY_VIOLATION` (AC 4)

## PUT /users/me/avatar

`multipart/form-data`: `file`* — replaces the current picture (backend deletes the old file in the `avatars` bucket)
Response `200`: `{ "profile_picture_url": "..." }`

## GET /users/me/saved-recipes?page=&limit=

Favorited posts, ordered by save date, latest first (AC 5) — other users' private posts are filtered out (ADR-005)
Response `200`: paginated recipe cards (shape in 03-recipes)

## GET /users/me/drafts?page=&limit=

Own drafts | Response `200`: paginated recipe cards (status = draft)

## GET /users/me/recipes?status=published|private&page=&limit=

Own posts on the Profile page, including private posts hidden from the feed (create-recipe M3 ACs)

## GET /users/me/cook-sessions?page=&limit= (decision 2026-08-04)

Recipes started in cook mode and never confirmed — the "pick up where I left off" list. Ordered by last step marked, latest first. Only unfinished sessions (`completed_at is null`): a confirmed one is a scored event (ADR-014), not something to resume, and there is no reset endpoint. Others' posts pulled back to private/draft after the cook started are filtered out (ADR-005), so every row resumes without a `403`.

Response `200`: paginated recipe cards, each with the cook-mode `progress` block. `author` here carries `profile_picture_url` like the cook-mode screen it opens into; the plain card lists do not.

```json
{ "data": [ {
    "recipe_id": 10, "recipe_name": "ต้มยำกุ้ง", "cover_image_url": "...",
    "author": { "user_id": 1, "display_name": "Sak", "tier_name": "Silver", "profile_picture_url": "..." },
    "like_count": 12, "favorite_count": 3, "comment_count": 5,
    "liked_by_me": false, "favorited_by_me": false, "is_owner": false,
    "status": "published", "published_at": "...",
    "started_at": "2026-08-04T09:00:00.000Z", "updated_at": "2026-08-04T09:12:00.000Z",
    "progress": { "steps_viewed": 2, "total_steps": 5, "resume_step_number": 3 }
  } ], "pagination": { } }
```

`started_at` = when the first step was marked (cook mode creates no row on read). `resume_step_number` is `null` when every step was viewed and only `POST /recipes/{id}/cook/complete` is left. If the author deleted steps after the cook started, `steps_viewed` is clamped to `total_steps`.
