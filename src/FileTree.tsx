import { useState } from 'react';
import type { ChangedFile } from '../shared/types';

interface Directory {
  directories: Map<string, Directory>;
  files: ChangedFile[];
}
export function filesInTreeOrder(files: ChangedFile[]) {
  return [...files].sort((a, b) => {
    const left = a.path.split('/');
    const right = b.path.split('/');
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const leftDirectory = i < left.length - 1;
      const rightDirectory = i < right.length - 1;
      if (leftDirectory !== rightDirectory) return leftDirectory ? -1 : 1;
      const order = left[i].localeCompare(right[i]);
      if (order) return order;
    }
    return 0;
  });
}
export function FileTree({
  files,
  selected,
  changed,
  conflicts,
  disabled,
  onSelect,
}: {
  files: ChangedFile[];
  selected: string;
  changed: string[];
  conflicts: string[];
  disabled: boolean;
  onSelect: (file: ChangedFile) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const root: Directory = { directories: new Map(), files: [] };
  for (const file of files) {
    let node = root;
    for (const part of file.path.split('/').slice(0, -1)) {
      if (!node.directories.has(part))
        node.directories.set(part, { directories: new Map(), files: [] });
      node = node.directories.get(part)!;
    }
    node.files.push(file);
  }
  const render = (node: Directory, prefix = '', depth = 0): React.ReactNode => (
    <>
      {[...node.directories]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, directory]) => {
          const key = `${prefix}${name}/`;
          return (
            <div key={key}>
              <button
                className="folder"
                style={{ paddingLeft: 13 + depth * 12 }}
                onClick={() =>
                  setCollapsed((old) => {
                    const next = new Set(old);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  })
                }
              >
                <span>{collapsed.has(key) ? '›' : '⌄'}</span>
                {name}
              </button>
              {!collapsed.has(key) && render(directory, key, depth + 1)}
            </div>
          );
        })}
      {node.files
        .sort((a, b) => a.path.localeCompare(b.path))
        .map((file) => (
          <button
            key={file.path}
            className={selected === file.path ? 'file active' : 'file'}
            style={{ paddingLeft: 13 + depth * 12 }}
            disabled={disabled}
            onClick={() => onSelect(file)}
            title={file.status === 'R' ? `${file.oldPath} → ${file.path}` : file.path}
          >
            <span className={`file-status ${file.status}`}>
              {conflicts.includes(file.path) ? '!' : file.status}
            </span>
            <span>{file.path.split('/').at(-1)}</span>
            {changed.includes(file.path) && <span className="dot">●</span>}
          </button>
        ))}
    </>
  );
  return <div className="file-tree">{render(root)}</div>;
}
