import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './v6.css';
import './lab.css';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
