import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DeviceSamples } from '@cockpit/protocol';
import { incidentApi } from '../api';
import { IncidentContext } from '../context';
import { useIncidentStore } from '../incident.store';
import { DroneCard, flatten } from './DronesPanel';

const drone = { id: 'drone-1', type: 'drone' as const, name: 'Drone 1' };

function show(samples: DeviceSamples | undefined) {
  useIncidentStore.setState({ devices: [drone], simulatorConnected: true, socket: 'connected', telemetry: samples ? { 'drone-1': samples } : {} });
  return render(
    <IncidentContext.Provider value={{ api: incidentApi('i', 't'), client: null, location: null }}>
      <DroneCard drone={drone} open onToggle={() => undefined} />
    </IncidentContext.Provider>,
  );
}

describe('DroneCard', () => {
  beforeEach(() => useIncidentStore.getState().reset());

  it('renders with no telemetry at all', () => {
    show(undefined);
    expect(screen.getByTestId('drone-drone-1')).toHaveAttribute('data-state', 'unavailable');
    expect(screen.getByText('No telemetry received yet.')).toBeInTheDocument();
  });

  it('renders malformed payloads without crashing', () => {
    for (const payload of [null, 5, 'x', {}, []]) {
      const s = { payload, receivedAt: Date.now(), seq: 1 };
      const { unmount } = show({ heartbeat: s, global_position: s, battery: s, flight_status: s, attitude: s, video: s });
      expect(screen.getByText('Drone 1', { selector: 'strong' })).toBeInTheDocument();
      unmount();
    }
  });

  it('lists attributes it has never heard of', () => {
    show({ gas_sensor: { payload: { methane_ppm: 12, unit: { name: 'A' } }, receivedAt: Date.now(), seq: 1 } });
    expect(screen.getByText('Gas sensor')).toBeInTheDocument();
    expect(screen.getByText('methane ppm')).toBeInTheDocument();
    expect(screen.getByText('unit name')).toBeInTheDocument();
  });

  it('says so when values are old', () => {
    const s = { payload: { position: { latitude: 1, longitude: 1, height: 30 } }, receivedAt: Date.now() - 60_000, seq: 1 };
    show({ heartbeat: s, global_position: s });
    expect(screen.getByTestId('drone-drone-1')).toHaveAttribute('data-state', 'stale');
    expect(screen.getByText('Last known values, not current.')).toBeInTheDocument();
  });

  it('flattens nested values', () => {
    expect(flatten({ a: { b_c: 1.23456789 }, d: null })).toEqual([
      ['a b c', '1.234568'],
      ['d', '—'],
    ]);
  });
});
