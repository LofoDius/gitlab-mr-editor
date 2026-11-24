import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { BranchConflictFile, BranchConflicts, ConflictResolution } from '../shared/types';
import type { ConflictTransfer } from './ConflictEditors';

const ConflictEditors = lazy(() =>
  import('./ConflictEditors').then(({ ConflictEditors }) => ({ default: ConflictEditors })),
);

function Version({ title, value }: { title: string; value: BranchConflictFile['source'] }) {
  return (
    <section className="conflict-version">
      <h3>{title}</h3>
      {value?.text === undefined ? (
        <p className="muted">{value ? 'Предпросмотр недоступен' : 'Файл удалён'}</p>
      ) : (
        <pre aria-label={title}>{value.text}</pre>
      )}
    </section>
  );
}

export function ConflictWindow() {
  const [details, setDetails] = useState<BranchConflicts>();
  const [selected, setSelected] = useState(0);
  const [choices, setChoices] = useState(new Map<string, ConflictResolution>());
  const [edits, setEdits] = useState(new Map<string, string>());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const transfersByFile = useRef(new Map<string, Map<string, ConflictTransfer>>());
  const api = window.api;

  useEffect(() => {
    void api.conflictDetails().then(setDetails, (error) => setError(error.message));
  }, [api]);

  const file = details?.files[selected];
  const choice = file ? choices.get(file.path) : undefined;
  const edited = file ? (edits.get(file.path) ?? file.baseText ?? '') : '';
  const interactive = file?.editable && file.baseText !== undefined;
  const transfers =
    file && (transfersByFile.current.get(file.path) ?? new Map<string, ConflictTransfer>());
  if (file && transfers) transfersByFile.current.set(file.path, transfers);
  const change = (path: string, text: string) => {
    setEdits((current) => new Map(current).set(path, text));
    setChoices((current) => {
      const next = new Map(current);
      next.delete(path);
      return next;
    });
    setError('');
  };
  const choose = (resolution: ConflictResolution) => {
    setError('');
    setChoices((current) => new Map(current).set(resolution.path, resolution));
  };
  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      await api.submitConflicts([...choices.values()]);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="conflict-window">
      <header>
        <h1>Разрешение конфликтов</h1>
        {details && (
          <div className="muted">
            {details.targetBranch} → {details.sourceBranch}
          </div>
        )}
      </header>
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {details && file && (
        <div className="conflict-workbench">
          <aside aria-label="Файлы с конфликтами">
            {details.files.map((item, index) => (
              <button
                key={item.path}
                className={selected === index ? 'file active' : 'file'}
                aria-current={selected === index}
                onClick={() => setSelected(index)}
                title={item.path}
              >
                <span aria-label={choices.has(item.path) ? 'Решение выбрано' : 'Требуется решение'}>
                  {choices.has(item.path) ? '✓' : '•'}
                </span>
                <span>{item.path}</span>
              </button>
            ))}
          </aside>
          <section className="conflict-file">
            <h2>{file.path}</h2>
            {interactive ? (
              <>
                <Suspense fallback={<p className="muted">Загрузка редакторов…</p>}>
                  <ConflictEditors
                    key={file.path}
                    file={file}
                    initialValue={edited}
                    sourceBranch={details.sourceBranch}
                    targetBranch={details.targetBranch}
                    disabled={saving}
                    transfers={transfers!}
                    deletedSide={
                      (choice?.choice === 'source' || choice?.choice === 'target') &&
                      file[choice.choice] === null
                        ? choice.choice
                        : undefined
                    }
                    onChange={(text) => change(file.path, text)}
                    onChooseSide={(side) => choose({ path: file.path, choice: side })}
                    onError={setError}
                  />
                </Suspense>
                <div className="conflict-actions">
                  <button
                    disabled={saving || !!choice}
                    onClick={() => choose({ path: file.path, choice: 'edit', text: edited })}
                  >
                    {choice ? 'Результат подтверждён' : 'Подтвердить результат'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="conflict-actions">
                  <button
                    disabled={saving}
                    aria-pressed={choice?.choice === 'source'}
                    onClick={() => choose({ path: file.path, choice: 'source' })}
                  >
                    {file.source ? 'Оставить версию MR' : 'Удалить как в MR'}
                  </button>
                  <button
                    disabled={saving}
                    aria-pressed={choice?.choice === 'target'}
                    onClick={() => choose({ path: file.path, choice: 'target' })}
                  >
                    {file.target ? 'Оставить целевую версию' : 'Удалить как в целевой ветке'}
                  </button>
                </div>
                <div className="conflict-editors">
                  <Version title={details.sourceBranch} value={file.source} />
                  {choice?.choice === 'source' || choice?.choice === 'target' ? (
                    <Version title="Результат" value={file[choice.choice]} />
                  ) : (
                    <section>
                      <h3>Результат</h3>
                      <p className="muted">Выберите версию файла</p>
                    </section>
                  )}
                  <Version title={details.targetBranch} value={file.target} />
                </div>
              </>
            )}
          </section>
        </div>
      )}
      <footer>
        {details && (
          <span>
            {choices.size} из {details.files.length} файлов с выбранным решением
          </span>
        )}
        <div className="spacer" />
        <button disabled={saving} onClick={() => void api.closeConflicts()}>
          Отмена
        </button>
        <button
          className="primary"
          disabled={saving || !details?.files.length || choices.size !== details.files.length}
          onClick={() => void submit()}
        >
          {saving ? 'Отправка…' : 'Отправить решения'}
        </button>
      </footer>
    </main>
  );
}
