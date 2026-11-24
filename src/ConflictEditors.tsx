import { useEffect, useRef } from 'react';
import { DefaultLinesDiffComputer } from 'monaco-editor/editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import { editorScrollbar, language, monaco } from './monaco';
import type { BranchConflictFile } from '../shared/types';

interface Patch {
  start: number;
  end: number;
  lines: string[];
}

export interface ConflictTransfer {
  start: number;
  previous: string;
  inserted: string;
  previousDeletion?: 'source' | 'target';
}

function changedText(before: string, after: string): ConflictTransfer {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd--;
    afterEnd--;
  }
  return {
    start,
    previous: before.slice(start, beforeEnd),
    inserted: after.slice(start, afterEnd),
  };
}

function overlaps(a: Patch, b: Patch) {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  return a.start < b.end && b.start < a.end;
}

function applyPatch(base: string[], result: monaco.editor.ITextModel, incoming: Patch) {
  const current = result.getLinesContent();
  const diff = new DefaultLinesDiffComputer().computeDiff(base, current, {
    ignoreTrimWhitespace: false,
    maxComputationTimeMs: 500,
    computeMoves: false,
  });
  if (diff.hitTimeout)
    throw new Error('Не удалось пересчитать изменения. Отредактируйте результат вручную.');
  const patches = diff.changes.flatMap(({ original, modified }) => {
    const patch = {
      start: original.startLineNumber - 1,
      end: original.endLineNumberExclusive - 1,
      lines: current.slice(modified.startLineNumber - 1, modified.endLineNumberExclusive - 1),
    };
    if (!overlaps(patch, incoming)) return [patch];
    if (incoming.start <= patch.start && patch.end <= incoming.end) return [];
    if (patch.end - patch.start !== patch.lines.length) {
      throw new Error(
        'Этот блок пересекается с правкой другой длины. Объедините их в редакторе результата.',
      );
    }
    const remaining: Patch[] = [];
    if (patch.start < incoming.start) {
      remaining.push({
        start: patch.start,
        end: incoming.start,
        lines: patch.lines.slice(0, incoming.start - patch.start),
      });
    }
    if (incoming.end < patch.end) {
      remaining.push({
        start: incoming.end,
        end: patch.end,
        lines: patch.lines.slice(incoming.end - patch.start),
      });
    }
    return remaining;
  });
  patches.push(incoming);
  patches.sort((a, b) => a.start - b.start || a.end - b.end);
  const parts: string[][] = [];
  let offset = 0;
  let line = 1;
  let resultLength = 0;
  for (const patch of patches) {
    resultLength += patch.start - offset;
    if (patch === incoming) line = resultLength + 1;
    parts.push(base.slice(offset, patch.start), patch.lines);
    resultLength += patch.lines.length;
    offset = patch.end;
  }
  parts.push(base.slice(offset));
  return { text: parts.flat().join(result.getEOL()), line };
}

function baseRange(block: monaco.editor.ILineChange) {
  const start = block.originalEndLineNumber
    ? block.originalStartLineNumber - 1
    : block.originalStartLineNumber;
  return { start, end: block.originalEndLineNumber || start };
}

function toPatch(block: monaco.editor.ILineChange, side: monaco.editor.ITextModel): Patch {
  return {
    ...baseRange(block),
    lines: block.modifiedEndLineNumber
      ? side.getLinesContent().slice(block.modifiedStartLineNumber - 1, block.modifiedEndLineNumber)
      : [],
  };
}

interface MappedRange {
  start: number;
  end: number;
  modifiedStart: number;
  modifiedEnd: number;
}

function mapLine(line: number, ranges: MappedRange[]) {
  let delta = 0;
  for (const range of ranges) {
    if (line < range.start) break;
    if (line === range.start || line < range.end) return range.modifiedStart;
    delta = range.modifiedEnd - range.end;
  }
  return line + delta;
}

const options: monaco.editor.IStandaloneEditorConstructionOptions = {
  theme: 'mr-dark',
  scrollbar: editorScrollbar,
  automaticLayout: true,
  fontSize: 12,
  fontFamily: 'Menlo, monospace',
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  renderWhitespace: 'selection',
  lineNumbersMinChars: 3,
  folding: false,
};

