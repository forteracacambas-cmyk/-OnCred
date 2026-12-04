ALTER TABLE settings ADD COLUMN default_teams_seeded INTEGER NOT NULL DEFAULT 1;

INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at)
SELECT '11111111-1111-1111-1111-111111111111', 'equipe1', 'Equipe 1', 1, 1, 0, 'independent', 1
WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)='equipe1' AND deleted=0)
  AND NOT EXISTS (SELECT 1 FROM teams WHERE id='11111111-1111-1111-1111-111111111111');

INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at)
SELECT '11111111-1111-1111-1111-111111111102', 'equipe2', 'Equipe 2', 1, 1, 0, 'independent', 2
WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)='equipe2' AND deleted=0)
  AND NOT EXISTS (SELECT 1 FROM teams WHERE id='11111111-1111-1111-1111-111111111102');

INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at)
SELECT '11111111-1111-1111-1111-111111111103', 'equipe3', 'Equipe 3', 1, 1, 0, 'independent', 3
WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)='equipe3' AND deleted=0)
  AND NOT EXISTS (SELECT 1 FROM teams WHERE id='11111111-1111-1111-1111-111111111103');

INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at)
SELECT '11111111-1111-1111-1111-111111111104', 'equipe4', 'Equipe 4', 1, 1, 0, 'independent', 4
WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)='equipe4' AND deleted=0)
  AND NOT EXISTS (SELECT 1 FROM teams WHERE id='11111111-1111-1111-1111-111111111104');

INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at)
SELECT '11111111-1111-1111-1111-111111111105', 'equipe5', 'Equipe 5', 1, 1, 0, 'independent', 5
WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)='equipe5' AND deleted=0)
  AND NOT EXISTS (SELECT 1 FROM teams WHERE id='11111111-1111-1111-1111-111111111105');

INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at)
SELECT '11111111-1111-1111-1111-111111111106', 'equipe6', 'Equipe 6', 1, 1, 0, 'independent', 6
WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)='equipe6' AND deleted=0)
  AND NOT EXISTS (SELECT 1 FROM teams WHERE id='11111111-1111-1111-1111-111111111106');

INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at)
SELECT '11111111-1111-1111-1111-111111111107', 'equipe7', 'Equipe 7', 1, 1, 0, 'independent', 7
WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)='equipe7' AND deleted=0)
  AND NOT EXISTS (SELECT 1 FROM teams WHERE id='11111111-1111-1111-1111-111111111107');

INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at)
SELECT '11111111-1111-1111-1111-111111111108', 'equipe8', 'Equipe 8', 1, 1, 0, 'independent', 8
WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)='equipe8' AND deleted=0)
  AND NOT EXISTS (SELECT 1 FROM teams WHERE id='11111111-1111-1111-1111-111111111108');

INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at)
SELECT '11111111-1111-1111-1111-111111111109', 'equipe9', 'Equipe 9', 1, 1, 0, 'independent', 9
WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)='equipe9' AND deleted=0)
  AND NOT EXISTS (SELECT 1 FROM teams WHERE id='11111111-1111-1111-1111-111111111109');

INSERT INTO teams (id, slug, name, batch_size, active, deleted, sync_mode, created_at)
SELECT '11111111-1111-1111-1111-111111111110', 'equipe10', 'Equipe 10', 1, 1, 0, 'independent', 10
WHERE NOT EXISTS (SELECT 1 FROM teams WHERE lower(slug)='equipe10' AND deleted=0)
  AND NOT EXISTS (SELECT 1 FROM teams WHERE id='11111111-1111-1111-1111-111111111110');
