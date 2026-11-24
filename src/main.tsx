import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ConflictWindow } from './ConflictWindow';
import './style.css';
const DescriptionWindow = lazy(() =>
  import('./DescriptionWindow').then((module) => ({ default: module.DescriptionWindow })),
);
const query = new URLSearchParams(location.search);
createRoot(document.getElementById('root')!).render(
  query.has('conflicts') ? (
    <ConflictWindow />
  ) : query.has('description') ? (
    <Suspense
      fallback={
        <main className="mr-description" role="status">
          Загрузка описания…
        </main>
      }
    >
      <DescriptionWindow />
    </Suspense>
  ) : (
    <App />
  ),
);
