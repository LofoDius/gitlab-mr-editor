import type { ChangedFile, Discussion } from '../shared/types';

export interface DiscussionPosition {
  id: string;
  side: 'old' | 'new';
  start: number;
  end: number;
}

const visibleNoteBody = (note: Discussion['notes'][number]) =>
  note.system ? '' : note.body.replace(/<!--[\s\S]*?-->/g, '').trim();

export function visibleDiscussions(discussions: Discussion[]) {
  return discussions.flatMap((discussion) => {
    const notes = discussion.notes.flatMap((note) => {
      const body = visibleNoteBody(note);
      return body ? [{ ...note, body }] : [];
    });
    return notes.length ? [{ ...discussion, notes }] : [];
  });
}

export interface DiscussionBlock {
  key: string;
  ids: string[];
  line: number;
  side: 'old' | 'new';
}

const diffAnchor = /#([a-f\d]{40})_(\d+)_(\d+)\b/gi;

export async function discussionPositions(file: ChangedFile, discussions: Discussion[]) {
  const positions: DiscussionPosition[] = [];
  let pathHashes: Promise<string[]> | undefined;
  for (const { id, notes } of discussions) {
    if (!notes.some(visibleNoteBody)) continue;
    for (const note of notes) {
      if (note.system) continue;
      const { position } = note;
      const body = visibleNoteBody(note);
      if (position) {
        for (const side of ['old', 'new'] as const) {
          const path = side === 'old' ? file.oldPath : file.path;
          if (position[`${side}_path`] !== path) continue;
          const line = `${side}_line` as const;
          const first = position.line_range?.start[line];
          const last = position.line_range?.end[line];
          const start = first ?? last ?? position[line];
          const end = last ?? start;
          if (start && end) positions.push({ id, side, start, end });
        }
      }
      for (const [, hash, oldLine, newLine] of body.matchAll(diffAnchor)) {
        if (!crypto.subtle) continue;
        pathHashes ??= Promise.all(
          [file.path, file.oldPath].map(async (path) => {
            const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(path));
            return Array.from(new Uint8Array(digest), (byte) =>
              byte.toString(16).padStart(2, '0'),
            ).join('');
          }),
        );
        if (!(await pathHashes.catch((): string[] => [])).includes(hash.toLowerCase())) continue;
        if (+oldLine) positions.push({ id, side: 'old', start: +oldLine, end: +oldLine });
        if (+newLine) positions.push({ id, side: 'new', start: +newLine, end: +newLine });
      }
    }
  }
  return positions;
}
