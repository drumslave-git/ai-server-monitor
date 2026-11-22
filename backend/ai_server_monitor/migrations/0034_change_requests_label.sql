-- The chat category `decision` is shown as "Change requests" (it was "Decisions"; the id is kept).
-- A level's verdict reasons are stored as text with the category's label in them
-- ("below 80: Decisions 60"), so the stored text gets the new label too.
UPDATE benchmark_levels SET verdict = REPLACE(verdict, 'Decisions', 'Change requests')
WHERE verdict LIKE '%Decisions%';
