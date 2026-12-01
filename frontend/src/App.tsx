import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { CockpitPage } from './pages/CockpitPage';
import { HistoryPage } from './incident/pages/HistoryPage';
import { IncidentPage } from './incident/pages/IncidentPage';
import { IncidentsPage } from './incident/pages/IncidentsPage';
import { JoinPage } from './incident/pages/JoinPage';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<CockpitPage />} />
        <Route path="/incidents" element={<IncidentsPage />} />
        <Route path="/incidents/:id" element={<IncidentPage />} />
        <Route path="/incidents/:id/history" element={<HistoryPage />} />
        <Route path="/join/:token" element={<JoinPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
