import type { NoteSummary } from "./types";

/** One directory in the vault tree; the root has empty name/path. */
export type DirNode = {
  name: string;
  path: string;
  dirs: DirNode[];
  notes: NoteSummary[];
};

/**
 * Build the folder tree shared by the sidebar file tree and the files
 * page: explicit folders first (so empty folders show), then notes by
 * their path's directory, dirs and notes sorted by name/title.
 */
export function buildTree(notes: NoteSummary[], folders: string[]): DirNode {
  const root: DirNode = { name: "", path: "", dirs: [], notes: [] };
  const dirMap = new Map<string, DirNode>([["", root]]);
  const ensureDir = (path: string): DirNode => {
    const existing = dirMap.get(path);
    if (existing) return existing;
    const parts = path.split("/");
    const name = parts[parts.length - 1] ?? path;
    const parentPath = parts.slice(0, -1).join("/");
    const parent = ensureDir(parentPath);
    const node: DirNode = { name, path, dirs: [], notes: [] };
    parent.dirs.push(node);
    dirMap.set(path, node);
    return node;
  };
  for (const folder of folders) {
    if (folder.trim()) ensureDir(folder);
  }
  for (const note of notes) {
    const path = note.path || note.id;
    const idx = path.lastIndexOf("/");
    const folder = idx === -1 ? "" : path.slice(0, idx);
    ensureDir(folder).notes.push(note);
  }
  const sortNode = (node: DirNode) => {
    node.dirs.sort((a, b) => a.name.localeCompare(b.name));
    node.notes.sort((a, b) => a.title.localeCompare(b.title));
    node.dirs.forEach(sortNode);
  };
  sortNode(root);
  return root;
}

/** Every folder path in the tree, depth-first (root excluded). */
export function allFolderPaths(tree: DirNode): string[] {
  const out: string[] = [];
  const walk = (node: DirNode) => {
    for (const dir of node.dirs) {
      out.push(dir.path);
      walk(dir);
    }
  };
  walk(tree);
  return out;
}
