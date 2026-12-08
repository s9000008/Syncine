import React from 'react';
import ReactDOM from 'react-dom/client';
import { LanguageProvider } from '../locales';
import { ThemeProvider } from '../theme/ThemeContext';
import SidePanel from './SidePanel';
import '../index.css';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ThemeProvider>
      <LanguageProvider>
        <SidePanel />
      </LanguageProvider>
    </ThemeProvider>
  </React.StrictMode>
);
