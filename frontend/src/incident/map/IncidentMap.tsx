import { CesiumMap } from '../../components/CesiumMap';
import { incidentMapExtension } from './incident-layer';

/** The cockpit's own map with the incident drawn on top. */
export function IncidentMap() {
  return <CesiumMap extension={incidentMapExtension} />;
}
