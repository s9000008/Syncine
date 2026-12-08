import React from 'react';
import ReactDOM from 'react-dom/client';
import Popup from './Popup';
import { LanguageProvider } from '../locales';
import { ThemeProvider } from '../theme/ThemeContext';
import '../index.css';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ThemeProvider>
      <LanguageProvider>
        <Popup />
      </LanguageProvider>
    </ThemeProvider>
  </React.StrictMode>
);
