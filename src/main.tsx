import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ConflictWindow } from './ConflictWindow';
import './style.css';
createRoot(document.getElementById('root')!).render(
  new URLSearchParams(location.search).has('conflicts') ? <ConflictWindow /> : <App />,
);
