import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { loadBugs } from './bugs';
import './styles.css';

void loadBugs().then(() =>
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  ),
);
