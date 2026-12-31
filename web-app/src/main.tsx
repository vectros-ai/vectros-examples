import { AuthError, AuthProvider } from '@vectros-ai/react/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { auth } from './vectros';
import './style.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A refused sign-in is refused again, so show it at once. Anything else gets two more tries.
      retry: (failures, error) => failures < 2 && !(error instanceof AuthError && error.code !== 'NETWORK_ERROR'),
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider provider={auth}>
        <App />
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);
