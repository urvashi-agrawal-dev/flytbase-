import { Suspense, lazy, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { config } from '../../config';
import { useTelemetryStore } from '../../store/telemetry.store';
import { incidentApi } from '../api';
import { ChatPanel } from '../components/ChatPanel';
import { DronesPanel, VideoPanel } from '../components/DronesPanel';
import { ConnectionBar, IncidentHeader } from '../components/Header';
import { MapTools } from '../components/MapTools';
import { PeoplePanel } from '../components/PeoplePanel';
import { ReportsPanel } from '../components/ReportsPanel';
import { SelectionCard } from '../components/SelectionCard';
import { SummaryPanel } from '../components/SummaryPanel';
import { CatchUpPanel, TimelinePanel } from '../components/TimelinePanel';
import { useRequest } from '../components/ui';
import { IncidentContext } from '../context';
import { IncidentClient } from '../incident-client';
import { selectReadOnly, selectUnread, useIncidentStore } from '../incident.store';
import { clearSession, loadSession, type StoredSession } from '../session';
import { END_REASONS } from '../status';
import { useLocationSharing } from '../use-location';
import '../incident.css';

const IncidentMap = lazy(() => import('../map/IncidentMap').then((m) => ({ default: m.IncidentMap })));

const TABS = {
  overview: 'Overview',
  chat: 'Messages',
  drones: 'Drones',
  video: 'Video',
  people: 'People',
  reports: 'Reports',
  timeline: 'Timeline',
} as const;
type Tab = keyof typeof TABS;
const isTab = (k: string): k is Tab => k in TABS;

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="ir-center">
      <div className="ir-card" data-testid="notice">
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

function Dashboard({ session }: { session: StoredSession }) {
  const navigate = useNavigate();
  const api = useMemo(() => incidentApi(session.incidentId, session.token), [session]);
  const [client, setClient] = useState<IncidentClient | null>(null);
  const incident = useIncidentStore((s) => s.incident);
  const ended = useIncidentStore((s) => s.ended);
  const role = useIncidentStore((s) => s.me?.role);
  const readOnly = useIncidentStore(selectReadOnly);
  const unread = useIncidentStore(selectUnread);
  const selection = useIncidentStore((s) => s.selection);
  const tool = useIncidentStore((s) => s.tool);
  const focus = useIncidentStore((s) => s.focus);
  // Starts on the map on a phone; on a desktop a panel is always open beside it.
  const [tab, setTab] = useState<Tab | null>(null);
  // Shown once per person, until they close it: a refresh should not cover the map again.
  const caughtUpKey = `incident-caught-up:${session.participantId}`;
  const [catchUp, setCatchUp] = useState(() => sessionStorage.getItem(caughtUpKey) === null);
  const closeCatchUp = () => {
    sessionStorage.setItem(caughtUpKey, '1');
    setCatchUp(false);
  };
  const { error, run, busy } = useRequest();
  const location = useLocationSharing(readOnly ? null : client);

  useEffect(() => {
    useIncidentStore.getState().reset();
    useTelemetryStore.getState().reset();
    const c = new IncidentClient(config.apiUrl, session);
    c.connect();
    setClient(c);
    return () => {
      c.close();
      useIncidentStore.getState().reset();
      useTelemetryStore.getState().reset();
    };
  }, [session]);

  useEffect(() => {
    if (ended && ended !== 'incident_closed') clearSession(session.incidentId);
  }, [ended, session.incidentId]);

  // Choosing a map tool or jumping to a place brings the map forward on a phone.
  useEffect(() => {
    if (window.matchMedia('(max-width: 800px)').matches && (tool || focus)) setTab(null);
  }, [tool, focus]);

  useEffect(() => {
    if (selection?.kind === 'drone' && !window.matchMedia('(max-width: 800px)').matches) setTab('drones');
  }, [selection]);

  const value = useMemo(() => ({ api, client, location }), [api, client, location]);

  if (ended) {
    const r = END_REASONS[ended] ?? END_REASONS.unauthorized;
    return (
      <Notice title={r.title}>
        <p>{r.text}</p>
      </Notice>
    );
  }
  if (!incident) {
    return (
      <IncidentContext.Provider value={value}>
        <ConnectionBar />
        <main className="ir-center">
          <p className="muted">Loading incident…</p>
        </main>
      </IncidentContext.Provider>
    );
  }
  if (incident.status === 'closed' && role === 'responder') {
    return (
      <Notice title={END_REASONS.incident_closed.title}>
        <p>{END_REASONS.incident_closed.text}</p>
      </Notice>
    );
  }
  if (incident.status === 'closed') return <Navigate to={`/incidents/${incident.id}/history`} replace />;

  const close = () => {
    if (!window.confirm('Close this incident? It becomes read-only, all invitations stop working and guests are disconnected. This cannot be undone.')) return;
    void run(async () => {
      const r = await api.close();
      useIncidentStore.setState({ incident: r.incident });
    });
  };
  const leave = () => {
    if (!window.confirm('Leave this incident?')) return;
    void run(async () => {
      await client?.leave();
      if (role === 'commander') navigate('/incidents');
    });
  };

  const shown = tab ?? 'overview';
  return (
    <IncidentContext.Provider value={value}>
      <div className={`ir-dash ${tab ? 'panel-open' : ''}`}>
        <IncidentHeader
          actions={
            <>
              <button type="button" className="btn btn-small hide-s" onClick={() => setCatchUp(true)}>
                Catch up
              </button>
              {role === 'commander' ? (
                <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={close}>
                  Close incident
                </button>
              ) : (
                <button type="button" className="btn btn-small" disabled={busy} onClick={leave}>
                  Leave
                </button>
              )}
            </>
          }
        />
        <div className="ir-bars">
          <ConnectionBar />
          {error && (
            <div className="ir-bar bar-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="ir-map">
          <Suspense fallback={<div className="map-loading">Loading map…</div>}>
            <IncidentMap />
          </Suspense>
          <MapTools />
          <SelectionCard />
          {catchUp && <CatchUpPanel onClose={closeCatchUp} />}
        </div>
        <nav className="ir-tabs" aria-label="Incident sections">
          <button type="button" className={`only-s ${tab === null ? 'active' : ''}`} onClick={() => setTab(null)}>
            Map
          </button>
          {Object.entries(TABS).map(([k, text]) => (
            <button key={k} type="button" className={shown === k && (tab !== null || k === 'overview') ? `active ${tab === null ? 'wide-only' : ''}` : ''} onClick={() => isTab(k) && setTab(k)}>
              {text}
              {k === 'chat' && unread > 0 && (
                <span className="count" data-testid="unread">
                  {unread}
                </span>
              )}
            </button>
          ))}
        </nav>
        <aside className="ir-side">
          {shown === 'overview' && <SummaryPanel />}
          {shown === 'chat' && <ChatPanel />}
          {shown === 'drones' && <DronesPanel />}
          {shown === 'video' && <VideoPanel />}
          {shown === 'people' && <PeoplePanel />}
          {shown === 'reports' && <ReportsPanel />}
          {shown === 'timeline' && <TimelinePanel />}
        </aside>
      </div>
    </IncidentContext.Provider>
  );
}

export function IncidentPage() {
  const { id = '' } = useParams();
  const session = useMemo(() => loadSession(id), [id]);
  if (!session) {
    return (
      <Notice title="No access to this incident">
        <p>Open your invitation link to join. If you are an operator, open the incident from the list.</p>
        {config.apiUrl !== '' && <Link to="/incidents">Incident list</Link>}
      </Notice>
    );
  }
  return <Dashboard key={session.token} session={session} />;
}
