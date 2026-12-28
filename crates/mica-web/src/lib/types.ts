export type AuthMe = {
  auth_enabled: boolean;
  authenticated: boolean;
  username?: string;
  nickname?: string;
};

export type NoteSummary = {
  id: string;
  path: string;
  title: string;
  frontmatter_format: string;
  tags: string[];
  dates: string[];
  links: string[];
  created?: string | null;
  updated?: string | null;
  aliases?: string[];
  cover?: string | null;
  icon?: string | null;
  favorite?: boolean;
  excerpt?: string;
  extra?: Record<string, unknown>;
};

export type Heading = { level: number; text: string; span: { start: number; end: number } };
export type TaskItem = { checked: boolean; text: string; span: { start: number; end: number } };

export type NoteDetail = NoteSummary & {
  content: string;
  backlinks: string[];
  outgoing_links?: { target: string; raw_target: string; kind?: string; status?: string }[];
  headings?: Heading[];
  tasks?: TaskItem[];
  content_hash?: string;
  index_warning?: string;
  warning?: string;
};

export type SearchHit = {
  path: string;
  title: string;
  tags: string[];
  score: number;
  snippet: string | null;
  kind?: string;
  attachment_path?: string | null;
};

export type TagMetadata = {
  tag: string;
  count: number;
  last_used?: string;
  family_total: number;
};

export type InboxItem = {
  id: string;
  path: string;
  title: string;
  created: string;
  tags: string[];
  excerpt?: string;
  icon?: string | null;
};

export type InboxGroup = { date: string; items: InboxItem[] };

export type TemplateInfo = {
  name: string;
  path: string;
  title_format?: string;
  description?: string;
  tags: string[];
  icon?: string;
  use_count: number;
  updated_at?: string;
};

export type TemplateDetail = TemplateInfo & {
  content: string;
  diagnostics?: { path: string; message: string }[];
};

export type TrashEntry = {
  id: string;
  original_path: string;
  kind: string;
  deleted_at: string;
  title?: string;
  summary?: string;
};

export type AttachmentInfo = {
  path: string;
  size: number;
  kind: string;
  modified?: string;
  referenced_by: string[];
  is_orphan: boolean;
};

export type IndexStatus = {
  note_count: number;
  last_rebuilt_at: string;
  last_rebuild_duration_ms: number;
  rebuilding: boolean;
  needs_rebuild: boolean;
  diagnostics?: { path: string; message: string }[];
};

export type ConfigField<T> = { value: T; source: string; env_var?: string };
export type ResolvedConfig = {
  timezone: ConfigField<string>;
  locale: ConfigField<string>;
  frontmatter_format: ConfigField<string>;
  ignore: ConfigField<string[]>;
  search: {
    tokenizer: ConfigField<string>;
    aliases: ConfigField<boolean>;
    tags: ConfigField<boolean>;
    attachments: ConfigField<boolean>;
  };
  naming: { template: ConfigField<string> };
  attachments: {
    directory: ConfigField<string>;
    paste_image: ConfigField<boolean>;
  };
  templates: { directory: ConfigField<string> };
  inbox: { directory: ConfigField<string> };
  history: {
    remote: ConfigField<string | null>;
    auto_push: ConfigField<boolean>;
    auto_commit: ConfigField<boolean>;
  };
};

export type GraphNode = {
  id: string;
  title: string;
  tags: string[];
  resolved: boolean;
  kind?: string;
};
export type GraphEdge = {
  source: string;
  target: string;
  kind: string;
  status: string;
  relation?: string;
};
export type VaultGraph = { nodes: GraphNode[]; edges: GraphEdge[]; truncated?: boolean };

export type AuditReport = {
  summary: {
    total_notes: number;
    broken_link_count: number;
    ambiguous_link_count: number;
    orphan_count: number;
    isolated_count: number;
    missing_asset_count: number;
    diagnostic_count: number;
  };
  broken_links: { id: string; source_id: string; raw_target: string; span?: unknown }[];
  ambiguous_links: { id: string; source_id: string; raw_target: string; candidates: string[] }[];
  orphan_notes: string[];
  orphan_issues?: { id: string; note_id: string }[];
  isolated_notes: string[];
  missing_assets: { id: string; source_id: string; target: string }[];
  parse_diagnostics: { path: string; message: string }[];
  file_diagnostics?: { path: string; message: string }[];
};

export type TagOpPlan = {
  op: string;
  from: string[];
  to?: string | null;
  affected_notes: { note_id?: string; id?: string; frontmatter_updates?: number; inline_updates?: number }[];
};

export type TagOpReport = {
  op: string;
  from: string[];
  to?: string | null;
  updated_notes: string[];
  frontmatter_updates: number;
  inline_updates: number;
  index_warning?: string;
};

export type HistoryStatus = {
  enabled: boolean;
  git_available: boolean;
  dirty_files: number;
  in_progress_op?: string;
  last_auto_commit_at?: string;
  last_push_error?: string;
  warnings?: string[];
};

export type HistoryCommit = {
  rev: string;
  short_rev: string;
  author_name: string;
  author_email: string;
  timestamp: string;
  message: string;
};

export type HistoryRevisionContent = {
  path: string;
  rev: string;
  content: string;
};

export type HistoryRestoreReport = {
  path: string;
  rev: string;
  restored: boolean;
  pre_restore_commit?: string;
};

export type UnlinkedMention = {
  source_id: string;
  source_title: string;
  target_id: string;
  matched_text: string;
  span: { start: number; end: number };
  snippet: string;
};

export type LinkMentionReport = {
  source_id: string;
  target_id: string;
  replacement: string;
  span: { start: number; end: number };
  index_warning?: string;
};

export type ActivityEvent = {
  kind: string;
  note_id: string;
  title: string;
  timestamp: string;
};

export type FolderInfo = {
  path: string;
  icon?: string | null;
};

export type RepairReport = {
  issue_id: string;
  action: string;
  changed: boolean;
  note_id?: string;
  index_warning?: string;
};
