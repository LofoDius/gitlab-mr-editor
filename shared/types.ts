export interface Connection {
  server: string;
  token: string;
  caFile?: string;
}
export interface Settings {
  server: string;
  caFile: string;
  authorName: string;
  authorEmail: string;
  javaHome: string;
  jdtlsHome: string;
  projectJdks: string;
  projectJdk?: string;
  manualJdks?: string[];
  lastProject?: number;
}
export interface Jdk {
  home: string;
  version: string;
  major: number;
  vendor?: string;
  arch?: string;
}
export interface User {
  id: number;
  name: string;
  username: string;
  email?: string;
}
export interface Project {
  id: number;
  name: string;
  path_with_namespace: string;
  http_url_to_repo: string;
  starred?: boolean;
}
export interface MrDescription {
  title: string;
  markdown: string;
  html?: string;
  mrUrl: string;
  projectUrl: string;
  error?: string;
}
export interface MergeRequest {
  id: number;
  iid: number;
  title: string;
  description: string;
  state: string;
  draft: boolean;
  author: User;
  source_branch: string;
  target_branch: string;
  source_project_id: number | null;
  target_project_id: number;
  sha: string;
  web_url: string;
  updated_at: string;
  detailed_merge_status: string;
  has_conflicts?: boolean;
  approvedBy?: number[];
  squash: boolean;
  head_pipeline?: { status: string; web_url: string };
  diff_refs?: { base_sha: string; head_sha: string; start_sha: string };
  user?: { can_merge: boolean };
  blocking_discussions_resolved?: boolean;
}
export interface ChangedFile {
  oldPath: string;
  path: string;
  status: string;
  binary: boolean;
  special?: boolean;
  before: string;
  after: string;
}
export interface Workspace {
  key: string;
  head: string;
  base: string;
  files: ChangedFile[];
  drafts: Record<string, string>;
  conflicts: string[];
  trusted: boolean;
  pending?: boolean;
  targetAhead?: boolean;
}
export interface BranchConflictFile {
  path: string;
  source: { text?: string } | null;
  target: { text?: string } | null;
  editable: boolean;
  baseText?: string;
}
export interface BranchConflicts {
  sourceBranch: string;
  targetBranch: string;
  files: BranchConflictFile[];
}
export type ConflictResolution =
  { path: string; choice: 'source' | 'target' } | { path: string; choice: 'edit'; text: string };
export interface Note {
  id: number;
  body: string;
  author: User;
  resolvable: boolean;
  resolved: boolean;
  system: boolean;
  position?: {
    new_path?: string;
    old_path?: string;
    new_line?: number;
    old_line?: number;
    line_range?: {
      start: { old_line?: number | null; new_line?: number | null };
      end: { old_line?: number | null; new_line?: number | null };
    };
  };
}
export interface Discussion {
  id: string;
  notes: Note[];
}
export interface Status {
  scope: string;
  message: string;
}
export interface JavaStatus {
  running: boolean;
  message: string;
}
export interface Page<T> {
  rows: T[];
  hasNext: boolean;
}

export interface Api {
  settings(): Promise<Settings>;
  listJdks(): Promise<Jdk[]>;
  chooseJdk(): Promise<Jdk | null>;
  cancelOperation(): Promise<void>;
  closeReady(): Promise<void>;
  onBeforeClose(callback: () => void): () => void;
  connect(connection: Connection): Promise<User>;
  restore(): Promise<User | null>;
  disconnect(): Promise<void>;
  saveSettings(settings: Settings): Promise<void>;
  projects(search: string, page: number): Promise<Page<Project>>;
  project(id: number): Promise<Project>;
  mrs(project: number, page: number, state: string): Promise<Page<MergeRequest>>;
  mr(project: number, iid: number): Promise<MergeRequest>;
  preloadProject(project: number): Promise<void>;
  open(project: number, iid: number): Promise<Workspace>;
  snapshot(key: string): Promise<Workspace>;
  draft(key: string, path: string, content: string): Promise<void>;
  discard(key: string): Promise<Workspace>;
  send(key: string, message: string): Promise<{ workspace: Workspace; message: string }>;
  refreshTarget(key: string): Promise<boolean>;
  mergeTarget(key: string): Promise<Workspace | null>;
  openConflict(key: string): Promise<Workspace | null>;
  conflictDetails(): Promise<BranchConflicts>;
  submitConflicts(resolutions: ConflictResolution[]): Promise<void>;
  closeConflicts(): Promise<void>;
  openDescription(project: number, iid: number, projectPath: string): Promise<MrDescription>;
  discussions(project: number, iid: number): Promise<Discussion[]>;
  comment(
    project: number,
    iid: number,
    body: string,
    discussion?: string,
    position?: { path: string; line: number; oldPath?: string; side?: 'old' | 'new' },
  ): Promise<void>;
  resolve(project: number, iid: number, discussion: string, resolved: boolean): Promise<void>;
  action(
    project: number,
    iid: number,
    action: string,
    sha: string,
    options?: { squash?: boolean; removeSource?: boolean },
  ): Promise<void>;
  javaStart(key: string): Promise<JavaStatus>;
  javaStop(): Promise<void>;
  lsp(method: string, params: unknown): Promise<any>;
  lspNotify(method: string, params: unknown): Promise<void>;
  documentUri(key: string, path: string): Promise<string>;
  readCode(key: string, uri: string): Promise<string>;
  onStatus(callback: (status: Status) => void): () => void;
  onLsp(callback: (event: { method: string; params: any }) => void): () => void;
}
