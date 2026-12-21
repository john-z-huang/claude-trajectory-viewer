export type Fields = Record<string, unknown>;

export function isObject(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function fields(value: unknown): Fields {
  return isObject(value) ? value : {};
}

export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

const STRUCTURAL_CONTENT_KEYS = new Set([
  "type",
  "role",
  "timestamp",
  "created_at",
  "updated_at",
  "uuid",
  "parent_uuid",
  "session_id",
  "agent_id",
  "tool_use_id",
  "cwd",
  "git_branch",
  "version",
  "line_number",
  "is_sidechain",
  "is_timeline_record",
  "is_meta_record",
  "raw",
]);

export function isStructuralContentKey(key: string) {
  const normalized = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/-/g, "_")
    .toLowerCase();
  return (
    STRUCTURAL_CONTENT_KEYS.has(normalized) ||
    /(?:^|_)(?:id|uuid)$/.test(normalized) ||
    /(?:^|_)timestamp(?:_|$)/.test(normalized) ||
    /^raw(?:_|$)/.test(normalized)
  );
}

export function escapeMarkdownLabel(value: string) {
  return String(value).replace(/[\\`*_{}[\]()#+.!|>~-]/g, "\\$&");
}
