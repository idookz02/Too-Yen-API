-- 009 — optional icon per master-data entry (2026-07-29).
-- Every master type (the 5 master_* tables plus ingredient and unit) can carry
-- one icon image. Stored ADR-009 style: bucket + object path, never a URL.
-- Path convention: master-icons/{type}/{id}/{uuid}.webp — the {type} prefix
-- keeps ids unique across tables (category 3 and unit 3 both exist).
--
-- Additive and non-destructive. Rollback: drop the 7 columns and delete the
-- bucket (only after emptying it).

do $$
declare t text;
begin
  foreach t in array array[
    'master_skill_level','master_cooking_method','master_category',
    'master_equipment','master_tier','ingredient','unit'
  ] loop
    execute format('alter table %I add column if not exists icon_path varchar(500)', t);
    execute format(
      'comment on column %I.icon_path is %L',
      t,
      'Optional icon, Supabase object path in the master-icons bucket (ADR-009).'
    );
  end loop;
end $$;

-- public bucket, same policy as the other three (ADR-009)
insert into storage.buckets (id, name, public)
values ('master-icons', 'master-icons', true)
on conflict (id) do nothing;
