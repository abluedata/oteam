-- Team-scoped physical isolation columns for threads, requirements, and experiences (v29 PostgreSQL)

ALTER TABLE threads ADD COLUMN IF NOT EXISTS user_group_id TEXT;
ALTER TABLE project_requirements ADD COLUMN IF NOT EXISTS user_group_id TEXT;
ALTER TABLE team_experiences ADD COLUMN IF NOT EXISTS user_group_id TEXT;

CREATE INDEX IF NOT EXISTS idx_threads_team_vis ON threads(user_group_id, visibility, last_active DESC);
CREATE INDEX IF NOT EXISTS idx_proj_req_team ON project_requirements(user_group_id, project_id, status);
CREATE INDEX IF NOT EXISTS idx_team_exp_team ON team_experiences(user_group_id, status, project_id);

UPDATE bot_groups
SET user_group_id = (
  SELECT m.user_group_id
  FROM user_group_member m
  JOIN user_group g ON g.user_group_id = m.user_group_id AND COALESCE(g.enabled, 1) = 1
  WHERE m.user_id = bot_groups.user_id
  ORDER BY m.user_group_id ASC
  LIMIT 1
)
WHERE COALESCE(group_kind, 'chat') = 'task'
  AND user_group_id IS NULL;

UPDATE threads
SET user_group_id = (
  SELECT m.user_group_id
  FROM user_group_member m
  JOIN user_group g ON g.user_group_id = m.user_group_id AND COALESCE(g.enabled, 1) = 1
  WHERE m.user_id = threads.user_id
  ORDER BY m.user_group_id ASC
  LIMIT 1
)
WHERE visibility = 'public'
  AND user_group_id IS NULL;

UPDATE project_requirements
SET user_group_id = COALESCE(
  (SELECT t.user_group_id FROM threads t WHERE t.thread_id = project_requirements.source_thread_id),
  (
    SELECT m.user_group_id
    FROM user_group_member m
    JOIN user_group g ON g.user_group_id = m.user_group_id AND COALESCE(g.enabled, 1) = 1
    WHERE m.user_id = project_requirements.confirmed_by
    ORDER BY m.user_group_id ASC
    LIMIT 1
  )
)
WHERE user_group_id IS NULL;

UPDATE team_experiences
SET user_group_id = COALESCE(
  (SELECT bg.user_group_id FROM bot_groups bg WHERE bg.group_id = team_experiences.source_group_id),
  (
    SELECT m.user_group_id
    FROM user_group_member m
    JOIN user_group g ON g.user_group_id = m.user_group_id AND COALESCE(g.enabled, 1) = 1
    WHERE m.user_id = team_experiences.reviewed_by
    ORDER BY m.user_group_id ASC
    LIMIT 1
  )
)
WHERE user_group_id IS NULL;

UPDATE _schema_version SET version = 29;
