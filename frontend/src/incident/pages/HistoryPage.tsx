import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { config } from '../../config';
import { useTelemetryStore } from '../../store/telemetry.store';
import { incidentApi } from '../api';
import { serverClock } from '../clock';
import { MessageItem } from '../components/ChatPanel';
import { IncidentHeader } from '../components/Header';
import { PeoplePanel } from '../components/PeoplePanel';
import { ReportsPanel } from '../components/ReportsPanel';
import { SelectionCard } from '../components/SelectionCard';
import { SummaryPanel } from '../components/SummaryPanel';
import { TimelinePanel } from '../components/TimelinePanel';
import { ErrorText, Panel, useRequest } from '../components/ui';
import { IncidentContext } from '../context';
import { useIncidentStore } from '../incident.store';
import { loadSession } from '../session';
import '../incident.css';

const IncidentMap = lazy(() => import('../map/IncidentMap').then((m) => ({ default: m.IncidentMap })));
const PAGE = 50;

function MessageHistory({ load }: { load: (before?: number) => Promise<number> }) {
  const messages = useIncidentStore((s) => s.messages);
  const [done, setDone] = useState(messages.length < 100);
  const { busy, error, run } = useRequest();
  return (
    <Panel title={`Messages (${messages.length}${done ? '' : '+'})`}>
      {!done && (
        <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(async () => setDone((await load(messages[0]?.seq)) < PAGE))}>
          Load earlier messages
        </button>
      )}
      <ErrorText>{error}</ErrorText>
      {messages.length === 0 && <p className="muted">No messages were sent.</p>}
      <ul className="ir-messages">
        {messages.map((m) => (
          <MessageItem key={m.id} message={m} />
        ))}
      </ul>
    </Panel>
  );
}

/** Read-only record of a closed incident. */
export function HistoryPage() {
  const { id = '' } = useParams();
  const session = useMemo(() => loadSession(id), [id]);
  const api = useMemo(() => (session ? incidentApi(id, session.token) : null), [id, session]);
  const incident = useIncidentStore((s) => s.incident);
  const [failed, setFailed] = useState<string | null>(null);
  const { error, run, busy } = useRequest();

  useEffect(() => {
    if (!api) return;
    useIncidentStore.getState().reset();
    useTelemetryStore.getState().reset();
    let gone = false;
    api
      .snapshot()
      .then((s) => {
        if (gone) return;
        serverClock.reset();
        serverClock.observe(s.serverNow);
        useIncidentStore.getState().applySnapshot(s);
      })
      .catch((e: Error) => !gone && setFailed(e.message));
    return () => {
      gone = true;
      useIncidentStore.getState().reset();
    };
  }, [api]);

  const value = useMemo(() => (api ? { api, client: null, location: null } : null), [api]);

  if (!api || !value || failed) {
    return (
      <main className="ir-center">
        <div className="ir-card">
          <h1>Incident not available</h1>
          <p>{failed ?? 'Open it from the incident list.'}</p>
          {config.apiUrl !== '' && <Link to="/incidents">Incident list</Link>}
        </div>
      </main>
    );
  }
  if (!incident) {
    return (
      <main className="ir-center">
        <p className="muted">Loading history…</p>
      </main>
    );
  }
  if (incident.status === 'active') return <Navigate to={`/incidents/${id}`} replace />;

  const download = () =>
    run(async () => {
      const url = URL.createObjectURL(await api.report());
      const a = document.createElement('a');
      a.href = url;
      a.download = 'incident-report.md';
      a.click();
      URL.revokeObjectURL(url);
    });

  const loadMessages = async (before?: number) => {
    const r = await api.messages(before, PAGE);
    useIncidentStore.getState().addMessages(r.messages);
    return r.messages.length;
  };

  return (
    <IncidentContext.Provider value={value}>
      <div className="ir-history" data-testid="history">
        <IncidentHeader
          actions={
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void download()}>
              Export report
            </button>
          }
        />
        <div className="ir-bar" role="status">
          Closed and read-only.
        </div>
        <ErrorText>{error}</ErrorText>
        <div className="ir-history-grid">
          <div>
            <SummaryPanel />
            <PeoplePanel />
          </div>
          <div>
            <div className="ir-history-map">
              <Suspense fallback={<div className="map-loading">Loading map…</div>}>
                <IncidentMap />
              </Suspense>
              <SelectionCard />
            </div>
            <TimelinePanel showDate />
          </div>
          <div>
            <ReportsPanel />
            <MessageHistory load={loadMessages} />
          </div>
        </div>
      </div>
    </IncidentContext.Provider>
  );
}
