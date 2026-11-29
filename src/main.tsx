import '@mantine/core/styles.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { Application } from '@/app';
import { ApplicationProvider } from '@/shared/api';
import './styles.css';
import './styles/features.css';
import { AppearanceProvider } from '@/shared/theme';
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppearanceProvider>
      <ApplicationProvider>
        <Application />
      </ApplicationProvider>
    </AppearanceProvider>
  </React.StrictMode>,
);
