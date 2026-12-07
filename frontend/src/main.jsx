import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App.jsx';
import './i18n';
import './index.css';
import { startOpenWith } from './lib/openWith';
import { installServerFetch } from './lib/serverFetch';
import { installEngines } from './workers/engines';

installEngines();
startOpenWith();

// The hash router works the same from the server, from tauri.localhost and from the Android app's files.
installServerFetch()
  .catch((err) => console.error(err))
  .finally(() => {
    ReactDOM.createRoot(document.getElementById('root')).render(
      <React.StrictMode>
        <HashRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <App />
        </HashRouter>
      </React.StrictMode>
    );
  });
