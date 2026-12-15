-- Rename only each owner's designated personal assistant with a legacy default name.
WITH candidates AS (
    SELECT a.agent_id, a.user_id,
        CASE WHEN EXISTS (
            SELECT 1 FROM agents AS used
            WHERE used.user_id = a.user_id AND used.name = '小o'
        ) THEN '小o (' || a.agent_id || ')' ELSE '小o' END AS new_name
    FROM agents AS a
    JOIN settings AS s
        ON s.key = 'octop_bot:chief:' || CAST(a.user_id AS TEXT)
        AND s.value = a.agent_id
    WHERE a.kind = 'expert' AND (a.name = 'Chief' OR (a.name GLOB 'Chief ([0-9]*)' AND SUBSTR(a.name, 8, LENGTH(a.name) - 8) NOT GLOB '*[^0-9]*'))
)
UPDATE agents AS a
SET name = candidates.new_name,
    description = CASE
        WHEN a.description IN (
            'Your team coordinator. Ask Chief to create bots, set up a group, or organize an assignment.',
            '你的团队协调员。可以请 Chief 创建 Bot、组建群聊、安排协作。'
        ) THEN REPLACE(a.description, 'Chief', '小o')
        ELSE a.description
    END,
    system_prompt = CASE
        WHEN a.system_prompt LIKE 'You are Chief, the owner’s Octop Bot team coordinator.%'
            THEN REPLACE(a.system_prompt, 'You are Chief,', 'You are 小o,')
        WHEN a.system_prompt LIKE '你是 Chief，为当前用户协调 Octop Bot 团队。%'
            THEN REPLACE(a.system_prompt, '你是 Chief，', '你是 小o，')
        ELSE a.system_prompt
    END
FROM candidates
WHERE a.agent_id = candidates.agent_id
    AND NOT EXISTS (
        SELECT 1 FROM agents AS used
        WHERE used.user_id = candidates.user_id AND used.name = candidates.new_name
    );

UPDATE _schema_version SET version = 37;
