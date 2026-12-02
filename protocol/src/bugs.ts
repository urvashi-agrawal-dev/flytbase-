/**
 * Product bugs that can be switched on to prove the testing system notices them.
 * Off unless ENABLE_BUGS=true. The tester in /tester must never import this file.
 */
export const BUG_IDS = [
  'double-join',
  'false-sent',
  'phone-overflow',
  'label-lost',
  'map-home',
  'video-stuck',
  'frozen-live',
  'stale-live',
  'battery-crossed',
  'dup-marker',
  'slow-fanout',
  'dm-leak',
  'ghost-presence',
  'outbox-drop',
  'wrong-author',
  'close-leak',
] as const;
export type BugId = (typeof BUG_IDS)[number];
