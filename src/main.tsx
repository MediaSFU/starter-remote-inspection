import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import CustomerPage from './inspection/InspectionCustomerPage.tsx';
import ConsolePage from './inspection/InspectorConsolePage.tsx';

const isConsole = location.pathname === '/' || location.pathname === '/inspect/console';

createRoot(document.getElementById('root')!).render(
  <HelmetProvider>{isConsole ? <ConsolePage /> : <CustomerPage />}</HelmetProvider>,
);
