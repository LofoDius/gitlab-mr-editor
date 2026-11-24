import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import type { BranchConflictFile, BranchConflicts, Workspace } from '../shared/types.js';

type Entry = { mode: string; oid: string };
type Stages = { base?: Entry; source?: Entry; target?: Entry };
export type ResolveConflicts = (
  details: BranchConflicts,
  apply: (resolutions: unknown) => Promise<Workspace>,
) => Promise<Workspace | null>;

const regular = (entry?: Entry) => entry && /^100(644|755)$/.test(entry.mode);

async function textBlob(cwd: string, oid: string) {
  const size = Number(await git(['cat-file', '-s', oid], cwd));
  if (size > 1024 * 1024) return undefined;
  const content = await git(['cat-file', 'blob', oid], cwd, undefined, true);
  return /[\0\uFFFD]/.test(content) ? undefined : content;
}

export async function prepareConflicts(cwd: string, output: string) {
  const [tree, ...records] = output.split('\0');
  const paths = new Map<string, Stages>();
  for (const record of records) {
    if (!record) break;
    const fields = /^([0-7]{6}) ([a-f0-9]+) ([123])\t([\s\S]+)$/.exec(record);
    if (!fields || fields[4].includes('\uFFFD'))
      throw new Error('Не удалось прочитать список конфликтов Git.');
    const [, mode, oid, stage, filename] = fields;
    const stages = paths.get(filename) ?? {};
    if (stage === '1') stages.base = { mode, oid };
    if (stage === '2') stages.source = { mode, oid };
    if (stage === '3') stages.target = { mode, oid };
    paths.set(filename, stages);
  }
  if (!paths.size) throw new Error('Git обнаружил конфликт без списка файлов.');

  const files: BranchConflictFile[] = [];
  for (const [filename, stages] of paths) {
    const preview = async (entry?: Entry) =>
      entry ? { text: regular(entry) ? await textBlob(cwd, entry.oid) : undefined } : null;
    const [source, target, base] = await Promise.all([
      preview(stages.source),
      preview(stages.target),
      preview(stages.base),
    ]);
    const baseText = base === null ? '' : base.text;
    const editable =
      (source !== null || target !== null) &&
      (source === null || source.text !== undefined) &&
      (target === null || target.text !== undefined);
    files.push({ path: filename, source, target, editable, baseText });
  }

  return {
    files,
    async resolvedTree(input: unknown) {
      if (!Array.isArray(input) || input.length !== files.length)
        throw new Error('Выберите решение для каждого файла.');
      const byPath = new Map(input.map((item) => [item?.path, item]));
      const removals: string[] = [];
      const additions: string[] = [];
      for (const file of files) {
        const resolution = byPath.get(file.path);
        const stages = paths.get(file.path)!;
        let entry: Entry | undefined;
        if (resolution?.choice === 'source' || resolution?.choice === 'target') {
          entry = resolution.choice === 'source' ? stages.source : stages.target;
        } else if (
          resolution?.choice === 'edit' &&
          file.editable &&
          typeof resolution.text === 'string' &&
          Buffer.byteLength(resolution.text) <= 8 * 1024 * 1024 &&
          !/^(?:<{7,}|={7,}|>{7,}|\|{7,})(?: |\r?$)/m.test(resolution.text)
        ) {
          const mode = (stages.source ?? stages.target)!.mode;
          const oid = await git(['hash-object', '-w', '--stdin'], cwd, undefined, false, {
            input: resolution.text,
          });
          entry = { mode, oid };
        } else {
          throw new Error(`Файл ${file.path}: выберите решение и удалите маркеры конфликта.`);
        }
        removals.push(`0 ${'0'.repeat(tree.length)}\t${file.path}\0`);
        if (entry) additions.push(`${entry.mode} ${entry.oid}\t${file.path}\0`);
      }
      const directory = await mkdtemp(path.join(os.tmpdir(), 'mr-resolve-'));
      const indexFile = path.join(directory, 'index');
      try {
        await git(['read-tree', tree], cwd, undefined, false, { indexFile });
        await git(['update-index', '-z', '--index-info'], cwd, undefined, false, {
          indexFile,
          input: [...removals, ...additions].join(''),
        });
        return await git(['write-tree'], cwd, undefined, false, { indexFile });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
