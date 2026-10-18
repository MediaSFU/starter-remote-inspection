import React from 'react';
import {createRoot} from 'react-dom/client';
import {HelmetProvider} from 'react-helmet-async';
import Customer from './components/Navigation/MainNavigation/Kits/inspection/InspectionCustomerPage';
import Console from './components/Navigation/MainNavigation/Kits/inspection/InspectorConsolePage';
const consolePage = location.pathname === '/' || location.pathname === '/inspect/console';
createRoot(document.getElementById('root')).render(<HelmetProvider>{consolePage ? <Console/> : <Customer/>}</HelmetProvider>);
