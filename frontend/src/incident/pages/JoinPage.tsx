import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { bug } from '../../bugs';
import { incidentApi, joinApi, RequestError, type InvitationPreview } from '../api';
import { ErrorText, SeverityBadge, useRequest } from '../components/ui';
import { clearSession, loadSession, saveSession, type StoredSession } from '../session';
import { titleCase } from '../status';
import '../incident.css';

const REFUSED: Record<string, string> = {
  invitation_invalid: 'This invitation link is not valid. Check that you copied all of it.',
  invitation_expired: 'This invitation has expired. Ask the commander for a new link.',
  invitation_revoked: 'This invitation has been revoked. Ask the commander for a new link.',
  incident_closed: 'This incident has been closed, so nobody can join it any more.',
};

export function JoinPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [existing, setExisting] = useState<StoredSession | null>(null);
  const [name, setName] = useState('');
  const [attempt, setAttempt] = useState(0);
  const { busy, error, run } = useRequest();

  useEffect(() => {
    let gone = false;
    setRefused(null);
    joinApi
      .preview(token)
      .then(async (p) => {
        const stored = loadSession(p.incidentId);
        if (stored) {
          // Only offer an identity the server still accepts.
          const ok = await incidentApi(p.incidentId, stored.token)
            .snapshot()
            .then(() => true)
            .catch((e: RequestError) => e.status !== 401);
          if (!ok) clearSession(p.incidentId);
          else if (!gone) setExisting(stored);
        }
        if (!gone) setPreview(p);
      })
      .catch((e: RequestError) => !gone && setRefused(REFUSED[e.code] ?? e.message));
    return () => {
      gone = true;
    };
  }, [token, attempt]);

  // Replaces the history entry, so the token does not stay in the address bar.
  const enter = (id: string) => navigate(`/incidents/${id}`, { replace: true });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const session = await joinApi.join(token, name);
      saveSession({ ...session, name: name.trim() });
      enter(session.incidentId);
    });
  };

  return (
    <main className="ir-center">
      {refused ? (
        <div className="ir-card" data-testid="join-refused">
          <h1>Cannot join</h1>
          <p>{refused}</p>
          <button type="button" className="btn" onClick={() => setAttempt(attempt + 1)}>
            Check again
          </button>
        </div>
      ) : !preview ? (
        <p className="muted">Checking your invitation…</p>
      ) : (
        <form className="ir-card ir-form" onSubmit={submit}>
          <p className="muted">{preview.createdBy} invited you to an incident</p>
          <h1>{preview.title}</h1>
          <div className="ir-row">
            <span>{titleCase(preview.type)}</span>
            <SeverityBadge severity={preview.severity} />
          </div>
          {existing && (
            <button type="button" className="btn btn-primary" onClick={() => enter(preview.incidentId)}>
              Continue as {existing.name}
            </button>
          )}
          <label>
            {existing ? 'Or join under another name' : 'Your name'}
            <input value={name} maxLength={60} autoComplete="name" required autoFocus={!existing} onChange={(e) => setName(e.target.value)} />
          </label>
          <p className="muted">Everyone in the incident sees this name. No account is needed.</p>
          <ErrorText>{error}</ErrorText>
          <button className={`btn ${existing ? '' : 'btn-primary'}`} disabled={(!bug('double-join') && busy) || !name.trim()}>
            Join incident
          </button>
        </form>
      )}
    </main>
  );
}
