-- 新反馈支持“加油”；保留旧版 ok 原值，读取时按“收到”展示。
-- 不改写反馈、通知或事件历史，只扩充允许值约束。
ALTER TABLE event_reactions DROP CONSTRAINT event_reactions_reaction_check;
ALTER TABLE event_reactions ADD CONSTRAINT event_reactions_reaction_check CHECK (reaction IN ('get','ok','like','cheer'));
ALTER TABLE notifications DROP CONSTRAINT notifications_reaction_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_reaction_check CHECK (reaction IN ('get','ok','like','cheer'));
