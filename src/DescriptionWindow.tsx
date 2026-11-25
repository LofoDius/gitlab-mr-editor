import DOMPurify from 'dompurify';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MrDescription } from '../shared/types';

function webUrl(value: string, base: string) {
  try {
    const url = new URL(value, base);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch {
    // Malformed links and image URLs are omitted.
  }
}

function renderHtml({ html, mrUrl, projectUrl }: MrDescription) {
  const content = DOMPurify.sanitize(html ?? '', {
    RETURN_DOM: true,
    USE_PROFILES: { html: true },
    ADD_TAGS: ['gl-emoji'],
    FORBID_TAGS: ['form', 'button', 'textarea', 'select'],
    FORBID_ATTR: ['style', 'srcset'],
  }) as HTMLElement;
  for (const link of content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = link.getAttribute('href')!;
    if (href.startsWith('#')) continue;
    const url = webUrl(href, mrUrl);
    if (!url) {
      link.removeAttribute('href');
      continue;
    }
    link.href = url;
    link.target = 'mr-description-link';
    link.rel = 'noopener noreferrer';
  }
  for (const image of content.querySelectorAll('img')) {
    const src = image.getAttribute('src') ?? '';
    const url = src.startsWith('/uploads/')
      ? webUrl(src.slice(1), projectUrl)
      : src && webUrl(src, mrUrl);
    if (url) image.src = url;
    else image.removeAttribute('src');
    image.referrerPolicy = 'no-referrer';
  }
  for (const input of content.querySelectorAll('input')) {
    if (input.type === 'checkbox') input.disabled = true;
    else input.remove();
  }
  return content.innerHTML;
}

export function DescriptionWindow({
  details,
  onClose,
}: {
  details: Promise<MrDescription>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const [description, setDescription] = useState<MrDescription>();
  const [error, setError] = useState('');
  useEffect(() => {
    void details.then(setDescription, (reason: unknown) => setError(String(reason)));
  }, [details]);
  const html = useMemo(() => description && renderHtml(description), [description]);
  return (
    <dialog
      ref={dialog}
      className="description-dialog"
      aria-label="Описание MR"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="mr-description">
        {error ? (
          <p role="alert">Не удалось загрузить описание. {error}</p>
        ) : !description ? (
          <p role="status">Загрузка описания…</p>
        ) : (
          <>
            <h1>{description.title}</h1>
            {!description.markdown.trim() ? (
              <p className="muted">У этого МРа нет описания.</p>
            ) : description.error ? (
              <>
                <p role="alert">GitLab не смог применить форматирование. {description.error}</p>
                <pre className="description-source">{description.markdown}</pre>
              </>
            ) : (
              <article
                className="description-markdown"
                dangerouslySetInnerHTML={{ __html: html ?? '' }}
              />
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