function createSide(
  host: HTMLDivElement,
  base: monaco.editor.ITextModel,
  side: monaco.editor.ITextModel,
  name: 'source' | 'target',
  transfers: Map<string, ConflictTransfer>,
  transfer: (id: string, patch: Patch) => void,
) {
  const label = name === 'source' ? 'из ветки MR' : 'из целевой ветки';
  const diff = monaco.editor.createDiffEditor(host, {
    ...options,
    renderSideBySide: false,
    diffAlgorithm: 'advanced',
    ignoreTrimWhitespace: false,
    renderOverviewRuler: false,
    renderGutterMenu: false,
    glyphMargin: true,
    renderMarginRevertIcon: false,
    originalEditable: false,
    readOnly: true,
    ariaLabel: `Изменения ${label}`,
  });
  diff.setModel({ original: base, modified: side });
  const editor = diff.getModifiedEditor();
  const blockOffset = (block: monaco.editor.ILineChange) => {
    const line = block.modifiedStartLineNumber;
    if (block.modifiedEndLineNumber) return editor.getTopForLineNumber(line);
    return line === 0 ? editor.getTopForLineNumber(1, true) : editor.getBottomForLineNumber(line);
  };
  let buttons: {
    block: monaco.editor.ILineChange;
    arrow: HTMLButtonElement;
    id: string;
    index: number;
  }[] = [];
  const refresh = () => {
    for (const { arrow, id, index } of buttons) {
      const applied = transfers.has(id);
      arrow.textContent = applied ? '×' : name === 'source' ? '→' : '←';
      const action = applied ? 'Отменить изменение' : 'Перенести изменение';
      const description = `${action} ${label} (блок ${index + 1})`;
      arrow.setAttribute('aria-label', description);
      arrow.title = description;
    }
  };
  const positionButtons = () => {
    const scrollTop = editor.getScrollTop();
    const { height, glyphMarginWidth } = editor.getLayoutInfo();
    const originalWidth = diff.getOriginalEditor().getLayoutInfo().width;
    for (const { block, arrow } of buttons) {
      const top = blockOffset(block) - scrollTop;
      arrow.hidden = top < 0 || top >= height - 20;
      arrow.style.top = `${top}px`;
      if (name === 'target') {
        arrow.style.left = `${originalWidth}px`;
        arrow.style.width = `${glyphMarginWidth}px`;
      }
    }
  };
  const updateButtons = () => {
    buttons.forEach(({ arrow }) => arrow.remove());
    const fragment = document.createDocumentFragment();
    buttons = (diff.getLineChanges() ?? []).map((block, index) => {
      const arrow = document.createElement('button');
      arrow.type = 'button';
      arrow.className = `conflict-transfer ${name}`;
      const id = `${name}:${index}`;
      arrow.onclick = () => transfer(id, toPatch(block, side));
      fragment.append(arrow);
      return { block, arrow, id, index };
    });
    host.append(fragment);
    refresh();
    positionButtons();
  };
  const subscriptions = [
    diff.onDidUpdateDiff(updateButtons),
    editor.onDidScrollChange(positionButtons),
    editor.onDidLayoutChange(positionButtons),
    editor.onDidChangeViewZones(positionButtons),
  ];
  updateButtons();
  return {
    refresh,
    ranges: () =>
      diff.getLineChanges()?.map((block) => {
        const modifiedStart = block.modifiedEndLineNumber
          ? block.modifiedStartLineNumber - 1
          : block.modifiedStartLineNumber;
        return {
          ...baseRange(block),
          modifiedStart,
          modifiedEnd: block.modifiedEndLineNumber || modifiedStart,
        };
      }),
    reveal(start: number, end: number, ranges: MappedRange[]) {
      const active = buttons.filter(({ block }) => {
        const range = baseRange(block);
        return range.start === start || (range.start < end && range.end > start);
      });
      for (const button of buttons) {
        if (active.includes(button)) button.arrow.setAttribute('aria-current', 'true');
        else button.arrow.removeAttribute('aria-current');
      }
      const line = Math.min(side.getLineCount(), mapLine(start, ranges) + 1);
      editor.setPosition({ lineNumber: line, column: 1 });
      if (active.length) {
        editor.setScrollTop(blockOffset(active[0].block) - editor.getLayoutInfo().height / 2);
      } else {
        editor.revealLineInCenter(line, monaco.editor.ScrollType.Immediate);
      }
    },
    dispose() {
      subscriptions.forEach((item) => item.dispose());
      buttons.forEach(({ arrow }) => arrow.remove());
      diff.dispose();
    },
  };
}

