-- A finance role: everything a user has, plus the Bank forms page.
--
-- Added on its own: a new enum value cannot be used in the same
-- transaction that adds it, so the rules that name it follow in the
-- next migration.
alter type app_role add value if not exists 'finance';
