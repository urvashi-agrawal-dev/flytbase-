/** What each bug does to the people using the product. `expect` is only for scoring afterwards. */
export const BUGS = [
  { id: 'double-join', level: 1, category: 'Functional UI', what: 'Join stays clickable; a double-click adds the same person twice', expect: /sees each person exactly once/ },
  { id: 'false-sent', level: 1, category: 'Functional UI', what: 'A message says Sent before the server has it', expect: /offline is not called sent/ },
  { id: 'phone-overflow', level: 1, category: 'Responsive UI', what: 'On a phone the message form runs off the screen', expect: /fits a phone|Send is on screen/ },
  { id: 'label-lost', level: 3, category: 'Accessibility', what: 'The message box has no name for a screen reader', expect: /control has a name/ },
  { id: 'map-home', level: 2, category: 'Map and geospatial', what: 'The map draws every drone at its take-off point', expect: /on the map where the simulator/ },
  { id: 'video-stuck', level: 2, category: 'Video and media', what: 'Switching drones changes the label but keeps the first video', expect: /own pictures/ },
  { id: 'frozen-live', level: 2, category: 'Video and media', what: 'A frozen or lost picture still says Live', expect: /frozen picture/ },
  { id: 'stale-live', level: 2, category: 'Telemetry', what: 'Telemetry that stopped arriving still says Live', expect: /Live while no telemetry|becomes Stale/ },
  { id: 'battery-crossed', level: 2, category: 'Telemetry', what: 'Every drone shows the battery of the first drone', expect: /match the simulator/ },
  { id: 'dup-marker', level: 3, category: 'Real-time and multi-user', what: 'A map item reaches everyone twice', expect: /exactly once|listed twice/ },
  { id: 'slow-fanout', level: 3, category: 'Real-time and multi-user', what: 'Messages reach the others six seconds late', expect: /within 4 s/ },
  { id: 'dm-leak', level: 3, category: 'Security and permissions', what: 'Private messages appear on every screen', expect: /stays between|stays in the group/ },
  { id: 'ghost-presence', level: 3, category: 'Real-time and multi-user', what: 'Someone whose phone died still looks connected', expect: /no longer connected/ },
  { id: 'outbox-drop', level: 3, category: 'Network and recovery', what: 'What was written offline is thrown away on reconnect', expect: /written offline reaches/ },
  { id: 'wrong-author', level: 3, category: 'Audit and history', what: 'The record credits map items to the wrong person', expect: /names the person who added it/ },
  { id: 'close-leak', level: 3, category: 'Security and permissions', what: 'Guests keep live access after the incident is closed', expect: /loses live access|back in by reloading/ },
];