export function ConflictEditors({
  file,
  initialValue,
  sourceBranch,
  targetBranch,
  disabled,
  deletedSide,
  transfers,
  onChange,
  onChooseSide,
  onError,
}: {
  file: BranchConflictFile;
  initialValue: string;
  sourceBranch: string;
  targetBranch: string;
  disabled: boolean;
  deletedSide?: 'source' | 'target';
  transfers: Map<string, ConflictTransfer>;
  onChange: (value: string) => void;
  onChooseSide: (side: 'source' | 'target') => void;
  onError: (message: string) => void;
}) {
  const sourceHost = useRef<HTMLDivElement>(null);
  const resultHost = useRef<HTMLDivElement>(null);
  const targetHost = useRef<HTMLDivElement>(null);
  const resultEditor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const callbacks = useRef({ onChange, onChooseSide, onError, disabled, deletedSide });
  callbacks.current = { onChange, onChooseSide, onError, disabled, deletedSide };
  const initial = useRef(initialValue);
  const clearTransfers = useRef<() => void>(null);

  const editResult = (edit: ConflictTransfer, line = 1) => {
    const editor = resultEditor.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    const changed = edit.previous !== edit.inserted;
    if (changed) {
      const start = model.getPositionAt(edit.start);
      const end = model.getPositionAt(edit.start + edit.previous.length);
      editor.pushUndoStop();
      editor.executeEdits('conflict-transfer', [
        { range: monaco.Range.fromPositions(start, end), text: edit.inserted },
      ]);
      editor.pushUndoStop();
    }
    const resultLine = Math.min(line, model.getLineCount());
    editor.setPosition({ lineNumber: resultLine, column: 1 });
    editor.revealLineInCenterIfOutsideViewport(resultLine);
    if (!changed) callbacks.current.onChange(model.getValue(undefined, true));
  };

  const chooseSide = (name: 'source' | 'target') => {
    if (callbacks.current.disabled || !resultEditor.current) return;
    clearTransfers.current?.();
    const text = file[name]?.text ?? '';
    const model = resultEditor.current.getModel()!;
    const content = text.replace(/^\uFEFF/, '').replace(/\r\n|\r|\n/g, model.getEOL());
    editResult(changedText(model.getValue(), content));
    callbacks.current.onChange(text);
    callbacks.current.onChooseSide(name);
  };

  useEffect(() => {
    const lang = language(file.path);
    const base = monaco.editor.createModel(file.baseText ?? '', lang);
    const source = monaco.editor.createModel(file.source?.text ?? '', lang);
    const target = monaco.editor.createModel(file.target?.text ?? '', lang);
    const result = monaco.editor.createModel(initial.current, lang);
    const center = monaco.editor.create(resultHost.current!, {
      ...options,
      model: result,
      ariaLabel: 'Результат разрешения',
      readOnly: callbacks.current.disabled,
    });
    resultEditor.current = center;
    const highlights = center.createDecorationsCollection();
    const baseLines = base.getLinesContent();
    const transfer = (name: 'source' | 'target', id: string, patch: Patch) => {
      if (callbacks.current.disabled) return;
      try {
        const applied = transfers.get(id);
        if (applied) {
          const { start, previous, inserted, previousDeletion } = applied;
          transfers.delete(id);
          editResult(
            { start, previous: inserted, inserted: previous },
            result.getPositionAt(start).lineNumber,
          );
          if (previousDeletion && !result.getValue())
            callbacks.current.onChooseSide(previousDeletion);
          refresh();
          return;
        }
        const removed = file[name] === null;
        const { text, line } = removed
          ? { text: '', line: 1 }
          : applyPatch(baseLines, result, patch);
        const edit = changedText(result.getValue(), text);
        editResult(edit, line);
        if (edit.previous || edit.inserted || removed !== !!callbacks.current.deletedSide) {
          transfers.set(id, { ...edit, previousDeletion: callbacks.current.deletedSide });
        }
        if (removed) callbacks.current.onChooseSide(name);
        refresh();
      } catch (error) {
        callbacks.current.onError(error instanceof Error ? error.message : String(error));
      }
    };
    const sourcePane = createSide(
      sourceHost.current!,
      base,
      source,
      'source',
      transfers,
      (id, patch) => transfer('source', id, patch),
    );
    const targetPane = createSide(
      targetHost.current!,
      base,
      target,
      'target',
      transfers,
      (id, patch) => transfer('target', id, patch),
    );
    function refresh() {
      sourcePane.refresh();
      targetPane.refresh();
      highlights.set(
        [...transfers.values()].map(({ start, inserted }) => ({
          range: monaco.Range.fromPositions(
            result.getPositionAt(start),
            result.getPositionAt(start + Math.max(0, inserted.length - 1)),
          ),
          options: {
            isWholeLine: true,
            className: inserted ? 'conflict-applied-line' : 'conflict-applied-deletion',
          },
        })),
      );
    }
    clearTransfers.current = () => {
      transfers.clear();
      refresh();
    };
    const change = result.onDidChangeContent((event) => {
      // Monaco reports edits from the end of the document toward the beginning.
      for (const { rangeOffset, rangeLength, text } of event.changes) {
        const end = rangeOffset + rangeLength;
        for (const [id, edit] of transfers) {
          if (end <= edit.start && rangeOffset < edit.start + edit.inserted.length) {
            edit.start += text.length - rangeLength;
          } else if (
            rangeOffset < edit.start + edit.inserted.length ||
            (rangeOffset === edit.start && !edit.inserted)
          ) {
            transfers.delete(id);
          }
        }
      }
      refresh();
      callbacks.current.onChange(result.getValue(undefined, true));
    });
    refresh();
    let activeStart: number | undefined;
    const navigate = (event: KeyboardEvent) => {
      if (
        (event.key !== 'PageDown' && event.key !== 'PageUp') ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const sourceRanges = sourcePane.ranges();
      const targetRanges = targetPane.ranges();
      if (!sourceRanges || !targetRanges) return;
      const stops: { start: number; end: number }[] = [];
      for (const range of [...sourceRanges, ...targetRanges].sort((a, b) => a.start - b.start)) {
        const last = stops.at(-1);
        if (last && (range.start === last.start || range.start < last.end)) {
          last.end = Math.max(last.end, range.end);
        } else {
          stops.push({ start: range.start, end: range.end });
        }
      }
      if (event.key === 'PageUp') stops.reverse();
      const current = activeStart;
      const stop = stops.find(
        ({ start }) =>
          current === undefined || (event.key === 'PageDown' ? start > current : start < current),
      );
      if (!stop) return;
      activeStart = stop.start;
      sourcePane.reveal(stop.start, stop.end, sourceRanges);
      targetPane.reveal(stop.start, stop.end, targetRanges);
      const resultDiff = new DefaultLinesDiffComputer().computeDiff(
        baseLines,
        result.getLinesContent(),
        {
          ignoreTrimWhitespace: false,
          maxComputationTimeMs: 100,
          computeMoves: false,
        },
      );
      const resultRanges = resultDiff.changes.map(({ original, modified }) => ({
        start: original.startLineNumber - 1,
        end: original.endLineNumberExclusive - 1,
        modifiedStart: modified.startLineNumber - 1,
        modifiedEnd: modified.endLineNumberExclusive - 1,
      }));
      const line = Math.min(result.getLineCount(), mapLine(stop.start, resultRanges) + 1);
      center.setPosition({ lineNumber: line, column: 1 });
      center.revealLineInCenter(line, monaco.editor.ScrollType.Immediate);
    };
    window.addEventListener('keydown', navigate, true);
    return () => {
      resultEditor.current = null;
      clearTransfers.current = null;
      change.dispose();
      window.removeEventListener('keydown', navigate, true);
      sourcePane.dispose();
      targetPane.dispose();
      center.dispose();
      [base, source, target, result].forEach((model) => model.dispose());
    };
  }, [file, transfers]);

  useEffect(() => {
    resultEditor.current?.updateOptions({ readOnly: disabled });
  }, [disabled]);

  return (
    <div className="conflict-editors">
      <section>
        <h3 title={sourceBranch}>{sourceBranch}</h3>
        <div className="conflict-pane-actions">
          <button disabled={disabled} onClick={() => chooseSide('source')}>
            {file.source ? 'Взять весь файл из MR →' : 'Удалить как в MR →'}
          </button>
        </div>
        <div className="conflict-code" ref={sourceHost} />
      </section>
      <section>
        <h3>Результат</h3>
        <div className="conflict-pane-actions muted" role="status">
          {deletedSide ? 'Файл будет удалён' : 'Можно редактировать'}
        </div>
        <div className="conflict-code" ref={resultHost} />
      </section>
      <section>
        <h3 title={targetBranch}>{targetBranch}</h3>
        <div className="conflict-pane-actions">
          <button disabled={disabled} onClick={() => chooseSide('target')}>
            {file.target ? '← Взять весь файл из target' : '← Удалить как в target'}
          </button>
        </div>
        <div className="conflict-code" ref={targetHost} />
      </section>
    </div>
  );
}
